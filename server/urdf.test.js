import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ensureRobotBaseSnap, exportScene, normalizeUrdfSource, readJoints, readLinks, readUrdfSystems, replaceStepReferences } from './urdf.js';
import { availableTcpTools, emptyProcess, scheduleStation, stationSignals } from '../src/processSimulation.js';
import { defaultToolLink, operationAllowsAxis, preferredTcpTool, robotSystemForOperation, sceneRobotSystems } from '../src/robotSystems.js';
import { GANTRY_ASSET_ID, gantryJoints, gantryParameters, gantryUrdf } from '../parametricGantry.js';

test('reads selectable component links from URDF', () => {
  assert.deepEqual(readLinks('<robot name="rgv"><link name="rail_link"/><link name="carriage_link"/><link name="transfer_link"/></robot>'), ['rail_link', 'carriage_link', 'transfer_link']);
});

test('accepts UTF-8 BOM in imported and existing URDF files', () => {
  const source = '\uFEFF<?xml version="1.0"?><robot name="station"><link name="base"/><link name="carriage"/><joint name="travel" type="prismatic"><parent link="base"/><child link="carriage"/><limit lower="-1" upper="1"/></joint></robot>';
  assert.equal(normalizeUrdfSource(source).charCodeAt(0), 60);
  assert.deepEqual(readLinks(source), ['base', 'carriage']);
  assert.deepEqual(readJoints(source), [{ name: 'travel', type: 'prismatic', lower: -1, upper: 1 }]);
  assert.equal(readUrdfSystems(source).externalAxes[0].name, 'travel');
  assert.match(replaceStepReferences(source, new Map()), /^<\?xml/);

  const resourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bom-library-'));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'bom-export-'));
  try {
    const asset = { id: 'station', name: 'station', urdf: 'station.urdf', files: ['station.urdf'] };
    const assetRoot = path.join(resourceRoot, 'assets', asset.id);
    fs.mkdirSync(assetRoot, { recursive: true });
    fs.mkdirSync(path.join(output, 'urdf'));
    fs.mkdirSync(path.join(output, 'meshes'));
    fs.writeFileSync(path.join(assetRoot, asset.urdf), source);
    exportScene({ instances: [{ id: 'station-one', assetId: asset.id, position: [0, 0, 0], rotation: [0, 0, 0] }] }, [asset], resourceRoot, output);
    assert.match(fs.readFileSync(path.join(output, 'urdf', 'scene.urdf'), 'utf8'), /n_station-one_carriage/);
  } finally {
    fs.rmSync(resourceRoot, { recursive: true, force: true });
    fs.rmSync(output, { recursive: true, force: true });
  }
});

