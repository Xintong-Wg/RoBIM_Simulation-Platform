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

    def test_workflow_skills_expose_pose_limits_external_axes_and_waiting_point(self):
        skills = {item['type']: item for item in self.client.get('/api/workflow-skills').json()}
        for skill_type in ('handling', 'cutting'):
            fields = {field['key']: field for field in skills[skill_type]['parameters']}
            self.assertIn('useExternalAxes', fields)
            self.assertFalse(fields['useExternalAxes']['default'])
            self.assertIn('tcpToleranceDeg', fields)
            self.assertIn('flangeTiltLimitDeg', fields)
            self.assertEqual(fields['tcpToleranceDeg']['unit'], '°')
            self.assertEqual(fields['flangeTiltLimitDeg']['unit'], '°')
        self.assertEqual({field['key']: field for field in skills['handling']['parameters']}['tcpToleranceDeg']['default'], 10)
        self.assertEqual({field['key']: field for field in skills['cutting']['parameters']}['flangeTiltLimitDeg']['default'], 70)
        waiting = {field['key']: field for field in skills['waiting']['parameters']}
        self.assertEqual(waiting['tcpOffsetMm']['default'], [0, 0, 800])
        self.assertEqual(waiting['externalAxisOffsets']['default'], {})
        self.assertIn('home', skills)
        self.assertIn('useExternalAxes', {field['key'] for field in skills['home']['parameters']})


if __name__ == '__main__':
    unittest.main()
