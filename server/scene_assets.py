"""Extract a scene component or URDF branch into an independent library resource."""
import copy
import json
import shutil
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

from server.urdf import (export_scene, parse_robot, read_urdf_file, read_joints,
                         read_links, read_urdf_systems, ensure_robot_base_snap)


def extract_scene_asset(payload, assets, resource_root, destination, asset_id):
    instance = copy.deepcopy(payload.get('instance'))
    if not isinstance(instance, dict):
        raise ValueError('请选择场景组件或零件')
    source = next((asset for asset in assets if asset['id'] == instance.get('assetId')), None)
    if not source:
        raise ValueError('设备资源不存在')
    root_link = payload.get('link') or None
    if root_link is not None and not isinstance(root_link, str):
        raise ValueError('部件名称无效')
    name = str(payload.get('name') or (instance.get('linkLabels') or {}).get(root_link)
               or root_link or instance.get('name') or source['name'])[:100]
    # World placement is intentionally separate from reusable geometry.
    instance.update(id='extract', parentId=None, parentLink=None, position=[0, 0, 0], rotation=[0, 0, 0])
    with tempfile.TemporaryDirectory(prefix='scene-asset-') as temporary:
        workspace = Path(temporary)
        (workspace / 'urdf').mkdir()
        (workspace / 'meshes').mkdir()
        export_scene({'instances': [instance]}, [source], resource_root, workspace,
                     {'extract': root_link} if root_link else None)
        robot = parse_robot(read_urdf_file(workspace / 'urdf' / 'scene.urdf'))
        placement = robot.find("joint[@name='place_extract']")
        extracted_root = placement.find('child').get('link').removeprefix('n_extract_')
        robot.remove(placement)
        robot.remove(robot.find("link[@name='world']"))
        robot.set('name', 'scene_component')
        for link in robot.findall('link'):
            link.set('name', link.get('name').removeprefix('n_extract_'))
        for joint in robot.findall('joint'):
            joint.set('name', joint.get('name').removeprefix('n_extract_'))
            for endpoint in ('parent', 'child'):
                node = joint.find(endpoint)
                node.set('link', node.get('link').removeprefix('n_extract_'))
            mimic = joint.find('mimic')
            if mimic is not None:
                target = mimic.get('joint', '').removeprefix('n_extract_')
                mimic.set('joint', target)
        # Keep named materials used by the selected branch.
        if source.get('urdf'):
            original = parse_robot(read_urdf_file(resource_root / 'assets' / source['id'] / source['urdf']))
            for material in original.findall('material'):
                robot.append(copy.deepcopy(material))
        files = ['component.urdf', 'appearance.json']
        for mesh in robot.iter('mesh'):
            filename = mesh.get('filename').rsplit('/', 1)[-1]
            mesh.set('filename', filename)
            if filename not in files:
                shutil.copyfile(workspace / 'meshes' / filename, destination / filename)
                files.append(filename)
        source_xml = ET.tostring(robot, encoding='unicode')
        links = set(read_links(source_xml))
        joint_names = {joint.get('name') for joint in robot.findall('joint')}
        # A mimic depending on an excluded joint cannot remain a valid branch.
        if any(node.get('joint') not in joint_names for node in robot.iter('mimic')):
            raise ValueError('所选部件的从动轴依赖外部关节，请选择包含主轴的上级层级')
        metadata = copy.deepcopy(source.get('metadata') or {})
        defaults = {field: copy.deepcopy(instance[field]) for field in
                    ('state', 'colorOverrides', 'materialOverrides', 'flangeAxisSigns', 'flangeWorldZSigns') if field in instance}
        for field in ('linkLabels', 'linkColorOverrides', 'linkMaterialOverrides'):
            defaults[field] = {key: value for key, value in (instance.get(field) or {}).items() if key in links}
        defaults['jointValues'] = {key: value for key, value in (instance.get('jointValues') or {}).items() if key in joint_names}
        for field in ('snapPoints', 'tcpTools'):
            points = instance.get(field, metadata.get(field, [])) or []
            defaults[field] = [point for point in points if point.get('link') in links or not root_link and not point.get('link')]
        if instance.get('activeTcpId') in {tool['id'] for tool in defaults['tcpTools']}:
            defaults['activeTcpId'] = instance['activeTcpId']
        metadata['snapPoints'] = defaults['snapPoints']
        metadata['instanceDefaults'] = defaults
        (destination / 'component.urdf').write_text(source_xml, encoding='utf-8')
        asset = {'id': asset_id, 'name': name, 'unit': 'm', 'urdf': 'component.urdf', 'files': files,
                 'links': read_links(source_xml), 'joints': read_joints(source_xml),
                 'urdfSystems': read_urdf_systems(source_xml), 'metadata': metadata}
        ensure_robot_base_snap(asset)
        (destination / 'appearance.json').write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding='utf-8')
        return {'asset': asset, 'rootLink': extracted_root, 'links': asset['links']}
