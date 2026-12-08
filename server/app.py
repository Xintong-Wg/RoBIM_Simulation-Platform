import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import time
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.background import BackgroundTask

from server.urdf import (GANTRY_ID, GANTRY_MESHES, MARKER_ID, RAIL_ID, ensure_robot_base_snap,
                         export_scene, gantry_joints, parse_robot, rail_joints, read_joints, read_links,
                         read_urdf_file, read_urdf_systems, replace_step_references, safe_name)
from server.workflows import skills, validate_workflow
from server.workflow_library import WorkflowLibrary


APP_ROOT = Path(__file__).resolve().parent.parent
RESOURCE_ROOT = Path(os.environ.get('SCENE_LIBRARY_PATH') or APP_ROOT / 'resources').resolve()
ASSETS_ROOT = RESOURCE_ROOT / 'assets'
SCENES_ROOT = RESOURCE_ROOT / 'scenes'
EXPORTS_ROOT = RESOURCE_ROOT / 'exports'
UPLOADS_ROOT = RESOURCE_ROOT / '.uploads'
WORKFLOWS_ROOT = RESOURCE_ROOT / 'workflows'
SKILLS_ROOT = APP_ROOT / 'server' / 'skills'
CATALOG_PATH = RESOURCE_ROOT / 'assets.json'
GROUPS_PATH = RESOURCE_ROOT / 'asset-groups.json'
DELETED_PATH = RESOURCE_ROOT / 'deleted-assets.json'
MAX_UPLOAD_BYTES = 2 * 1024 ** 3
SNAP_TOLERANCE = max(4, min(64, int(os.environ.get('SNAP_PICK_TOLERANCE_PX') or 18)))
GROUP_IDS = {'arms', 'scene', 'tools'}
MARKER_ASSET = {'id': MARKER_ID, 'name': '标记组件', 'kind': 'marker-zone', 'files': [], 'links': ['body'],
                'metadata': {'defaultColor': '#e99754', 'states': {'idle': '#e99754'}}}

for folder in (ASSETS_ROOT, SCENES_ROOT, EXPORTS_ROOT, UPLOADS_ROOT, WORKFLOWS_ROOT, SKILLS_ROOT):
    folder.mkdir(parents=True, exist_ok=True)

app = FastAPI(title='RoBIM Scene Builder API')


def read_json(path, fallback):
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else fallback


def write_json(path, value):
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temporary.replace(path)


def default_group(asset):
    if asset['id'] == MARKER_ID:
        return 'tools'
    if len((asset.get('urdfSystems') or {}).get('systems') or []) > 1:
        return 'scene'
    if sum(joint.get('type') in ('revolute', 'continuous') for joint in asset.get('joints') or []) >= 4:
        return 'arms'
    return 'scene'


def catalog():
    groups = read_json(GROUPS_PATH, {})
    assets = [MARKER_ASSET] + [asset for asset in read_json(CATALOG_PATH, []) if asset.get('id') != MARKER_ID]
    return [{**asset, 'group': groups.get(asset['id']) if groups.get(asset['id']) in GROUP_IDS else default_group(asset)} for asset in assets]


def save_catalog(assets):
    write_json(CATALOG_PATH, [{key: value for key, value in asset.items() if key != 'group'}
                              for asset in assets if asset['id'] != MARKER_ID])


def scenes():
    return [read_json(path, {}) for path in SCENES_ROOT.glob('*.json')]


def scene_path(scene_id):
    return SCENES_ROOT / f'{safe_name(scene_id)}.json'


