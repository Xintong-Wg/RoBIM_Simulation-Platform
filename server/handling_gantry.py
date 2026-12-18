import math
import xml.etree.ElementTree as ET


HANDLING_GANTRY_ID = 'parametric-handling-gantry'
FIELDS = [('xLengthM', 2, 60, 21), ('yLengthM', 2, 20, 7),
          ('zStrokeM', .1, 10, 1.3), ('columnHeightM', 1.5, 10, 3.1)]


def handling_gantry_parameters(parameters=None):
    values = {}
    for key, minimum, maximum, default in FIELDS:
        try:
            number = float((parameters or {}).get(key))
        except (TypeError, ValueError):
            number = math.nan
        values[key] = math.floor(min(maximum, max(minimum, number)) * 1000 + .5) / 1000 if math.isfinite(number) else default
    return values


def handling_gantry_joints(parameters=None):
    values = handling_gantry_parameters(parameters)
    return [{'name': f'handling_{axis}_{index}', 'type': 'revolute' if axis == 'r' else 'prismatic',
             'lower': -math.pi if axis == 'r' else 0, 'upper': upper}
            for index in (1, 2) for axis, upper in
            [('x', round(values['xLengthM'] - 1.2, 3)), ('y', values['yLengthM'] - 1), ('z', values['zStrokeM']), ('r', math.pi)]]


def handling_gantry_asset():
    joints = handling_gantry_joints()
    return {'id': HANDLING_GANTRY_ID, 'name': '参数化上下料桁架', 'kind': 'parametric-handling-gantry',
            'group': 'scene', 'urdf': None, 'files': [], 'unit': 'm', 'joints': joints,
            'links': ['handling_base'] + [f'handling_{part}_{index}' for index in (1, 2) for part in ('bridge', 'trolley', 'lift', 'gripper')],
            'urdfSystems': {'version': 1, 'systems': [
                {'id': f'handling_head_{index}', 'name': f'搬运头 {index}', 'baseLink': f'handling_bridge_{index}', 'tipLink': f'handling_gripper_{index}',
                 'jointNames': [f'handling_{axis}_{index}' for axis in ('x', 'y', 'z', 'r')], 'externalJointNames': [],
                 'linkNames': [f'handling_{part}_{index}' for part in ('bridge', 'trolley', 'lift', 'gripper')],
                 'toolLinks': [f'handling_gripper_{index}']} for index in (1, 2)], 'externalAxes': [], 'fixedAttachments': []},
            'metadata': {'defaultColor': '#287ac2', 'motionPolicy': 'single-axis', 'snapPoints': [
                {'id': 'handling-base', 'name': '桁架地面原点', 'link': 'handling_base', 'position': [0, 0, 0], 'rotation': [0, 0, 0]},
                *[{'id': f'handling-tool-{index}', 'name': f'搬运头 {index} 安装点', 'link': f'handling_gripper_{index}',
                   'position': [0, 0, .25], 'rotation': [0, 0, 0]} for index in (1, 2)]],
                'instanceDefaults': {'tcpTools': [{'id': f'handling-tcp-{index}', 'name': f'搬运头 {index} TCP', 'kind': 'handling',
                                                  'link': f'handling_gripper_{index}', 'position': [0, 0, .25], 'rotation': [0, 0, 0]}
                                                 for index in (1, 2)],
                                     'jointValues': {joint['name']: joint['upper'] * (.25 if joint['name'].endswith('_1') else .75)
                                                    if '_x_' in joint['name'] else joint['upper'] / 2 if '_y_' in joint['name'] else 0
                                                    for joint in joints}}}}