test('integrated URDF separates robot arms, shared external axes and fixed attachments', () => {
  const links = ['world', 'rail', 'robot_a_base', ...Array.from({ length: 6 }, (_, index) => `robot_a_link_${index + 1}`), 'robot_a_tcp', 'robot_b_base', ...Array.from({ length: 6 }, (_, index) => `robot_b_link_${index + 1}`), 'robot_b_tcp', 'fixture'];
  const joint = (name, type, parent, child) => `<joint name="${name}" type="${type}"><parent link="${parent}"/><child link="${child}"/></joint>`;
  const firstArm = Array.from({ length: 6 }, (_, index) => joint(`robot_a_joint_${index + 1}`, 'revolute', index ? `robot_a_link_${index}` : 'robot_a_base', `robot_a_link_${index + 1}`));
  const secondArm = Array.from({ length: 6 }, (_, index) => joint(`robot_b_joint_${index + 1}`, 'revolute', index ? `robot_b_link_${index}` : 'robot_b_base', `robot_b_link_${index + 1}`));
  const source = `<robot name="station">${links.map(name => `<link name="${name}"/>`).join('')}${[
    joint('rail_axis', 'prismatic', 'world', 'rail'), joint('mount_a', 'fixed', 'rail', 'robot_a_base'),
    ...firstArm, joint('a_tool', 'fixed', 'robot_a_link_6', 'robot_a_tcp'),
    joint('mount_b', 'fixed', 'rail', 'robot_b_base'), ...secondArm,
    joint('b_tool', 'fixed', 'robot_b_link_6', 'robot_b_tcp'), joint('fixture_mount', 'fixed', 'world', 'fixture'),
  ].join('')}</robot>`;
  const structure = readUrdfSystems(source);
  assert.equal(structure.systems.length, 2);
  assert.deepEqual(structure.systems.map(system => system.name), ['robot_a', 'robot_b']);
  assert.deepEqual(structure.systems.map(system => system.jointNames.length), [6, 6]);
  assert.ok(structure.systems.every(system => system.externalJointNames.includes('rail_axis')));
  assert.deepEqual(structure.externalAxes[0].robotSystemIds, structure.systems.map(system => system.id));
  assert.ok(structure.fixedAttachments.some(item => item.name === 'fixture'));
  assert.ok(structure.systems[0].linkNames.includes('robot_a_tcp'));
  assert.ok(!structure.systems[0].linkNames.includes('robot_b_tcp'));
  const asset = { id: 'station', urdfSystems: structure };
  const instance = { id: 'station-1', assetId: 'station', name: '工作站', tcpTools: [
    { id: 'a', link: 'robot_a_tcp', kind: 'cutting' }, { id: 'b', link: 'robot_b_tcp', kind: 'handling' },
  ] };
  const systems = sceneRobotSystems([instance], [asset]);
  assert.equal(systems.length, 2);
  assert.deepEqual(sceneRobotSystems([{ ...instance, removedLinks: ['robot_a_base', 'robot_a_link_1'] }], [asset]).map(system => system.name), ['robot_b']);
  assert.equal(robotSystemForOperation({ robotId: instance.id, robotSystemId: systems[1].id }, [instance], [asset]).name, 'robot_b');
  assert.deepEqual(availableTcpTools([instance], instance.id, systems[0]).map(tool => tool.id), ['a']);
  assert.equal(preferredTcpTool(availableTcpTools([instance], instance.id, systems[0]), { tcpToolId: 'a', type: 'cutting' }).id, 'a');
  assert.equal(preferredTcpTool(availableTcpTools([instance], instance.id, systems[0]), { tcpToolId: 'b', type: 'cutting' }), null);
  const attached = { id: 'attached', parentId: instance.id, parentLink: 'robot_a_tcp' };
  const nestedTool = { id: 'nested', parentId: attached.id, parentLink: 'body', tcpTools: [{ id: 'nested-tcp', link: 'body', kind: 'cutting' }] };
  assert.deepEqual(availableTcpTools([instance, attached, nestedTool], instance.id, systems[0]).map(tool => tool.id), ['a', 'nested-tcp']);
  assert.deepEqual(availableTcpTools([instance, attached, nestedTool], instance.id, systems[1]).map(tool => tool.id), ['b']);
  assert.equal(defaultToolLink(systems[1], 'handling'), 'robot_b_tcp');
  const robotOnRail = { id: 'arm', parentId: 'rail', assetId: 'station' };
  const rail = { id: 'rail', parentId: null };
  const axisOperation = { robotId: robotOnRail.id };
  assert.equal(operationAllowsAxis(axisOperation, systems[0], robotOnRail.id, 'robot_a_joint_1', [rail, robotOnRail]), true);
  assert.equal(operationAllowsAxis(axisOperation, systems[0], robotOnRail.id, 'rail_axis', [rail, robotOnRail]), false);
  assert.equal(operationAllowsAxis(axisOperation, systems[0], rail.id, 'rail_y_joint', [rail, robotOnRail]), false);
  assert.equal(operationAllowsAxis({ ...axisOperation, useExternalAxes: true }, systems[0], rail.id, 'rail_y_joint', [rail, robotOnRail]), true);
  const process = emptyProcess();
  process.operations = [
    { id: 'a', robotId: instance.id, robotSystemId: systems[0].id, zone: 'left' },
    { id: 'b', robotId: instance.id, robotSystemId: systems[1].id, zone: 'right' },
  ];
  process.trajectories = {
    a: { axes: [{ instanceId: instance.id, jointName: 'robot_a_joint_1' }, { instanceId: instance.id, jointName: 'rail_axis' }] },
    b: { axes: [{ instanceId: instance.id, jointName: 'robot_b_joint_1' }, { instanceId: instance.id, jointName: 'rail_axis' }] },
  };
  const scheduled = scheduleStation(process);
  assert.equal(scheduled.station.active.length, 1);
  assert.equal(stationSignals(scheduled, process.operations[1]).blocked, true);
  process.trajectories.b.axes.pop();
  assert.equal(scheduleStation(process).station.active.length, 2);
});

