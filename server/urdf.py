import math
import re
import shutil
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import unquote
from server.handling_gantry import HANDLING_GANTRY_ID, handling_gantry_urdf


RAIL_ID = 'parametric-elevated-rail'
GANTRY_ID = 'parametric-gantry-rail'
MARKER_ID = 'builtin-marker-zone'
GANTRY_MESHES = {
    'base': '10_cdd8254c4fd17002a2d38821aa8cc6d9_hr_base_link.stl',
    'carriage': '10_3d54df6ec0b1f75c3cd496c0db31af8f_hr_slider1_link.stl',
    'slider': '10_eb48de05d8e921dfa2d9e629d1b6c7a4_hr_slider2_link.stl',
}


def safe_name(value):
    return re.sub(r'^\.+', '', re.sub(r'[^a-zA-Z0-9._-]', '_', str(value or ''))) or 'file'


def read_urdf_file(path):
    data = Path(path).read_bytes()
    for encoding in ('utf-8-sig', 'gb18030'):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            pass
    raise ValueError(f'URDF 文件编码无法识别：{path}')


def parse_robot(source):
    root = ET.fromstring(source.lstrip('\ufeff'))
    if root.tag != 'robot':
        raise ValueError('文件不是有效的 URDF robot')
    return root


def read_joints(source):
    result = []
    for joint in parse_robot(source).findall('joint'):
        kind = joint.get('type')
        if kind not in ('prismatic', 'revolute', 'continuous') or joint.find('mimic') is not None:
            continue
        limit = joint.find('limit')
        def bound(name):
            value = None if kind == 'continuous' or limit is None else limit.get(name)
            try:
                number = float(value) if value is not None else None
                return number if number is None or math.isfinite(number) else None
            except ValueError:
                return None
        result.append({'name': joint.get('name'), 'type': kind, 'lower': bound('lower'), 'upper': bound('upper')})
    return result


def read_links(source):
    return [link.get('name') for link in parse_robot(source).findall('link') if link.get('name')]


