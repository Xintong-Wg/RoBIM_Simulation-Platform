import argparse
import hashlib
import json
import math
from pathlib import Path
import urllib.request
import uuid
import xml.etree.ElementTree as ET


PRODUCT_URL = 'https://my.kuka.com/s/product/kr-25-r31002/01tc100000DEqdiAAD'
JOINT_LIMITS_DEG = [(-185, 185), (-175, 60), (-110, 165), (-180, 180), (-125, 125), (-350, 350)]
JOINT_SPEEDS_DEG = [180, 150, 180, 335, 420, 592]
CAD_POSE_DEG = [0, -90, 90, 0, 0, 0]
SOURCE_SHA256 = '20bd72570fa55d83c8109c0a1d43a0259391c5d1b38720b5e40e2322c59dbb63'
CAD_AXIS_X = 193.591727
LINK_ORIGINS_MM = [(0, 0, 0), (0, 0, 162), (CAD_AXIS_X, 0, 557),
                   (CAD_AXIS_X, 0, 1847), (CAD_AXIS_X + 333, -.5, 1997),
                   (CAD_AXIS_X + 1614, 0, 1997), (CAD_AXIS_X + 1741, 0, 1997)]
BODY_GROUPS = [(5, 6, 7), (3,), (1,), (8,), (4,), (2,), (0,)]
LINK_NAMES = ['base_link'] + [f'link_{index}' for index in range(1, 7)]
MESH_FACE_BUDGETS = [45000, 80000, 80000, 55000, 90000, 35000, 20000]


def vector(values):
    return ' '.join(f'{value:.12g}' for value in values)


def write_urdf(path):
    robot = ET.Element('robot', name='kuka_kr25_r3100_2')
    for index, name in enumerate(LINK_NAMES):
        link = ET.SubElement(robot, 'link', name=name)
        for kind in ('visual', 'collision'):
            geometry_holder = ET.SubElement(link, kind)
            geometry = ET.SubElement(geometry_holder, 'geometry')
            filename = f'{name}.stl' if kind == 'visual' else f'{name}_collision.stl'
            ET.SubElement(geometry, 'mesh', filename=filename, scale='0.001 0.001 0.001')
            if kind == 'visual':
                material = ET.SubElement(geometry_holder, 'material', name='kuka_graphite' if index in (0, 6) else 'kuka_orange')
                ET.SubElement(material, 'color', rgba='0.20 0.22 0.24 1' if index in (0, 6) else '0.94 0.32 0.08 1')
    joint_origins = [(0, 0, .162), (CAD_AXIS_X / 1000, 0, .395), (0, 0, 1.290),
                     (.333, -.0005, .150), (1.281, .0005, 0), (.127, 0, 0)]
    joint_rotations = [(0, 0, 0), (0, math.pi / 2, 0), (0, -math.pi / 2, 0),
                       (0, 0, 0), (0, 0, 0), (0, math.pi / 2, 0)]
    joint_axes = [(0, 0, -1), (0, 1, 0), (0, 1, 0), (-1, 0, 0), (0, 1, 0), (0, 0, -1)]
    for index in range(6):
        joint = ET.SubElement(robot, 'joint', name=f'joint_{index + 1}', type='revolute')
        ET.SubElement(joint, 'parent', link=LINK_NAMES[index])
        ET.SubElement(joint, 'child', link=LINK_NAMES[index + 1])
        ET.SubElement(joint, 'origin', xyz=vector(joint_origins[index]), rpy=vector(joint_rotations[index]))
        ET.SubElement(joint, 'axis', xyz=vector(joint_axes[index]))
        lower, upper = JOINT_LIMITS_DEG[index]
        ET.SubElement(joint, 'limit', lower=f'{math.radians(lower):.12g}', upper=f'{math.radians(upper):.12g}',
                      velocity=f'{math.radians(JOINT_SPEEDS_DEG[index]):.12g}', effort='0')
    for parent, child in [('link_6', 'flange'), ('flange', 'tool0')]:
        ET.SubElement(robot, 'link', name=child)
        joint = ET.SubElement(robot, 'joint', name=f'{parent}_to_{child}', type='fixed')
        ET.SubElement(joint, 'parent', link=parent)
        ET.SubElement(joint, 'child', link=child)
        ET.SubElement(joint, 'origin', xyz='0 0 0', rpy='0 0 0')
    ET.indent(robot, space='  ')
    ET.ElementTree(robot).write(path, encoding='utf-8', xml_declaration=True)


