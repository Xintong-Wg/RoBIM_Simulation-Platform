import hashlib
import json
import math
import struct
import uuid
from pathlib import Path


def surface_height(x, y, width, depth, shape, curvature_radius_mm=800, saddle_height_mm=40):
    if shape == 'flat':
        return 0.0
    if shape == 'saddle':
        amplitude = saddle_height_mm / 1000.0
        return amplitude * math.sin(math.pi * x / width) * math.cos(math.pi * y / depth)
    radius = max(0.05, curvature_radius_mm / 1000.0)
    clamped = max(-radius * 0.999, min(radius * 0.999, y))
    return radius - math.sqrt(radius * radius - clamped * clamped)


def panel_triangles(width, depth, thickness, shape, curvature_radius_mm=800, saddle_height_mm=40, nx=12, ny=12):
    def height(x, y):
        return surface_height(x, y, width, depth, shape, curvature_radius_mm, saddle_height_mm)
    triangles = []
    for ix in range(nx):
        x0, x1 = -width / 2 + width * ix / nx, -width / 2 + width * (ix + 1) / nx
        for iy in range(ny):
            y0, y1 = -depth / 2 + depth * iy / ny, -depth / 2 + depth * (iy + 1) / ny
            h00, h01 = thickness + height(x0, y0), thickness + height(x0, y1)
            h10, h11 = thickness + height(x1, y0), thickness + height(x1, y1)
            triangles.extend([
                ((x0, y0, h00), (x1, y0, h10), (x1, y1, h11)),
                ((x0, y0, h00), (x1, y1, h11), (x0, y1, h01)),
                ((x0, y1, 0), (x1, y1, 0), (x1, y0, 0)),
                ((x0, y1, 0), (x1, y0, 0), (x0, y0, 0)),
            ])
    for ix in range(nx):
        x0, x1 = -width / 2 + width * ix / nx, -width / 2 + width * (ix + 1) / nx
        for y in (-depth / 2, depth / 2):
            h0, h1 = thickness + height(x0, y), thickness + height(x1, y)
            triangles.extend([((x0, y, 0), (x1, y, h1), (x1, y, 0)), ((x0, y, 0), (x0, y, h0), (x1, y, h1))])
    for iy in range(ny):
        y0, y1 = -depth / 2 + depth * iy / ny, -depth / 2 + depth * (iy + 1) / ny
        for x in (-width / 2, width / 2):
            h0, h1 = thickness + height(x, y0), thickness + height(x, y1)
            triangles.extend([((x, y0, 0), (x, y1, 0), (x, y1, h1)), ((x, y0, 0), (x, y1, h1), (x, y0, h0))])
    return triangles


def write_binary_stl(path, triangles):
    def normal(a, b, c):
        ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
        vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
        nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
        length = math.sqrt(nx * nx + ny * ny + nz * nz) or 1.0
        return nx / length, ny / length, nz / length
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('wb') as stream:
        stream.write(b'RoBIM test workpiece mesh'.ljust(80, b'\0'))
        stream.write(struct.pack('<I', len(triangles)))
        for a, b, c in triangles:
            stream.write(struct.pack('<12fH', *normal(a, b, c), *a, *b, *c, 0))