def read_urdf_systems(source):
    robot = parse_robot(source)
    link_names = [link.get('name') for link in robot.findall('link') if link.get('name')]
    links = set(link_names)
    joints = []
    children = {}
    parents = {}
    for element in robot.findall('joint'):
        parent = element.find('parent')
        child = element.find('child')
        joint = {'name': element.get('name'), 'type': element.get('type'), 'parent': parent.get('link') if parent is not None else None,
                 'child': child.get('link') if child is not None else None, 'mimic': element.find('mimic') is not None}
        joints.append(joint)
        if joint['parent'] in links and joint['child'] in links:
            if joint['child'] in parents:
                raise ValueError(f"URDF 部件存在多个父关节：{joint['child']}")
            parents[joint['child']] = joint
            children.setdefault(joint['parent'], []).append(joint)
    paths = []
    visited = set()
    def walk(link, path, active):
        if link in active:
            raise ValueError(f'URDF 关节层级存在循环：{link}')
        if link in visited:
            return
        visited.add(link)
        outgoing = children.get(link, [])
        if not outgoing:
            paths.append((link, path))
        for joint in outgoing:
            walk(joint['child'], path + [joint], active | {link})
    for root in link_names:
        if root in parents:
            continue
        walk(root, [], set())
    if visited != links:
        raise ValueError('URDF 关节层级无法完整解析')
    def family(name):
        return re.sub(r'[_-]+$', '', re.sub(r'(?:[_-]?(?:joint|axis)[_-]?\d+|\d+)$', '', name or '', flags=re.I))
    candidates = {}
    for tip, path in paths:
        rotary = [joint for joint in path if not joint['mimic'] and joint['type'] in ('revolute', 'continuous')]
        if len(rotary) < 4:
            continue
        start = next((index for index in range(len(rotary)) if all(family(joint['name']) == family(rotary[-1]['name']) for joint in rotary[index:])), 0)
        arm = rotary[start:] if len(rotary) - start >= 4 else rotary
        key = tuple(joint['name'] for joint in arm)
        score = (bool(re.search(r'tool0|tcp|flange|割|切|抓|搬|磁', tip, re.I)), len(path))
        if key not in candidates or score > candidates[key][0]:
            candidates[key] = (score, tip, path, arm)
    systems = []
    for _, tip, path, arm in candidates.values():
        branch_links = {}
        tool_links = set()
        def collect(link, target, allowed):
            if isinstance(target, dict):
                target[link] = None
            else:
                target.add(link)
            for joint in children.get(link, []):
                if allowed(joint):
                    collect(joint['child'], target, allowed)
        for joint in path[path.index(arm[0]):]:
            collect(joint['child'], branch_links, lambda item: item['type'] == 'fixed' or item['mimic'])
        collect(arm[-1]['child'], tool_links, lambda item: item['type'] == 'fixed')
        external = [joint['name'] for joint in path[:path.index(arm[0])] if joint['type'] in ('prismatic', 'revolute', 'continuous') and not joint['mimic']]
        systems.append({'id': arm[0]['name'], 'name': family(arm[0]['name']) or arm[0]['parent'], 'baseLink': arm[0]['parent'],
                        'tipLink': tip, 'jointNames': [joint['name'] for joint in arm], 'linkNames': list(branch_links),
                        'toolLinks': [link for link in branch_links if re.search(r'tool0|tcp|flange|割|切|抓|搬|磁', link, re.I)],
                        'toolAttachments': [{'name': joint['child'], 'parentLink': joint['parent'], 'jointName': joint['name']}
                                            for joint in joints if joint['type'] == 'fixed' and joint['child'] in tool_links],
                        'externalJointNames': external})
    robot_joint_names = {name for system in systems for name in system['jointNames']}
    external_axes = [{'name': joint['name'], 'type': joint['type'], 'parentLink': joint['parent'], 'childLink': joint['child'],
                      'robotSystemIds': [system['id'] for system in systems if joint['name'] in system['externalJointNames']]}
                     for joint in joints if not joint['mimic'] and joint['name'] not in robot_joint_names and joint['type'] in ('prismatic', 'revolute', 'continuous')]
    robot_links = {name for system in systems for name in system['linkNames']}
    fixed = [{'name': joint['child'], 'parentLink': joint['parent'], 'jointName': joint['name']}
             for joint in joints if joint['type'] == 'fixed' and joint['child'] not in robot_links and joint['parent'] in links and joint['child'] in links]
    return {'version': 1, 'systems': systems, 'externalAxes': external_axes, 'fixedAttachments': fixed}


def ensure_robot_base_snap(asset):
    if not any(joint['type'] in ('revolute', 'continuous') for joint in asset.get('joints', [])):
        return False
    points = asset.setdefault('metadata', {}).setdefault('snapPoints', [])
    if any(point.get('id') == 'base-mount' or re.search('底座|base', point.get('name', ''), re.I) for point in points):
        return False
    points.insert(0, {'id': 'base-mount', 'name': '底座中心', 'position': [0, 0, 0], 'rotation': [0, 0, 0]})
    return True


def replace_step_references(source, replacements):
    robot = parse_robot(source)
    for mesh in robot.iter('mesh'):
        uri = mesh.get('filename', '')
        if not uri.lower().endswith(('.step', '.stp')):
            continue
        name = uri.replace('\\', '/').rsplit('/', 1)[-1].lower()
        if name not in replacements:
            raise ValueError(f'URDF 引用的 STEP 文件未导入：{uri}')
        mesh.set('filename', replacements[name])
        if 'scale' not in mesh.attrib:
            mesh.set('scale', '0.001 0.001 0.001')
    return ET.tostring(robot, encoding='unicode')


