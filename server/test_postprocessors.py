import tempfile
import copy
import random
import re
import struct
import csv
import io
import json
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException

from server.postprocessors import generate_fanuc_program, send_fanuc_program
from server.fanuc_post import Pose_2_Fanuc, controller_pose
from server.fanuc_control import FanucControl


def three_matrix(pose):
    return [pose[row, column] / (1000 if column == 3 and row < 3 else 1) for column in range(4) for row in range(4)]


def with_control(payload, kind='cutting'):
    payload = copy.deepcopy(payload)
    payload['operations'] = [copy.deepcopy(operation) for operation in payload['operations']]
    graph = []
    required = {'cycle:reset': 'DI', 'cycle:start': 'DI', 'cycle:ready': 'DO', 'cycle:done': 'DO', 'cycle:fault': 'DO'}
    for index, operation in enumerate(payload['operations']):
        operation['id'] = f'step{index}'
        graph.append({'id': operation['id'], 'name': operation['name'], 'type': kind, 'toolKey': 'default',
                      'dependsOnIds': [], 'resources': ['zone:shared', 'workpiece:part'],
                      'orientation': {'enabled': kind not in ('waiting', 'camera'), 'tcp': {'angleDeg': 0, 'toleranceDeg': 20}, 'flange': {'angleDeg': 0, 'toleranceDeg': 70}}})
        required.update({f'op:{operation["id"]}:request': 'DO', f'op:{operation["id"]}:grant': 'DI', f'op:{operation["id"]}:done': 'DO'})
    if kind == 'cutting':
        required.update({'tool:default:cut': 'DO', 'tool:default:cutReady': 'DI'})
    if kind == 'handling':
        required.update({'tool:default:grip': 'DO', 'tool:default:closed': 'DI', 'tool:default:open': 'DI'})
    if kind == 'camera':
        required.update({'tool:default:trigger': 'DO', 'tool:default:cameraDone': 'DI'})
    counts = {'DI': 0, 'DO': 0}
    signals = {}
    for key, direction in required.items():
        counts[direction] += 1
        signals[key] = counts[direction]
    payload['control'] = {'version': 1, 'operations': graph, 'graph': list(graph),
                          'settings': {'signals': signals, 'timeoutMs': 30000, 'registerStart': 1, 'positionRegister': 1}}
    return payload


def handling_payload(payload):
    payload = copy.deepcopy(payload)
    operation = payload['operations'][0]
    operation['name'] = '搬运'
    kinds = ['approach-pick', 'pick', 'lift', 'transfer', 'place', 'retreat']
    operation['points'] = [{'kind': kind, 'speedMmS': 100} for kind in kinds]
    geometry = operation['geometry']
    geometry['points'] = [copy.deepcopy(geometry['points'][0]) for _ in kinds]
    for index, matrix in enumerate(geometry['points']):
        matrix[12] += index * 0.01
    geometry['segments'] = [[matrix] for matrix in geometry['points']]
    trajectory = operation['trajectory']
    trajectory['points'] = [[(index + 1) * 0.1] * 6 for index in range(len(kinds))]
    trajectory['segments'] = [[sample] for sample in trajectory['points']]
    trajectory['home'] = trajectory['start']
    trajectory['segments'].append([trajectory['home']])
    geometry['home'] = geometry['start']
    geometry['segments'].append([geometry['home']])
    return with_control(payload, 'handling')


class FanucPostTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        axes = [{'instanceId': 'robot', 'jointName': f'J{index}', 'type': 'revolute'} for index in range(1, 7)]
        base = controller_pose([1000, 2000, 3000, 0, 0, 90], 'base')
        self.geometry = {'baseLink': 'robot_base', 'baseWorld': three_matrix(base), 'flangeDirection': [0, 0, 1],
                         'toolInFlange': three_matrix(controller_pose([0, 0, 200, 0, 0, 0], 'tool')),
                         'start': three_matrix(base * controller_pose([300, 40, 600, 180, 0, 45], 'start')),
                         'points': [three_matrix(base * controller_pose(values, 'point')) for values in ([400, 50, 600, 180, 0, 45], [500, 50, 600, 180, 0, 45])],
                         'home': None}
        self.geometry['segments'] = [[pose] for pose in self.geometry['points']]
        self.payload = {'programName': 'ROBOT1', 'userFrame': 0, 'userTool': 1,
                        'mapping': {'version': 1, 'targetBase': [0] * 6, 'userFramePose': [0] * 6, 'configuration': [0, 0, 0]}, 'operations': [
            {'name': '切割', 'points': [{'kind': 'pierce', 'speedMmS': 100}, {'kind': 'cut', 'speedMmS': 50}],
             'geometry': self.geometry,
             'trajectory': {'axes': axes, 'start': [0] * 6, 'points': [[0.1] * 6, [0.2] * 6],
                            'segments': [[[0.1] * 6], [[0.2] * 6]], 'home': None}}]}
        self.payload = with_control(self.payload)

    def tearDown(self):
        self.temporary.cleanup()

    def program(self, payload):
        result = generate_fanuc_program(payload, self.root)
        with zipfile.ZipFile(self.root / 'posts' / result['id'] / f'{result["programName"]}.zip') as archive:
            return archive.read(f'{result["programName"]}.LS').decode(), json.loads(archive.read('control-manifest.json'))

    def test_generates_downloadable_fanuc_ls(self):
        result = generate_fanuc_program(self.payload, self.root)
        with zipfile.ZipFile(self.root / 'posts' / result['id'] / 'ROBOT1.zip') as archive:
            program = archive.read('ROBOT1.LS').decode()
        self.assertIn('/PROG  ROBOT1', program)
        self.assertIn('UFRAME_NUM=0', program)
        self.assertIn('UTOOL_NUM=1', program)
        self.assertIn(':J P[', program)
        self.assertIn(':L P[', program)
        self.assertNotIn('J1=', program)
        self.assertRegex(program, r'X =\s+400\.000\s+mm,\s+Y =\s+50\.000')
        self.assertRegex(program, r'W =\s+180\.000 deg')
        with zipfile.ZipFile(self.root / 'posts' / result['id'] / 'ROBOT1.zip') as archive:
            rows = list(csv.DictReader(io.StringIO(archive.read('mapped-points.csv').decode('utf-8-sig'))))
            manifest = json.loads(archive.read('coordinate-mapping.json'))
        self.assertAlmostEqual(float(rows[1]['user_frame_X']), 400)
        self.assertAlmostEqual(float(rows[1]['simulation_world_X']), 950)
        self.assertEqual(manifest['sources'][0]['baseLink'], 'robot_base')

    def test_library_knives_keep_lead_linear_and_switch_arc_off_before_retract(self):
        payload = copy.deepcopy(self.payload)
        operation = payload['operations'][0]
        kinds = ['approach', 'descend', 'pierce', 'lead', 'cut', 'arc-off', 'retract', 'transfer', 'approach', 'descend', 'pierce', 'cut', 'arc-off', 'retract']
        operation['points'] = [{'kind': kind, 'speedMmS': 50, 'processSource': 'cutting-library', 'routingBoundary': kind in ('approach', 'transfer'), 'minimumDuration': 1.2 if kind == 'pierce' else 0} for kind in kinds]
        operation['geometry']['points'] = [copy.deepcopy(self.geometry['points'][0]) for _ in kinds]
        for index, matrix in enumerate(operation['geometry']['points']):
            matrix[14] += index * .01
        operation['geometry']['segments'] = [[pose] for pose in operation['geometry']['points']]
        operation['trajectory']['points'] = [[(index + 1) * .1] * 6 for index in range(len(kinds))]
        operation['trajectory']['segments'] = [[sample] for sample in operation['trajectory']['points']]
        program, _ = self.program(payload)
        self.assertEqual(len(re.findall(r'WAIT\s+1\.20\(sec\)', program)), 2)
        self.assertIn('L P[5]', program)  # lead-in stays Cartesian
        output = f'DO[{payload["control"]["settings"]["signals"]["tool:default:cut"]}]'
        after_arc = program[program.index('L P[7]'):]
        self.assertLess(after_arc.index(f'{output}=OFF'), after_arc.index('L P[8]'))
        self.assertIn('J P[10]', program)  # next knife safety entry remains free travel

    def test_maps_base_rotation_target_offset_and_nonzero_user_frame(self):
        payload = {**self.payload, 'userFrame': 2, 'mapping': {**self.payload['mapping'], 'targetBase': [100, -200, 30, 0, 0, 90], 'userFramePose': [50, 60, 70, 0, 0, 90]}}
        result = generate_fanuc_program(payload, self.root)
        with zipfile.ZipFile(self.root / 'posts' / result['id'] / 'ROBOT1.zip') as archive:
            rows = list(csv.DictReader(io.StringIO(archive.read('mapped-points.csv').decode('utf-8-sig'))))
        for axis, expected in zip(('X', 'Y', 'Z', 'W', 'P', 'R'), (140, 0, 560, 180, 0, 45)):
            self.assertAlmostEqual(float(rows[1][f'user_frame_{axis}']), expected, places=6)

    def test_rejects_missing_geometry_and_nonrigid_base(self):
        operation = self.payload['operations'][0]
        with self.assertRaises(HTTPException):
            generate_fanuc_program({**self.payload, 'operations': [{**operation, 'geometry': None}]}, self.root)
        geometry = {**self.geometry, 'baseWorld': [*self.geometry['baseWorld']]}
        geometry['baseWorld'][0] *= 2
        geometry['baseWorld'][1] *= 2
        with self.assertRaises(HTTPException):
            generate_fanuc_program({**self.payload, 'operations': [{**operation, 'geometry': geometry}]}, self.root)

    def test_home_uses_the_same_cartesian_base_mapping(self):
        operation = self.payload['operations'][0]
        trajectory = operation['trajectory']
        geometry = {**self.geometry, 'home': self.geometry['start'], 'segments': [*self.geometry['segments'], [self.geometry['start']]]}
        trajectory = {**trajectory, 'home': [0] * 6, 'segments': [*trajectory['segments'], [[0] * 6]]}
        payload = {**self.payload, 'operations': [{**operation, 'trajectory': trajectory, 'geometry': geometry}]}
        result = generate_fanuc_program(payload, self.root)
        with zipfile.ZipFile(self.root / 'posts' / result['id'] / 'ROBOT1.zip') as archive:
            rows = list(csv.DictReader(io.StringIO(archive.read('mapped-points.csv').decode('utf-8-sig'))))
        self.assertEqual(rows[-1]['stage'], 'home')
        self.assertAlmostEqual(float(rows[-1]['user_frame_X']), 300)
        self.assertAlmostEqual(float(rows[-1]['user_frame_Y']), 40)
        self.assertAlmostEqual(float(rows[-1]['user_frame_Z']), 600)

    def test_distinct_tcps_require_distinct_controller_tool_numbers(self):
        operation = self.payload['operations'][0]
        other_tool = {**self.geometry, 'toolInFlange': three_matrix(controller_pose([0, 0, 300, 0, 0, 0], 'tool'))}
        with self.assertRaisesRegex(HTTPException, '不同 TCP 共用'):
            generate_fanuc_program(with_control({**self.payload, 'operations': [operation, {**operation, 'geometry': other_tool}]}), self.root)
        result = generate_fanuc_program(with_control({**self.payload, 'operations': [operation, {**operation, 'geometry': other_tool, 'userTool': 2}]}), self.root)
        with zipfile.ZipFile(self.root / 'posts' / result['id'] / 'ROBOT1.zip') as archive:
            program = archive.read('ROBOT1.LS').decode()
        self.assertIn('UTOOL_NUM=2', program)

    def test_send_uploads_generated_files_without_running(self):
        result = generate_fanuc_program(self.payload, self.root)
        with patch('server.postprocessors.ftplib.FTP') as ftp_class:
            ftp = ftp_class.return_value.__enter__.return_value
            uploaded = send_fanuc_program(self.root, result['id'], {'host': '127.0.0.1', 'port': 21, 'username': 'anonymous', 'password': '', 'remotePath': ''})
        self.assertEqual(set(uploaded['files']), {'ROBOT1.LS', 'ROBOT1G001.LS'})
        self.assertEqual(ftp.storbinary.call_count, 2)
        self.assertEqual(ftp.storbinary.call_args_list[-1].args[0], 'STOR ROBOT1.LS')

    def test_send_rejects_public_address(self):
        result = generate_fanuc_program(self.payload, self.root)
        with self.assertRaises(HTTPException):
            send_fanuc_program(self.root, result['id'], {'host': '8.8.8.8'})

    def test_send_does_not_overwrite_existing_controller_program(self):
        result = generate_fanuc_program(self.payload, self.root)
        with patch('server.postprocessors.ftplib.FTP') as ftp_class:
            ftp = ftp_class.return_value.__enter__.return_value
            ftp.nlst.return_value = ['robot1.tp']
            with self.assertRaisesRegex(HTTPException, '已存在'):
                send_fanuc_program(self.root, result['id'], {'host': '127.0.0.1'})
            ftp.storbinary.assert_not_called()

    def test_rejects_tool_zero_before_generating(self):
        with self.assertRaisesRegex(HTTPException, 'UT 编号须为 1–10'):
            generate_fanuc_program({**self.payload, 'userTool': 0}, self.root)

    def test_handling_feedback_and_external_completion_cover_the_whole_operation(self):
        payload = handling_payload(self.payload)
        local = payload['control']['operations'][0]
        external = {**copy.deepcopy(local), 'id': 'upstream', 'name': '上一工序', 'dependsOnIds': []}
        local['dependsOnIds'] = ['upstream']
        payload['control']['graph'].insert(0, external)
        payload['control']['settings']['signals']['op:upstream:done'] = 100
        program, manifest = self.program(payload)
        signals = payload['control']['settings']['signals']
        grip = f'DO[{signals["tool:default:grip"]}]'
        request = f'DO[{signals["op:step0:request"]}]'
        done = f'DO[{signals["op:step0:done"]}]'
        scheduler = program[program.index('LBL[1]'):program.index('LBL[100]')]
        self.assertLess(scheduler.index('IF DI[100]=OFF'), scheduler.index(f'{request}=ON'))
        self.assertLess(program.index('J P[3]'), program.index(f'{grip}=ON'))
        self.assertLess(program.index(f'{grip}=ON'), program.index('J P[4]'))
        self.assertLess(program.index('J P[6]'), program.index(f'{grip}=OFF'))
        self.assertLess(program.index(f'{grip}=OFF'), program.index('J P[7]'))
        completion = program[program.index('J P[8]'):]
        self.assertLess(completion.index(f'{done}=ON'), completion.index(f'{request}=OFF'))
        fault = re.split(r'\d+:\s+LBL\[8999\];', program)[1]
        self.assertNotIn(f'{grip}=OFF', fault)
        self.assertNotIn(f'{request}=OFF', fault)
        self.assertIn('PAUSE', fault)
        self.assertIn('workpiece:part', manifest['operations'][0]['resources'])
        self.assertLess(program.index(f'{done}=OFF'), program.index('WAIT DI[100]=OFF'))
        self.assertIn('WAIT DI[1]=OFF TIMEOUT', program)

    def test_cutting_output_feedback_and_runtime_orientation_are_real_instructions(self):
        program, manifest = self.program(self.payload)
        signals = self.payload['control']['settings']['signals']
        output = f'DO[{signals["tool:default:cut"]}]'
        feedback = f'DI[{signals["tool:default:cutReady"]}]'
        self.assertLess(program.index('J P[2]'), program.index(f'{output}=ON'))
        self.assertLess(program.index(f'{output}=ON'), program.index('L P[3]'))
        after_cut = program[program.index('L P[3]'):]
        self.assertIn(f'{output}=OFF', after_cut)
        self.assertIn(f'IF {feedback}=OFF,JMP LBL[8999]', program)
        self.assertIn('CALL ROBOT1G001', program)
        self.assertIn('$WAITTMOUT=3000', program)
        self.assertIn('TIMEOUT,LBL[8999]', program)
        self.assertEqual(manifest['reservedRegisters'], {'first': 1, 'last': 13, 'position': 1})

    def test_rejects_missing_duplicate_maps_and_missing_control(self):
        payload = copy.deepcopy(self.payload)
        del payload['control']['settings']['signals']['op:step0:grant']
        with self.assertRaises(HTTPException):
            self.program(payload)
        payload = copy.deepcopy(self.payload)
        payload['control']['settings']['signals']['cycle:start'] = payload['control']['settings']['signals']['cycle:reset']
        with self.assertRaisesRegex(HTTPException, '多个不同控制信号'):
            self.program(payload)
        payload.pop('control')
        with self.assertRaisesRegex(HTTPException, '缺少工序控制'):
            self.program(payload)

    def test_orientation_violation_blocks_export_but_automatic_home_is_exempt(self):
        payload = copy.deepcopy(self.payload)
        base = controller_pose([1000, 2000, 3000, 0, 0, 90], 'base')
        bad = three_matrix(base * controller_pose([500, 50, 600, 0, 0, 45], 'bad'))
        payload['operations'][0]['geometry']['points'][1] = bad
        payload['operations'][0]['geometry']['segments'][1] = [bad]
        with self.assertRaisesRegex(HTTPException, 'TCP.*超过仿真限制'):
            self.program(payload)
        payload = copy.deepcopy(self.payload)
        operation = payload['operations'][0]
        operation['trajectory']['home'] = [0] * 6
        operation['trajectory']['segments'].append([[0] * 6])
        operation['geometry']['home'] = bad
        operation['geometry']['segments'].append([bad])
        self.program(payload)

    def test_runtime_guard_matches_exact_rotations_with_float_register_precision(self):
        control = FanucControl(self.payload, 'MATHTEST')
        transform = controller_pose([0, 0, 0, 30, -20, 70], 'mapping')
        tool = controller_pose([0, 0, 200, -25, 15, 90], 'tool')
        geometry = {**self.geometry, 'flangeDirection': [1, 0, 0]}
        control.orientation_guard(control.operations[0], 0, transform, tool, geometry)
        helper = control.helpers[0][1]
        generator = random.Random(42)
        for angles in [[180, 0, 0], [0, 90, 180], *[[generator.uniform(-180, 180), generator.uniform(-89, 89), generator.uniform(-180, 180)] for _ in range(40)]]:
            source = controller_pose([0, 0, 0, *angles], 'source')
            pose = Pose_2_Fanuc(transform * source)
            registers = {}
            dots = []
            for line in helper.PROG_LIST[0]:
                assignment = re.match(r'\s*\d+:\s+R\[(\d+)\]=(.*);', line)
                if assignment:
                    expression = re.sub(r'PR\[\d+,(\d+)\]', lambda match: str(pose[int(match[1]) - 1]), assignment[2])
                    expression = re.sub(r'\bR\[(\d+)\]', r'registers[\1]', expression)
                    result = eval(expression, {'__builtins__': {}}, {'registers': registers})
                    registers[int(assignment[1])] = struct.unpack('f', struct.pack('f', result))[0]
                if f'IF R[{control.scratch + 11}]<' in line:
                    dots.append(registers[control.scratch + 11])
            flange = source * tool.invH()
            self.assertAlmostEqual(dots[0], -source[2, 2], delta=1e-5)
            self.assertAlmostEqual(dots[1], -flange[2, 0], delta=1e-5)

    def test_controller_order_and_missing_pierce_cannot_silently_change_process(self):
        payload = copy.deepcopy(self.payload)
        payload['operations'][0]['points'][0]['kind'] = 'approach'
        with self.assertRaisesRegex(HTTPException, '缺少穿孔启刀'):
            self.program(payload)
        payload = with_control({**self.payload, 'operations': self.payload['operations'] * 2})
        payload['control']['operations'][0]['dependsOnIds'] = ['step1']
        with self.assertRaisesRegex(HTTPException, '轨迹顺序不一致'):
            self.program(payload)

    def test_camera_trigger_waits_for_current_capture_and_feedback_reset(self):
        payload = copy.deepcopy(self.payload)
        operation = payload['operations'][0]
        operation['points'] = [{'kind': 'capture', 'speedMmS': 100}]
        for key in ('points', 'segments'):
            operation['trajectory'][key] = operation['trajectory'][key][:1]
            operation['geometry'][key] = operation['geometry'][key][:1]
        payload = with_control(payload, 'camera')
        program, _ = self.program(payload)
        signals = payload['control']['settings']['signals']
        trigger = f'DO[{signals["tool:default:trigger"]}]'
        done = f'DI[{signals["tool:default:cameraDone"]}]'
        capture = program[program.index('J P[2]'):]
        self.assertLess(capture.index(f'WAIT {done}=OFF'), capture.index(f'{trigger}=ON'))
        self.assertLess(capture.index(f'{trigger}=ON'), capture.index(f'WAIT {done}=ON'))
        self.assertLess(capture.index(f'WAIT {done}=ON'), capture.index(f'{trigger}=OFF'))

    def test_incomplete_sampling_cannot_trigger_io_before_arriving_at_target(self):
        payload = copy.deepcopy(self.payload)
        payload['operations'][0]['trajectory']['segments'][0] = [[0.05] * 6]
        with self.assertRaisesRegex(HTTPException, '未到达工艺目标'):
            self.program(payload)


if __name__ == '__main__':
    unittest.main()
