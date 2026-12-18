import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { handlingGantryAsset, handlingGantryJoints, handlingGantryParameters, handlingGantryUrdf } from './parametricHandlingGantry.js';
import { exportScene, readJoints, readLinks } from './server/urdf.js';
import { sceneRobotSystems, robotSystemForOperation } from './src/robotSystems.js';
import { defaultAssetGroup } from './assetGroups.js';

test('handling gantry defaults match the requested dimensions with two XYZR heads', () => {
  assert.deepEqual(handlingGantryParameters(), { xLengthM: 21, yLengthM: 7, zStrokeM: 1.3, columnHeightM: 3.1 });
  const asset = handlingGantryAsset();
  assert.equal(defaultAssetGroup(asset), 'scene');
  assert.equal(asset.joints.length, 8);
  assert.equal(asset.metadata.motionPolicy, 'single-axis');
  const instances = [{ id: 'gantry', assetId: asset.id, ...asset.metadata.instanceDefaults }];
  const systems = sceneRobotSystems(instances, [asset]);
  assert.equal(systems.length, 2);
  assert.deepEqual(systems[0].jointNames, ['handling_x_1', 'handling_y_1', 'handling_z_1', 'handling_r_1']);
  assert.equal(robotSystemForOperation({ robotId: 'gantry', robotSystemId: 'handling_head_2' }, instances, [asset]).tipLink, 'handling_gripper_2');
  assert.ok(instances[0].jointValues.handling_x_1 < instances[0].jointValues.handling_x_2);
});

test('Z stroke allows 10 metres independently of column height and clamps larger values', () => {
  const values = handlingGantryParameters({ xLengthM: -1, yLengthM: Infinity, zStrokeM: 100, columnHeightM: 1.5 });
  assert.deepEqual(values, { xLengthM: 2, yLengthM: 7, zStrokeM: 10, columnHeightM: 1.5 });
  assert.equal(handlingGantryParameters({ zStrokeM: 10 }).zStrokeM, 10);
  assert.equal(handlingGantryParameters({ zStrokeM: 10, columnHeightM: 1.5 }).zStrokeM, 10);
  assert.equal(handlingGantryParameters({ zStrokeM: 0 }).zStrokeM, 0.1);
  assert.equal(readJoints(handlingGantryUrdf({ zStrokeM: 10 })).find(joint => joint.name === 'handling_z_1').upper, 10);
  assert.deepEqual(handlingGantryParameters({ xLengthM: null, yLengthM: '', zStrokeM: 'bad' }), handlingGantryParameters());
  assert.equal(handlingGantryParameters({ xLengthM: 21.2345 }).xLengthM, 21.235);
});

test('generated URDF keeps positive collision boxes, independent heads and downward Z', () => {
  const parameters = { xLengthM: 28, yLengthM: 8, zStrokeM: 1.8, columnHeightM: 3.8 };
  const source = handlingGantryUrdf(parameters);
  assert.deepEqual(readLinks(source), handlingGantryAsset().links);
  assert.deepEqual(readJoints(source), handlingGantryJoints(parameters));
  const root = new DOMParser().parseFromString(source, 'text/xml').documentElement;
  const visuals = Array.from(root.getElementsByTagName('visual'));
  assert.equal(visuals.length, root.getElementsByTagName('collision').length);
  assert.equal(visuals.filter(node => /column_\d_\d_foot/.test(node.getAttribute('name'))).length, 10);
  for (const box of Array.from(root.getElementsByTagName('box'))) assert.ok(box.getAttribute('size').split(' ').map(Number).every(value => value > 0));
  const joint = Array.from(root.getElementsByTagName('joint')).find(node => node.getAttribute('name') === 'handling_z_2');
  assert.equal(joint.getElementsByTagName('axis')[0].getAttribute('xyz'), '0 0 -1');
  assert.equal(root.getElementsByTagName('mesh').length, 0);
});

test('scene export preserves resized axes, R, initial positions and tool attachments without mesh files', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'handling-gantry-'));
  try {
    fs.mkdirSync(path.join(temporary, 'urdf'));
    fs.mkdirSync(path.join(temporary, 'meshes'));
    const asset = handlingGantryAsset();
    const tool = { id: 'tool', name: 'tool', urdf: 'tool.urdf', files: ['tool.urdf'] };
    fs.mkdirSync(path.join(temporary, 'assets', 'tool'), { recursive: true });
    fs.writeFileSync(path.join(temporary, 'assets', 'tool', 'tool.urdf'), '<robot name="tool"><link name="tool"/></robot>');
    exportScene({ instances: [
      { id: 'gantry', assetId: asset.id, parameters: { xLengthM: 30, yLengthM: 9 }, position: [1, 2, 0], rotation: [0, 0, 0], jointValues: { handling_x_1: 4, handling_r_2: 1.2 } },
      { id: 'tool', assetId: tool.id, parentId: 'gantry', parentLink: 'handling_gripper_2', position: [0, 0, .25], rotation: [0, 0, 0] },
    ] }, [asset, tool], temporary, temporary);
    const source = fs.readFileSync(path.join(temporary, 'urdf', 'scene.urdf'), 'utf8');
    assert.equal(readJoints(source).find(joint => joint.name === 'n_gantry_handling_x_1').upper, 28.8);
    assert.match(source, /parent link="n_gantry_handling_gripper_2"/);
    const states = JSON.parse(fs.readFileSync(path.join(temporary, 'initial_joint_states.json'), 'utf8'));
    assert.equal(states.n_gantry_handling_r_2, 1.2);
    assert.equal(fs.readdirSync(path.join(temporary, 'meshes')).length, 0);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});
