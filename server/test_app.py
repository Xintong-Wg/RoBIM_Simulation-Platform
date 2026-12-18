import importlib
import json
import os
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient


class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory()
        os.environ['SCENE_LIBRARY_PATH'] = cls.temporary.name
        os.environ['SCENE_SKIP_SEED'] = '1'
        cls.module = importlib.import_module('server.app')
        cls.client = TestClient(cls.module.app)

    @classmethod
    def tearDownClass(cls):
        cls.client.close()
        cls.temporary.cleanup()
        os.environ.pop('SCENE_LIBRARY_PATH', None)
        os.environ.pop('SCENE_SKIP_SEED', None)

    def test_asset_scene_and_export_contract(self):
        source = '<robot name="tool"><link name="body"/></robot>'
        response = self.client.post('/api/assets', files={'files': ('tool.urdf', source, 'application/xml')}, data={'name': '工具', 'unit': 'm'})
        self.assertEqual(response.status_code, 201)
        asset = response.json()
        self.assertEqual(asset['links'], ['body'])
        self.assertEqual(self.client.get(f"/api/assets/{asset['id']}/files/tool.urdf").status_code, 200)
        self.assertEqual(self.client.patch(f"/api/assets/{asset['id']}/group", json={'group': 'tools'}).json()['group'], 'tools')
        scene = {'id': 'scene-one', 'name': '测试场景', 'description': '', 'instances': [
            {'id': 'tool-one', 'name': '工具', 'assetId': asset['id'], 'position': [0, 0, 0], 'rotation': [0, 0, 0]}]}
        self.assertEqual(self.client.put('/api/scenes/scene-one', json=scene).status_code, 200)
        self.assertEqual(self.client.delete(f"/api/assets/{asset['id']}").status_code, 409)
        export = self.client.post('/api/export/scene-one')
        self.assertEqual(export.status_code, 200)
        self.assertEqual(self.client.get(export.json()['downloadUrl']).status_code, 200)
        self.assertEqual(self.client.delete('/api/scenes/scene-one').status_code, 204)
        self.assertEqual(self.client.delete(f"/api/assets/{asset['id']}").status_code, 204)

    def test_scene_part_can_be_saved_as_independent_asset_without_changing_source(self):
        xml = '<robot name="fixture"><link name="base"/><link name="part"/><joint name="mount" type="fixed"><parent link="base"/><child link="part"/><origin xyz="1 2 3"/></joint></robot>'
        asset = self.client.post('/api/assets', files={'files': ('fixture.urdf', xml, 'application/xml')}, data={'name': 'Fixture'}).json()
        instance = {'assetId': asset['id'], 'position': [10, 20, 30], 'rotation': [0, 0, 1], 'linkLabels': {'part': 'Selected part'}}
        before = len(self.client.get('/api/bootstrap').json()['assets'])
        extracted = self.client.post('/api/assets/extract', json={'instance': instance, 'link': 'part'})
        self.assertEqual(extracted.status_code, 201, extracted.text)
        result = extracted.json()
        self.assertEqual(result['asset']['name'], 'Selected part')
        self.assertEqual(result['links'], ['part'])
        self.assertEqual(result['rootLink'], 'part')
        saved = self.client.get(f"/api/assets/{result['asset']['id']}/files/component.urdf").text
        self.assertNotIn('world', saved)
        self.assertNotIn('joint', saved)
        self.assertNotIn('n_extract_', saved)
        self.assertEqual(self.client.get(f"/api/assets/{asset['id']}/files/fixture.urdf").text, xml)
        count = len(list(self.module.ASSETS_ROOT.iterdir()))
        for body in ({'instance': instance, 'link': 'missing'}, {'instance': {'assetId': 'missing'}}, {}):
            response = self.client.post('/api/assets/extract', json=body)
            self.assertEqual(response.status_code, 400, response.text)
        self.assertEqual(len(list(self.module.ASSETS_ROOT.iterdir())), count)
        self.assertEqual(len(self.client.get('/api/bootstrap').json()['assets']), before + 1)

    def test_cutting_api_success_validation_and_invalid_geometry(self):
        from server.test_cutting_library import drawing_bytes
        response = self.client.post('/api/cutting/import-dxf', files={'file': ('part.dxf', drawing_bytes(bevel=True, holes=True))}, data={'thicknessMm': '10'})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['report']['annotations'], 1)
        self.assertEqual(response.json()['cases'][0]['meta']['thickness_source'], 'input')
        framed = self.client.post('/api/cutting/import-dxf', files={'file': ('bevel.dxf', drawing_bytes(bevel=True, title=True))})
        self.assertEqual(framed.status_code, 200, framed.text)
        self.assertEqual(framed.json()['cases'][0]['meta']['thickness'], 12)
        self.assertEqual(framed.json()['cases'][0]['meta']['thickness_source'], 'drawing')
        for name, data, thickness in [('part.txt', b'a', '10'), ('part.dxf', b'', '10'), ('part.dxf', b'a', '-1'), ('part.dxf', b'broken', '10')]:
            response = self.client.post('/api/cutting/import-dxf', files={'file': (name, data)}, data={'thicknessMm': thickness})
            self.assertEqual(response.status_code, 400, response.text)

    def test_workflow_validation_and_versioning(self):
        camera = {'id': 'camera', 'type': 'workflow', 'data': {'type': 'camera'}}
        decision = {'id': 'decision', 'type': 'workflow', 'data': {'type': 'decision', 'sourceId': 'camera'}}
        cutting = {'id': 'cutting', 'type': 'workflow', 'data': {'type': 'cutting'}}
        body = {'name': '检测后切割', 'nodes': [camera, decision, cutting], 'edges': [
            {'source': 'camera', 'target': 'decision'}, {'source': 'decision', 'target': 'cutting', 'branch': 'yes'}]}
        response = self.client.post('/api/workflows', json=body)
        self.assertEqual(response.status_code, 201)
        template = response.json()
        self.assertEqual(template['version'], 1)
        self.assertEqual(self.client.put(f"/api/workflows/{template['id']}", json=body).json()['version'], 2)
        self.assertEqual(len(self.client.get('/api/workflows').json()), 1)
        invalid = {**body, 'edges': body['edges'] + [{'source': 'cutting', 'target': 'camera'}]}
        self.assertEqual(self.client.put(f"/api/workflows/{template['id']}", json=invalid).status_code, 400)
        self.assertEqual(self.client.delete(f"/api/workflows/{template['id']}").status_code, 204)

    def test_workflow_skills_expose_cone_limits_external_axes_and_waiting_point(self):
        skills = {item['type']: item for item in self.client.get('/api/workflow-skills').json()}
        for skill_type in ('handling', 'cutting', 'home'):
            fields = {field['key']: field for field in skills[skill_type]['parameters']}
            self.assertIn('useExternalAxes', fields)
            self.assertFalse(fields['useExternalAxes']['default'])
            for key in ('flangeReferenceAngleDeg', 'flangeTiltLimitDeg', 'tcpReferenceAngleDeg', 'tcpTiltLimitDeg'):
                self.assertEqual(fields[key]['unit'], '°')
            self.assertEqual(fields['flangeReferenceAngleDeg']['default'], 0)
            self.assertEqual(fields['flangeTiltLimitDeg']['max'], 360)
            self.assertEqual(fields['tcpTiltLimitDeg']['max'], 360)
        self.assertEqual({field['key']: field for field in skills['handling']['parameters']}['tcpTiltLimitDeg']['default'], 10)
        self.assertEqual({field['key']: field for field in skills['cutting']['parameters']}['flangeTiltLimitDeg']['default'], 70)
        self.assertIn('tcpToleranceDeg', {field['key'] for field in skills['cutting']['parameters']})
        waiting = {field['key']: field for field in skills['waiting']['parameters']}
        self.assertEqual(waiting['tcpOffsetMm']['default'], [0, 0, 800])
        self.assertEqual(waiting['externalAxisOffsets']['default'], {})
        self.assertIn('home', skills)
        self.assertIn('useExternalAxes', {field['key'] for field in skills['home']['parameters']})

    def test_workflow_skills_accept_registered_custom_runtime_type(self):
        from server.workflows import skills
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, 'grinding.py').write_text(
                "SKILL = {'type': 'grinding', 'runtimeType': 'grinding', 'label': '打磨', 'parameters': []}\n",
                encoding='utf-8')
            Path(folder, 'bad.py').write_text(
                "SKILL = {'type': 'bad', 'runtimeType': 'Bad Type!', 'label': '非法', 'parameters': []}\n",
                encoding='utf-8')
            loaded = {item['type']: item for item in skills(folder)}
            self.assertIn('grinding', loaded)
            self.assertEqual(loaded['grinding']['runtimeType'], 'grinding')
            self.assertNotIn('bad', loaded)
            self.assertNotIn('decision', loaded)


if __name__ == '__main__':
    unittest.main()
