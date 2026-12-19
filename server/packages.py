import hashlib
import json
import re
import shutil
import stat
import tempfile
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath


MANIFEST_NAME = 'robim-package.json'
SCHEMA_VERSION = 1
PLATFORM_CONTRACT_VERSION = 1
PLATFORM_CAPABILITIES = frozenset({
    'process-strategy-registry',
    'full-pose-ik',
    'workflow-library-v1',
    'process-package-workflows-v1',
    'urdf-joints-v1',
    'single-axis-motion',
    'dynamic-esm-plugins',
    'fixture-flip-v1',
    'station-zip-v1',
})
PACKAGE_KINDS = {'platform-master', 'process-package', 'device-asset', 'scene-package', 'project-bundle'}
PACKAGE_ID_PATTERN = re.compile(r'^[a-z0-9][a-z0-9._-]{1,79}$')
VERSION_PATTERN = re.compile(r'^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$')
RUNTIME_TYPE_PATTERN = re.compile(r'^[a-z][a-z0-9_-]{0,31}$')
SHA256_PATTERN = re.compile(r'^[0-9a-f]{64}$')


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')


def digest_bytes(data):
    return hashlib.sha256(data).hexdigest()


def digest_file(path):
    checksum = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            checksum.update(block)
    return checksum.hexdigest()


def reserved_component(name):
    return bool(re.fullmatch(r'(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?', name, re.I))


def safe_relative_path(name):
    if not isinstance(name, str) or not name or '\\' in name:
        raise ValueError(f'非法包内路径: {name}')
    relative = PurePosixPath(name)
    if relative.is_absolute() or '..' in relative.parts or ':' in name:
        raise ValueError(f'包内路径越界: {name}')
    return Path(*relative.parts)


def validate_manifest(manifest):
    if not isinstance(manifest, dict):
        raise ValueError('robim-package.json 必须是对象')
    if manifest.get('schemaVersion') != SCHEMA_VERSION:
        raise ValueError(f'不支持的包 schemaVersion: {manifest.get("schemaVersion")}')
    kind = manifest.get('kind')
    if kind not in PACKAGE_KINDS:
        raise ValueError(f'非法包类型 kind: {kind}')
    package_id = manifest.get('id')
    if not isinstance(package_id, str) or not PACKAGE_ID_PATTERN.match(package_id):
        raise ValueError(f'非法包 ID: {package_id}')
    version = manifest.get('version')
    if not isinstance(version, str) or not VERSION_PATTERN.match(version):
        raise ValueError(f'包版本必须为语义化版本（如 1.0.0）: {version}')
    if not isinstance(manifest.get('name'), str) or not manifest['name'].strip():
        raise ValueError(f'包 {package_id} 缺少 name')
    contract_version = manifest.get('contractVersion', 1)
    if not isinstance(contract_version, int) or isinstance(contract_version, bool) or contract_version < 1:
        raise ValueError(f'包 {package_id} 的 contractVersion 必须为正整数')
    capabilities = manifest.get('requiredCapabilities', [])
    if not isinstance(capabilities, list) or not all(isinstance(item, str) for item in capabilities):
        raise ValueError(f'包 {package_id} 的 requiredCapabilities 必须为字符串数组')
    dependencies = manifest.get('dependencies', [])
    if not isinstance(dependencies, list):
        raise ValueError(f'包 {package_id} 的 dependencies 必须为数组')
    for dependency in dependencies:
        if not isinstance(dependency, dict) or not PACKAGE_ID_PATTERN.match(str(dependency.get('id', ''))):
            raise ValueError(f'包 {package_id} 含非法依赖声明')
        if dependency.get('kind') not in PACKAGE_KINDS:
            raise ValueError(f'包 {package_id} 依赖 {dependency.get("id")} 缺少合法 kind')
    if kind == 'process-package':
        runtime_type = manifest.get('runtimeType') or package_id.split('.')[-1].replace('.', '-')
        if not RUNTIME_TYPE_PATTERN.match(str(runtime_type)) or runtime_type in {'decision', 'handling', 'cutting', 'camera', 'waiting', 'home', 'fixture_flip'}:
            raise ValueError(f'工艺包 {package_id} 的 runtimeType 非法或为保留类型: {runtime_type}')
        entry = manifest.get('entry', 'path.mjs')
        if not str(entry).endswith('.mjs'):
            raise ValueError(f'工艺包 {package_id} 的入口必须为纯 ESM .mjs 文件')
    if kind == 'device-asset' and not manifest.get('asset'):
        raise ValueError(f'设备资源包 {package_id} 缺少 asset 描述')
    files = manifest.get('files', [])
    if not isinstance(files, list):
        raise ValueError(f'包 {package_id} 的 files 必须为数组')
    seen = set()
    for item in files:
        if not isinstance(item, dict):
            raise ValueError(f'包 {package_id} 的文件条目无效')
        relative = safe_relative_path(item.get('path'))
        embedded = (kind == 'scene-package' and manifest.get('stationVersion') == 1 and
                    len(relative.parts) == 3 and relative.parts[0] == 'processes')
        if relative.as_posix() in seen or (relative.name == MANIFEST_NAME and not embedded):
            raise ValueError(f'包 {package_id} 文件重复或包含清单自身: {relative}')
        seen.add(relative.as_posix())
        if not isinstance(item.get('sha256'), str) or not SHA256_PATTERN.match(item['sha256']):
            raise ValueError(f'包 {package_id} 文件 {relative} 缺少有效 sha256')
    return manifest