def safe_upload_name(value):
    return re.sub(r'^\.+', '', re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', Path(value).name)) or 'file'


def cad_python():
    configured = os.environ.get('CAD_PYTHON')
    candidates = [configured] if configured else [sys.executable, 'python', 'python3',
                  str(Path(os.environ.get('ProgramData', 'C:/ProgramData')) / 'miniconda3' / 'python.exe'),
                  str(Path(os.environ.get('USERPROFILE', '')) / 'miniconda3' / 'python.exe'),
                  str(Path(os.environ.get('USERPROFILE', '')) / 'anaconda3' / 'python.exe')]
    for candidate in candidates:
        try:
            result = subprocess.run([candidate, '-c', 'import cadquery'], stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, timeout=15)
            if result.returncode == 0:
                return candidate
        except (OSError, subprocess.TimeoutExpired):
            pass
    raise ValueError(f'CAD_PYTHON 指定的解释器无法导入 cadquery：{configured}' if configured else '未找到可导入 cadquery 的 Python；请安装 cadquery 或设置 CAD_PYTHON')


def run_cad_script(script, *arguments):
    try:
        result = subprocess.run([cad_python(), str(APP_ROOT / 'server' / script), *map(str, arguments)],
                                capture_output=True, text=True, timeout=1800)
    except subprocess.TimeoutExpired as error:
        raise ValueError('模型处理超过 30 分钟，请检查模型或提高服务器资源') from error
    if result.returncode:
        raise ValueError(result.stderr.strip()[-8000:] or f'模型处理进程退出：{result.returncode}')


def convert_step(source, target):
    run_cad_script('convert_step.py', source, target)
    if not target.exists():
        raise ValueError('STEP 转换未生成 STL')
    if target.stat().st_size <= 300 * 1024 ** 2:
        return False
    preview = target.with_name(target.name + '.preview.stl')
    try:
        run_cad_script('simplify_large_stl.py', target, preview)
        if not preview.exists() or preview.stat().st_size > 300 * 1024 ** 2:
            raise ValueError('轻量预览未能缩至 300 MB 以下')
        preview.replace(target)
        return True
    finally:
        preview.unlink(missing_ok=True)


async def save_upload(file, target):
    total = 0
    with target.open('wb') as output:
        while chunk := await file.read(8 * 1024 ** 2):
            total += len(chunk)
            if total > MAX_UPLOAD_BYTES:
                raise HTTPException(413, '单个文件超过 2 GB 上传限制')
            output.write(chunk)


def seed_assets():
    if os.environ.get('SCENE_SKIP_SEED') == '1':
        return
    deleted = set(read_json(DELETED_PATH, []))
    assets = catalog()
    existing = {asset['id'] for asset in assets}
    def add(asset):
        if asset['id'] not in deleted and asset['id'] not in existing:
            assets.append(asset)
            existing.add(asset['id'])
    source = APP_ROOT.parent / 'rgv_description'
    if (source / 'urdf' / 'rgv.urdf').exists() and 'rgv-2-axis' not in deleted and 'rgv-2-axis' not in existing:
        destination = ASSETS_ROOT / 'rgv-2-axis'
        destination.mkdir(exist_ok=True)
        files = ['rgv.urdf', 'rgv_rail.stl', 'rgv_carriage.stl', 'rgv_transfer.stl']
        shutil.copyfile(source / 'urdf' / files[0], destination / files[0])
        for name in files[1:]:
            shutil.copyfile(source / 'meshes' / name, destination / name)
        add({'id': 'rgv-2-axis', 'name': 'RGV 双轴总成', 'urdf': files[0], 'files': files, 'unit': 'mm',
             'joints': read_joints((destination / files[0]).read_text(encoding='utf-8')),
             'metadata': {'defaultColor': '#8b98a2', 'states': {'idle': '#8b98a2', 'running': '#e99022', 'fault': '#dd5555'},
                          'snapPoints': [{'id': 'rail-end', 'name': '地轨零位', 'position': [4.91, 14.245, .27], 'rotation': [0, 0, 0]}]}})
    if (source / 'meshes' / 'rgv_rail.stl').exists() and 'rgv-rail-2' not in deleted and 'rgv-rail-2' not in existing:
        destination = ASSETS_ROOT / 'rgv-rail-2'
        destination.mkdir(exist_ok=True)
        shutil.copyfile(source / 'meshes' / 'rgv_rail.stl', destination / 'rgv_rail.stl')
        add({'id': 'rgv-rail-2', 'name': 'RGV 地轨', 'urdf': None, 'files': ['rgv_rail.stl'], 'unit': 'mm', 'joints': [],
             'metadata': {'defaultColor': '#727d84', 'snapPoints': []}})
    for asset_id, folder, filename, name in [
        ('abb-irb4600-40-255', 'abb_irb4600_description', 'irb4600_40_255.urdf', 'ABB IRB 4600-40/2.55'),
        ('abb-irb6740-310-280', 'abb_irb6740_description', 'irb6740_310_280.urdf', 'ABB IRB 6740-310/2.80')]:
        source = APP_ROOT.parent / folder
        if not (source / 'urdf' / filename).exists() or asset_id in deleted or asset_id in existing:
            continue
        destination = ASSETS_ROOT / asset_id
        destination.mkdir(exist_ok=True)
        files = [filename]
        shutil.copyfile(source / 'urdf' / filename, destination / filename)
        for subfolder, suffixes in [('meshes', ('.stl',)), ('step', ('.step', '.stp'))]:
            for path in (source / subfolder).iterdir():
                if path.suffix.lower() in suffixes:
                    shutil.copyfile(path, destination / path.name)
                    files.append(path.name)
        add({'id': asset_id, 'name': name, 'urdf': filename, 'files': files, 'unit': 'mm',
             'joints': read_joints((destination / filename).read_text(encoding='utf-8')),
             'metadata': {'defaultColor': '#e56b24', 'states': {'idle': '#e56b24', 'running': '#f19a24', 'fault': '#c94343'},
                          'snapPoints': [{'id': 'base-mount', 'name': '底座中心', 'position': [0, 0, 0], 'rotation': [0, 0, 0]},
                                         {'id': 'flange', 'name': '法兰中心', 'link': 'flange', 'position': [0, 0, 0], 'rotation': [0, 0, 0]}]}})
    add({'id': RAIL_ID, 'name': '参数化地轨', 'kind': 'parametric-rail', 'urdf': None, 'files': [], 'unit': 'm',
         'joints': rail_joints(), 'metadata': {'defaultColor': '#687781', 'snapPoints': [
             {'id': f'base-{index}-top', 'name': f'底座 {index} 顶部中心', 'link': f'base_{index}',
              'position': [0, 0, .2], 'rotation': [0, 0, 0]} for index in range(1, 2)]}})
    gantry_source = Path('D:/大界/project/【坡口切割】招商/场景搭建/龙门/web_urdf_龙门')
    if all((gantry_source / mesh).exists() for mesh in GANTRY_MESHES.values()) and GANTRY_ID not in deleted and GANTRY_ID not in existing:
        destination = ASSETS_ROOT / GANTRY_ID
        destination.mkdir(exist_ok=True)
        for mesh in GANTRY_MESHES.values():
            shutil.copyfile(gantry_source / mesh, destination / mesh)
        add({'id': GANTRY_ID, 'name': '参数化龙门导轨', 'kind': 'parametric-gantry', 'urdf': None,
             'files': list(GANTRY_MESHES.values()), 'unit': 'mm', 'joints': gantry_joints(),
             'links': ['gantry_base', 'gantry_carriage', 'gantry_slider'],
             'metadata': {'defaultColor': '#89939e', 'snapPoints': [
                 {'id': 'gantry-base', 'name': '龙门底座', 'link': 'gantry_base', 'position': [0, 0, 0], 'rotation': [0, 0, 0]},
                 {'id': 'gantry-tool', 'name': '横向滑台安装点', 'link': 'gantry_slider', 'position': [0, 0, 0], 'rotation': [0, 0, 0]}]}})
    changed = len(assets) != len(catalog())
    for asset in assets:
        if not asset.get('urdf'):
            continue
        source = read_urdf_file(ASSETS_ROOT / asset['id'] / asset['urdf'])
        if 'joints' not in asset:
            asset['joints'] = read_joints(source)
            changed = True
        if not asset.get('links'):
            asset['links'] = read_links(source)
            changed = True
        if (asset.get('urdfSystems') or {}).get('version') != 1:
            asset['urdfSystems'] = read_urdf_systems(source)
            changed = True
        changed = ensure_robot_base_snap(asset) or changed
    if changed:
        save_catalog(assets)


@app.exception_handler(ValueError)
async def value_error_handler(_request, error):
    return JSONResponse(status_code=400, content={'error': str(error)})


@app.exception_handler(HTTPException)
async def http_error_handler(_request, error):
    return JSONResponse(status_code=error.status_code, content={'error': error.detail})


@app.get('/api/bootstrap')
def bootstrap():
    return {'assets': catalog(), 'scenes': scenes(), 'libraryPath': str(RESOURCE_ROOT), 'assetPath': str(ASSETS_ROOT),
            'projectPath': str(SCENES_ROOT), 'snapPickTolerancePx': SNAP_TOLERANCE, 'backend': 'python'}


@app.get('/api/workflow-skills')
def workflow_skills():
    return skills(SKILLS_ROOT)


@app.get('/api/workflows')
def list_workflows():
    return WorkflowLibrary(WORKFLOWS_ROOT).workflows()


@app.get('/api/workflow-library')
def workflow_library():
    return WorkflowLibrary(WORKFLOWS_ROOT).snapshot()


@app.get('/api/workflow-library/index')
def workflow_library_index():
    return WorkflowLibrary(WORKFLOWS_ROOT).index()


@app.post('/api/workflow-folders', status_code=201)
def create_workflow_folder(body: dict):
    return WorkflowLibrary(WORKFLOWS_ROOT).save_folder(body)


@app.patch('/api/workflow-folders/{folder_id}')
def update_workflow_folder(folder_id: str, body: dict):
    return WorkflowLibrary(WORKFLOWS_ROOT).save_folder(body, folder_id)


@app.delete('/api/workflow-folders/{folder_id}', status_code=204)
def delete_workflow_folder(folder_id: str):
    WorkflowLibrary(WORKFLOWS_ROOT).delete_folder(folder_id)


@app.get('/api/workflows/{template_id}/versions')
def workflow_versions(template_id: str):
    return WorkflowLibrary(WORKFLOWS_ROOT).versions(template_id)


@app.get('/api/workflows/{template_id}/versions/{version}')
def workflow_version(template_id: str, version: int):
    return WorkflowLibrary(WORKFLOWS_ROOT).version(template_id, version)


@app.patch('/api/workflows/{template_id}/location')
def move_workflow(template_id: str, body: dict):
    return WorkflowLibrary(WORKFLOWS_ROOT).move_workflow(template_id, body)


@app.post('/api/workflows', status_code=201)
def create_workflow(workflow: dict):
    validate_workflow(workflow, skills(SKILLS_ROOT))
    return WorkflowLibrary(WORKFLOWS_ROOT).save(workflow)


@app.put('/api/workflows/{template_id}')
def save_workflow(template_id: str, workflow: dict):
    validate_workflow(workflow, skills(SKILLS_ROOT))
    return WorkflowLibrary(WORKFLOWS_ROOT).save(workflow, template_id)


@app.delete('/api/workflows/{template_id}', status_code=204)
def delete_workflow(template_id: str):
    WorkflowLibrary(WORKFLOWS_ROOT).delete_workflow(template_id)


@app.post('/api/assets', status_code=201)
async def create_asset(files: list[UploadFile] = File(...), name: str = Form(''), unit: str = Form('mm')):
    if not files or len(files) > 100:
        raise ValueError('请选择 URDF、STL、STEP 或 JSON 文件，最多 100 个')
    asset_id = 'asset-' + uuid.uuid4().hex[:8]
    destination = ASSETS_ROOT / asset_id
    destination.mkdir()
    try:
        names = []
        replacements = {}
        simplified = False
        for file in files:
            filename = safe_upload_name(file.filename or '')
            if filename in names:
                raise ValueError(f'文件名重复：{filename}')
            await save_upload(file, destination / filename)
            names.append(filename)
        for filename in names[:]:
            if not filename.lower().endswith(('.step', '.stp')):
                continue
            generated = Path(filename).stem + '.stl'
            if generated in names:
                raise ValueError(f'STEP 转换目标与已有文件重名：{generated}')
            try:
                simplified = await asyncio.to_thread(convert_step, destination / filename, destination / generated) or simplified
            except ValueError as error:
                raise ValueError(f'STEP 转换失败：{filename}。{error}') from error
            names.append(generated)
            replacements[filename.lower()] = generated
        urdf = next((filename for filename in names if filename.lower().endswith('.urdf')), None)
        meshes = [filename for filename in names if filename.lower().endswith('.stl')]
        if not urdf and not meshes:
            raise ValueError('至少需要一个 URDF 或网格文件')
        metadata_file = next((filename for filename in names if filename.lower().endswith('.json')), None)
        metadata = read_json(destination / metadata_file, {}) if metadata_file else {}
        if urdf:
            source = read_urdf_file(destination / urdf)
            if replacements:
                (destination / (urdf + '.source')).write_text(source, encoding='utf-8')
                names.append(urdf + '.source')
                source = replace_step_references(source, replacements)
            parse_robot(source)
            (destination / urdf).write_text(source, encoding='utf-8')
        else:
            source = None
        asset = {'id': asset_id, 'name': (name or urdf or meshes[0])[:100], 'urdf': urdf, 'files': names,
                 'unit': 'm' if unit == 'm' else 'mm', 'joints': read_joints(source) if source else [],
                 'links': read_links(source) if source else ['body'], 'urdfSystems': read_urdf_systems(source) if source else None,
                 'metadata': metadata, 'previewSimplified': simplified}
        ensure_robot_base_snap(asset)
        asset['group'] = default_group(asset)
        save_catalog(catalog() + [asset])
        return asset
    except Exception:
        shutil.rmtree(destination, ignore_errors=True)
        raise


@app.post('/api/simplify/convert-step')
async def simplify_step(file: UploadFile = File(...)):
    if not (file.filename or '').lower().endswith(('.step', '.stp')):
        raise ValueError('请选择 STEP 或 STP 文件')
    source = UPLOADS_ROOT / (uuid.uuid4().hex + Path(file.filename).suffix)
    target = UPLOADS_ROOT / (uuid.uuid4().hex + '.stl')
    try:
        await save_upload(file, source)
        simplified = await asyncio.to_thread(convert_step, source, target)
        return FileResponse(target, media_type='model/stl', headers={'X-Preview-Simplified': '1'} if simplified else {},
                            background=BackgroundTask(lambda: (source.unlink(missing_ok=True), target.unlink(missing_ok=True))))
    except Exception as error:
        source.unlink(missing_ok=True)
        target.unlink(missing_ok=True)
        raise ValueError(f'STEP 转换失败：{error}') from error


@app.get('/api/assets/{asset_id}/files/{filename}')
def asset_file(asset_id: str, filename: str):
    asset = next((item for item in catalog() if item['id'] == asset_id), None)
    if not asset or filename not in asset['files']:
        raise HTTPException(404, '资源文件不存在')
    target = ASSETS_ROOT / asset_id / filename
    if not target.is_file() or target.resolve().parent != (ASSETS_ROOT / asset_id).resolve():
        raise HTTPException(404, '资源文件不存在')
    return FileResponse(target)


@app.patch('/api/assets/{asset_id}/group')
def update_asset_group(asset_id: str, body: dict):
    asset = next((item for item in catalog() if item['id'] == asset_id), None)
    if not asset:
        raise HTTPException(404, '资源不存在')
    group = body.get('group')
    if group not in GROUP_IDS:
        raise ValueError('无效的资源分组')
    groups = read_json(GROUPS_PATH, {})
    if group == default_group(asset):
        groups.pop(asset_id, None)
    else:
        groups[asset_id] = group
    write_json(GROUPS_PATH, groups)
    return {**asset, 'group': group}


@app.delete('/api/assets/{asset_id}', status_code=204)
def delete_asset(asset_id: str):
    assets = catalog()
    asset = next((item for item in assets if item['id'] == asset_id), None)
    if not asset:
        raise HTTPException(404, '资源不存在')
    if asset_id == MARKER_ID:
        raise ValueError('内置标记组件不可删除')
    used_by = next((scene for scene in scenes() if any(item.get('assetId') == asset_id for item in scene.get('instances', []))), None)
    if used_by:
        raise HTTPException(409, f"资源仍被项目「{used_by['name']}」使用，请先移除相关组件或项目")
    shutil.rmtree(ASSETS_ROOT / asset_id, ignore_errors=True)
    save_catalog([item for item in assets if item['id'] != asset_id])
    groups = read_json(GROUPS_PATH, {})
    groups.pop(asset_id, None)
    write_json(GROUPS_PATH, groups)
    deleted = read_json(DELETED_PATH, [])
    if asset_id not in deleted:
        write_json(DELETED_PATH, deleted + [asset_id])


@app.put('/api/scenes/{scene_id}')
def save_scene(scene_id: str, scene: dict):
    if scene.get('id') != scene_id or not isinstance(scene.get('instances'), list):
        raise ValueError('场景数据格式错误')
    expected_updated_at = scene.pop('expectedUpdatedAt', None)
    if expected_updated_at is not None and read_json(scene_path(scene_id), {}).get('updatedAt') != expected_updated_at:
        raise HTTPException(409, '目标场景已更新，请重新打开下发弹窗后再试')
    scene['name'] = scene.get('name', '').strip() if isinstance(scene.get('name'), str) else ''
    scene['description'] = scene.get('description', '').strip() if isinstance(scene.get('description'), str) else ''
    if not scene['name'] or len(scene['name']) > 100 or len(scene['description']) > 1000:
        raise ValueError('项目名称或描述长度无效')
    scene['updatedAt'] = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    write_json(scene_path(scene_id), scene)
    return scene


@app.delete('/api/scenes/{scene_id}', status_code=204)
def delete_scene(scene_id: str):
    target = scene_path(scene_id)
    if not target.exists():
        raise HTTPException(404, '项目不存在')
    target.unlink()


@app.post('/api/export/{scene_id}')
def create_export(scene_id: str):
    source = scene_path(scene_id)
    if not source.exists():
        raise HTTPException(404, '项目不存在')
    scene = read_json(source, {})
    name = f"{safe_name(scene.get('name'))}-{int(time.time() * 1000)}"
    destination = EXPORTS_ROOT / name
    (destination / 'urdf').mkdir(parents=True)
    (destination / 'meshes').mkdir()
    assets = catalog()
    export_scene(scene, assets, RESOURCE_ROOT, destination)
    selected = {instance['assetId'] for instance in scene['instances']}
    write_json(destination / 'scene.json', {'scene': scene, 'assets': [asset for asset in assets if asset['id'] in selected]})
    with zipfile.ZipFile(EXPORTS_ROOT / f'{name}.zip', 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=3) as archive:
        for folder in ('urdf', 'meshes'):
            for path in (destination / folder).iterdir():
                archive.write(path, f'scene_export/{folder}/{path.name}')
        for filename in ('package.xml', 'CMakeLists.txt', 'scene.json', 'initial_joint_states.json'):
            archive.write(destination / filename, f'scene_export/{filename}')
    return {'downloadUrl': f'/api/exports/{name}'}


@app.get('/api/exports/{name}')
def download_export(name: str):
    target = EXPORTS_ROOT / f'{name}.zip'
    if safe_name(name) != name or not target.is_file():
        raise HTTPException(404, '导出包不存在')
    return FileResponse(target, filename=target.name)


DIST_ROOT = APP_ROOT / 'dist'
if DIST_ROOT.exists():
    app.mount('/assets', StaticFiles(directory=DIST_ROOT / 'assets'), name='static-assets')


@app.get('/{path:path}')
def frontend(path: str):
    if path.startswith('api/'):
        raise HTTPException(404, '接口不存在')
    target = (DIST_ROOT / path).resolve()
    if target.is_file() and DIST_ROOT.resolve() in target.parents:
        return FileResponse(target)
    index = DIST_ROOT / 'index.html'
    if index.exists():
        return FileResponse(index)
    raise HTTPException(404, '前端尚未构建')


seed_assets()