def rail_joints(parameters=None):
    parameters = parameters or {}
    length = max(1000, min(30000, round(float(parameters.get('lengthMm', 10000)))))
    count = max(1, min(3, round(float(parameters.get('baseCount', 1)))))
    return [{'name': f'base_{index}_y_joint', 'type': 'prismatic', 'lower': -length / 1000, 'upper': 0} for index in range(1, count + 1)]


def rail_urdf(parameters=None):
    parameters = parameters or {}
    length = max(1000, min(30000, round(float(parameters.get('lengthMm', 10000))))) / 1000
    root = ET.Element('robot', name='parametric_elevated_rail')
    rail = ET.SubElement(root, 'link', name='rail')
    def visual(link, name, size, position, color):
        item = ET.SubElement(link, 'visual', name=name)
        ET.SubElement(item, 'origin', xyz=' '.join(map(str, position)), rpy='0 0 0')
        ET.SubElement(ET.SubElement(item, 'geometry'), 'box', size=' '.join(map(str, size)))
        ET.SubElement(ET.SubElement(item, 'material', name=f'{name}_material'), 'color', rgba=color)
    visual(rail, 'left_guide', [.12, length + 1, .16], [-.5, -length / 2, .37], '.39 .46 .5 1')
    visual(rail, 'right_guide', [.12, length + 1, .16], [.5, -length / 2, .37], '.39 .46 .5 1')
    visual(rail, 'cross_beam', [1.2, length + 1, .12], [0, -length / 2, .15], '.31 .38 .42 1')
    count = max(2, math.ceil(length / 5) + 1)
    for index in range(count):
        for side in (-1, 1):
            visual(rail, f'support_{index}_{"left" if side < 0 else "right"}', [.16, .24, .45], [side * .5, -length * index / (count - 1), .225], '.34 .4 .44 1')
    for index, joint in enumerate(rail_joints(parameters), 1):
        link = ET.SubElement(root, 'link', name=f'base_{index}')
        visual(link, f'platform_{index}', [1.2, 1, .2], [0, 0, .1], '.85 .44 .12 1')
        element = ET.SubElement(root, 'joint', name=joint['name'], type='prismatic')
        ET.SubElement(element, 'parent', link='rail')
        ET.SubElement(element, 'child', link=f'base_{index}')
        ET.SubElement(element, 'origin', xyz='0 0 0.45', rpy='0 0 0')
        ET.SubElement(element, 'axis', xyz='0 1 0')
        ET.SubElement(element, 'limit', lower=str(joint['lower']), upper='0', effort='1', velocity='1')
    return ET.tostring(root, encoding='unicode')


def gantry_joints(parameters=None):
    parameters = parameters or {}
    axis1 = max(1000, min(50000, round(float(parameters.get('axis1LengthMm', 30000))))) / 1000
    axis2 = max(500, min(15000, round(float(parameters.get('axis2LengthMm', 4300))))) / 1000
    return [{'name': 'gantry_axis_1', 'type': 'prismatic', 'lower': 0, 'upper': axis1},
            {'name': 'gantry_axis_2', 'type': 'prismatic', 'lower': 0, 'upper': axis2}]


