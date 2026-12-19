import re
import shutil
import uuid
from pathlib import Path

from server.packages import (MANIFEST_NAME, check_compatibility, digest_file, process_package_skills,
                             reserved_component, validate_manifest, verify_package_files)
from server.resource_install import _install_lock, install_resources, validate_scene_workflows
from server.workflow_library import _library_lock, read_document, write_document
from server.workflows import skills


def identities(items, label):
    values = {item['id'] for item in items}
    if len(values) != len(items) or not all(isinstance(value, str) and value for value in values):
        raise ValueError(f'{label} ID 缺失或重复')
    return values


def validate_scene(scene, assets):
    if not re.fullmatch(r'[\w-]{1,100}', scene['id']) or reserved_component(scene['id']) or not scene['name'].strip():
        raise ValueError('场景 ID 或名称无效')
    identities(scene['instances'], '实例')
    process = scene['process']
    parts = identities(process['workpieces'], '测试零件')
    identities(process['tasks'], '仿真任务')
    tasks = {task['id']: set(task['workpieceIds']) for task in process['tasks']}
    operations = identities(process['operations'], '工序')
    if not tasks or any(ids - parts for ids in tasks.values()):
        raise ValueError('缺少任务或任务引用未知零件')
    for operation in process['operations']:
        if operation['workpieceId'] not in tasks.get(operation['taskId'], set()):
            raise ValueError(f'工序 {operation["id"]} 与任务、零件不匹配')
    trajectories = process.get('trajectories', {})
    if not isinstance(trajectories, dict) or set(trajectories) - operations:
        raise ValueError('轨迹引用了未知工序')
    used = {instance['assetId'] for instance in scene['instances']}
    used.update(part['meshAssetId'] for part in process['workpieces'] if part.get('meshAssetId'))
    missing = used - identities(assets, '设备或网格')
    if missing:
        raise ValueError(f'缺少设备或零件模型：{missing}')
    return {'id': scene['id'], 'name': scene['name'], 'instances': len(scene['instances']), 'tasks': len(tasks),
            'workpieces': len(parts), 'operations': len(operations), 'trajectories': len(trajectories)}


def stage_packages(payload, manifest, resources, staged, plugin_root, expected, changes):
    dependencies = manifest['dependencies']
    if identities(dependencies, '工艺包') != {ref['packageId'] for ref in manifest['workflowRefs']}:
        raise ValueError('流程与工艺包集合不一致')
    if (resources / 'workflows').exists():
        shutil.copytree(resources / 'workflows', staged / 'workflows')
    registered = {item['type']: item['packageId'] for item in process_package_skills(resources / 'packages')}
    packages = []
    for dependency in dependencies:
        identity = dependency['id']
        prefix = f'processes/{identity}'
        source = payload / prefix
        package = validate_manifest(read_document(source / MANIFEST_NAME))
        if (package['id'] != identity or package['kind'] != 'process-package' or dependency['kind'] != 'process-package'
                or dependency['version'] != package['version'] or dependency['manifestSha256'] != digest_file(source / MANIFEST_NAME)):
            raise ValueError(f'工艺依赖与内嵌包不一致：{identity}')
        runtime = package.get('runtimeType') or identity.split('.')[-1]
        if registered.setdefault(runtime, identity) != identity:
            raise ValueError(f'工艺组件类型已占用：{runtime}')
        expected.add(f'{prefix}/{MANIFEST_NAME}')
        expected.update(f'{prefix}/{item["path"]}' for item in package['files'])
        relative = Path('packages/process-package') / identity
        installed = resources / relative
        if installed.exists():
            if digest_file(installed / MANIFEST_NAME) != dependency['manifestSha256']:
                raise ValueError(f'已有同 ID 不同版本或内容的工艺包：{identity}，请先处理冲突')
            verify_package_files(installed, package)
        else:
            changes.append(relative)
        install_resources(source, staged, plugin_root=plugin_root)
        packages.append({'id': identity, 'version': package['version'], 'name': package['name'], 'reused': installed.exists()})
    for path in (staged / 'workflows').rglob('*.json'):
        relative = path.relative_to(staged)
        target = resources / relative
        if not target.exists() or digest_file(path) != digest_file(target):
            changes.append(relative)
    return packages


def stage_assets(payload, assets, resources, staged, expected, changes, declared):
    records = {asset['id']: asset for asset in read_document(resources / 'assets.json', [])}
    for asset in assets:
        identity = asset['id']
        if not re.fullmatch(r'[\w.-]+', identity) or identity.endswith('.') or reserved_component(identity):
            raise ValueError(f'设备 ID 无效：{identity}')
        current = records.get(identity)
        if current and (current.get('urdf') != asset.get('urdf') or current.get('joints') != asset.get('joints')
                        or not set(asset['files']).issubset(current['files'])):
            raise ValueError(f'同名设备定义不一致：{identity}')
        for filename in asset['files']:
            name = f'assets/{identity}/{filename}'
            if name not in declared or name in expected:
                raise ValueError(f'未声明的设备文件：{name}')
            expected.add(name)
            target = resources / name
            if target.exists():
                if digest_file(target) != digest_file(payload / name):
                    raise ValueError(f'同名设备模型内容不同：{name}')
            else:
                (staged / name).parent.mkdir(parents=True, exist_ok=True)
                (payload / name).replace(staged / name)
                changes.append(Path(name))
        records.setdefault(identity, asset)
    write_document(staged / 'assets.json', list(records.values()))
    changes.append(Path('assets.json'))