def metadata(source_hash):
    return {
        'manufacturer': 'KUKA', 'model': 'KR 25 R3100-2', 'productSku': '469696',
        'ratedPayloadKg': 25, 'maximumPayloadKg': 33, 'nominalReachMm': 3100,
        'source': {'description': 'User supplied official KUKA CAD archive, V01', 'productUrl': PRODUCT_URL,
                   'stepSha256': source_hash, 'drawingNumber': '394.302-10.000.00-02', 'checkedDate': '2026-12-02'},
        'jointLimitsDeg': JOINT_LIMITS_DEG, 'jointVelocityDegPerSecond': JOINT_SPEEDS_DEG,
        'cadPoseDeg': CAD_POSE_DEG,
        'snapPoints': [
            {'id': 'base-mount', 'name': '底座中心', 'link': 'base_link', 'position': [0, 0, 0], 'rotation': [0, 0, 0]},
            {'id': 'flange', 'name': '六轴法兰', 'link': 'flange', 'position': [0, 0, 0], 'rotation': [0, 0, 0]}],
        'instanceDefaults': {
            'jointValues': {f'joint_{index + 1}': math.radians(angle) for index, angle in enumerate(CAD_POSE_DEG)},
            'linkLabels': dict(zip(LINK_NAMES + ['flange', 'tool0'],
                                   ['底座', 'A1 转台', 'A2 大臂', 'A3 肘部', 'A4 小臂', 'A5 腕部', 'A6 法兰盘', '安装法兰', '工具坐标系']))},
        'modelNotes': ['Joint origins measured from mating cylindrical faces in the supplied STEP; geometry is retained without reach scaling.',
                       'CAD pose is A1=0, A2=-90, A3=90, A4=0, A5=0, A6=0 degrees.',
                       'Joint ranges and speeds are from the matching official product page.',
                       'Collision meshes are per-link convex hulls. Mass, inertia and drive torques are not supplied; this is a kinematic simulation asset.']}


def build(step, output, body_cache=None):
    import cadquery as cq
    import trimesh

    source_hash = hashlib.sha256(step.read_bytes()).hexdigest()
    if source_hash != SOURCE_SHA256:
        raise ValueError('The source STEP hash does not match the supported official V01 file')
    if body_cache:
        bodies = [cq.Shape.importBrep(str(body_cache / f'body_{index}.brep')) for index in range(9)]
    else:
        bodies = list(cq.importers.importStep(str(step)).val())
    if len(bodies) != 9 or [len(body.Faces()) for body in bodies] != [70, 1644, 355, 2208, 2841, 228, 38, 742, 1136]:
        raise ValueError('STEP bodies do not match the supported KR 25 R3100-2 V01 model')
    output.mkdir(parents=True, exist_ok=True)
    mesh_report = []
    for index, (name, group_indices, origin) in enumerate(zip(LINK_NAMES, BODY_GROUPS, LINK_ORIGINS_MM)):
        body = cq.Compound.makeCompound([bodies[body_index] for body_index in group_indices])
        local = body.translate(tuple(-coordinate for coordinate in origin))
        if index == 6:
            local = local.rotate((0, 0, 0), (0, 1, 0), -90)
        target = output / f'{name}.stl'
        cq.exporters.export(local, str(target), exportType='STL', tolerance=.35, angularTolerance=.15)
        mesh = trimesh.load_mesh(target, process=False)
        if not len(mesh.faces) or not mesh.vertices.size:
            raise ValueError(f'Empty mesh: {name}')
        mesh.convex_hull.export(output / f'{name}_collision.stl')
        mesh_report.append({'link': name, 'sourceBodies': group_indices, 'sourceTriangles': len(mesh.faces), 'triangles': len(mesh.faces),
                            'boundsMm': mesh.bounds.tolist()})
        print(f'{name}: {len(mesh.faces):,} triangles', flush=True)
    write_urdf(output / 'kuka_kr25_r3100_2.urdf')
    data = metadata(source_hash)
    data['meshes'] = mesh_report
    (output / 'metadata.json').write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
    (output / 'SOURCE.md').write_text(
        '# KUKA KR 25 R3100-2\n\n'
        f'Converted from `{step.name}` in the official CAD ZIP supplied by the user.\n\n'
        f'STEP SHA-256: `{source_hash}`\n\n'
        f'Joint ranges, speeds and product identification: {PRODUCT_URL}\n\n'
        'The STEP contains nine top-level bodies, including the rotating column stored as a shell. '
        'All nine bodies are retained and grouped into the base and six moving links. '
        'Units: URDF metres/radians, STL millimetres with explicit 0.001 scale. '
        'The base is at the mounting plane, flange/tool0 Z points outward from axis 6.\n\n'
        'CAD mesh positions are preserved, including measured offsets. Nominal reach is a product specification, '
        'not a rescaling of the supplied CAD. Default pose: [0, -90, 90, 0, 0, 0] degrees. '
        'The URDF is generated locally, not an official KUKA URDF. '
        'This asset supplies kinematics and per-link convex collision envelopes; dynamic parameters are unavailable.\n',
        encoding='utf-8')
    optimize(output)