def gantry_urdf(parameters=None):
    parameters = parameters or {}
    values = {key: max(low, min(high, round(float(parameters.get(key, default))))) for key, low, high, default in
              [('axis1LengthMm', 1000, 50000, 30000), ('axis2LengthMm', 500, 15000, 4300),
               ('beamHeightMm', 500, 8000, 2208), ('baseHeightMm', 300, 5000, 1786), ('modelLengthMm', 1000, 50000, 25845)]}
    root = ET.Element('robot', name='parametric_gantry_rail')
    scales = [f"{values['modelLengthMm']/25845/1000:.9f} 0.001 {values['baseHeightMm']/1786/1000:.9f}",
              f"0.001 {values['axis2LengthMm']/4300/1000:.9f} {values['beamHeightMm']/2208/1000:.9f}"]
    for index, (name, file) in enumerate(zip(('gantry_base', 'gantry_carriage', 'gantry_slider'), GANTRY_MESHES.values())):
        link = ET.SubElement(root, 'link', name=name)
        for tag in ('visual', 'collision'):
            ET.SubElement(ET.SubElement(ET.SubElement(link, tag), 'geometry'), 'mesh', filename=file, scale=scales[min(index, 1)])
    for index, joint in enumerate(gantry_joints(parameters)):
        item = ET.SubElement(root, 'joint', name=joint['name'], type='prismatic')
        ET.SubElement(item, 'parent', link=('gantry_base', 'gantry_carriage')[index])
        ET.SubElement(item, 'child', link=('gantry_carriage', 'gantry_slider')[index])
        if index == 0:
            ET.SubElement(item, 'origin', xyz=f"{22 * values['modelLengthMm'] / 25845:.6f} 0 0", rpy='0 0 0')
        ET.SubElement(item, 'axis', xyz=('-1 0 0', '0 -1 0')[index])
        ET.SubElement(item, 'limit', lower='0', upper=str(joint['upper']), effort='1', velocity='1')
    return ET.tostring(root, encoding='unicode')


def resolve_mesh(asset, uri):
    candidate = re.sub(r'^package://[^/]+/|^file://|^/+', '', unquote(uri).replace('\\', '/'))
    exact = next((file for file in asset['files'] if file == candidate or file.endswith('/' + candidate)), None)
    if exact:
        return exact
    matches = [file for file in asset['files'] if Path(file).name.lower() == Path(candidate).name.lower()]
    if len(matches) == 1:
        return matches[0]
    raise ValueError(f"无法在资源「{asset['name']}」中唯一定位网格：{uri}")


def _rotate_rpy(first, second):
    def quaternion(rpy):
        roll, pitch, yaw = rpy
        cr, sr = math.cos(roll / 2), math.sin(roll / 2)
        cp, sp = math.cos(pitch / 2), math.sin(pitch / 2)
        cy, sy = math.cos(yaw / 2), math.sin(yaw / 2)
        return (sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy,
                cr * cp * sy - sr * sp * cy, cr * cp * cy + sr * sp * sy)
    x, y, z, w = quaternion(first)
    a, b, c, d = quaternion(second)
    x, y, z, w = w*a + x*d + y*c - z*b, w*b - x*c + y*d + z*a, w*c + x*b - y*a + z*d, w*d - x*a - y*b - z*c
    return [math.atan2(2*(w*x + y*z), 1-2*(x*x+y*y)), math.asin(max(-1, min(1, 2*(w*y-z*x)))), math.atan2(2*(w*z+x*y), 1-2*(y*y+z*z))]


