import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from server.scene_assets import extract_scene_asset


class SceneAssetTests(unittest.TestCase):
    def test_branch_keeps_only_its_meshes_joints_and_current_settings(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / 'assets' / 'station'
            source.mkdir(parents=True)
            xml = '''<robot name="station"><material name="steel"><color rgba=".2 .3 .4 1"/></material>
              <link name="base"><visual><geometry><mesh filename="base.stl"/></geometry></visual></link>
              <link name="arm"><visual><geometry><mesh filename="arm.stl"/></geometry><material name="steel"/></visual></link>
              <link name="tip"/><link name="removed"/>
              <joint name="mount" type="fixed"><parent link="base"/><child link="arm"/><origin xyz="1 0 0"/></joint>
              <joint name="axis" type="revolute"><parent link="arm"/><child link="tip"/><origin xyz="0 0 1"/><axis xyz="0 1 0"/><limit lower="-2" upper="2" effort="10" velocity="1"/></joint>
              <joint name="old" type="fixed"><parent link="tip"/><child link="removed"/></joint></robot>'''
            (source / 'station.urdf').write_text(xml, encoding='utf-8')
            for name in ('base.stl', 'arm.stl'):
                (source / name).write_bytes(name.encode())
            asset = {'id': 'station', 'name': 'Station', 'urdf': 'station.urdf', 'files': ['station.urdf', 'base.stl', 'arm.stl']}
            instance = {'assetId': 'station', 'name': 'Configured', 'jointValues': {'axis': .7, 'mount': 1},
                        'removedLinks': ['removed'], 'meshOffsets': {'arm': [.1, .2, .3]},
                        'linkOffsets': {'tip': [0, 0, .2]}, 'linkLabels': {'arm': 'Arm', 'base': 'Base'},
                        'snapPoints': [{'id': 'tip', 'link': 'tip'}, {'id': 'base', 'link': 'base'}],
                        'tcpTools': [{'id': 'tcp', 'link': 'tip'}], 'activeTcpId': 'tcp',
                        'linkColorOverrides': {'arm': {'idle': '#123456'}}, 'state': 'idle'}
            destination = root / 'result'
            destination.mkdir()
            result = extract_scene_asset({'instance': instance, 'link': 'arm'}, [asset], root, destination, 'result')
            extracted = result['asset']
            self.assertEqual(result['rootLink'], 'arm')
            self.assertEqual(extracted['links'], ['arm', 'tip'])
            self.assertEqual([j['name'] for j in extracted['joints']], ['axis'])
            defaults = extracted['metadata']['instanceDefaults']
            self.assertEqual(defaults['jointValues'], {'axis': .7})
            self.assertEqual(defaults['linkLabels'], {'arm': 'Arm'})
            self.assertEqual([point for point in defaults['snapPoints'] if point.get('link')], [{'id': 'tip', 'link': 'tip'}])
            self.assertEqual(defaults['activeTcpId'], 'tcp')
            robot = ET.parse(destination / 'component.urdf').getroot()
            self.assertEqual(robot.find('joint/origin').get('xyz'), '0.0 0.0 1.2')
            self.assertEqual(robot.find('link/visual/origin').get('xyz'), '0.1 0.2 0.3')
            self.assertIsNotNone(robot.find("material[@name='steel']/color"))
            mesh = robot.find('.//mesh').get('filename')
            self.assertEqual((destination / mesh).read_bytes(), b'arm.stl')
            self.assertFalse(any('base.stl' in file for file in extracted['files']))
            self.assertEqual((source / 'station.urdf').read_text(encoding='utf-8'), xml)
            self.assertEqual(instance['jointValues']['mount'], 1)

    def test_mimic_branch_cannot_depend_on_an_excluded_joint(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / 'assets' / 'mimic'
            source.mkdir(parents=True)
            (source / 'model.urdf').write_text('''<robot name="mimic"><link name="base"/><link name="arm"/><link name="tip"/>
                <joint name="master" type="revolute"><parent link="base"/><child link="arm"/></joint>
                <joint name="follower" type="revolute"><parent link="arm"/><child link="tip"/><mimic joint="master"/></joint></robot>''')
            destination = root / 'result'
            destination.mkdir()
            asset = {'id': 'mimic', 'name': 'Mimic', 'urdf': 'model.urdf', 'files': ['model.urdf']}
            with self.assertRaisesRegex(ValueError, '依赖外部关节'):
                extract_scene_asset({'instance': {'assetId': 'mimic'}, 'link': 'arm'}, [asset], root, destination, 'result')


if __name__ == '__main__':
    unittest.main()