def handling_gantry_urdf(parameters=None):
    values = handling_gantry_parameters(parameters)
    length, width, stroke, height = (values[key] for key in ('xLengthM', 'yLengthM', 'zStrokeM', 'columnHeightM'))
    colors = {'blue': '0.12 0.39 0.68 1', 'steel': '0.56 0.61 0.65 1', 'dark': '0.18 0.22 0.26 1',
              'yellow': '0.94 0.73 0.16 1', 'green': '0.18 0.57 0.38 1'}
    root = ET.Element('robot', name='parametric_handling_gantry')
    links = {name: ET.SubElement(root, 'link', name=name) for name in handling_gantry_asset()['links']}

    def box(link, name, size, position, color, rotation=(0, 0, 0)):
        for tag in ('visual', 'collision'):
            item = ET.SubElement(links[link], tag, name=name if tag == 'visual' else f'{name}_collision')
            ET.SubElement(item, 'origin', xyz=' '.join(map(str, position)), rpy=' '.join(map(str, rotation)))
            ET.SubElement(ET.SubElement(item, 'geometry'), 'box', size=' '.join(map(str, size)))
            if tag == 'visual':
                ET.SubElement(ET.SubElement(item, 'material', name=f'{name}_material'), 'color', rgba=colors[color])

    support_count = math.ceil(length / 7) + 1
    for side in (0, 1):
        across = side * width
        box('handling_base', f'beam_{side}', [length, .22, .24], [length / 2, across, height + .12], 'blue')
        box('handling_base', f'guide_{side}', [length, .09, .05], [length / 2, across, height + .265], 'steel')
        box('handling_base', f'rack_{side}', [length, .05, .04], [length / 2, across + (.14 if side else -.14), height + .21], 'yellow')
        for index in range(support_count):
            along = .3 + (length - .6) * index / (support_count - 1)
            prefix = f'column_{side}_{index}'
            box('handling_base', f'{prefix}_foot', [.6, .6, .06], [along, across, .03], 'steel')
            box('handling_base', f'{prefix}_web', [.07, .24, height - .06], [along, across, (height + .06) / 2], 'blue')
            for direction in (-1, 1):
                box('handling_base', f'{prefix}_flange_{direction}', [.26, .045, height - .06], [along, across + direction * .12, (height + .06) / 2], 'blue')
                box('handling_base', f'{prefix}_brace_{direction}', [.07, .07, .65], [along + direction * .17, across, .34], 'blue', [0, -direction * .48, 0])
                for offset in (-1, 1):
                    box('handling_base', f'{prefix}_bolt_{direction}_{offset}', [.055, .055, .035], [along + direction * .23, across + offset * .23, .0775], 'dark')
    for index in (1, 2):
        bridge, trolley, lift = (f'handling_{part}_{index}' for part in ('bridge', 'trolley', 'lift'))
        gripper = f'handling_gripper_{index}'
        for direction in (-1, 1):
            box(bridge, f'cross_beam_{index}_{direction}', [.16, width + .4, .22], [direction * .22, 0, 0], 'steel')
            box(bridge, f'cross_guide_{index}_{direction}', [.07, width + .3, .035], [direction * .22, 0, .1275], 'yellow')
            box(bridge, f'end_carriage_{index}_{direction}', [1, .42, .12], [0, direction * width / 2, -.055], 'dark')
            box(gripper, f'grip_bar_{index}_{direction}', [.16, .95, .08], [direction * .32, 0, .1], 'steel')
            for offset in (-1, 1):
                box(gripper, f'grip_pad_{index}_{direction}_{offset}', [.18, .2, .11], [direction * .32, offset * .36, .195], 'dark')
        box(bridge, f'drive_{index}', [.3, .28, .32], [.48, -width / 2, .08], 'green')
        box(trolley, f'trolley_{index}', [.78, .62, .16], [0, 0, .08], 'dark')
        box(trolley, f'lift_guide_{index}', [.34, .32, .48], [0, 0, .27], 'blue')
        box(trolley, f'lift_motor_{index}', [.22, .24, .3], [.31, 0, .29], 'green')
        box(lift, f'mast_{index}', [.18, .18, stroke + .64], [0, 0, stroke / 2 + .12], 'steel')
        box(gripper, f'grip_mount_{index}', [.8, .34, .12], [0, 0, 0], 'steel')
    for order, joint in enumerate(handling_gantry_joints(parameters)):
        index, axis = order // 4 + 1, order % 4
        parents = ['handling_base', f'handling_bridge_{index}', f'handling_trolley_{index}', f'handling_lift_{index}']
        children = [f'handling_bridge_{index}', f'handling_trolley_{index}', f'handling_lift_{index}', f'handling_gripper_{index}']
        origins = [[.6, width / 2, height + .38], [0, -width / 2 + .5, .25], [0, 0, -.25], [0, 0, -.25]]
        item = ET.SubElement(root, 'joint', name=joint['name'], type=joint['type'])
        ET.SubElement(item, 'parent', link=parents[axis])
        ET.SubElement(item, 'child', link=children[axis])
        ET.SubElement(item, 'origin', xyz=' '.join(map(str, origins[axis])), rpy=f'{math.pi} 0 0' if axis == 3 else '0 0 0')
        ET.SubElement(item, 'axis', xyz=('1 0 0', '0 1 0', '0 0 -1', '0 0 1')[axis])
        ET.SubElement(item, 'limit', lower=str(joint['lower']), upper=str(joint['upper']), effort='10000', velocity='1')
    return ET.tostring(root, encoding='unicode')