def export_scene(scene, assets, resource_root, export_root, root_links_by_instance=None):
    robot = ET.Element('robot', name='scene_export')
    ET.SubElement(robot, 'link', name='world')
    by_asset = {asset['id']: asset for asset in assets}
    by_instance = {item['id']: item for item in scene['instances']}
    roots = {}
    joint_states = {}
    for instance in scene['instances']:
        seen = {instance['id']}
        parent = instance.get('parentId')
        while parent:
            if parent in seen:
                raise ValueError(f"场景存在循环父子关系：{instance.get('name')}")
            seen.add(parent)
            if parent not in by_instance:
                raise ValueError(f'父零件不存在：{parent}')
            parent = by_instance[parent].get('parentId')
    for instance in scene['instances']:
        asset = by_asset.get(instance['assetId'])
        if not asset:
            raise ValueError(f"资源不存在：{instance['assetId']}")
        prefix = f"n_{safe_name(instance['id'])}_"
        if asset['id'] == MARKER_ID:
            source = ET.Element('robot', name='marker')
            link = ET.SubElement(source, 'link', name='body')
            width, depth = instance.get('markerSize', [1.2, 1.2])
            visual = ET.SubElement(link, 'visual')
            height = max(.1, min(100, float(instance.get('markerHeight') or 2))) if instance.get('markerType') == 'interference' else .012
            if instance.get('markerType') == 'interference':
                ET.SubElement(visual, 'origin', xyz=f'0 0 {height / 2}', rpy='0 0 0')
            ET.SubElement(ET.SubElement(visual, 'geometry'), 'box', size=f'{width} {depth} {height}')
        elif asset['id'] == RAIL_ID:
            source = parse_robot(rail_urdf(instance.get('parameters')))
        elif asset['id'] == GANTRY_ID:
            source = parse_robot(gantry_urdf(instance.get('parameters')))
        elif asset['id'] == HANDLING_GANTRY_ID:
            source = parse_robot(handling_gantry_urdf(instance.get('parameters')))
        elif asset.get('urdf'):
            source = parse_robot(read_urdf_file(resource_root / 'assets' / asset['id'] / asset['urdf']))
        else:
            source = ET.Element('robot', name='mesh')
            link = ET.SubElement(source, 'link', name='body')
            mesh = next((file for file in asset['files'] if file.lower().endswith('.stl')), None)
            if not mesh:
                raise ValueError(f"资源没有网格：{asset['name']}")
            ET.SubElement(ET.SubElement(ET.SubElement(link, 'visual'), 'geometry'), 'mesh', filename=mesh,
                          scale='0.001 0.001 0.001' if asset.get('unit') == 'mm' else '1 1 1')
        links = source.findall('link')
        joints = source.findall('joint')
        if not links:
            raise ValueError(f"URDF 没有 link：{asset['name']}")
        removed = set(instance.get('removedLinks') or [])
        changed = True
        while changed:
            changed = False
            for joint in joints:
                parent = joint.find('parent')
                child = joint.find('child')
                if parent is not None and child is not None and parent.get('link') in removed and child.get('link') not in removed:
                    removed.add(child.get('link'))
                    changed = True
        remaining_links = [link for link in links if link.get('name') not in removed]
        selected_root = (root_links_by_instance or {}).get(instance['id'])
        if selected_root:
            retained = {selected_root}
            if selected_root not in {link.get('name') for link in remaining_links}:
                raise ValueError('所选部件不存在或已删除')
            pending = [selected_root]
            while pending:
                current = pending.pop()
                for joint in joints:
                    parent, child = joint.find('parent'), joint.find('child')
                    if parent is not None and child is not None and parent.get('link') == current:
                        name = child.get('link')
                        if name not in retained and name not in removed:
                            retained.add(name)
                            pending.append(name)
            removed.update(link.get('name') for link in remaining_links if link.get('name') not in retained)
            remaining_links = [link for link in remaining_links if link.get('name') in retained]
        remaining_joints = [joint for joint in joints if all(element is None or element.get('link') not in removed for element in (joint.find('parent'), joint.find('child')))]
        child_names = {joint.find('child').get('link') for joint in remaining_joints if joint.find('child') is not None}
        root_links = [link.get('name') for link in remaining_links if link.get('name') not in child_names]
        if len(root_links) != 1:
            raise ValueError(f"URDF 必须有唯一根 link：{asset['name']}")
        roots[instance['id']] = prefix + root_links[0]
        for link in remaining_links:
            name = link.get('name')
            link.set('name', prefix + name)
            offset = (instance.get('meshOffsets') or {}).get(name)
            rotation = (instance.get('meshRotations') or {}).get(name)
            if offset or rotation:
                for tag in ('visual', 'collision'):
                    for geometry in link.findall(tag):
                        origin = geometry.find('origin')
                        if origin is None:
                            origin = ET.Element('origin')
                            geometry.insert(0, origin)
                        if offset:
                            old = [float(value) for value in origin.get('xyz', '0 0 0').split()]
                            origin.set('xyz', ' '.join(map(str, [left + right for left, right in zip(old, offset)])))
                        if rotation:
                            old = [float(value) for value in origin.get('rpy', '0 0 0').split()]
                            origin.set('rpy', ' '.join(map(str, _rotate_rpy(old, rotation))))
            for mesh in link.iter('mesh'):
                relative = resolve_mesh(asset, mesh.get('filename', ''))
                source_path = resource_root / 'assets' / asset['id'] / relative
                export_name = f"{safe_name(asset['id'])}_{asset['files'].index(relative)}_{safe_name(Path(relative).name)}"
                destination = export_root / 'meshes' / export_name
                if not destination.exists():
                    shutil.copyfile(source_path, destination)
                mesh.set('filename', f'package://scene_export/meshes/{export_name}')
            robot.append(link)
        for joint in remaining_joints:
            name = joint.get('name')
            child = joint.find('child')
            child_name = child.get('link') if child is not None else None
            offset = (instance.get('linkOffsets') or {}).get(child_name)
            rotation = (instance.get('linkRotations') or {}).get(child_name)
            if offset or rotation:
                origin = joint.find('origin')
                if origin is None:
                    origin = ET.SubElement(joint, 'origin')
                if offset:
                    old = [float(value) for value in origin.get('xyz', '0 0 0').split()]
                    origin.set('xyz', ' '.join(map(str, [left + right for left, right in zip(old, offset)])))
                if rotation:
                    old = [float(value) for value in origin.get('rpy', '0 0 0').split()]
                    origin.set('rpy', ' '.join(map(str, _rotate_rpy(old, rotation))))
            joint.set('name', prefix + name)
            if joint.get('type') in ('prismatic', 'revolute', 'continuous') and joint.find('mimic') is None:
                joint_states[prefix + name] = float((instance.get('jointValues') or {}).get(name) or 0)
            for tag in ('parent', 'child'):
                endpoint = joint.find(tag)
                if endpoint is not None:
                    endpoint.set('link', prefix + endpoint.get('link'))
            robot.append(joint)
    for instance in scene['instances']:
        parent_id = instance.get('parentId')
        parent = by_instance.get(parent_id)
        if parent_id and parent is None:
            raise ValueError(f'父零件不存在：{parent_id}')
        parent_link = instance.get('parentLink')
        if parent_link and parent_link in (parent.get('removedLinks') or []):
            raise ValueError(f'挂载部件已删除：{parent_link}')
        joint = ET.SubElement(robot, 'joint', name=f"place_{safe_name(instance['id'])}", type='fixed')
        link = f'n_{safe_name(parent_id)}_{parent_link}' if parent_link else roots[parent_id] if parent_id else 'world'
        ET.SubElement(joint, 'parent', link=link)
        ET.SubElement(joint, 'child', link=roots[instance['id']])
        ET.SubElement(joint, 'origin', xyz=' '.join(map(str, instance['position'])), rpy=' '.join(map(str, instance['rotation'])))
    (export_root / 'urdf' / 'scene.urdf').write_text(ET.tostring(robot, encoding='unicode') + '\n', encoding='utf-8')
    import json
    (export_root / 'initial_joint_states.json').write_text(json.dumps(joint_states, ensure_ascii=False, indent=2), encoding='utf-8')
    (export_root / 'package.xml').write_text('<?xml version="1.0"?><package format="3"><name>scene_export</name><version>0.1.0</version><description>Exported scene</description><maintainer email="maintainer@example.com">Scene builder</maintainer><license>TODO</license><buildtool_depend>ament_cmake</buildtool_depend><export><build_type>ament_cmake</build_type></export></package>\n', encoding='utf-8')
    (export_root / 'CMakeLists.txt').write_text('cmake_minimum_required(VERSION 3.8)\nproject(scene_export)\nfind_package(ament_cmake REQUIRED)\ninstall(DIRECTORY meshes urdf DESTINATION share/${PROJECT_NAME})\nament_package()\n', encoding='utf-8')
