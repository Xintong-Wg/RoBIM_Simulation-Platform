import importlib
import json
import os
import tempfile
import unittest
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from server.packages import (MANIFEST_NAME, build_manifest, check_compatibility, install_package,
                             list_packages, validate_manifest, verify_package_files)


PLUGIN_CODE = '''export function register({ registerProcessStrategy, THREE }) {
  registerProcessStrategy({
    type: 'grinding',
    label: '曲面打磨',
    defaults: { zone: '打磨区', pointSpeedMmS: 60, tcpToleranceDeg: 5 },
    parameters: [{ key: 'stepMm', label: '步距', default: 20 }],
    generate: (operation, workpiece) => [{ kind: 'grinding', position: [0, 0, 0.1] }],
  });
}
'''


def make_package(folder, package_id='robim.grinding', contract_version=1):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'path.mjs').write_text(PLUGIN_CODE, encoding='utf-8')
    manifest = build_manifest(
        folder, 'process-package', package_id, '曲面打磨', version='1.0.0',
        entry='path.mjs', runtimeType='grinding', parameters=[{'key': 'stepMm', 'label': '步距', 'default': 20}],
        requiredCapabilities=['process-strategy-registry', 'dynamic-esm-plugins'],
    )
    manifest['contractVersion'] = contract_version
    (folder / MANIFEST_NAME).write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf-8')
    return manifest


class PackageContractTests(unittest.TestCase):
    def test_install_list_tamper_and_compatibility(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / 'src'
            root = Path(temporary) / 'packages'
            manifest = make_package(source)
            self.assertEqual(check_compatibility(manifest)['status'], 'compatible')
            self.assertEqual(check_compatibility({**manifest, 'contractVersion': 99})['status'], 'incompatible')
            installed = install_package(source, root)
            self.assertEqual(installed['status'], 'compatible')
            self.assertEqual(list_packages(root)[0]['id'], 'robim.grinding')
            with self.assertRaisesRegex(ValueError, '已安装'):
                install_package(source, root)
            (root / 'process-package/robim.grinding/path.mjs').write_text('tampered', encoding='utf-8')
            self.assertEqual(list_packages(root)[0]['status'], 'corrupted')
            with self.assertRaisesRegex(ValueError, 'SHA256'):
                verify_package_files(root / 'process-package/robim.grinding', manifest)

    def test_zip_install_rejects_traversal_and_newer_contract(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / 'packages'
            bad_zip = Path(temporary) / 'bad.zip'
            with zipfile.ZipFile(bad_zip, 'w') as archive:
                archive.writestr('../escape.txt', 'bad')
            with self.assertRaisesRegex(ValueError, '越界'):
                install_package(bad_zip, root)
            future = Path(temporary) / 'future'
            make_package(future, package_id='robim.future', contract_version=99)
            with self.assertRaisesRegex(ValueError, '不兼容'):
                install_package(future, root)


class PackageApiTests(unittest.TestCase):
    def test_install_module_and_workflow_skill_endpoints(self):
        with tempfile.TemporaryDirectory() as temporary:
            os.environ['SCENE_LIBRARY_PATH'] = temporary
            os.environ['SCENE_SKIP_SEED'] = '1'
            try:
                module = importlib.import_module('server.app')
                original_roots = (module.RESOURCE_ROOT, module.PACKAGES_ROOT, module.SCENES_ROOT, module.WORKFLOWS_ROOT)
                module.RESOURCE_ROOT = Path(temporary)
                module.PACKAGES_ROOT = Path(temporary) / 'packages'
                module.SCENES_ROOT = Path(temporary) / 'scenes'
                module.WORKFLOWS_ROOT = Path(temporary) / 'workflows'
                module.PACKAGES_ROOT.mkdir(exist_ok=True)
                module.SCENES_ROOT.mkdir(exist_ok=True)
                module.WORKFLOWS_ROOT.mkdir(exist_ok=True)
                client = TestClient(module.app)
                source = Path(temporary) / 'pkg'
                make_package(source)
                response = client.post('/api/packages/install', data={'sourceDir': str(source)})
                self.assertEqual(response.status_code, 201, response.text)
                module_response = client.get('/api/packages/process-package/robim.grinding/module')
                self.assertEqual(module_response.status_code, 200)
                self.assertIn('registerProcessStrategy', module_response.text)
                skill_types = [item['type'] for item in client.get('/api/workflow-skills').json()]
                self.assertIn('grinding', skill_types)
                workflow = {
                    'name': '打磨流程', 'nodes': [{'id': 'g', 'type': 'workflow', 'data': {'type': 'grinding'}}], 'edges': [],
                }
                self.assertEqual(client.post('/api/workflows', json=workflow).status_code, 201)
                scene = {
                    'id': 's1', 'name': 'Scene', 'instances': [],
                    'process': {'operations': [], 'workflow': workflow},
                }
                (module.SCENES_ROOT / 's1.json').write_text(json.dumps(scene), encoding='utf-8')
                self.assertEqual(client.delete('/api/packages/process-package/robim.grinding').status_code, 409)
                client.close()
                module.RESOURCE_ROOT, module.PACKAGES_ROOT, module.SCENES_ROOT, module.WORKFLOWS_ROOT = original_roots
            finally:
                os.environ.pop('SCENE_LIBRARY_PATH', None)
                os.environ.pop('SCENE_SKIP_SEED', None)


if __name__ == '__main__':
    unittest.main()