test('robot resources receive one editable base snap point', () => {
  const robot = { joints: [{ type: 'revolute' }], metadata: { snapPoints: [{ id: 'flange', name: '法兰中心', position: [1, 0, 2] }] } };
  assert.equal(ensureRobotBaseSnap(robot), true);
  assert.deepEqual(robot.metadata.snapPoints[0], { id: 'base-mount', name: '底座中心', position: [0, 0, 0], rotation: [0, 0, 0] });
  assert.equal(ensureRobotBaseSnap(robot), false);
  const rail = { joints: [{ type: 'prismatic' }], metadata: { snapPoints: [] } };
  assert.equal(ensureRobotBaseSnap(rail), false);
});
import { RAIL_ASSET_ID, railParameters, railSnapPoints } from '../parametricRail.js';
import { componentLinks } from '../src/componentLinks.js';

test('RGV exposes rail, carriage and transfer as binding targets', () => {
  assert.deepEqual(componentLinks({ id: 'rgv-2-axis', links: ['rail_link', 'carriage_link', 'transfer_link'] }), [
    { name: 'rail_link', label: '地轨' },
    { name: 'carriage_link', label: '小车' },
    { name: 'transfer_link', label: '伸缩机构' },
  ]);
});

test('parametric rail exports configured bases, travel and mounted equipment', () => {
  const resourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rail-library-test-'));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'rail-export-test-'));
  try {
    fs.mkdirSync(path.join(output, 'urdf'));
    fs.mkdirSync(path.join(output, 'meshes'));
    const asset = { id: RAIL_ASSET_ID, name: '参数化高架地轨', urdf: null, files: [], metadata: { snapPoints: railSnapPoints() } };
    const equipment = { id: 'tool', name: '设备', urdf: 'tool.urdf', files: [] };
    const toolRoot = path.join(resourceRoot, 'assets', 'tool');
    fs.mkdirSync(toolRoot, { recursive: true });
    fs.writeFileSync(path.join(toolRoot, 'tool.urdf'), '<robot name="tool"><link name="body"/></robot>');
    exportScene({ instances: [
      { id: 'rail', assetId: RAIL_ASSET_ID, parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], parameters: { lengthMm: 30000, baseCount: 3 }, jointValues: { base_2_y_joint: -15 } },
      { id: 'tool', assetId: 'tool', parentId: 'rail', parentLink: 'base_2', position: [0, 0, 0.2], rotation: [0, 0, 0] },
    ] }, [asset, equipment], resourceRoot, output);
    const urdf = fs.readFileSync(path.join(output, 'urdf', 'scene.urdf'), 'utf8');
    assert.equal((urdf.match(/type="prismatic"/g) || []).length, 3);
    assert.match(urdf, /name="n_rail_base_2_y_joint"[\s\S]*?lower="-30" upper="0"/);
    assert.match(urdf, /origin xyz="0 0 0\.45" rpy="0 0 0"/);
    assert.match(urdf, /name="place_tool"[\s\S]*?parent link="n_rail_base_2"/);
    const states = JSON.parse(fs.readFileSync(path.join(output, 'initial_joint_states.json'), 'utf8'));
    assert.equal(states.n_rail_base_2_y_joint, -15);
  } finally {
    fs.rmSync(resourceRoot, { recursive: true, force: true });
    fs.rmSync(output, { recursive: true, force: true });
  }
});

