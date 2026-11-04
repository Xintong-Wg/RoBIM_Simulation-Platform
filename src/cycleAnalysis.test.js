import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeTaskCycle } from './cycleAnalysis.js';
import { emptyProcess, operationPointSteps, operationPoints } from './processSimulation.js';

const task = { id: 'task', name: '任务', workpieceIds: ['part'] };
const operation = (id, zone, robotId, dependsOn = '') => ({ id, taskId: task.id, type: 'handling', name: id, zone, robotId, dependsOn, pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50, pointSpeedMmS: 100 });

test('cycle report overlaps independent operations and serializes shared resources', () => {
  const first = operation('first', 'left', 'robot-a');
  const second = operation('second', 'right', 'robot-b');
  const third = operation('third', 'left', 'robot-c');
  const report = analyzeTaskCycle({ ...emptyProcess(), operations: [first, second, third] }, task);
  assert.equal(report.rows[0].startSeconds, 0);
  assert.equal(report.rows[1].startSeconds, 0);
  assert.equal(report.rows[2].startSeconds, report.rows[0].endSeconds);
  assert.equal(report.totalSeconds, report.rows[0].durationSeconds + report.rows[2].durationSeconds);
  assert.ok(report.workSeconds > report.totalSeconds);
});

test('cycle report respects dependencies and reports missing inverse kinematics', () => {
  const first = operation('first', 'left', 'robot-a');
  const second = operation('second', 'right', 'robot-b', 'first');
  const report = analyzeTaskCycle({ ...emptyProcess(), operations: [first, second] }, task);
  assert.equal(report.rows[1].startSeconds, report.rows[0].endSeconds);
  assert.equal(report.operationCount, 2);
  assert.equal(report.warnings.filter(item => item.includes('逆解轨迹')).length, 2);
});

test('cycle report overlaps first part cutting with second part handling', () => {
  const operations = [
    { ...operation('carry-first', 'shared', 'handler'), workpieceId: 'first' },
    { ...operation('cut-first', 'shared', 'cutter', 'carry-first'), type: 'cutting', workpieceId: 'first' },
    { ...operation('carry-second', 'shared', 'handler', 'carry-first'), workpieceId: 'second' },
  ];
  const workpieces = ['first', 'second'].map(id => ({ id, position: [0, 0, 0], thickness: 0.01, contours: [{ closed: true, points: [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]] }] }));
  const report = analyzeTaskCycle({ ...emptyProcess(), workpieces, operations }, task);
  assert.equal(report.rows.length, 3);
  assert.equal(report.rows[1].startSeconds, report.rows[0].endSeconds);
  assert.equal(report.rows[2].startSeconds, report.rows[0].endSeconds);
  assert.ok(report.totalSeconds < report.rows.reduce((total, row) => total + row.durationSeconds, 0));
});

test('planned cutting cycle includes return home time and distance', () => {
  const workpiece = { id: 'part', thickness: 0.01, position: [0, 0, 0], contours: [{ closed: true, points: [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]] }] };
  const cutting = { id: 'cut', taskId: task.id, type: 'cutting', name: '切割', robotId: 'robot', workpieceId: workpiece.id, pointSpeedMmS: 100 };
  const points = operationPoints(cutting, { workpieces: [workpiece] });
  const trajectory = { axes: [{ type: 'revolute' }], start: [0], home: [0], homeDistanceMm: 120, points: points.map((_, index) => [(index + 1) * 0.1]) };
  const process = { ...emptyProcess(), workpieces: [workpiece], operations: [cutting], trajectories: { cut: trajectory } };
  const report = analyzeTaskCycle(process, task);
  const steps = operationPointSteps(cutting, process, trajectory);
  assert.equal(report.rows[0].durationSeconds, steps.reduce((total, count) => total + count, 0) * 0.5);
  assert.ok(report.rows[0].durationSeconds > steps.slice(0, -1).reduce((total, count) => total + count, 0) * 0.5);
  assert.ok(report.rows[0].distanceMm >= trajectory.homeDistanceMm);
});

test('To-hand cycle includes exposure and computation without robot motion warnings', () => {
  const workpiece = { id: 'part', size: [1, 1], thickness: 0.01, position: [0, 0, 0], contours: [] };
  const camera = { id: 'scan', taskId: task.id, type: 'camera', name: '拍照', workpieceId: workpiece.id, camera: { mount: 'tohand', fixedInstanceId: 'camera-stand', fixedTcpToolId: 'camera-tcp', position: [0, 0, 1], rotation: [Math.PI, 0, 0], photoMs: 1000, computeMs: 1500 } };
  const process = { ...emptyProcess(), workpieces: [workpiece], operations: [camera], trajectories: { scan: { axes: [], start: [], points: [[]], home: null } } };
  const report = analyzeTaskCycle(process, task);
  assert.equal(report.rows[0].robotName, 'To-hand 固定相机');
  assert.equal(report.rows[0].durationSeconds, 2.5);
  assert.equal(report.warnings.length, 0);
});
