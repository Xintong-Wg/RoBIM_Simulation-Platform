import assert from 'node:assert/strict';
import test from 'node:test';
import { buildFanucPostPayload, postRobotSystems } from './postProgram.js';
import { processTrajectoryVersion } from './processSimulation.js';
import { Matrix4 } from 'three';
import { buildPostControl } from './postControl.js';

const jointNames = ['j1', 'j2', 'j3', 'j4', 'j5', 'j6'];
const asset = { id: 'fanuc', urdfSystems: { systems: [{ id: 'arm', name: 'Arm', jointNames }] } };
const instance = { id: 'robot', assetId: 'fanuc', name: 'Fanuc' };
const operation = { id: 'cut', name: '切割', type: 'home', taskId: 'task', robotId: 'robot', robotSystemId: 'arm', homePosition: [0, 0, 0], homeJoints: [0, 0, 0, 0, 0, 0] };
const axes = jointNames.map(jointName => ({ instanceId: 'robot', jointName, type: 'revolute' })).reverse();
const trajectory = { version: processTrajectoryVersion, axes, start: [6, 5, 4, 3, 2, 1], points: [[12, 11, 10, 9, 8, 7]], segments: [[[12, 11, 10, 9, 8, 7]]], home: null };
const scene = { instances: [instance], process: { tasks: [{ id: 'task', enabled: true }], workpieces: [], operations: [operation], trajectories: { cut: trajectory } } };
const geometry = () => ({ baseWorld: new Matrix4().toArray(), toolInFlange: new Matrix4().toArray(), start: new Matrix4().toArray(), points: [new Matrix4().makeTranslation(1, 2, 3).toArray()], segments: [[new Matrix4().makeTranslation(1, 2, 3).toArray()]], home: null });

test('Fanuc payload follows robot joint order rather than planner axis order', () => {
  const system = postRobotSystems(scene, [asset])[0];
  const signals = Object.fromEntries(buildPostControl(scene, system).signals.map((signal, index) => [signal.key, index + 1]));
  const payload = buildFanucPostPayload(scene, [asset], system, { programName: 'ROBOT1', userFrame: 0, userTool: 1, control: { signals } }, geometry);
  assert.deepEqual(payload.operations[0].trajectory.start, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(payload.operations[0].trajectory.points[0], [7, 8, 9, 10, 11, 12]);
  assert.deepEqual(payload.operations[0].geometry.points[0], new Matrix4().makeTranslation(1, 2, 3).toArray());
});

test('Fanuc payload refuses to export without source base and TCP geometry', () => {
  assert.throws(() => buildFanucPostPayload(scene, [asset], postRobotSystems(scene, [asset])[0], { programName: 'ROBOT1' }), /缺少仿真基座/);
});

test('Fanuc payload rejects stale trajectories', () => {
  const stale = { ...scene, process: { ...scene.process, trajectories: { cut: { ...trajectory, version: 0 } } } };
  assert.throws(() => buildFanucPostPayload(stale, [asset], postRobotSystems(stale, [asset])[0], { programName: 'ROBOT1' }), /尚未规划或已失效/);
});

test('Fanuc payload rejects trajectories planned with interference bypass', () => {
  const bypassed = { ...scene, process: { ...scene.process, trajectories: { cut: { ...trajectory, ignorePlanningCollisions: true } } } };
  assert.throws(() => buildFanucPostPayload(bypassed, [asset], postRobotSystems(bypassed, [asset])[0], { programName: 'ROBOT1' }, geometry), /禁用屏蔽干涉并重新规划/);
});
