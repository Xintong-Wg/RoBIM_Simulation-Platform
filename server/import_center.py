from __future__ import annotations

import json
import shutil
import stat
import tempfile
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from server.packages import MANIFEST_NAME, reserved_component, safe_relative_path, validate_manifest

PROJECT_FORMAT = 'robim-project'
MAX_IMPORT_BYTES = 1024 * 1024 * 1024


def _timestamp():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def _safe_id(value):
    value = str(value or '').strip()
    cleaned = ''.join(char if char.isalnum() or char in '-_' else '-' for char in value).strip('-_')
    return cleaned[:100] or uuid.uuid4().hex[:12]


def _read_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def _write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f'{path.name}.{uuid.uuid4().hex}.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temporary.replace(path)


def _zip_entries(archive):
    entries = []
    seen = set()
    if len(archive.filelist) > 5000 or sum(item.file_size for item in archive.filelist) > 2 * MAX_IMPORT_BYTES:
        raise ValueError('ZIP 文件超过 5000 项或展开体积超过 2 GB')
    for info in archive.infolist():
        name = info.filename.rstrip('/')
        relative = safe_relative_path(name)
        if (relative.as_posix() != name or name.casefold() in seen or stat.S_ISLNK(info.external_attr >> 16)
                or info.flag_bits & 1 or any(part.endswith((' ', '.')) or reserved_component(part) for part in relative.parts)):
            raise ValueError(f'ZIP 路径重复、加密或不安全：{name}')
        seen.add(name.casefold())
        if info.is_dir():
            continue
        entries.append(info.filename)
    return entries


def _extract_safe(archive_path, destination):
    destination = Path(destination).resolve()
    with zipfile.ZipFile(archive_path) as archive:
        entries = _zip_entries(archive)
        for name in entries:
            target = (destination / safe_relative_path(name)).resolve()
            if destination not in target.parents:
                raise ValueError(f'包内路径越界: {name}')
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(name) as source, target.open('wb') as output:
                shutil.copyfileobj(source, output, length=1024 * 1024)
    return entries


def _scene_summary(scene, existing_assets, packages_root):
    if not isinstance(scene, dict) or not isinstance(scene.get('instances'), list):
        raise ValueError('场景 JSON 必须包含 instances 数组')
    scene_id = _safe_id(scene.get('id'))
    if not isinstance(scene.get('name'), str) or not scene['name'].strip():
        raise ValueError('场景缺少有效 name')
    warnings = []
    asset_ids = {item.get('assetId') for item in scene['instances'] if isinstance(item, dict)}
    missing_assets = sorted(item for item in asset_ids if item and item not in existing_assets)
    if missing_assets:
        warnings.append(f'缺少设备资源: {", ".join(missing_assets[:8])}')
    missing_packages = []
    for reference in scene.get('workflowRefs') or []:
        package_id = reference.get('packageId') if isinstance(reference, dict) else None
        if package_id and not (Path(packages_root) / 'process-package' / package_id / MANIFEST_NAME).is_file():
            missing_packages.append(package_id)
    if missing_packages:
        warnings.append(f'缺少工艺包: {", ".join(sorted(set(missing_packages))[:8])}')
    process = scene.get('process') or {}
    tasks = process.get('tasks') if isinstance(process, dict) else []
    trajectories = process.get('trajectories') if isinstance(process, dict) else {}
    if tasks or trajectories:
        warnings.append('仿真任务与轨迹将原样保留；若设备或工艺包版本不兼容，导入后请重新规划路径')
    return {'id': scene_id, 'name': scene['name'].strip(), 'instances': len(scene['instances']),
            'tasks': len(tasks) if isinstance(tasks, list) else 0, 'warnings': warnings}