test('rail parameters stay within configured travel and base limits', () => {
  assert.deepEqual(railParameters({ lengthMm: 500, baseCount: 0 }), { lengthMm: 1000, baseCount: 1 });
  assert.deepEqual(railParameters({ lengthMm: 35000, baseCount: 4 }), { lengthMm: 30000, baseCount: 3 });
});

test('parametric gantry scales the supplied meshes and exports both travel axes', () => {
  const parameters = gantryParameters({ axis1LengthMm: 24000, axis2LengthMm: 5500, beamHeightMm: 3000, baseHeightMm: 2200, modelLengthMm: 28000 });
  const generated = gantryUrdf(parameters);
  assert.equal(readLinks(generated).length, 3);
  assert.deepEqual(readJoints(generated), gantryJoints(parameters));
  assert.match(generated, /scale="0\.001083382 0\.001 0\.001231803"/);
  const resourceRoot = path.resolve('resources');
  const asset = JSON.parse(fs.readFileSync(path.join(resourceRoot, 'assets.json'), 'utf8')).find(item => item.id === GANTRY_ASSET_ID);
  assert.ok(asset);
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'gantry-scene-test-'));
  try {
    fs.mkdirSync(path.join(output, 'urdf'));
    fs.mkdirSync(path.join(output, 'meshes'));
    exportScene({ instances: [{ id: 'gantry-one', assetId: GANTRY_ASSET_ID, parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], parameters, jointValues: { gantry_axis_1: 12, gantry_axis_2: 2 } }] }, [asset], resourceRoot, output);
    const urdf = fs.readFileSync(path.join(output, 'urdf', 'scene.urdf'), 'utf8');
    assert.match(urdf, /name="n_gantry-one_gantry_axis_1"/);
    assert.match(urdf, /name="n_gantry-one_gantry_axis_2"/);
    assert.equal(fs.readdirSync(path.join(output, 'meshes')).length, 3);
    const states = JSON.parse(fs.readFileSync(path.join(output, 'initial_joint_states.json'), 'utf8'));
    assert.equal(states['n_gantry-one_gantry_axis_1'], 12);
    assert.equal(states['n_gantry-one_gantry_axis_2'], 2);
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
});

test('RGV export preserves both axes and bundles meshes', () => {
  const resourceRoot = path.resolve('resources');
  const asset = JSON.parse(fs.readFileSync(path.join(resourceRoot, 'assets.json'), 'utf8')).find(item => item.id === 'rgv-2-axis');
  assert.ok(asset);
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'rgv-scene-test-'));
  try {
    fs.mkdirSync(path.join(output, 'urdf'));
    fs.mkdirSync(path.join(output, 'meshes'));
    exportScene({ instances: [{ id: 'rgv-one', assetId: asset.id, parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], jointValues: { rail_y_joint: -12, transfer_x_joint: 0.8 } }] }, [asset], resourceRoot, output);
    const urdf = fs.readFileSync(path.join(output, 'urdf', 'scene.urdf'), 'utf8');
    assert.equal((urdf.match(/<link /g) || []).length, 4);
    assert.equal((urdf.match(/<joint /g) || []).length, 3);
    assert.match(urdf, /lower="-24\.7" upper="0"/);
    assert.match(urdf, /lower="-1\.6" upper="1\.6"/);
    assert.equal(fs.readdirSync(path.join(output, 'meshes')).length, 3);
    const states = JSON.parse(fs.readFileSync(path.join(output, 'initial_joint_states.json'), 'utf8'));
    assert.equal(states['n_rgv-one_rail_y_joint'], -12);
    assert.equal(states['n_rgv-one_transfer_x_joint'], 0.8);
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
});

