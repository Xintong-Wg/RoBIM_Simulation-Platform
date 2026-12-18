import copy
import json
import shutil
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException

from server.workflows import template_path


_library_lock = threading.RLock()


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def read_document(path, fallback=None):
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else copy.deepcopy(fallback)


def write_document(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f'{path.name}.{uuid.uuid4().hex}.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temporary.replace(path)


def library_name(value):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > 100:
        raise ValueError('名称不能为空，且不能超过 100 个字符')
    return value.strip()


class WorkflowLibrary:
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.metadata_path = self.root / 'library.json'

    def metadata(self):
        return read_document(self.metadata_path, {'schemaVersion': 1, 'folders': [], 'placements': {}})

    def head(self, workflow_id):
        value = read_document(template_path(self.root, workflow_id))
        if not isinstance(value, dict) or value.get('id') != workflow_id or not isinstance(value.get('nodes'), list):
            raise HTTPException(404, '流程不存在')
        return value

    def version_path(self, workflow_id, version):
        template_path(self.root, workflow_id)
        if not isinstance(version, int) or isinstance(version, bool) or version < 1:
            raise ValueError('流程版本无效')
        return self.root / 'versions' / workflow_id / f'{version}.json'

    def archive(self, workflow):
        path = self.version_path(workflow['id'], workflow.get('version', 1))
        if not path.exists():
            write_document(path, workflow)

    def workflows(self):
        with _library_lock:
            placements = self.metadata()['placements']
            result = []
            for path in sorted(self.root.glob('*.json')):
                if path.name == 'library.json':
                    continue
                value = read_document(path)
                if not isinstance(value, dict) or not value.get('id') or 'nodes' not in value:
                    continue
                self.archive(value)
                result.append({**value, 'folderId': placements.get(value['id'], {}).get('folderId')})
            return result

    def version(self, workflow_id, version):
        with _library_lock:
            self.archive(self.head(workflow_id))
            value = read_document(self.version_path(workflow_id, version))
            if value is None:
                raise HTTPException(404, '该历史版本不存在；旧流程仅保留迁移时已有的版本')
            return value

    def versions(self, workflow_id):
        with _library_lock:
            self.archive(self.head(workflow_id))
            values = [read_document(path) for path in (self.root / 'versions' / workflow_id).glob('*.json')]
            return sorted(values, key=lambda value: value['version'], reverse=True)

    def folder_exists(self, folder_id, metadata):
        if folder_id is not None and not any(folder['id'] == folder_id for folder in metadata['folders']):
            raise ValueError('目标文件夹不存在')

    def seed(self, workflow, package_id, validate_only=False):
        with _library_lock:
            identity = workflow['id']
            current = template_path(self.root, identity)
            version = self.version_path(identity, workflow['version'])
            document = {**workflow, 'name': library_name(workflow.get('name')), 'sourcePackageId': package_id}
            archived = read_document(version)
            if archived is not None and archived != document:
                raise ValueError(f'流程 {identity} v{workflow["version"]} 已存在且内容不同')
            if current.exists():
                if self.head(identity).get('sourcePackageId') != package_id:
                    raise ValueError(f'流程 ID {identity} 与现有流程冲突')
                if not validate_only:
                    self.archive(document)
                return
            if validate_only:
                return
            metadata = self.metadata()
            folder_name = '已安装工艺包'
            folder = next((item for item in metadata['folders'] if item['name'] == folder_name and item.get('parentId') is None), None)
            if folder is None:
                folder = self.save_folder({'name': folder_name})
                metadata = self.metadata()
            metadata['placements'][identity] = {'folderId': folder['id']}
            self.archive(document)
            write_document(self.metadata_path, metadata)
            write_document(current, document)

    def save(self, workflow, workflow_id=None):
        with _library_lock:
            metadata = self.metadata()
            folder_id = workflow.get('folderId', metadata['placements'].get(workflow_id, {}).get('folderId'))
            self.folder_exists(folder_id, metadata)
            previous = self.head(workflow_id) if workflow_id else None
            if previous and workflow.get('expectedVersion') is not None and workflow['expectedVersion'] != previous['version']:
                raise HTTPException(409, '流程已有新版本，请刷新流程库后再保存')
            if previous:
                self.archive(previous)
            identity = workflow_id or uuid.uuid4().hex[:12]
            value = {key: copy.deepcopy(item) for key, item in workflow.items()
                     if key not in ('expectedVersion', 'folderId', 'versions')}
            value.update(id=identity, name=library_name(workflow.get('name')),
                         version=previous['version'] + 1 if previous else 1,
                         updatedAt=timestamp())
            if previous and previous.get('sourcePackageId'):
                value['sourcePackageId'] = previous['sourcePackageId']
            if value.get('basedOnVersion') is not None:
                if not previous:
                    raise ValueError('新流程不能引用历史版本')
                self.version(identity, value['basedOnVersion'])
            self.archive(value)
            write_document(template_path(self.root, identity), value)
            metadata['placements'][identity] = {'folderId': folder_id}
            write_document(self.metadata_path, metadata)
            return {**value, 'folderId': folder_id}

    def move_workflow(self, workflow_id, body):
        with _library_lock:
            self.head(workflow_id)
            metadata = self.metadata()
            self.folder_exists(body.get('folderId'), metadata)
            metadata['placements'][workflow_id] = {'folderId': body.get('folderId')}
            write_document(self.metadata_path, metadata)
            return self.snapshot()

    def delete_workflow(self, workflow_id):
        with _library_lock:
            self.head(workflow_id)
            template_path(self.root, workflow_id).unlink()
            history = self.root / 'versions' / workflow_id
            if history.exists():
                shutil.rmtree(history)
            metadata = self.metadata()
            metadata['placements'].pop(workflow_id, None)
            write_document(self.metadata_path, metadata)

    def save_folder(self, body, folder_id=None):
        with _library_lock:
            metadata = self.metadata()
            folders = {folder['id']: folder for folder in metadata['folders']}
            if folder_id is not None and folder_id not in folders:
                raise HTTPException(404, '文件夹不存在')
            previous = folders.get(folder_id, {})
            parent_id = body.get('parentId', previous.get('parentId'))
            self.folder_exists(parent_id, metadata)
            ancestor = parent_id
            while ancestor:
                if ancestor == folder_id:
                    raise ValueError('不能将文件夹移动到自己或子文件夹中')
                ancestor = folders[ancestor].get('parentId')
            name = library_name(body.get('name', previous.get('name')))
            if any(folder['id'] != folder_id and folder['name'] == name and folder.get('parentId') == parent_id for folder in folders.values()):
                raise ValueError('同级已有同名文件夹')
            value = {'id': folder_id or uuid.uuid4().hex[:12], 'name': name, 'parentId': parent_id}
            metadata['folders'] = [value if folder['id'] == folder_id else folder for folder in metadata['folders']]
            if folder_id is None:
                metadata['folders'].append(value)
            write_document(self.metadata_path, metadata)
            return value

    def delete_folder(self, folder_id):
        with _library_lock:
            metadata = self.metadata()
            if not any(folder['id'] == folder_id for folder in metadata['folders']):
                raise HTTPException(404, '文件夹不存在')
            if any(folder.get('parentId') == folder_id for folder in metadata['folders']) or any(workflow.get('folderId') == folder_id for workflow in self.workflows()):
                raise HTTPException(409, '文件夹非空，请先移动或删除其中的流程和子文件夹')
            metadata['folders'] = [folder for folder in metadata['folders'] if folder['id'] != folder_id]
            write_document(self.metadata_path, metadata)

    def snapshot(self):
        with _library_lock:
            workflows = self.workflows()
            for workflow in workflows:
                workflow['versions'] = [{key: version[key] for key in ('version', 'name', 'updatedAt', 'basedOnVersion') if key in version}
                                        for version in self.versions(workflow['id'])]
            return {'schemaVersion': 1, 'folders': self.metadata()['folders'], 'workflows': workflows}

    def index(self):
        snapshot = self.snapshot()
        folders = {folder['id']: folder for folder in snapshot['folders']}
        for workflow in snapshot['workflows']:
            path = []
            parent_id = workflow.get('folderId')
            while parent_id:
                folder = folders[parent_id]
                path.insert(0, folder['name'])
                parent_id = folder.get('parentId')
            workflow['folderPath'] = path
            workflow['indexPath'] = '/'.join([*path, workflow['name']])
            workflow['componentTypes'] = sorted({node['data']['type'] for node in workflow['nodes']})
        return snapshot