def sha256_file(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def read_json(path, fallback=None):
    path = Path(path)
    return json.loads(path.read_text(encoding='utf-8-sig')) if path.exists() else fallback


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def ensure_test_part_asset(project, shape='cylinder', size_mm=(300, 240), thickness_mm=12,
                           curvature_radius_mm=800, saddle_height_mm=40):
    project = Path(project)
    width, depth = size_mm[0] / 1000.0, size_mm[1] / 1000.0
    thickness = thickness_mm / 1000.0
    shape_label = {'cylinder': '圆柱弧面', 'saddle': '马鞍双曲面', 'flat': '平面'}.get(shape, shape)
    asset_id = f'test-part-{shape}-r{int(curvature_radius_mm)}-{int(size_mm[0])}x{int(size_mm[1])}'
    file_name = f'{asset_id}.stl'
    asset_dir = project / 'resources/assets' / asset_id
    triangles = panel_triangles(width, depth, thickness, shape, curvature_radius_mm, saddle_height_mm)
    write_binary_stl(asset_dir / file_name, triangles)
    asset = {
        'id': asset_id, 'name': f'{shape_label}测试工件 {int(size_mm[0])}×{int(size_mm[1])}×{int(thickness_mm)}',
        'urdf': None, 'files': [file_name], 'unit': 'm', 'joints': [], 'links': ['body'],
        'category': '测试工件', 'isTestWorkpiece': True,
        'metadata': {'shape': shape, 'sizeMm': list(size_mm), 'thicknessMm': thickness_mm,
                     'curvatureRadiusMm': curvature_radius_mm, 'saddleHeightMm': saddle_height_mm},
    }
    assets_path = project / 'resources/assets.json'
    assets = {item['id']: item for item in read_json(assets_path, [])}
    assets[asset_id] = asset
    write_json(assets_path, sorted(assets.values(), key=lambda item: item['id']))
    groups_path = project / 'resources/asset-groups.json'
    groups = read_json(groups_path, {})
    groups[asset_id] = '测试工件'
    write_json(groups_path, groups)
    return asset


def create_test_workpieces(project, scene, count=4, shape='cylinder', size_mm=(0.3, 0.24), thickness_mm=0.012,
                           curvature_radius_mm=800, saddle_height_mm=40, origin=None, layout='row', spacing=None):
    project = Path(project)
    size_mm_int = (int(round(size_mm[0] * 1000)), int(round(size_mm[1] * 1000)))
    thickness_mm_int = int(round(thickness_mm * 1000))
    asset = ensure_test_part_asset(project, shape, size_mm_int, thickness_mm_int, curvature_radius_mm, saddle_height_mm)
    process = scene.setdefault('process', {})
    base = origin or [0.35, 0.0, 0.72]
    step_x, step_y = spacing or (0.9, size_mm[1] + 0.12)
    shape_label = {'cylinder': '圆柱弧面', 'saddle': '马鞍双曲面', 'flat': '平面'}.get(shape, shape)
    instances = [item for item in scene.setdefault('instances', []) if not item.get('isTestWorkpiece')]
    scene['instances'] = instances
    workpieces = []
    for index in range(count):
        row, col = (0, index) if layout == 'row' else divmod(index, 2)
        position = [round(base[0] + col * step_x, 6), round(base[1] + row * step_y, 6), base[2]]
        part_id = f'test-part-{index + 1}'
        instance_id = f'test-inst-{index + 1}'
        name = f'{shape_label}测试件 {index + 1}'
        surface = {'type': shape, 'curvatureRadiusMm': curvature_radius_mm, 'saddleHeightMm': saddle_height_mm,
                   'sizeMm': list(size_mm_int), 'thicknessMm': thickness_mm_int, 'standoffMm': 6}
        workpieces.append({
            'id': part_id, 'name': name, 'instanceId': instance_id, 'meshAssetId': asset['id'],
            'isTestPiece': True, 'surface': surface, 'position': position, 'rotation': [0, 0, 0],
            'size': [size_mm[0], size_mm[1]], 'thickness': thickness_mm, 'visible': True, 'contours': [],
        })
        instances.append({
            'id': instance_id, 'assetId': asset['id'], 'name': name, 'parentId': None, 'parentLink': None,
            'position': list(position), 'rotation': [0, 0, 0], 'jointValues': {}, 'state': 'idle',
            'isTestWorkpiece': True, 'workpieceId': part_id, 'snapDefaultsVersion': 1, 'snapPoints': [],
        })
    process['workpieces'] = workpieces
    tasks = process.setdefault('tasks', [])
    if not tasks:
        tasks.append({'id': 'task-default', 'name': '默认任务', 'workpieceIds': [], 'enabled': True})
    tasks[0]['workpieceIds'] = [part['id'] for part in workpieces]
    return workpieces


def build_test_parts_document(project, scene, assets):
    project = Path(project)
    assets_dir = project / 'assets' if (project / 'assets').is_dir() else project / 'resources/assets'
    asset_map = {asset['id']: asset for asset in assets}
    mesh_assets = []
    seen_assets = set()
    workpieces = []
    tasks = {task['id']: task for task in scene.get('process', {}).get('tasks', [])}
    trajectories = scene.get('process', {}).get('trajectories', {})
    operations_by_part = {}
    for operation in scene.get('process', {}).get('operations', []):
        operations_by_part.setdefault(operation.get('workpieceId'), []).append(operation)
    for index, part in enumerate(scene.get('process', {}).get('workpieces', []), start=1):
        asset_id = part.get('meshAssetId')
        asset = asset_map.get(asset_id)
        if asset and asset_id not in seen_assets:
            seen_assets.add(asset_id)
            for file_name in asset.get('files', []):
                file_path = assets_dir / asset_id / file_name
                if file_path.is_file():
                    mesh_assets.append({'assetId': asset_id, 'file': f'meshes/{asset_id}/{file_name}',
                                        'sourcePath': f'resources/assets/{asset_id}/{file_name}',
                                        'format': 'binary-stl', 'sha256': sha256_file(file_path)})
        surface = part.get('surface') or {}
        size = part.get('size') or [0, 0]
        geometry = {
            'shape': surface.get('type', 'flat'),
            'sizeMm': surface.get('sizeMm') or [round(size[0] * 1000, 3), round(size[1] * 1000, 3)],
            'thicknessMm': surface.get('thicknessMm', round((part.get('thickness') or 0) * 1000, 3)),
            'curvatureRadiusMm': surface.get('curvatureRadiusMm'),
            'saddleHeightMm': surface.get('saddleHeightMm'),
            'contourPointsMm': [[round(p[0] * 1000, 4), round(p[1] * 1000, 4)] for contour in part.get('contours', []) for p in contour.get('points', [])],
        }
        operations = []
        for operation in operations_by_part.get(part['id'], []):
            trajectory = trajectories.get(operation['id']) or {}
            operations.append({
                'id': operation['id'], 'type': operation['type'], 'name': operation.get('name'),
                'dependsOnIds': operation.get('dependsOnIds', []),
                'parameters': {key: value for key, value in operation.items() if key not in {
                    'id', 'taskId', 'workpieceId', 'type', 'name', 'robotId', 'robotSystemId', 'dependsOn', 'dependsOnIds', 'pickup', 'place',
                }},
                'poseConstraints': {
                    'tcpToleranceDeg': operation.get('tcpToleranceDeg'),
                    'flangeReferenceAngleDeg': operation.get('flangeReferenceAngleDeg'),
                    'flangeTiltLimitDeg': operation.get('flangeTiltLimitDeg'),
                    'tcpReferenceAngleDeg': operation.get('tcpReferenceAngleDeg'),
                    'tcpTiltLimitDeg': operation.get('tcpTiltLimitDeg'),
                },
                'trajectory': {'planned': bool(trajectory), 'pointCount': len(trajectory.get('points', [])),
                               'maxTiltDeg': trajectory.get('maxTiltDeg'), 'tcpToolName': trajectory.get('tcpToolName')},
            })
        position = part.get('position') or [0, 0, 0]
        workpieces.append({
            'index': index, 'id': part['id'], 'name': part['name'],
            'instanceId': part.get('instanceId'), 'meshAssetId': asset_id,
            'taskId': part.get('taskId') or next((tid for tid, task in tasks.items() if part['id'] in task.get('workpieceIds', [])), None),
            'geometry': geometry,
            'transform': {'position': position, 'positionMm': [round(value * 1000, 3) for value in position],
                          'rotationZyxRad': part.get('rotation') or [0, 0, 0]},
            'operations': operations,
        })
    return {
        'schemaVersion': 1, 'kind': 'robim-test-parts',
        'project': scene.get('name', ''), 'sceneId': scene['id'],
        'coordinateSystem': {'lengthUnit': 'm', 'processParamUnit': 'mm', 'angleUnit': 'rad', 'rotationOrder': 'ZYX', 'tcpWorkingAxis': '+Z'},
        'meshAssets': mesh_assets,
        'workpieces': workpieces,
    }
