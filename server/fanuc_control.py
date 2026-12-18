import math

from fastapi import HTTPException

from server.fanuc_post import MappedFanucPost, numeric_vector


FAULT_LABEL = 8999


def _integer(value, minimum, maximum, label):
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
        raise HTTPException(400, f'{label}须为 {minimum}–{maximum} 的整数')
    return value


def _direction(rotation, vector):
    return [sum(rotation[row, column] * vector[column] for column in range(3)) for row in range(3)]


class FanucControl:
    def __init__(self, payload, program_name):
        control = payload.get('control')
        if not isinstance(control, dict) or control.get('version') != 1:
            raise HTTPException(400, '缺少工序控制和 I/O 映射，请从仿真重新生成完整程序')
        self.control = control
        self.operations = control.get('operations')
        graph = control.get('graph')
        settings = control.get('settings')
        if not isinstance(self.operations, list) or not isinstance(graph, list) or not isinstance(settings, dict):
            raise HTTPException(400, '工序控制配置不完整')
        if any(not isinstance(operation, dict) for operation in [*self.operations, *graph]):
            raise HTTPException(400, '工序控制配置格式错误')
        if [operation.get('id') for operation in self.operations] != [operation.get('id') for operation in payload['operations']]:
            raise HTTPException(400, '运动工序与控制工序不一致')
        self.by_id = {operation.get('id'): operation for operation in graph if isinstance(operation, dict)}
        if len(self.by_id) != len(graph) or any(not isinstance(key, str) or not key for key in self.by_id):
            raise HTTPException(400, '工序控制图存在重复或无效 ID')
        if len({operation.get('id') for operation in self.operations}) != len(self.operations):
            raise HTTPException(400, '机器人控制工序 ID 重复')
        for operation in graph:
            dependencies = operation.get('dependsOnIds')
            if not isinstance(dependencies, list) or any(not isinstance(key, str) or key not in self.by_id for key in dependencies):
                raise HTTPException(400, '控制图的前步依赖无效')
        pending = set(self.by_id)
        while pending:
            ready = {key for key in pending if isinstance(self.by_id[key].get('dependsOnIds'), list) and not pending.intersection(self.by_id[key]['dependsOnIds'])}
            if not ready:
                raise HTTPException(400, '工序控制图存在循环依赖')
            pending -= ready
        self.local_ids = {operation['id'] for operation in self.operations}
        local_order = {operation['id']: index for index, operation in enumerate(self.operations)}
        self.required = {'cycle:reset': 'DI', 'cycle:start': 'DI', 'cycle:ready': 'DO', 'cycle:done': 'DO', 'cycle:fault': 'DO'}
        for operation in self.operations:
            if operation != self.by_id.get(operation.get('id')) or operation.get('type') not in ('handling', 'cutting', 'camera', 'waiting', 'home'):
                raise HTTPException(400, '工序控制类型与完整流程图不一致')
            resources = operation.get('resources')
            if not isinstance(resources, list) or not resources or any(not isinstance(resource, str) or not resource for resource in resources):
                raise HTTPException(400, '缺少工序资源锁清单')
            for dependency in operation['dependsOnIds']:
                if dependency not in self.by_id:
                    raise HTTPException(400, '上步工序不存在于控制图')
                if dependency not in self.local_ids:
                    self.required[f'op:{dependency}:done'] = 'DI'
                elif local_order[dependency] >= local_order[operation['id']]:
                    raise HTTPException(400, '本机器人前步依赖与轨迹顺序不一致，请重新规划')
            prefix = f"op:{operation['id']}"
            self.required.update({f'{prefix}:request': 'DO', f'{prefix}:grant': 'DI', f'{prefix}:done': 'DO'})
            tool = f"tool:{operation.get('toolKey', 'default')}"
            if operation['type'] == 'handling':
                self.required.update({f'{tool}:grip': 'DO', f'{tool}:closed': 'DI', f'{tool}:open': 'DI'})
            elif operation['type'] == 'cutting':
                self.required.update({f'{tool}:cut': 'DO', f'{tool}:cutReady': 'DI'})
            elif operation['type'] == 'camera':
                self.required.update({f'{tool}:trigger': 'DO', f'{tool}:cameraDone': 'DI'})
            orientation = operation.get('orientation')
            if not isinstance(orientation, dict) or orientation.get('enabled') is not (operation['type'] not in ('waiting', 'camera')):
                raise HTTPException(400, '缺少姿态限制配置')
            for axis in ('tcp', 'flange'):
                limits = orientation.get(axis, {})
                if not isinstance(limits, dict):
                    raise HTTPException(400, '姿态限制格式错误')
                values = numeric_vector([limits.get('angleDeg'), limits.get('toleranceDeg')], 2, '姿态限制')
                if not 0 <= values[0] <= 180 or not 0 <= values[1] <= 360:
                    raise HTTPException(400, '姿态参考角或容差超出范围')
        for motion, operation in zip(payload['operations'], self.operations):
            kinds = [point.get('kind') for point in motion['points']]
            if operation['type'] == 'handling' and kinds != ['approach-pick', 'pick', 'lift', 'transfer', 'place', 'retreat']:
                raise HTTPException(400, '搬运抓取/放置阶段不完整，不能省略夹具 I/O')
            if operation['type'] == 'cutting':
                cutting = False
                for kind in kinds:
                    if kind == 'pierce':
                        if cutting:
                            raise HTTPException(400, '切割轮廓缺少停刀 / 退让阶段')
                        cutting = True
                    elif kind in ('cut', 'lead'):
                        if not cutting:
                            raise HTTPException(400, '切割点缺少穿孔启刀阶段，请恢复该工艺点')
                    elif kind in ('retract', 'arc-off'):
                        cutting = False
                    elif kind not in ('approach', 'transfer', 'descend') or cutting:
                        raise HTTPException(400, '切割阶段顺序无效')
            if operation['type'] in ('waiting', 'home', 'camera') and kinds != [{'waiting': 'wait', 'home': 'home', 'camera': 'capture'}[operation['type']]]:
                raise HTTPException(400, '工艺控制阶段与轨迹类型不一致')
        self.signals = settings.get('signals', {})
        if not isinstance(self.signals, dict):
            raise HTTPException(400, 'I/O 映射格式错误')
        used = set()
        for key, direction in self.required.items():
            address = _integer(self.signals.get(key), 1, 4096, f'{key} 的 {direction} 编号')
            if (direction, address) in used:
                raise HTTPException(400, f'{direction}[{address}] 被多个不同控制信号占用')
            used.add((direction, address))
        self.timeout = _integer(settings.get('timeoutMs', 30000), 100, 3600000, '等待超时毫秒数')
        self.register = _integer(settings.get('registerStart', 1), 1, 9999 - len(self.operations) - 12, '保留 R 起始编号')
        self.position_register = _integer(settings.get('positionRegister', 1), 1, 9999, '保留 PR 编号')
        self.scratch = self.register + len(self.operations)
        self.states = {operation['id']: self.register + index for index, operation in enumerate(self.operations)}
        self.helpers = []
        self.name = program_name

    def signal(self, key):
        return f'{self.required[key]}[{self.signals[key]}]'

    def line(self, post, statement):
        if post.LINE_COUNT >= 8990:
            raise HTTPException(400, '控制与轨迹指令超过单程序限制，请拆分工序')
        post.RunCode(statement)

    def output(self, post, key, value):
        self.line(post, f'{self.signal(key)}={"ON" if value else "OFF"}')

    def wait(self, post, key, value=True):
        self.line(post, f'WAIT {self.signal(key)}={"ON" if value else "OFF"} TIMEOUT,LBL[{FAULT_LABEL}]')

    def fault(self, post):
        self.line(post, f'LBL[{FAULT_LABEL}]')
        self.output(post, 'cycle:fault', True)
        self.output(post, 'cycle:ready', False)
        self.output(post, 'cycle:done', False)
        for key in self.required:
            if key.endswith(':cut') or key.endswith(':trigger'):
                self.output(post, key, False)
        self.line(post, 'LBL[8998]')
        self.line(post, 'PAUSE')
        self.line(post, 'JMP LBL[8998]')

    def start(self, post):
        self.line(post, f'$WAITTMOUT={math.ceil(self.timeout / 10)}')
        self.output(post, 'cycle:ready', False)
        self.wait(post, 'cycle:reset', False)
        self.wait(post, 'cycle:reset')
        self.wait(post, 'cycle:start', False)
        for key, direction in self.required.items():
            if direction == 'DO' and not key.endswith(':grip'):
                self.output(post, key, False)
        for key, direction in self.required.items():
            if direction == 'DI' and (key.endswith(':grant') or key.endswith(':done')):
                self.wait(post, key, False)
        for register in self.states.values():
            self.line(post, f'R[{register}]=0')
        self.line(post, f'R[{self.scratch}]=0')
        self.output(post, 'cycle:ready', True)
        self.wait(post, 'cycle:start')
        self.output(post, 'cycle:ready', False)
        self.line(post, 'LBL[1]')
        self.line(post, f'IF {self.signal("cycle:start")}=OFF,JMP LBL[{FAULT_LABEL}]')
        self.line(post, f'R[{self.scratch + 1}]=0')
        for register in self.states.values():
            self.line(post, f'R[{self.scratch + 1}]=R[{self.scratch + 1}]+R[{register}]')
        self.line(post, f'IF R[{self.scratch + 1}]={len(self.operations)},JMP LBL[8997]')
        for index, operation in enumerate(self.operations):
            next_label = 1000 + index
            self.line(post, f'IF R[{self.states[operation["id"]]}]=1,JMP LBL[{next_label}]')
            if index:
                previous = self.operations[index - 1]['id']
                self.line(post, f'IF R[{self.states[previous]}]<>1,JMP LBL[{next_label}]')
            for dependency in operation['dependsOnIds']:
                condition = f'R[{self.states[dependency]}]<>1' if dependency in self.local_ids else f'{self.signal(f"op:{dependency}:done")}=OFF'
                self.line(post, f'IF {condition},JMP LBL[{next_label}]')
            self.output(post, f'op:{operation["id"]}:request', True)
            self.line(post, f'IF {self.signal(f"op:{operation["id"]}:grant")}=ON,JMP LBL[{100 + index}]')
            self.line(post, f'LBL[{next_label}]')
        self.line(post, 'WAIT .10(sec)')
        self.line(post, f'R[{self.scratch}]=R[{self.scratch}]+1')
        self.line(post, f'IF R[{self.scratch}]>{math.ceil(self.timeout / 100)},JMP LBL[{FAULT_LABEL}]')
        self.line(post, 'JMP LBL[1]')

    def begin(self, post, index):
        self.line(post, f'LBL[{100 + index}]')
        self.line(post, f'R[{self.scratch}]=0')
        for other_index, other in enumerate(self.operations):
            if other_index != index:
                self.output(post, f'op:{other["id"]}:request', False)

    def permit(self, post, operation, kind=None):
        for key in ('cycle:start', f'op:{operation["id"]}:grant'):
            self.line(post, f'IF {self.signal(key)}=OFF,JMP LBL[{FAULT_LABEL}]')
        tool = f'tool:{operation.get("toolKey", "default")}'
        if operation['type'] == 'handling' and kind in ('lift', 'transfer', 'place', 'retreat'):
            gripping = kind != 'retreat'
            self.line(post, f'IF {self.signal(f"{tool}:closed") }={"OFF" if gripping else "ON"},JMP LBL[{FAULT_LABEL}]')
            self.line(post, f'IF {self.signal(f"{tool}:open") }={"ON" if gripping else "OFF"},JMP LBL[{FAULT_LABEL}]')
        if operation['type'] == 'cutting' and kind in ('cut', 'lead'):
            self.line(post, f'IF {self.signal(f"{tool}:cutReady")}=OFF,JMP LBL[{FAULT_LABEL}]')

    def before_point(self, post, operation, kind):
        tool = f'tool:{operation.get("toolKey", "default")}'
        if operation['type'] == 'cutting' and kind == 'retract':
            self.output(post, f'{tool}:cut', False)
            self.wait(post, f'{tool}:cutReady', False)

    def after_point(self, post, operation, kind):
        self.permit(post, operation)
        tool = f'tool:{operation.get("toolKey", "default")}'
        if operation['type'] == 'handling' and kind in ('pick', 'place'):
            gripping = kind == 'pick'
            self.wait(post, f'{tool}:{"closed" if gripping else "open"}', False)
            self.permit(post, operation)
            self.output(post, f'{tool}:grip', gripping)
            self.wait(post, f'{tool}:{"closed" if gripping else "open"}')
            self.wait(post, f'{tool}:{"open" if gripping else "closed"}', False)
        elif operation['type'] == 'cutting' and kind == 'pierce':
            self.wait(post, f'{tool}:cutReady', False)
            self.permit(post, operation)
            self.output(post, f'{tool}:cut', True)
            self.wait(post, f'{tool}:cutReady')
        elif operation['type'] == 'cutting' and kind == 'arc-off':
            self.output(post, f'{tool}:cut', False)
            self.wait(post, f'{tool}:cutReady', False)
        elif operation['type'] == 'camera' and kind == 'capture':
            self.wait(post, f'{tool}:cameraDone', False)
            self.permit(post, operation)
            self.output(post, f'{tool}:trigger', True)
            self.wait(post, f'{tool}:cameraDone')
            self.output(post, f'{tool}:trigger', False)
            self.wait(post, f'{tool}:cameraDone', False)

    def end_operation(self, post, operation):
        if operation['type'] == 'cutting':
            tool = f'tool:{operation.get("toolKey", "default")}'
            self.output(post, f'{tool}:cut', False)
            self.wait(post, f'{tool}:cutReady', False)

    def complete(self, post, operation):
        self.permit(post, operation)
        self.output(post, f'op:{operation["id"]}:done', True)
        self.line(post, f'R[{self.states[operation["id"]]}]=1')
        self.output(post, f'op:{operation["id"]}:request', False)
        self.wait(post, f'op:{operation["id"]}:grant', False)
        self.line(post, 'JMP LBL[1]')

    def finish(self, post):
        self.line(post, 'LBL[8997]')
        self.output(post, 'cycle:done', True)
        self.wait(post, 'cycle:start', False)
        self.line(post, 'JMP LBL[8996]')
        self.fault(post)
        self.line(post, 'LBL[8996]')

    def orientation_guard(self, operation, index, world_to_user, tool_pose, geometry):
        if not operation['orientation']['enabled']:
            return None
        direction = numeric_vector(geometry.get('flangeDirection'), 3, '法兰检测轴')
        if abs(sum(value * value for value in direction) - 1) > 1e-5:
            raise HTTPException(400, '法兰检测轴必须为单位方向')
        axes = [('tcp', [0, 0, 1]), ('flange', _direction(tool_pose.invH(), direction))]
        axes = [(axis, vector) for axis, vector in axes if operation['orientation'][axis]['toleranceDeg'] < 180]
        if not axes:
            return None
        down = _direction(world_to_user, [0, 0, -1])
        helper_name = f'{self.name[:6]}G{index + 1:03d}'
        if helper_name == self.name:
            helper_name = f'{self.name[:6]}H{index + 1:03d}'
        helper = MappedFanucPost()
        helper.ProgStart(helper_name)
        self.line(helper, f'PR[{self.position_register}]=LPOS')
        registers = [f'R[{self.scratch + 2 + offset}]' for offset in range(10)]
        sin_w, cos_w, sin_p, cos_p, sin_r, cos_r, first, second, third, dot = registers
        for sine, cosine, component in ((sin_w, cos_w, 4), (sin_p, cos_p, 5), (sin_r, cos_r, 6)):
            self.line(helper, f'{first}=PR[{self.position_register},{component}]')
            self.line(helper, f'IF {first}>180.001,JMP LBL[{FAULT_LABEL}]')
            self.line(helper, f'IF {first}<-180.001,JMP LBL[{FAULT_LABEL}]')
            self.line(helper, f'{first}={first}*0.01745329252')
            self.line(helper, f'{second}={first}*{first}')
            self.line(helper, f'{sine}={first}')
            self.line(helper, f'{third}={first}')
            for order in range(1, 8):
                self.line(helper, f'{third}=(0-{third}*{second}/{2 * order * (2 * order + 1)})')
                self.line(helper, f'{sine}={sine}+{third}')
            self.line(helper, f'{cosine}=1')
            self.line(helper, f'{third}=1')
            for order in range(1, 9):
                self.line(helper, f'{third}=(0-{third}*{second}/{(2 * order - 1) * 2 * order})')
                self.line(helper, f'{cosine}={cosine}+{third}')
        for axis, vector in axes:
            limits = operation['orientation'][axis]
            lower = math.cos(math.radians(min(180, limits['angleDeg'] + limits['toleranceDeg'])))
            upper = math.cos(math.radians(max(0, limits['angleDeg'] - limits['toleranceDeg'])))
            numeric = lambda value: f'{value:.8f}' if value >= 0 else f'(0-{abs(value):.8f})'
            vector_x, vector_y, vector_z = [numeric(value) for value in vector]
            self.line(helper, f'{first}=({cos_p}*{vector_x}+{sin_p}*{sin_w}*{vector_y}+{sin_p}*{cos_w}*{vector_z})')
            self.line(helper, f'{second}=({cos_w}*{vector_y}-{sin_w}*{vector_z})')
            self.line(helper, f'{third}=(0-{sin_p}*{vector_x}+{cos_p}*{sin_w}*{vector_y}+{cos_p}*{cos_w}*{vector_z})')
            self.line(helper, f'{dot}=(({cos_r}*{first}-{sin_r}*{second})*{numeric(down[0])})')
            self.line(helper, f'{dot}=({dot}+({sin_r}*{first}+{cos_r}*{second})*{numeric(down[1])})')
            self.line(helper, f'{dot}=({dot}+{third}*{numeric(down[2])})')
            self.line(helper, f'IF {dot}<{lower - 1e-5:.8f},JMP LBL[{FAULT_LABEL}]')
            self.line(helper, f'IF {dot}>{upper + 1e-5:.8f},JMP LBL[{FAULT_LABEL}]')
        self.line(helper, 'JMP LBL[8996]')
        self.fault(helper)
        self.line(helper, 'LBL[8996]')
        helper.ProgFinish(helper_name)
        self.helpers.append((helper_name, helper))
        return helper_name

    def validate_orientation(self, operation, source_world, tool_pose, geometry):
        if not operation['orientation']['enabled']:
            return
        for axis, rotation, vector in (('tcp', source_world, [0, 0, 1]), ('flange', source_world * tool_pose.invH(), geometry['flangeDirection'])):
            limits = operation['orientation'][axis]
            actual = math.degrees(math.acos(max(-1, min(1, -_direction(rotation, vector)[2]))))
            if abs(actual - limits['angleDeg']) > limits['toleranceDeg'] + 0.001:
                raise HTTPException(400, f'{operation["name"]} 的 {axis.upper()} 夹角 {actual:.3f}° 超过仿真限制，请重新规划')

    def manifest(self):
        labels = {signal['key']: signal.get('label', signal['key']) for signal in self.control.get('signals', [])}
        return {**self.control, 'signals': [{'key': key, 'label': labels.get(key, key), 'direction': direction, 'number': self.signals[key]} for key, direction in self.required.items()],
                'reservedRegisters': {'first': self.register, 'last': self.scratch + 11, 'position': self.position_register},
                'executionOrder': 'Preserve exported operation/trajectory order within each robot system; do not dispatch a later operation ahead of its planned start state.',
                'orientationMath': {'method': 'degree-to-radian, sine Taylor through order 15, cosine through order 16; scalar float registers', 'domainDegrees': [-180.001, 180.001], 'dotTolerance': 0.00001},
                'protocol': {
                    'cycle': 'Reset permit must transition OFF then ON after program entry, confirming manual recovery and safe resource state. Start must be OFF; all controllers first reset their outputs, then wait for external done/grant inputs OFF before ready. PLC clears prior-cycle latches. Raise start after all controllers ready; hold until all cycle-done. Drop start to acknowledge cycle.',
                    'arbiter': 'PLC atomically grants the entire resources set and destination capacity per request. At most ONE grant per robot system. A request can be withdrawn before execution. Hold the grant until its request is OFF; then clear grant. Never grant on cycle fault. Do not use independent zone-free checks as arbitration.',
                    'completion': 'Done outputs latch for the entire cycle and publish after retreat and automatic HOME. Route external done outputs to the configured predecessor DIs; fixed cameras require an external sequence controller.',
                    'occupancy': 'PLC tracks source/destination workpiece occupancy, reserves destination slots at grant, and commits movement on operation done. Initial workpieces and capacities are included. Reconcile occupancy manually after a fault.',
                    'fault': 'Timeout, lost start/grant or posture violation sets fault, turns cutting/trigger OFF and holds PAUSE in a loop. Gripper command and current resource request remain held until manual recovery. This TP logic does not replace a safety PLC or continuous safety monitoring.',
                    'orientation': 'Validate all constrained planned samples against simulation WORLD -Z. Runtime helpers read LPOS in active UF/UT and check mapped TCP/flange polar angle after every constrained FINE sample. Initial HOME entry transit and automatic HOME return are exempt, matching simulation; first process endpoint is checked. No continuous in-motion safety monitor.',
                }}
