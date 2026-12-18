import contextlib
import csv
import ftplib
import ipaddress
import io
import json
import math
import re
import uuid
import zipfile
from pathlib import Path

from fastapi import HTTPException
from server.fanuc_post import MappedFanucPost, Pose_2_Fanuc, VENDOR_ROOT, controller_pose, numeric_vector, world_pose
from server.fanuc_control import FanucControl


POST_ROOT_NAME = 'posts'
MOTION_LIMIT = 9000


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise HTTPException(400, '轨迹包含无效轴值或速度')
    return value


def _joint_values(values):
    if not isinstance(values, list) or len(values) != 6:
        raise HTTPException(400, 'Fanuc R30iA 当前仅支持六轴机器人，且不支持外部轴')
    return [math.degrees(_number(value)) for value in values]


def _program_name(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]{0,9}', value):
        raise HTTPException(400, 'Fanuc 程序名须以字母开头，最多 10 位，仅含英文字母、数字或下划线')
    return value.upper()


def generate_fanuc_program(payload, export_root):
    name = _program_name(payload.get('programName'))
    frame = payload.get('userFrame', 0)
    tool = payload.get('userTool', 1)
    if (isinstance(frame, bool) or not isinstance(frame, int) or not 0 <= frame <= 9
            or isinstance(tool, bool) or not isinstance(tool, int) or not 1 <= tool <= 10):
        raise HTTPException(400, 'UF 编号须为 0–9，UT 编号须为 1–10')
    mapping = payload.get('mapping')
    if not isinstance(mapping, dict) or mapping.get('version') != 1:
        raise HTTPException(400, '缺少基座坐标映射，请从仿真环境重新生成')
    target_values = mapping.get('targetBase')
    frame_values = numeric_vector(mapping.get('userFramePose'), 6, '目标 UF 位姿')
    target_base = controller_pose(target_values, '目标基座位姿')
    user_frame = controller_pose(frame_values, '目标 UF 位姿')
    if frame == 0 and any(abs(value) > 1e-8 for value in frame_values):
        raise HTTPException(400, 'UF=0 为控制器 WORLD，UF 位姿必须为零')
    configuration = numeric_vector(mapping.get('configuration'), 3, 'Fanuc CONFIG')
    if any(value not in (0, 1) for value in configuration):
        raise HTTPException(400, 'Fanuc CONFIG 必须由 0/1 解型标志组成')
    operations = payload.get('operations')
    if not isinstance(operations, list) or not operations or len(operations) > 200:
        raise HTTPException(400, '请选择有已规划轨迹的机器人程序')
    for operation in operations:
        trajectory = operation.get('trajectory') if isinstance(operation, dict) else None
        points = operation.get('points') if isinstance(operation, dict) else None
        geometry = operation.get('geometry') if isinstance(operation, dict) else None
        if (not isinstance(trajectory, dict) or not isinstance(points, list) or not points
                or any(not isinstance(point, dict) for point in points)
                or not isinstance(trajectory.get('points'), list) or len(points) != len(trajectory['points'])
                or not isinstance(geometry, dict) or not isinstance(geometry.get('points'), list)
                or len(geometry['points']) != len(points)):
            raise HTTPException(400, '工序点位、轨迹和几何坐标不一致，请重新规划')
        axes = trajectory.get('axes')
        if not isinstance(axes, list) or len(axes) != 6 or any(not isinstance(axis, dict) or axis.get('type') not in ('revolute', 'continuous') for axis in axes):
            raise HTTPException(400, 'Fanuc R30iA 当前仅支持六轴机器人，且不支持外部轴')
        operation_tool = operation.get('userTool', tool)
        if isinstance(operation_tool, bool) or not isinstance(operation_tool, int) or not 1 <= operation_tool <= 10:
            raise HTTPException(400, '每个 TCP 对应的 UT 编号须为 1–10')

    control = FanucControl(payload, name)
    post = MappedFanucPost()
    post.ACTIVE_UF = frame
    post.MAX_LINES_X_PROG = MOTION_LIMIT
    post.ProgStart(name)
    post.RunCode(f'UFRAME_NUM={frame}')
    control.start(post)
    motion_count = 0
    previous = None
    tool_frames = {}
    sources = []
    coordinate_rows = []
    for operation_index, operation in enumerate(operations):
        operation_control = control.operations[operation_index]
        control.begin(post, operation_index)
        previous = None
        trajectory = operation['trajectory']
        geometry = operation['geometry']
        source_base = world_pose(geometry.get('baseWorld'))
        tool_pose = world_pose(geometry.get('toolInFlange'))
        operation_tool = operation.get('userTool', tool)
        if operation_tool in tool_frames:
            difference = tool_frames[operation_tool].invH() * tool_pose
            if any(abs(difference[row, column] - (1 if row == column else 0)) > (0.01 if column == 3 else 1e-5) for row in range(3) for column in range(4)):
                raise HTTPException(400, f'UT{operation_tool} 被不同 TCP 共用，请为这些 TCP 配置不同的 UT 编号')
        tool_frames[operation_tool] = tool_pose
        post.ACTIVE_UT = operation_tool
        post.RunCode(f'UTOOL_NUM={operation_tool}')
        sources.append({'operationId': operation.get('id'), 'name': operation.get('name'),
                        'baseLink': geometry.get('baseLink'), 'sourceBaseWorld': Pose_2_Fanuc(source_base),
                        'toolInFlange': Pose_2_Fanuc(tool_pose), 'userTool': operation_tool})
        base_inverse = source_base.invH()
        world_to_user = user_frame.invH() * target_base * base_inverse
        guard = control.orientation_guard(operation_control, operation_index, world_to_user, tool_pose, geometry)
        active_kind = None

        def emit(values, matrix_values, linear, stage, constrained=False):
            nonlocal motion_count, previous
            joints = _joint_values(values)
            source_world = world_pose(matrix_values)
            if constrained:
                control.validate_orientation(operation_control, source_world, tool_pose, geometry)
            mapped = world_to_user * source_world
            key = [mapped[row, column] for row in range(3) for column in range(4)] + joints
            if previous is not None and all(abs(first - second) < 1e-8 for first, second in zip(previous, key)):
                if constrained and guard:
                    control.line(post, f'CALL {guard}')
                return
            motion_count += 1
            if motion_count > MOTION_LIMIT - 100 or post.LINE_COUNT >= MOTION_LIMIT - 2:
                raise HTTPException(400, '轨迹采样点过多，请拆分机器人程序')
            control.permit(post, operation_control, active_kind)
            if linear:
                post.MoveL(mapped, joints, configuration)
            else:
                post.MoveJ(mapped, joints, configuration)
            local = base_inverse * source_world
            coordinate_rows.append([operation.get('id', ''), stage, frame, operation_tool,
                                    *Pose_2_Fanuc(source_world), *Pose_2_Fanuc(local),
                                    *Pose_2_Fanuc(target_base * local), *Pose_2_Fanuc(mapped)])
            previous = key
            if constrained and guard:
                control.line(post, f'CALL {guard}')

        initial_speed = _number(operation['points'][0].get('speedMmS'))
        if not 0 < initial_speed <= 5000:
            raise HTTPException(400, '工艺速度须在 0–5000 mm/s')
        post.setSpeed(initial_speed)
        emit(trajectory.get('start'), geometry.get('start'), False, 'start')
        segments = trajectory.get('segments') or []
        geometry_segments = geometry.get('segments') or []
        if not isinstance(segments, list) or not isinstance(geometry_segments, list):
            raise HTTPException(400, '轨迹采样格式错误')

        def emit_segment(index, goal, goal_matrix, linear, stage, constrained=False):
            samples = segments[index] if index < len(segments) and segments[index] else [goal]
            matrices = geometry_segments[index] if index < len(segments) and segments[index] and index < len(geometry_segments) else [goal_matrix]
            if not isinstance(samples, list) or not isinstance(matrices, list) or len(samples) != len(matrices):
                raise HTTPException(400, '轨迹采样与 TCP 几何数量不一致，请重新生成')
            if not samples or any(abs(first - second) > 1e-8 for first, second in zip(_joint_values(samples[-1]), _joint_values(goal))):
                raise HTTPException(400, '轨迹采样未到达工艺目标，不能触发工艺 I/O，请重新规划')
            if any(abs(first - second) > 1e-8 for first, second in zip(numeric_vector(matrices[-1], 16, '末端采样'), numeric_vector(goal_matrix, 16, '工艺目标'))):
                raise HTTPException(400, '轨迹采样末端与工艺目标坐标不一致，请重新生成')
            for sample, matrix_values in zip(samples, matrices):
                emit(sample, matrix_values, linear, stage, constrained)
            if stage != 'home' and not constrained:
                control.validate_orientation(operation_control, world_pose(goal_matrix), tool_pose, geometry)
                if guard:
                    control.line(post, f'CALL {guard}')

        for index, point in enumerate(operation['points']):
            active_kind = point.get('kind')
            if point.get('kind') not in ('approach', 'approach-pick', 'pick', 'pierce', 'cut', 'retract', 'retreat', 'lift', 'transfer', 'place', 'capture', 'wait', 'home', 'descend', 'lead', 'arc-off'):
                raise HTTPException(400, '工序含不支持的点位类型')
            speed = _number(point.get('speedMmS'))
            if not 0 < speed <= 5000:
                raise HTTPException(400, '工艺速度须在 0–5000 mm/s')
            post.setSpeed(speed)
            control.before_point(post, operation_control, point['kind'])
            linear = point['kind'] == 'cut' or point.get('processSource') == 'cutting-library' and not point.get('routingBoundary')
            emit_segment(index, trajectory['points'][index], geometry['points'][index], linear, str(index + 1), index > 0 or operation_control['type'] == 'home')
            control.after_point(post, operation_control, point['kind'])
            if point['kind'] == 'pierce' and point.get('minimumDuration'):
                dwell = _number(point['minimumDuration'])
                if not 0 <= dwell <= 3600:
                    raise HTTPException(400, '起弧停留时间无效')
                post.Pause(dwell * 1000)
        control.end_operation(post, operation_control)
        active_kind = None
        if trajectory.get('home') is not None:
            emit_segment(len(operation['points']), trajectory['home'], geometry.get('home'), False, 'home')
        control.complete(post, operation_control)
    control.finish(post)
    post.ProgFinish(name)
    export_id = uuid.uuid4().hex
    destination = export_root / POST_ROOT_NAME / export_id
    destination.mkdir(parents=True)
    with contextlib.redirect_stdout(io.StringIO()):
        post.ProgSave(str(destination), name)
        for helper_name, helper in control.helpers:
            helper.ProgSave(str(destination), helper_name)
    files = [Path(path) for path in post.PROG_FILES]
    files.extend(Path(path) for _, helper in control.helpers for path in helper.PROG_FILES)
    if not files or any(not path.is_file() or path.parent != destination for path in files):
        raise HTTPException(500, 'Fanuc 后处理器未生成程序文件')
    metadata = {'version': 1, 'units': 'mm, deg', 'rotation': 'Rz(R) * Ry(P) * Rx(W)',
                'transform': 'inverse(controllerWorldFromUF) * controllerWorldFromSimulationBase * inverse(simulationWorldFromBase) * simulationWorldFromTCP',
                'targetBase': target_values, 'userFrame': frame, 'userFramePose': frame_values,
                'configuration': configuration, 'sources': sources}
    manifest = destination / 'coordinate-mapping.json'
    manifest.write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding='utf-8')
    table = destination / 'mapped-points.csv'
    control_manifest = destination / 'control-manifest.json'
    control_metadata = control.manifest()
    control_manifest.write_text(json.dumps(control_metadata, ensure_ascii=False, indent=2), encoding='utf-8')
    protocol = destination / 'control-protocol.md'
    protocol.write_bytes((Path(__file__).resolve().parents[1] / 'docs' / 'fanuc-post-control.md').read_bytes())
    io_table = destination / 'io-map.csv'
    with io_table.open('w', encoding='utf-8-sig', newline='') as handle:
        writer = csv.writer(handle)
        writer.writerow(['signal', 'direction', 'number', 'description'])
        writer.writerows([signal['key'], signal['direction'], signal['number'], signal['label']] for signal in control_metadata['signals'])
    with table.open('w', encoding='utf-8-sig', newline='') as handle:
        writer = csv.writer(handle)
        writer.writerow(['operation', 'stage', 'UF', 'UT'] + [f'{space}_{axis}' for space in ('simulation_world', 'simulation_base', 'controller_world', 'user_frame') for axis in ('X', 'Y', 'Z', 'W', 'P', 'R')])
        writer.writerows(coordinate_rows)
    archive_path = destination / f'{name}.zip'
    with zipfile.ZipFile(archive_path, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for path in [*files, manifest, table, control_manifest, io_table, protocol]:
            archive.write(path, path.name)
    return {'id': export_id, 'programName': name, 'files': [path.name for path in files],
            'motionCount': motion_count, 'downloadUrl': f'/api/postprocessors/{export_id}/download',
            'mapping': metadata, 'firstTarget': coordinate_rows[0][-6:],
            'control': {'signalCount': len(control.required), 'operationCount': len(control.operations), 'reservedRegisters': control_metadata['reservedRegisters']},
            'warnings': ['路径位置和姿态已从仿真世界经机器人本体基座映射到目标 UF；起点与 HOME 使用同一映射。',
                         '已生成前步等待、资源申请/许可、工艺 I/O、完成反馈和姿态检查；PLC 须按 control-manifest.json 实现原子资源仲裁及跨机器人信号路由。',
                         '目标 UF、UT、CONFIG 与保留 R/PR 须核对；姿态检查在采样点停止后执行，不能替代连续安全监控。']}


def post_archive(export_root, export_id):
    if not re.fullmatch(r'[0-9a-f]{32}', export_id):
        raise HTTPException(404, '后处理程序不存在')
    destination = export_root / POST_ROOT_NAME / export_id
    archives = list(destination.glob('*.zip')) if destination.is_dir() else []
    if len(archives) != 1:
        raise HTTPException(404, '后处理程序不存在')
    return archives[0]


def send_fanuc_program(export_root, export_id, settings):
    archive = post_archive(export_root, export_id)
    host = settings.get('host')
    try:
        address = ipaddress.ip_address(host)
    except (ValueError, TypeError):
        raise HTTPException(400, '请输入控制器的本机或局域网 IP 地址')
    if not (address.is_loopback or address.is_private) or address.is_multicast or address.is_unspecified:
        raise HTTPException(400, '仅支持本机或局域网控制器')
    port = settings.get('port', 21)
    if isinstance(port, bool) or not isinstance(port, int) or not 1 <= port <= 65535:
        raise HTTPException(400, 'FTP 端口无效')
    username = settings.get('username', 'anonymous')
    password = settings.get('password', '')
    remote_path = settings.get('remotePath', '')
    if not isinstance(username, str) or not isinstance(password, str) or not isinstance(remote_path, str) or not re.fullmatch(r'[A-Za-z0-9_:/.-]{0,100}', remote_path) or '..' in remote_path:
        raise HTTPException(400, 'FTP 配置无效')
    with zipfile.ZipFile(archive) as package:
        if 'control-manifest.json' not in package.namelist():
            raise HTTPException(400, '旧程序缺少控制与 I/O 映射，请重新生成后发送')
        files = [(name, package.read(name)) for name in package.namelist() if name.upper().endswith('.LS')]
        files.sort(key=lambda entry: Path(entry[0]).stem.upper() == archive.stem.upper())
    try:
        with ftplib.FTP(encoding='latin1') as ftp:
            ftp.connect(str(address), port, timeout=10)
            ftp.login(username, password)
            if remote_path:
                ftp.cwd(remote_path)
            existing = {name.lower() for name in ftp.nlst()}
            for filename, _ in files:
                stem = Path(filename).stem.lower()
                if filename.lower() in existing or f'{stem}.tp' in existing:
                    raise HTTPException(409, f'目标控制器已存在 {stem}.LS 或 {stem}.TP，请更换程序名')
            for filename, content in files:
                ftp.storbinary(f'STOR {filename}', io.BytesIO(content))
    except ftplib.all_errors as error:
        raise HTTPException(502, f'FTP 上传失败：{error}') from error
    return {'files': [name for name, _ in files], 'host': str(address)}