def check_compatibility(manifest, contract_version=PLATFORM_CONTRACT_VERSION, capabilities=PLATFORM_CAPABILITIES):
    reasons = []
    required_contract = manifest.get('contractVersion', 1)
    if required_contract > contract_version:
        reasons.append(f'需要平台契约 v{required_contract}，当前母板为 v{contract_version}')
    missing = [item for item in manifest.get('requiredCapabilities', []) if item not in capabilities]
    if missing:
        reasons.append(f'母板缺少能力: {", ".join(missing)}')
    status = 'compatible' if not reasons else 'missing-capability' if missing and required_contract <= contract_version else 'incompatible'
    return {'status': status, 'reasons': reasons}


def verify_package_files(folder, manifest):
    folder = Path(folder)
    for item in manifest.get('files', []):
        target = folder / safe_relative_path(item['path'])
        if not target.is_file():
            raise ValueError(f'包文件缺失: {item["path"]}')
        if digest_file(target) != item['sha256']:
            raise ValueError(f'包文件校验失败（SHA256 不一致）: {item["path"]}')
    entry = manifest.get('entry')
    if manifest.get('kind') == 'process-package':
        entry_path = folder / safe_relative_path(entry or 'path.mjs')
        if not entry_path.is_file():
            raise ValueError(f'工艺包入口不存在: {entry}')


def build_manifest(folder, kind, package_id, name, version='1.0.0', **extra):
    folder = Path(folder)
    files = []
    for path in sorted(folder.rglob('*')):
        if path.is_file() and path.name != MANIFEST_NAME and '__pycache__' not in path.parts:
            files.append({'path': path.relative_to(folder).as_posix(), 'sha256': digest_file(path)})
    return {
        'schemaVersion': SCHEMA_VERSION,
        'kind': kind,
        'id': package_id,
        'name': name,
        'version': version,
        'contractVersion': PLATFORM_CONTRACT_VERSION,
        'createdAt': timestamp(),
        'files': files,
        **extra,
    }


def list_packages(packages_root):
    root = Path(packages_root)
    result = []
    if not root.exists():
        return result
    for manifest_path in sorted(root.glob(f'*/*/{MANIFEST_NAME}')):
        try:
            manifest = json.loads(manifest_path.read_text(encoding='utf-8-sig'))
            validate_manifest(manifest)
            compatibility = check_compatibility(manifest)
            if compatibility['status'] == 'compatible':
                try:
                    verify_package_files(manifest_path.parent, manifest)
                except ValueError as error:
                    compatibility = {'status': 'corrupted', 'reasons': [str(error)]}
            result.append({**manifest, **compatibility, 'directory': manifest_path.parent.as_posix()})
        except (ValueError, OSError) as error:
            result.append({'id': manifest_path.parent.name, 'kind': manifest_path.parent.parent.name,
                           'status': 'invalid', 'reasons': [str(error)], 'directory': manifest_path.parent.as_posix()})
    return result


