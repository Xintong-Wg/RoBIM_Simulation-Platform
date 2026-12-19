import shutil
import threading
from pathlib import Path

from server.packages import digest_file, install_package, process_package_skills, safe_relative_path
from server.workflow_library import WorkflowLibrary, read_document, write_document
from server.workflows import skills, validate_workflow

_install_lock = threading.RLock()


def declared_file(directory, manifest, name):
    if name not in {entry['path'] for entry in manifest['files']}:
        raise ValueError(f'包清单未声明文件 {name}')
    return directory / safe_relative_path(name)


def seed_workflows(directory, manifest, resources, available, validate_only=False):
    library = WorkflowLibrary(resources / 'workflows')
    templates = [read_document(declared_file(directory, manifest, path))
                 for path in manifest.get('workflowTemplates', [])]
    for workflow in templates:
        validate_workflow(workflow, available)
        if not workflow.get('id') or not workflow.get('version') or not workflow['nodes']:
            raise ValueError('工艺包流程必须提供稳定 ID、版本及工艺节点')
    if len({item['id'] for item in templates}) != len(templates):
        raise ValueError('工艺包流程 ID 重复')
    for workflow in templates:
        library.seed(workflow, manifest['id'], validate_only=validate_only)


def validate_scene_workflows(scene, resources, available, dependencies=None):
    references = scene.get('workflowRefs', [])
    library = WorkflowLibrary(resources / 'workflows')
    templates = {}
    if not references:
        raise ValueError('场景必须引用工艺包发布的流程版本')
    for reference in references:
        package_id = reference['packageId']
        version = reference['packageVersion']
        if dependencies is not None and not any(item['kind'] == 'process-package' and item['id'] == package_id and item.get('version') == version
                   for item in dependencies):
            raise ValueError(f'场景未声明工艺包依赖 {package_id}@{version}')
        workflow_id = reference['workflowId']
        source_dir = resources / 'packages/process-package' / package_id
        process_manifest = read_document(source_dir / 'robim-package.json')
        if not process_manifest or process_manifest['version'] != version:
            raise ValueError(f'请先安装工艺包 {package_id}@{version}')
        if reference.get('manifestSha256') and digest_file(source_dir / 'robim-package.json') != reference['manifestSha256']:
            raise ValueError(f'工艺包清单 SHA256 不匹配 {package_id}@{version}')
        from_package = [read_document(declared_file(source_dir, process_manifest, path))
                        for path in process_manifest.get('workflowTemplates', [])]
        published = next((item for item in from_package if item['id'] == workflow_id
                          and item['version'] == reference['workflowVersion']), None)
        if not published:
            raise ValueError(f'指定流程未由工艺包发布 {workflow_id}')
        workflow = library.version(workflow_id, reference['workflowVersion'])
        if workflow.get('sourcePackageId') != package_id:
            raise ValueError(f'流程 {workflow_id} 的来源工艺包不匹配')
        if {key: value for key, value in workflow.items() if key != 'sourcePackageId'} != published:
            raise ValueError(f'流程库版本与工艺包发布版本不同 {workflow_id}')
        validate_workflow(workflow, available)
        templates[workflow_id] = workflow
        bindings = scene.get('workflowBindings', {}).get(workflow_id, {})
        for node in workflow['nodes']:
            role = node['data'].get('bindingRole')
            if role and role not in bindings:
                raise ValueError(f'场景未绑定流程角色 {role}')

    registered = {item['runtimeType'] if 'runtimeType' in item else item['type'] for item in available}
    mapped = {}
    operations = scene.get('process', {}).get('operations', [])
    for operation in operations:
        workflow = templates.get(operation.get('workflowTemplateId'))
        if operation['type'] not in registered or not workflow or operation.get('workflowVersion') != workflow['version'] or not any(
                node['id'] == operation.get('workflowNodeId') and
                (node['data'].get('runtimeType') or node['data']['type']) == operation['type'] for node in workflow['nodes']):
            raise ValueError(f'场景工序未映射到已注册流程节点 {operation["id"]}')
        key = (operation['taskId'], operation['workpieceId'], workflow['id'])
        mapped.setdefault(key, set()).add(operation['workflowNodeId'])
    for (_, workpiece_id, workflow_id), actual in mapped.items():
        expected = {node['id'] for node in templates[workflow_id]['nodes'] if node['data']['type'] != 'decision'}
        if actual != expected:
            raise ValueError(f'工件 {workpiece_id} 的流程工序不完整 {workflow_id}')
    if {workflow_id for _, _, workflow_id in mapped} != set(templates):
        raise ValueError('场景有流程索引缺少已绑定的工序')


