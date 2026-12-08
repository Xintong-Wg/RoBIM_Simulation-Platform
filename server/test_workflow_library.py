import json
import importlib.util
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

from server.workflow_library import WorkflowLibrary


class WorkflowLibraryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.library = WorkflowLibrary(self.root)
        self.graph = {'name': '上料切割', 'nodes': [{'id': 'pick', 'data': {'type': 'handling'}}], 'edges': []}

    def tearDown(self):
        self.temporary.cleanup()

    def test_versions_are_immutable_and_old_version_can_seed_a_new_version(self):
        first = self.library.save(self.graph)
        second = self.library.save({**self.graph, 'name': '下料', 'expectedVersion': 1, 'basedOnVersion': 1}, first['id'])
        third = self.library.save({**self.library.version(first['id'], 1), 'expectedVersion': 2, 'basedOnVersion': 1}, first['id'])
        self.assertEqual(second['version'], 2)
        self.assertEqual(third['version'], 3)
        self.assertEqual(self.library.version(first['id'], 1), {key: value for key, value in first.items() if key != 'folderId'})
        self.assertEqual(self.library.version(first['id'], 2)['name'], '下料')
        self.assertEqual(third['name'], '上料切割')
        self.assertEqual([item['version'] for item in self.library.versions(first['id'])], [3, 2, 1])

    def test_existing_latest_only_template_is_migrated_without_inventing_history(self):
        legacy = {**self.graph, 'id': 'legacy', 'version': 25}
        (self.root / 'legacy.json').write_text(json.dumps(legacy), encoding='utf-8')
        snapshot = self.library.snapshot()
        self.assertEqual([version['version'] for version in snapshot['workflows'][0]['versions']], [25])
        self.assertEqual(self.library.version('legacy', 25), legacy)
        saved = self.library.save({**self.graph, 'expectedVersion': 25}, 'legacy')
        self.assertEqual(saved['version'], 26)
        self.assertEqual(self.library.version('legacy', 25), legacy)
        with self.assertRaises(HTTPException) as missing:
            self.library.version('legacy', 24)
        self.assertEqual(missing.exception.status_code, 404)

    def test_nested_folders_moves_and_index_paths(self):
        product = self.library.save_folder({'name': '钢结构产品线'})
        layout = self.library.save_folder({'name': '桁架双机器人', 'parentId': product['id']})
        saved = self.library.save({**self.graph, 'folderId': layout['id']})
        index = self.library.index()['workflows'][0]
        self.assertEqual(index['folderPath'], ['钢结构产品线', '桁架双机器人'])
        self.assertEqual(index['indexPath'], '钢结构产品线/桁架双机器人/上料切割')
        self.assertEqual(index['componentTypes'], ['handling'])
        with self.assertRaises(ValueError):
            self.library.save_folder({'parentId': layout['id']}, product['id'])
        with self.assertRaises(HTTPException):
            self.library.delete_folder(layout['id'])
        self.library.move_workflow(saved['id'], {'folderId': None})
        self.assertIsNone(self.library.workflows()[0]['folderId'])
        self.assertEqual(len(self.library.versions(saved['id'])), 1)
        self.library.save_folder({'name': '单机器人'}, layout['id'])
        self.library.delete_folder(layout['id'])
        self.library.delete_folder(product['id'])
        self.assertEqual(self.library.snapshot()['folders'], [])

    def test_parallel_saves_reject_stale_version_instead_of_overwriting(self):
        saved = self.library.save(self.graph)

        def save():
            try:
                return self.library.save({**self.graph, 'expectedVersion': 1}, saved['id'])['version']
            except HTTPException as error:
                return error.status_code

        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertEqual(sorted(executor.map(lambda _: save(), range(2))), [2, 409])
        self.assertEqual(len(self.library.versions(saved['id'])), 2)

    def test_invalid_names_destinations_and_deletion(self):
        for name in ('', '   ', None, 'x' * 101):
            with self.assertRaises(ValueError):
                self.library.save_folder({'name': name})
        with self.assertRaises(ValueError):
            self.library.save({**self.graph, 'folderId': 'missing'})
        parent = self.library.save_folder({'name': '产品线'})
        with self.assertRaises(ValueError):
            self.library.save_folder({'name': '产品线'})
        saved = self.library.save({**self.graph, 'folderId': parent['id']})
        self.library.save(self.graph, saved['id'])
        self.library.delete_workflow(saved['id'])
        self.assertEqual(self.library.workflows(), [])
        self.assertFalse((self.root / 'versions' / saved['id']).exists())
        self.assertNotIn(saved['id'], self.library.metadata()['placements'])


class WorkflowLibraryApiTests(unittest.TestCase):
    def test_folder_version_index_and_scene_conflict_endpoints(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(os.environ, {'SCENE_LIBRARY_PATH': directory, 'SCENE_SKIP_SEED': '1'}):
            specification = importlib.util.spec_from_file_location('workflow_library_api_test_app', Path(__file__).with_name('app.py'))
            module = importlib.util.module_from_spec(specification)
            specification.loader.exec_module(module)
            self.check_api(module)

    def check_api(self, module):
        with TestClient(module.app) as client:
            folder = client.post('/api/workflow-folders', json={'name': '产品线'}).json()
            graph = {'name': '配置流程', 'folderId': folder['id'], 'nodes': [{'id': 'move', 'data': {'type': 'handling'}}], 'edges': []}
            first = client.post('/api/workflows', json=graph)
            self.assertEqual(first.status_code, 201, first.text)
            identity = first.json()['id']
            second = client.put(f'/api/workflows/{identity}', json={**graph, 'expectedVersion': 1, 'basedOnVersion': 1})
            self.assertEqual(second.json()['version'], 2)
            self.assertEqual(client.put(f'/api/workflows/{identity}', json={**graph, 'expectedVersion': 1}).status_code, 409)
            self.assertEqual(client.get(f'/api/workflows/{identity}/versions/1').json()['version'], 1)
            self.assertEqual(len(client.get(f'/api/workflows/{identity}/versions').json()), 2)
            self.assertEqual(client.get('/api/workflow-library/index').json()['workflows'][0]['indexPath'], '产品线/配置流程')
            self.assertEqual(client.delete(f"/api/workflow-folders/{folder['id']}").status_code, 409)
            self.assertEqual(client.patch(f'/api/workflows/{identity}/location', json={'folderId': None}).status_code, 200)
            self.assertEqual(client.delete(f"/api/workflow-folders/{folder['id']}").status_code, 204)
            self.assertEqual(len(client.get('/api/workflows').json()), 1)
            self.assertEqual(client.get('/api/workflow-library').json()['folders'], [])
            self.assertEqual(client.delete('/api/workflows/library').status_code, 404)
            self.assertEqual(client.get(f'/api/workflows/{identity}/versions/999').status_code, 404)
            body = {'id': 'target', 'name': '目标场景', 'instances': []}
            saved = client.put('/api/scenes/target', json=body).json()
            rejected = client.put('/api/scenes/target', json={**saved, 'name': '过期版本', 'expectedUpdatedAt': 'old'})
            self.assertEqual(rejected.status_code, 409)
            accepted = client.put('/api/scenes/target', json={**saved, 'name': '下发完成', 'expectedUpdatedAt': saved['updatedAt']})
            self.assertEqual(accepted.status_code, 200)
            self.assertNotIn('expectedUpdatedAt', accepted.json())


if __name__ == '__main__':
    unittest.main()