test('mesh offsets change exported visual and collision origins without moving joints', () => {
  const resourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-offset-library-'));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-offset-export-'));
  try {
    const asset = { id: 'offset-asset', name: 'offset', urdf: 'offset.urdf', files: ['offset.urdf', 'body.stl'] };
    const assetRoot = path.join(resourceRoot, 'assets', asset.id);
    fs.mkdirSync(assetRoot, { recursive: true });
    fs.mkdirSync(path.join(output, 'urdf'));
    fs.mkdirSync(path.join(output, 'meshes'));
    fs.writeFileSync(path.join(assetRoot, 'body.stl'), 'mesh');
    fs.writeFileSync(path.join(assetRoot, asset.urdf), '<robot name="offset"><link name="body"><visual><origin xyz="1 2 3"/><geometry><mesh filename="body.stl"/></geometry></visual><collision><geometry><mesh filename="body.stl"/></geometry></collision></link></robot>');
    exportScene({ instances: [{ id: 'one', assetId: asset.id, position: [4, 5, 6], rotation: [0, 0, 0], meshOffsets: { body: [0.1, -0.2, 0.3] } }] }, [asset], resourceRoot, output);
    const urdf = fs.readFileSync(path.join(output, 'urdf', 'scene.urdf'), 'utf8');
    assert.match(urdf, /<visual><origin xyz="1\.1 1\.8 3\.3"/);
    assert.match(urdf, /<collision><origin xyz="0\.1 -0\.2 0\.3"/);
    assert.match(urdf, /name="place_one"[\s\S]*?origin xyz="4 5 6"/);
  } finally {
    fs.rmSync(resourceRoot, { recursive: true, force: true });
    fs.rmSync(output, { recursive: true, force: true });
  }
});

test('deleted station branches leave other URDF systems intact', () => {
  const resourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'station-delete-library-'));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'station-delete-export-'));
  try {
    const asset = { id: 'station', name: '小站', urdf: 'station.urdf', files: ['station.urdf'] };
    const assetRoot = path.join(resourceRoot, 'assets', asset.id);
    fs.mkdirSync(assetRoot, { recursive: true });
    fs.mkdirSync(path.join(output, 'urdf'));
    fs.mkdirSync(path.join(output, 'meshes'));
    fs.writeFileSync(path.join(assetRoot, asset.urdf), '<robot name="station"><link name="base"/><link name="robot_a"/><link name="tool_a"/><link name="fixture"/><joint name="mount_a" type="fixed"><parent link="base"/><child link="robot_a"/></joint><joint name="tool_mount" type="fixed"><parent link="robot_a"/><child link="tool_a"/></joint><joint name="fixture_mount" type="fixed"><parent link="base"/><child link="fixture"/></joint></robot>');
    exportScene({ instances: [{ id: 'station-one', assetId: asset.id, position: [0, 0, 0], rotation: [0, 0, 0], removedLinks: ['robot_a'] }] }, [asset], resourceRoot, output);
    const urdf = fs.readFileSync(path.join(output, 'urdf', 'scene.urdf'), 'utf8');
    assert.doesNotMatch(urdf, /n_station-one_robot_a|n_station-one_tool_a|mount_a|tool_mount/);
    assert.match(urdf, /n_station-one_fixture/);
    assert.match(urdf, /fixture_mount/);
  } finally {
    fs.rmSync(resourceRoot, { recursive: true, force: true });
    fs.rmSync(output, { recursive: true, force: true });
  }
});