def commit(staged, resources, changes, backup):
    previous = staged.parent / 'previous'
    published = []
    saved = []
    try:
        for relative in changes:
            target = resources / relative
            if not target.resolve().is_relative_to(resources):
                raise ValueError('导入目标超出用户资源目录')
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                original = (backup if relative.parts[0] == 'scenes' else previous) / relative
                original.parent.mkdir(parents=True, exist_ok=True)
                target.replace(original)
                saved.append((original, target))
            (staged / relative).replace(target)
            published.append(relative)
    except Exception:
        for relative in reversed(published):
            (resources / relative).replace(staged / relative)
        for original, target in reversed(saved):
            original.replace(target)
        raise


def import_station(payload, archive, manifest, resources, plugin_root, conflict, trusted_sha256):
    try:
        return prepare_station(payload, archive, manifest, resources, plugin_root, conflict, trusted_sha256)
    except (KeyError, TypeError, AttributeError, IndexError, OSError) as error:
        raise ValueError(f'场景包结构或文件无效：{error}') from error


def prepare_station(payload, archive, manifest, resources, plugin_root, conflict, trusted_sha256):
    if (manifest['kind'] != 'scene-package' or manifest.get('stationVersion') != 1
            or 'station-zip-v1' not in manifest.get('requiredCapabilities', [])):
        raise ValueError('不支持的整站包格式或版本')
    reasons = check_compatibility(manifest)['reasons']
    if reasons:
        raise ValueError('；'.join(reasons))
    checksum = digest_file(archive)
    if conflict and trusted_sha256 != checksum:
        raise ValueError('请先预检并确认信任此整站包中的工艺代码')
    declared = {entry['path'] for entry in manifest['files']}
    actual = {path.relative_to(payload).as_posix() for path in payload.rglob('*') if path.is_file()}
    if actual != declared | {MANIFEST_NAME}:
        raise ValueError('ZIP 内容与 SHA256 清单不一致')
    verify_package_files(payload, manifest)
    scene = read_document(payload / 'scene.json')
    assets = read_document(payload / 'assets.json')
    if scene['workflowRefs'] != manifest['workflowRefs']:
        raise ValueError('场景流程索引与清单不一致')
    summary = validate_scene(scene, assets)
    staged = payload.parent / 'staged'
    expected = {'scene.json', 'assets.json'}
    changes = []
    with _install_lock, _library_lock:
        packages = stage_packages(payload, manifest, resources, staged, plugin_root, expected, changes)
        available = skills(plugin_root, extra=process_package_skills(staged / 'packages'))
        validate_scene_workflows(scene, staged, available, manifest['dependencies'])
        stage_assets(payload, assets, resources, staged, expected, changes, declared)
        if declared != expected:
            raise ValueError('整站包包含未引用或遗漏的文件')
        relative = Path('scenes') / f'{scene["id"]}.json'
        existing = (resources / relative).exists()
        result = {'kind': 'station', 'format': 'station-zip-v1', 'name': scene['name'], 'sha256': checksum,
                  'packages': packages, 'scenes': [summary], 'assets': len(assets), 'workflowRefs': scene['workflowRefs'],
                  'warnings': ['已存在相同 ID 的场景，请选择处理方式。'] if existing else [], 'backupPath': None}
        if not conflict:
            return result
        if existing and conflict == 'skip':
            summary['action'] = 'skipped'
            return result
        if existing and conflict == 'rename':
            scene['id'] = uuid.uuid4().hex
            scene['name'] += '（导入副本）'
            relative = Path('scenes') / f'{scene["id"]}.json'
        summary.update(id=scene['id'], name=scene['name'], action='overwritten' if existing and conflict == 'overwrite' else 'created')
        station = scene['process'].get('station', {})
        idle = {'state': 'idle', 'active': [], 'completed': [], 'skipped': [], 'waiting': [], 'waitingReasons': {}, 'elapsed': {}}
        if station != idle or (existing and conflict == 'rename'):
            scene['process']['station'] = idle
            write_document(staged / relative, scene)
        else:
            (staged / relative).parent.mkdir(parents=True, exist_ok=True)
            (payload / 'scene.json').replace(staged / relative)
        backup = resources / 'backups' / f'import-{uuid.uuid4().hex}'
        commit(staged, resources, changes + [relative], backup)
        if backup.exists():
            result['backupPath'] = str(backup)
        return result
