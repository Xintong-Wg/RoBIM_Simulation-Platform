import json
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from server.handling_gantry import handling_gantry_asset, handling_gantry_joints, handling_gantry_parameters, handling_gantry_urdf
from server.urdf import export_scene, read_joints


class HandlingGantryTests(unittest.TestCase):
    def test_browser_and_server_generate_the_same_structure_and_defaults(self):
        root = Path(__file__).resolve().parent.parent
        parameters = {'xLengthM': 28, 'yLengthM': 8, 'zStrokeM': 10, 'columnHeightM': 3.8}
        script = ('import {handlingGantryAsset, handlingGantryUrdf} from "./parametricHandlingGantry.js";'
                  'console.log(JSON.stringify({asset: handlingGantryAsset(), urdf: handlingGantryUrdf(' + json.dumps(parameters) + ')}));')
        browser = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', script], cwd=root, encoding='utf-8'))
        self.assertEqual(browser['asset'], handling_gantry_asset())
        first = ET.fromstring(browser['urdf'])
        second = ET.fromstring(handling_gantry_urdf(parameters))
        for browser_node, server_node in zip(first.iter(), second.iter(), strict=True):
            self.assertEqual(browser_node.tag, server_node.tag)
            self.assertEqual(browser_node.attrib.keys(), server_node.attrib.keys())
            for key, value in browser_node.attrib.items():
                if key in ('xyz', 'rpy', 'size', 'lower', 'upper', 'effort', 'velocity'):
                    for browser_number, server_number in zip(value.split(), server_node.get(key).split(), strict=True):
                        self.assertAlmostEqual(float(browser_number), float(server_number))
                else:
                    self.assertEqual(value, server_node.get(key))

    def test_z_stroke_allows_ten_metres_independently_of_column_height(self):
        self.assertEqual(handling_gantry_parameters(), {'xLengthM': 21, 'yLengthM': 7, 'zStrokeM': 1.3, 'columnHeightM': 3.1})
        values = handling_gantry_parameters({'xLengthM': -1, 'yLengthM': None, 'zStrokeM': 100, 'columnHeightM': 1.5})
        self.assertEqual(values, {'xLengthM': 2, 'yLengthM': 7, 'zStrokeM': 10, 'columnHeightM': 1.5})
        self.assertEqual(handling_gantry_parameters({'zStrokeM': 10})['zStrokeM'], 10)
        self.assertEqual(handling_gantry_parameters({'zStrokeM': 0})['zStrokeM'], .1)
        self.assertEqual(read_joints(handling_gantry_urdf(values)), handling_gantry_joints(values))

    def test_export_preserves_parameterized_structure_and_rotation(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'urdf').mkdir()
            (root / 'meshes').mkdir()
            asset = handling_gantry_asset()
            scene = {'instances': [{'id': 'gantry', 'assetId': asset['id'], 'parameters': {'xLengthM': 30, 'zStrokeM': 10},
                                    'position': [1, 2, 0], 'rotation': [0, 0, 0], 'jointValues': {'handling_r_2': 1.2}}]}
            export_scene(scene, [asset], root, root)
            source = (root / 'urdf' / 'scene.urdf').read_text(encoding='utf-8')
            self.assertEqual(len(ET.fromstring(source).findall('link')), 10)
            self.assertEqual(next(joint['upper'] for joint in read_joints(source) if joint['name'] == 'n_gantry_handling_x_1'), 28.8)
            self.assertEqual(next(joint['upper'] for joint in read_joints(source) if joint['name'] == 'n_gantry_handling_z_1'), 10)
            self.assertEqual(json.loads((root / 'initial_joint_states.json').read_text())['n_gantry_handling_r_2'], 1.2)
            self.assertEqual(list((root / 'meshes').iterdir()), [])


if __name__ == '__main__':
    unittest.main()