test('per-link rotation updates visual origins without rotating joints', () => {
  const resourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'link-rotation-library-'));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'link-rotation-export-'));
  try {
    const asset = { id: 'station', name: 'station', urdf: 'station.urdf', files: ['station.urdf'] };
    const assetRoot = path.join(resourceRoot, 'assets', asset.id);
    fs.mkdirSync(assetRoot, { recursive: true });
    fs.mkdirSync(path.join(output, 'urdf'));
    fs.mkdirSync(path.join(output, 'meshes'));
    fs.writeFileSync(path.join(assetRoot, asset.urdf), '<robot name="station"><link name="base"/><link name="fixture"><visual><geometry><box size="1 1 1"/></geometry></visual></link><joint name="fixture_mount" type="fixed"><parent link="base"/><child link="fixture"/><origin rpy="0 0 0"/></joint></robot>');
    exportScene({ instances: [{ id: 'one', assetId: asset.id, position: [0, 0, 0], rotation: [0, 0, 0], meshRotations: { fixture: [0, 0, Math.PI / 2] }, linkOffsets: { fixture: [1, 2, 3] }, linkRotations: { fixture: [0, 0, Math.PI / 4] } }] }, [asset], resourceRoot, output);
    const urdf = fs.readFileSync(path.join(output, 'urdf', 'scene.urdf'), 'utf8');
    assert.match(urdf, /visual><origin rpy="0 0 1\.5707963267948963"/);
    assert.match(urdf, /fixture_mount[\s\S]*?origin rpy="0 0 0\.7853981633974484" xyz="1 2 3"/);
  } finally {
    fs.rmSync(resourceRoot, { recursive: true, force: true });
    fs.rmSync(output, { recursive: true, force: true });
  }
});

test('reads adjustable joints and limits from URDF', () => {
  const joints = readJoints('<robot name="sample"><joint name="slide" type="prismatic"><limit lower="-2" upper="1"/></joint><joint name="hinge" type="revolute"><limit lower="-1.57" upper="1.57"/></joint><joint name="fixed" type="fixed"/></robot>');
  assert.deepEqual(joints, [
    { name: 'slide', type: 'prismatic', lower: -2, upper: 1 },
    { name: 'hinge', type: 'revolute', lower: -1.57, upper: 1.57 },
  ]);
});

test('rewrites STEP mesh references to generated STL', () => {
  const source = '<robot name="test"><link name="base"><visual><geometry><mesh filename="package://test/meshes/Arm.STEP"/></geometry></visual></link></robot>';
  const converted = replaceStepReferences(source, new Map([['arm.step', 'Arm.stl']]));
  assert.match(converted, /filename="Arm.stl"/);
  assert.match(converted, /scale="0.001 0.001 0.001"/);
});

test('export resolves Chinese mesh names without collisions', () => {
  const resourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-library-test-'));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-export-test-'));
  try {
    const asset = { id: 'asset-a', name: '中文模型', urdf: 'model.urdf', files: ['model.urdf', '地轨.stl', '小车.stl'] };
    const assetRoot = path.join(resourceRoot, 'assets', asset.id);
    fs.mkdirSync(assetRoot, { recursive: true });
    fs.mkdirSync(path.join(output, 'urdf'));
    fs.mkdirSync(path.join(output, 'meshes'));
    fs.writeFileSync(path.join(assetRoot, 'model.urdf'), '<robot name="test"><link name="body"><visual><geometry><mesh filename="package://asset_a/meshes/地轨.stl"/></geometry></visual><visual><geometry><mesh filename="package://asset_a/meshes/小车.stl"/></geometry></visual></link></robot>');
    for (const name of asset.files.slice(1)) fs.writeFileSync(path.join(assetRoot, name), 'mesh');
    exportScene({ instances: [{ id: 'one', assetId: asset.id, parentId: null, position: [0, 0, 0], rotation: [0, 0, 0] }] }, [asset], resourceRoot, output);
    assert.equal(fs.readdirSync(path.join(output, 'meshes')).length, 2);
  } finally {
    fs.rmSync(resourceRoot, { recursive: true, force: true });
    fs.rmSync(output, { recursive: true, force: true });
  }
});