def inspect_import(source_path, resources, plugin_root=None, *, station_conflict=None, trusted_sha256=''):
    source_path = Path(source_path)
    resources = Path(resources)
    existing_assets = set()
    catalog_path = resources / 'assets.json'
    if catalog_path.is_file():
        try:
            existing_assets = {item.get('id') for item in _read_json(catalog_path) if isinstance(item, dict)}
        except (OSError, json.JSONDecodeError):
            pass
    packages_root = resources / 'packages'
    if source_path.suffix.lower() == '.json':
        scene = _read_json(source_path)
        summary = _scene_summary(scene, existing_assets, packages_root)
        return {'kind': 'scene', 'format': 'scene-json', 'name': summary['name'], 'scenes': [summary], 'warnings': summary['warnings']}
    if source_path.suffix.lower() not in ('.zip', '.robim-project'):
        raise ValueError('支持场景 JSON、工艺包 ZIP 或项目 ZIP（.robim-project）')
    with zipfile.ZipFile(source_path) as archive:
        entries = _zip_entries(archive)
        names = set(entries)
        if MANIFEST_NAME in names:
            if archive.getinfo(MANIFEST_NAME).file_size > 4 * 1024 ** 2:
                raise ValueError('ZIP 清单过大')
            manifest = json.loads(archive.read(MANIFEST_NAME).decode('utf-8-sig'))
            validate_manifest(manifest)
            if 'stationVersion' in manifest or any(name.startswith('processes/') for name in names):
                from server.station_import import import_station
                parent = resources.resolve().parent
                if shutil.disk_usage(parent).free < sum(entry.file_size for entry in archive.filelist):
                    raise ValueError(f'资源库所在磁盘空间不足，请释放空间后重试：{parent}')
                with tempfile.TemporaryDirectory(prefix='robim-station-', dir=parent, ignore_cleanup_errors=True) as work:
                    payload = Path(work) / 'payload'
                    _extract_safe(source_path, payload)
                    return import_station(payload, source_path, manifest, resources.resolve(), plugin_root,
                                          station_conflict, trusted_sha256)
            return {'kind': 'package', 'format': manifest['kind'], 'name': manifest['name'],
                    'package': {'id': manifest['id'], 'name': manifest['name'], 'version': manifest['version'], 'kind': manifest['kind']}, 'warnings': []}
        project_manifest = None
        for candidate in ('manifest.json', 'project.json'):
            if candidate in names:
                project_manifest = json.loads(archive.read(candidate).decode('utf-8-sig'))
                break
        if project_manifest and project_manifest.get('format') not in (None, PROJECT_FORMAT):
            raise ValueError(f'不支持的项目包格式: {project_manifest.get("format")}')
        scene_names = [name for name in entries if name.lower().startswith('scenes/') and name.lower().endswith('.json')]
        if not scene_names:
            scene_names = [name for name in entries if name.lower().endswith('.scene.json')]
        scenes = []
        warnings = []
        for name in scene_names:
            try:
                summary = _scene_summary(json.loads(archive.read(name).decode('utf-8-sig')), existing_assets, packages_root)
                summary['file'] = name
                scenes.append(summary)
                warnings.extend(summary['warnings'])
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
                warnings.append(f'{name}: {error}')
        if not scenes and not project_manifest:
            raise ValueError('项目 ZIP 未找到 scenes/*.json，也不是有效工艺包')
        return {'kind': 'project', 'format': project_manifest.get('format', PROJECT_FORMAT) if project_manifest else PROJECT_FORMAT,
                'name': project_manifest.get('projectName', source_path.stem) if project_manifest else source_path.stem,
                'scenes': scenes, 'warnings': sorted(set(warnings))}


def _backup(path, backup_root):
    if not Path(path).is_file():
        return
    target = Path(backup_root) / Path(path).name
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(path, target)


def _unique_id(value, root):
    candidate = _safe_id(value)
    if not (Path(root) / f'{candidate}.json').exists():
        return candidate
    return f'{candidate}-{uuid.uuid4().hex[:8]}'


def _install_scene(scene, resources, conflict, backup_root, warnings):
    scenes_root = Path(resources) / 'scenes'
    scene_id = _safe_id(scene.get('id'))
    target = scenes_root / f'{scene_id}.json'
    existing = target.is_file()
    renamed = False
    if existing and conflict == 'skip':
        return {'id': scene_id, 'name': scene.get('name', scene_id), 'action': 'skipped'}
    if existing and conflict == 'rename':
        scene_id = _unique_id(scene_id, scenes_root)
        target = scenes_root / f'{scene_id}.json'
        scene = {**scene, 'id': scene_id, 'name': f"{scene.get('name', scene_id)}（导入副本）"}
        renamed = True
    if existing and conflict == 'overwrite':
        _backup(target, backup_root)
    scene = {**scene, 'id': scene_id, 'updatedAt': _timestamp(), 'importedAt': _timestamp()}
    _write_json(target, scene)
    return {'id': scene_id, 'name': scene.get('name', scene_id), 'action': 'overwritten' if existing and not renamed else 'created'}


