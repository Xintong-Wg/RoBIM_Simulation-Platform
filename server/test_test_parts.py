import importlib
import json
import os
import tempfile
import unittest
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from server.test_parts import build_test_parts_document, create_test_workpieces


class TestPartsTests(unittest.TestCase):
    def test_create_four_pieces_syncs_hierarchy_and_task_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as temporary:
            scene = {'id': 's1', 'name': '验收场景', 'instances': [], 'process': {'tasks': [{'id': 't1', 'name': '默认任务', 'workpieceIds': []}], 'workpieces': []}}
            parts = create_test_workpieces(temporary, scene, count=4, shape='cylinder')
            self.assertEqual(len(parts), 4)
            self.assertEqual(len(scene['instances']), 4)
            self.assertEqual(scene['process']['tasks'][0]['workpieceIds'], [part['id'] for part in parts])
            self.assertTrue(all(part['instanceId'] and part['meshAssetId'] for part in parts))
            stl = Path(temporary) / 'resources/assets' / parts[0]['meshAssetId'] / f"{parts[0]['meshAssetId']}.stl"
            self.assertTrue(stl.is_file())
            self.assertGreater(stl.stat().st_size, 84)
            create_test_workpieces(temporary, scene, count=4, shape='cylinder')
            self.assertEqual(len(scene['instances']), 4, '重复生成不应叠加测试件实体')
            assets = json.loads((Path(temporary) / 'resources/assets.json').read_text(encoding='utf-8'))
            document = build_test_parts_document(temporary, scene, assets)
            self.assertEqual(document['kind'], 'robim-test-parts')
            self.assertEqual(len(document['workpieces']), 4)
            self.assertEqual(document['workpieces'][0]['geometry']['curvatureRadiusMm'], 800)
            self.assertEqual(len(document['meshAssets']), 1)

    def test_export_api_supports_json_zip_and_single_workpiece(self):
        with tempfile.TemporaryDirectory() as temporary:
            os.environ['SCENE_LIBRARY_PATH'] = temporary
            os.environ['SCENE_SKIP_SEED'] = '1'
            try:
                module = importlib.import_module('server.app')
                original = (module.RESOURCE_ROOT, module.SCENES_ROOT, module.CATALOG_PATH, module.ASSETS_ROOT, module.UPLOADS_ROOT)
                module.RESOURCE_ROOT = Path(temporary)
                module.SCENES_ROOT = Path(temporary) / 'scenes'
                module.CATALOG_PATH = Path(temporary) / 'resources/assets.json'
                module.ASSETS_ROOT = Path(temporary) / 'resources/assets'
                module.UPLOADS_ROOT = Path(temporary) / '.uploads'
                module.SCENES_ROOT.mkdir(exist_ok=True)
                module.ASSETS_ROOT.mkdir(parents=True, exist_ok=True)
                module.UPLOADS_ROOT.mkdir(exist_ok=True)
                scene = {'id': 's1', 'name': '导出测试', 'instances': [], 'process': {'tasks': [{'id': 't1', 'name': '默认任务', 'workpieceIds': []}], 'workpieces': [], 'operations': []}}
                create_test_workpieces(temporary, scene, count=4)
                (module.SCENES_ROOT / 's1.json').write_text(json.dumps(scene), encoding='utf-8')
                client = TestClient(module.app)
                single = client.get('/api/scenes/s1/test-parts/export?format=json&workpieceId=test-part-2')
                self.assertEqual(single.status_code, 200)
                self.assertEqual([part['id'] for part in single.json()['workpieces']], ['test-part-2'])
                archive_response = client.get('/api/scenes/s1/test-parts/export?format=zip&workpieceId=test-part-2')
                archive_path = Path(temporary) / 'out.zip'
                archive_path.write_bytes(archive_response.content)
                with zipfile.ZipFile(archive_path) as archive:
                    names = archive.namelist()
                    self.assertIn('robim-workpiece-test-part-2.json', names)
                    self.assertEqual(len([name for name in names if name.endswith('.stl')]), 1)
                client.close()
                module.RESOURCE_ROOT, module.SCENES_ROOT, module.CATALOG_PATH, module.ASSETS_ROOT, module.UPLOADS_ROOT = original
            finally:
                os.environ.pop('SCENE_LIBRARY_PATH', None)
                os.environ.pop('SCENE_SKIP_SEED', None)


if __name__ == '__main__':
    unittest.main()