def extract_package_zip(archive_path, destination):
    destination = Path(destination)
    with zipfile.ZipFile(archive_path) as archive:
        entries = archive.infolist()
        if len(entries) > 5000 or sum(entry.file_size for entry in entries) > 2 * 1024 ** 3:
            raise ValueError('包文件过多或解压体积超过 2 GB')
        for entry in entries:
            safe_relative_path(entry.filename)
            if stat.S_ISLNK(entry.external_attr >> 16):
                raise ValueError(f'包不接受符号链接: {entry.filename}')
        top_levels = {PurePosixPath(entry.filename).parts[0] for entry in entries if not entry.is_dir()}
        strip_root = len(top_levels) == 1 and all(
            entry.is_dir() or len(PurePosixPath(entry.filename).parts) > 1 for entry in entries
        )
        for entry in entries:
            parts = PurePosixPath(entry.filename).parts
            if strip_root:
                parts = parts[1:]
            if not parts or entry.is_dir():
                continue
            target = destination.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as incoming, target.open('wb') as outgoing:
                shutil.copyfileobj(incoming, outgoing)


def install_package(source, packages_root, overwrite=False, before_commit=None):
    source = Path(source).resolve()
    root = Path(packages_root).resolve()
    if not source.exists():
        raise ValueError(f'安装源不存在: {source}')
    with tempfile.TemporaryDirectory(prefix='robim-pkg-') as temporary:
        staging = Path(temporary) / 'payload'
        staging.mkdir()
        if source.is_dir():
            if not (source / MANIFEST_NAME).is_file():
                raise ValueError(f'目录缺少 {MANIFEST_NAME}: {source}')
            shutil.copytree(source, staging, dirs_exist_ok=True, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
        elif source.suffix.lower() == '.zip':
            extract_package_zip(source, staging)
        else:
            raise ValueError('安装源必须是包含 robim-package.json 的目录或 .zip 文件')
        manifest_path = staging / MANIFEST_NAME
        if not manifest_path.is_file():
            raise ValueError(f'包根目录缺少 {MANIFEST_NAME}')
        manifest = json.loads(manifest_path.read_text(encoding='utf-8-sig'))
        validate_manifest(manifest)
        compatibility = check_compatibility(manifest)
        if compatibility['status'] != 'compatible':
            raise ValueError('包与当前母板不兼容: ' + '；'.join(compatibility['reasons']))
        verify_package_files(staging, manifest)
        installed = list_packages(root)
        by_id = {item.get('id'): item for item in installed}
        for dependency in manifest.get('dependencies', []):
            existing = by_id.get(dependency['id'])
            if not existing or existing.get('status') != 'compatible':
                raise ValueError(f'缺少依赖包 {dependency["id"]}（{dependency["kind"]}），请先安装依赖')
            if dependency.get('version') and existing.get('version') != dependency['version']:
                raise ValueError(f'依赖 {dependency["id"]} 版本不匹配：需要 {dependency["version"]}，已安装 {existing.get("version")}')
        target = root / manifest['kind'] / manifest['id']
        if target.exists() and not overwrite:
            raise ValueError(f'包已安装: {manifest["id"]}；如需覆盖请加 overwrite')
        if before_commit is not None:
            before_commit(staging, manifest)
        if target.exists():
            shutil.rmtree(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(staging, target)
        return {**manifest, **compatibility}


def process_package_skills(packages_root):
    result = []
    for package in list_packages(packages_root):
        if package.get('kind') != 'process-package' or package.get('status') != 'compatible':
            continue
        runtime_type = package.get('runtimeType') or package['id'].split('.')[-1]
        result.append({
            'type': runtime_type,
            'runtimeType': runtime_type,
            'label': package['name'],
            'description': package.get('description', f'{package["name"]}工艺策略包'),
            'category': package.get('category', '工艺包'),
            'parameters': package.get('parameters', []),
            'packageId': package['id'],
            'packageVersion': package['version'],
        })
    return result


def new_package_id(prefix, name):
    slug = re.sub(r'[^a-z0-9]+', '-', str(name).lower()).strip('-') or 'package'
    return f'{prefix}.{slug}-{uuid.uuid4().hex[:6]}'