def _import_bundle(extracted, resources, conflict, backup_root):
    resources = Path(resources)
    result = {'kind': 'project', 'scenes': [], 'assets': [], 'workflows': [], 'warnings': []}
    scene_files = sorted((extracted / 'scenes').glob('*.json')) if (extracted / 'scenes').is_dir() else []
    for path in scene_files:
        try:
            result['scenes'].append(_install_scene(_read_json(path), resources, conflict, backup_root / 'scenes', result['warnings']))
        except (OSError, json.JSONDecodeError, ValueError) as error:
            result['warnings'].append(f'{path.name}: {error}')
    assets_index = extracted / 'assets.json'
    if assets_index.is_file():
        try:
            incoming = _read_json(assets_index)
            current_path = resources / 'assets.json'
            current = _read_json(current_path) if current_path.is_file() else []
            records = {item.get('id'): item for item in current if isinstance(item, dict)}
            for asset in incoming:
                asset_id = _safe_id(asset.get('id'))
                source_dir = extracted / 'assets' / asset_id
                files = asset.get('files') or []
                if not source_dir.is_dir():
                    result['warnings'].append(f'设备资源 {asset_id} 缺少 assets/{asset_id} 文件夹')
                    continue
                if asset_id in records and conflict == 'skip':
                    result['assets'].append({'id': asset_id, 'action': 'skipped'})
                    continue
                destination = resources / 'assets' / asset_id
                if destination.exists() and conflict == 'overwrite':
                    _backup(destination, backup_root / 'assets')
                    shutil.rmtree(destination)
                elif destination.exists() and conflict == 'rename':
                    asset_id = _safe_id(f'{asset_id}-{uuid.uuid4().hex[:8]}')
                    destination = resources / 'assets' / asset_id
                    asset = {**asset, 'id': asset_id}
                destination.mkdir(parents=True, exist_ok=True)
                for filename in files:
                    source = source_dir / safe_relative_path(filename)
                    if not source.is_file():
                        raise ValueError(f'资源文件缺失: {asset_id}/{filename}')
                    target = destination / safe_relative_path(filename)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(source, target)
                records[asset_id] = asset
                result['assets'].append({'id': asset_id, 'action': 'created'})
            _write_json(current_path, list(records.values()))
        except (OSError, json.JSONDecodeError, ValueError) as error:
            result['warnings'].append(f'assets.json: {error}')
    workflow_dir = extracted / 'workflows'
    if workflow_dir.is_dir():
        target_dir = resources / 'workflows'
        for path in workflow_dir.glob('*.json'):
            try:
                workflow = _read_json(path)
                workflow_id = _safe_id(workflow.get('id'))
                if not workflow_id or not isinstance(workflow.get('nodes'), list):
                    raise ValueError('流程文件缺少 id 或 nodes')
                target = target_dir / f'{workflow_id}.json'
                if target.exists() and conflict == 'skip':
                    result['workflows'].append({'id': workflow_id, 'action': 'skipped'})
                    continue
                if target.exists() and conflict == 'overwrite':
                    _backup(target, backup_root / 'workflows')
                elif target.exists():
                    workflow = {**workflow, 'id': _safe_id(f'{workflow_id}-{uuid.uuid4().hex[:8]}')}
                    target = target_dir / f"{workflow['id']}.json"
                _write_json(target, workflow)
                result['workflows'].append({'id': workflow['id'], 'action': 'created'})
            except (OSError, json.JSONDecodeError, ValueError) as error:
                result['warnings'].append(f'workflow {path.name}: {error}')
    return result


def execute_import(source_path, resources, plugin_root, conflict='rename', package_installer=None, trusted_sha256=''):
    if conflict not in ('rename', 'overwrite', 'skip'):
        raise ValueError('冲突策略无效')
    source_path = Path(source_path)
    resources = Path(resources)
    backup_root = resources / 'backups' / f'import-{datetime.now().strftime("%Y%m%d-%H%M%S")}-{uuid.uuid4().hex[:6]}'
    inspection = inspect_import(source_path, resources, plugin_root, station_conflict=conflict, trusted_sha256=trusted_sha256)
    if inspection['kind'] == 'station':
        return inspection
    if inspection['kind'] == 'scene':
        scene = _read_json(source_path)
        result = {'kind': 'scene', 'scenes': [_install_scene(scene, resources, conflict, backup_root / 'scenes', [])], 'warnings': inspection.get('warnings', [])}
    elif inspection['kind'] == 'package':
        if inspection['package']['kind'] == 'project-bundle':
            with tempfile_directory() as extracted:
                _extract_safe(source_path, extracted)
                result = _import_bundle(extracted, resources, conflict, backup_root)
        else:
            if package_installer is None:
                raise ValueError('平台未配置工艺包安装器')
            manifest = package_installer(source_path, resources, overwrite=conflict == 'overwrite', plugin_root=plugin_root)
            result = {'kind': 'package', 'package': manifest, 'warnings': []}
    else:
        with tempfile_directory() as extracted:
            _extract_safe(source_path, extracted)
            result = _import_bundle(extracted, resources, conflict, backup_root)
    result['backupPath'] = str(backup_root) if backup_root.exists() else None
    return result


class tempfile_directory:
    def __enter__(self):
        import tempfile
        self.path = Path(tempfile.mkdtemp(prefix='robim-import-'))
        return self.path

    def __exit__(self, exc_type, exc, tb):
        shutil.rmtree(self.path, ignore_errors=True)

