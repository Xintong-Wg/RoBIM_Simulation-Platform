import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

from server.import_center import execute_import, inspect_import
from server.packages import MANIFEST_NAME, build_manifest
from server.station_import import commit
from server.workflow_library import read_document, write_document


class StationImportTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.library = root / 'library'
        self.library.mkdir()
        self.station = root / 'station.zip'
        plugin = root / 'plugin'
        source = root / 'scene'
        workflow = {'id': 'grind', 'version': 5, 'name': '打磨', 'edges': [],
                    'nodes': [{'id': 'node', 'data': {'type': 'grinding'}}]}
        write_document(plugin / 'template.json', workflow)
        (plugin / 'path.mjs').write_text('export function register() {}')
        write_document(plugin / MANIFEST_NAME, build_manifest(plugin, 'process-package', 'robim.grinding', '打磨',
                                                              workflowTemplates=['template.json'], runtimeType='grinding'))
        refs = [{'packageId': 'robim.grinding', 'packageVersion': '1.0.0', 'workflowId': 'grind', 'workflowVersion': 5}]
        process = {'tasks': [{'id': 'task', 'workpieceIds': ['part']}], 'station': {'state': 'running'},
                   'workpieces': [{'id': 'part', 'meshAssetId': 'plate'}], 'trajectories': {'op': {'points': [[1]]}},
                   'operations': [{'id': 'op', 'taskId': 'task', 'workpieceId': 'part', 'type': 'grinding',
                                   'workflowTemplateId': 'grind', 'workflowVersion': 5, 'workflowNodeId': 'node'}]}
        write_document(source / 'scene.json', {'id': 'demo', 'name': '打磨站', 'instances': [], 'workflowRefs': refs,
                                               'workflowBindings': {}, 'process': process})
        write_document(source / 'assets.json', [{'id': 'plate', 'files': ['part.stl']}])
        (source / 'assets/plate').mkdir(parents=True)
        (source / 'assets/plate/part.stl').write_bytes(b'mesh')
        write_document(source / MANIFEST_NAME, build_manifest(source, 'scene-package', 'robim.demo', '测试', workflowRefs=refs,
                       dependencies=[{'kind': 'process-package', 'id': 'robim.grinding', 'version': '1.0.0'}]))
        script = Path(__file__).resolve().parents[1] / 'skills/robim-process-platform/scripts/package_station.py'
        subprocess.run([sys.executable, str(script), '--scene', str(source), '--process', str(plugin), '--output', str(self.station)],
                       check=True, stdout=subprocess.DEVNULL)

    def test_skill_to_empty_library_and_conflicts(self):
        preview = inspect_import(self.station, self.library)
        self.assertEqual(preview['scenes'][0]['workpieces'], 1)
        with self.assertRaisesRegex(ValueError, '信任'):
            execute_import(self.station, self.library, None)
        self.assertFalse(list(self.library.iterdir()))
        def install(conflict):
            return execute_import(self.station, self.library, None, conflict, trusted_sha256=preview['sha256'])
        install('rename')
        scene = self.library / 'scenes/demo.json'
        process = read_document(scene)['process']
        self.assertNotEqual(process.get('station', {}).get('state'), 'running')
        self.assertEqual(process['trajectories']['op']['points'], [[1]])
        self.assertEqual((self.library / 'assets/plate/part.stl').read_bytes(), b'mesh')
        self.assertTrue((self.library / 'workflows/versions/grind/5.json').is_file())
        self.assertTrue((self.library / 'packages/process-package/robim.grinding/path.mjs').is_file())
        self.assertEqual(install('skip')['scenes'][0]['action'], 'skipped')
        self.assertNotEqual(install('rename')['scenes'][0]['id'], 'demo')
        write_document(scene, {'name': '原件'})
        backup = Path(install('overwrite')['backupPath'])
        self.assertEqual(read_document(backup / 'scenes/demo.json')['name'], '原件')
        (self.library / 'assets/plate/part.stl').write_bytes(b'other')
        with self.assertRaisesRegex(ValueError, '模型内容不同'):
            install('overwrite')

    def test_undeclared_code_and_repeated_names_rejected(self):
        with zipfile.ZipFile(self.station, 'a') as archive:
            archive.writestr('extra.mjs', 'export const extra = true')
        with self.assertRaisesRegex(ValueError, 'SHA256'):
            inspect_import(self.station, self.library)
        with zipfile.ZipFile(self.station, 'a') as archive:
            archive.writestr('EXTRA.mjs', 'duplicate')
        with self.assertRaisesRegex(ValueError, '重复'):
            inspect_import(self.station, self.library)

    def test_failed_publish_restores_catalog(self):
        staged = self.library.parent / 'staged'
        write_document(staged / 'assets.json', ['new'])
        write_document(self.library / 'assets.json', ['old'])
        with self.assertRaises(OSError):
            commit(staged, self.library, [Path('assets.json'), Path('scenes/missing.json')], self.library / 'backup')
        self.assertEqual(read_document(self.library / 'assets.json'), ['old'])