def install_scene(directory, manifest, resources, available, validate_only=False):
    scene = read_document(declared_file(directory, manifest, 'scene.json'))
    if scene.get('workflowRefs') != manifest['workflowRefs']:
        raise ValueError('场景流程索引与包清单不匹配')
    validate_scene_workflows(scene, resources, available, manifest['dependencies'])
    scene_id = scene['id']
    if not isinstance(scene_id, str) or not scene_id or not all(char in 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_' for char in scene_id):
        raise ValueError('场景 ID 无效')
    index = resources / 'assets.json'
    records = {asset['id']: asset for asset in read_document(index, [])}
    incoming = read_document(declared_file(directory, manifest, 'assets.json'))
    copies = []
    for asset in incoming:
        asset_id = asset['id']
        if safe_relative_path(asset_id).parts != (asset_id,):
            raise ValueError(f'设备 ID 无效 {asset_id}')
        for filename in asset['files']:
            source = declared_file(directory, manifest, f'assets/{asset_id}/{filename}')
            target = resources / 'assets' / asset_id / safe_relative_path(filename)
            if target.is_file() and digest_file(target) != digest_file(source):
                raise ValueError(f'同名设备模型有不同内容 {asset_id}/{filename}')
            copies.append((source, target))
        if asset_id in records and records[asset_id].get('urdf') != asset.get('urdf'):
            raise ValueError(f'同名设备定义有不同 URDF {asset_id}')
        records.setdefault(asset_id, asset)
    if validate_only:
        return scene_id
    for source, target in copies:
        if not target.exists():
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
    write_document(index, list(records.values()))
    path = resources / 'scenes' / f'{scene_id}.json'
    existing = read_document(path)
    if existing is None:
        write_document(path, scene)
    elif not existing.get('workflowRefs') and existing.get('process', {}).get('operations') == scene['process']['operations']:
        write_document(path, {**existing, 'workflowRefs': scene['workflowRefs'], 'workflowBindings': scene['workflowBindings']})
    return scene_id


def install_resources(source, resources, overwrite=False, plugin_root=None):
    resources = Path(resources).resolve()
    packages = resources / 'packages'
    def preflight(directory, manifest):
        if 'stationVersion' in manifest:
            raise ValueError('整站 ZIP 请从项目库的导入入口打开')
        registered = process_package_skills(packages)
        if manifest['kind'] == 'process-package':
            runtime_type = manifest.get('runtimeType') or manifest['id'].split('.')[-1]
            prospective = [{'type': runtime_type}] + registered
            seed_workflows(directory, manifest, resources, skills(plugin_root, extra=prospective), validate_only=True)
        if manifest['kind'] == 'scene-package' and 'workflowRefs' in manifest:
            install_scene(directory, manifest, resources, skills(plugin_root, extra=registered), validate_only=True)

    with _install_lock:
        manifest = install_package(source, packages, overwrite=overwrite, before_commit=preflight)
        directory = packages / manifest['kind'] / manifest['id']
        available = skills(plugin_root, extra=process_package_skills(packages))
        if manifest['kind'] == 'process-package':
            seed_workflows(directory, manifest, resources, available)
        if manifest['kind'] == 'scene-package' and 'workflowRefs' in manifest:
            manifest['sceneId'] = install_scene(directory, manifest, resources, available)
        return manifest