def optimize(output):
    import numpy as np
    import pymeshlab
    import trimesh

    metadata_path = output / 'metadata.json'
    data = json.loads(metadata_path.read_text(encoding='utf-8'))
    for item, budget in zip(data['meshes'], MESH_FACE_BUDGETS):
        target = output / f"{item['link']}.stl"
        original = trimesh.load_mesh(target, process=False)
        if len(original.faces) <= budget:
            continue
        mesh_set = pymeshlab.MeshSet()
        mesh_set.load_new_mesh(str(target))
        mesh_set.meshing_decimation_quadric_edge_collapse(
            targetfacenum=budget, preservenormal=True, preserveboundary=True, preservetopology=True)
        mesh_set.save_current_mesh(str(target), binary=True)
        mesh = trimesh.load_mesh(target, process=False)
        bound_error = float(np.max(np.abs(mesh.bounds - original.bounds)))
        if bound_error > .5:
            raise ValueError(f"Mesh simplification changed the bounds of {item['link']} by {bound_error} mm")
        item.update({'triangles': len(mesh.faces), 'boundsMm': mesh.bounds.tolist(), 'boundsChangeMm': bound_error})
        print(f"{item['link']}: simplified {len(original.faces):,} to {len(mesh.faces):,} triangles", flush=True)
    metadata_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')


def install(output, api_url):
    with urllib.request.urlopen(f'{api_url.rstrip("/")}/api/bootstrap', timeout=30) as response:
        assets = json.load(response)['assets']
    existing = next((asset for asset in assets if asset.get('name') == 'KUKA KR 25 R3100-2'
                     and asset.get('metadata', {}).get('source', {}).get('stepSha256') == SOURCE_SHA256), None)
    if existing:
        print(json.dumps({'installedAssetId': existing['id'], 'name': existing['name'], 'group': existing.get('group')}, ensure_ascii=False))
        return existing
    boundary = f'kr25-{uuid.uuid4().hex}'
    payload = bytearray()
    for field, value in [('name', 'KUKA KR 25 R3100-2'), ('unit', 'm')]:
        payload.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="{field}"\r\n\r\n{value}\r\n'.encode())
    for path in sorted(output.iterdir()):
        if path.suffix.lower() not in ('.urdf', '.stl', '.json', '.md'):
            continue
        payload.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="{path.name}"\r\nContent-Type: application/octet-stream\r\n\r\n'.encode())
        payload.extend(path.read_bytes())
        payload.extend(b'\r\n')
    payload.extend(f'--{boundary}--\r\n'.encode())
    request = urllib.request.Request(f'{api_url.rstrip("/")}/api/assets', data=payload,
                                     headers={'Content-Type': f'multipart/form-data; boundary={boundary}'})
    with urllib.request.urlopen(request, timeout=180) as response:
        asset = json.load(response)
    if asset.get('group') != 'arms' or len(asset.get('joints', [])) != 6:
        raise ValueError(f'Imported asset was not identified as a six-axis arm: {asset["id"]}')
    print(json.dumps({'installedAssetId': asset['id'], 'name': asset['name'], 'group': asset['group']}, ensure_ascii=False))
    return asset


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Convert the official KR 25 R3100-2 V01 STEP to an articulated URDF asset.')
    parser.add_argument('step', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--body-cache', type=Path)
    parser.add_argument('--optimize-only', action='store_true')
    parser.add_argument('--install', metavar='API_URL')
    arguments = parser.parse_args()
    if arguments.optimize_only:
        optimize(arguments.output)
    else:
        build(arguments.step, arguments.output, arguments.body_cache)
    if arguments.install:
        install(arguments.output, arguments.install)
