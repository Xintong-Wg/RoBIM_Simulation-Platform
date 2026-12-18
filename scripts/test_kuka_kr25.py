import json
import math
import tempfile
import unittest
from pathlib import Path
import xml.etree.ElementTree as ET

import numpy as np

from scripts.build_kuka_kr25 import BODY_GROUPS, CAD_POSE_DEG, JOINT_LIMITS_DEG, JOINT_SPEEDS_DEG, metadata, write_urdf
from server.urdf import read_joints, read_urdf_systems


def rotation(axis, angle):
    direction = np.array(axis, dtype=float)
    skew = np.array([[0, -direction[2], direction[1]], [direction[2], 0, -direction[0]],
                     [-direction[1], direction[0], 0]])
    return np.eye(3) + math.sin(angle) * skew + (1 - math.cos(angle)) * skew @ skew


def forward_kinematics(robot, angles):
    transforms = {'base_link': np.eye(4)}
    for joint in robot.findall('joint'):
        transform = np.eye(4)
        origin = joint.find('origin')
        transform[:3, 3] = list(map(float, origin.get('xyz').split()))
        roll, pitch, yaw = map(float, origin.get('rpy').split())
        orientation = rotation([0, 0, 1], yaw) @ rotation([0, 1, 0], pitch) @ rotation([1, 0, 0], roll)
        if joint.get('type') == 'revolute':
            orientation = orientation @ rotation(list(map(float, joint.find('axis').get('xyz').split())), angles[joint.get('name')])
        transform[:3, :3] = orientation
        transforms[joint.find('child').get('link')] = transforms[joint.find('parent').get('link')] @ transform
    return transforms


class KukaKr25Tests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        path = Path(self.directory.name) / 'robot.urdf'
        write_urdf(path)
        self.source = path.read_text(encoding='utf-8')
        self.robot = ET.fromstring(self.source)
        self.angles = {f'joint_{index + 1}': math.radians(angle) for index, angle in enumerate(CAD_POSE_DEG)}

    def test_six_axes_match_official_limits_and_speeds(self):
        joints = read_joints(self.source)
        self.assertEqual(len(joints), 6)
        for index, joint in enumerate(joints):
            lower, upper = JOINT_LIMITS_DEG[index]
            self.assertAlmostEqual(joint['lower'], math.radians(lower), places=10)
            self.assertAlmostEqual(joint['upper'], math.radians(upper), places=10)
            self.assertLessEqual(joint['lower'], self.angles[joint['name']])
            self.assertGreaterEqual(joint['upper'], self.angles[joint['name']])
            limit = self.robot.find(f"joint[@name='{joint['name']}']/limit")
            self.assertAlmostEqual(float(limit.get('velocity')), math.radians(JOINT_SPEEDS_DEG[index]), places=10)

    def test_cad_pose_matches_independently_measured_bearing_centers(self):
        transforms = forward_kinematics(self.robot, self.angles)
        expected = {'link_1': [0, 0, .162], 'link_2': [.193591727, 0, .557],
                    'link_3': [.193591727, 0, 1.847], 'link_4': [.526591727, -.0005, 1.997],
                    'link_5': [1.807591727, 0, 1.997], 'flange': [1.934591727, 0, 1.997]}
        for link, position in expected.items():
            np.testing.assert_allclose(transforms[link][:3, 3], position, atol=1e-10)
        np.testing.assert_allclose(transforms['flange'][:3, 2], [1, 0, 0], atol=1e-10)
        np.testing.assert_allclose(transforms['flange'], transforms['tool0'], atol=1e-10)

    def test_each_axis_moves_only_its_descendants(self):
        reference = forward_kinematics(self.robot, self.angles)
        for index in range(1, 7):
            changed = forward_kinematics(self.robot, {**self.angles, f'joint_{index}': self.angles[f'joint_{index}'] + .2})
            parent = 'base_link' if index == 1 else f'link_{index - 1}'
            np.testing.assert_allclose(changed[parent], reference[parent], atol=1e-10)
            self.assertFalse(np.allclose(changed[f'link_{index}'], reference[f'link_{index}']))
            self.assertFalse(np.allclose(changed['flange'], reference['flange']))

    def test_all_bodies_and_shell_are_retained_and_system_has_flange(self):
        self.assertEqual(sorted(body for group in BODY_GROUPS for body in group), list(range(9)))
        self.assertIn(3, BODY_GROUPS[1])
        systems = read_urdf_systems(self.source)['systems']
        self.assertEqual(len(systems), 1)
        self.assertEqual(systems[0]['jointNames'], [f'joint_{index}' for index in range(1, 7)])
        self.assertEqual(systems[0]['baseLink'], 'base_link')
        self.assertEqual(systems[0]['tipLink'], 'tool0')
        self.assertIn('flange', systems[0]['toolLinks'])
        self.assertEqual(len(self.robot.findall('link/visual')), 7)
        self.assertEqual(len(self.robot.findall('link/collision')), 7)
        self.assertEqual(len(metadata('source')['snapPoints']), 2)


if __name__ == '__main__':
    unittest.main()
