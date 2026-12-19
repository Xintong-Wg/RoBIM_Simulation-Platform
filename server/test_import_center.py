import importlib
import io
import json
import os
import tempfile
import unittest
import zipfile

from fastapi.testclient import TestClient


class ImportCenterApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory()
        os.environ['SCENE_LIBRARY_PATH'] = cls.temporary.name
        os.environ['SCENE_SKIP_SEED'] = '1'
        cls.module = importlib.reload(importlib.import_module('server.app'))
        cls.client = TestClient(cls.module.app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.temporary.cleanup()
        os.environ.pop('SCENE_LIBRARY_PATH', None)
        os.environ.pop('SCENE_SKIP_SEED', None)

    def scene(self, scene_id='legacy-scene'):
        return {'id': scene_id, 'name': '历史工艺场景', 'description': '导入测试', 'instances': [],
                'process': {'tasks': [{'id': 'task-1', 'name': '切割任务'}], 'trajectories': {'op-1': [[0, 1, 2]]}}}

    def test_scene_json_preview_and_execute_preserve_process_data(self):
        payload = json.dumps(self.scene(), ensure_ascii=False).encode('utf-8')
        preview = self.client.post('/api/import/preview', files={'file': ('legacy.json', payload, 'application/json')})
        self.assertEqual(preview.status_code, 200, preview.text)
        self.assertEqual(preview.json()['kind'], 'scene')
        result = self.client.post('/api/import/execute', files={'file': ('legacy.json', payload, 'application/json')}, data={'conflict': 'rename'})
        self.assertEqual(result.status_code, 201, result.text)
        scene_id = result.json()['scenes'][0]['id']
        saved = json.loads((self.module.SCENES_ROOT / f'{scene_id}.json').read_text(encoding='utf-8'))
        self.assertEqual(saved['process']['tasks'][0]['id'], 'task-1')
        self.assertEqual(saved['process']['trajectories']['op-1'], [[0, 1, 2]])

    def test_duplicate_scene_is_renamed(self):
        payload = json.dumps(self.scene(), ensure_ascii=False).encode('utf-8')
        first = self.client.post('/api/import/execute', files={'file': ('legacy.json', payload)}, data={'conflict': 'rename'})
        second = self.client.post('/api/import/execute', files={'file': ('legacy.json', payload)}, data={'conflict': 'rename'})
        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 201)
        self.assertNotEqual(first.json()['scenes'][0]['id'], second.json()['scenes'][0]['id'])
        self.assertEqual(second.json()['scenes'][0]['action'], 'created')

    def test_project_zip_imports_scene_and_workflow(self):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, 'w', zipfile.ZIP_DEFLATED) as archive:
            archive.writestr('manifest.json', json.dumps({'format': 'robim-project', 'formatVersion': 1, 'projectName': '项目包'}))
            archive.writestr('scenes/bundle-scene.json', json.dumps(self.scene('bundle-scene'), ensure_ascii=False))
            archive.writestr('workflows/demo.json', json.dumps({'id': 'demo', 'name': '演示流程', 'nodes': []}))
        response = self.client.post('/api/import/execute', files={'file': ('demo.robim-project', stream.getvalue(), 'application/zip')}, data={'conflict': 'rename'})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertTrue((self.module.SCENES_ROOT / 'bundle-scene.json').is_file())
        self.assertTrue((self.module.WORKFLOWS_ROOT / 'demo.json').is_file())

    def test_zip_path_traversal_is_rejected(self):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, 'w') as archive:
            archive.writestr('../escape.json', '{}')
        response = self.client.post('/api/import/preview', files={'file': ('bad.zip', stream.getvalue(), 'application/zip')})
        self.assertEqual(response.status_code, 400, response.text)
        self.assertIn('路径越界', response.json()['error'])


if __name__ == '__main__':
    unittest.main()
