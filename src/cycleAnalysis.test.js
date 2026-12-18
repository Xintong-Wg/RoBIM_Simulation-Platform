import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeTaskCycle, createTaskCycleExport } from './cycleAnalysis.js';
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
  assert.equal(report.rows[0].phases.photo, 1);
  assert.equal(report.rows[0].phases.compute, 1.5);
  assert.equal(Object.values(report.rows[0].phases).reduce((sum, value) => sum + value, 0), report.rows[0].durationSeconds);
  assert.equal(report.warnings.length, 0);
});

test('workpiece report uses dependency scheduling even when operations are out of order', () => {
  const first = { ...operation('first', 'left', 'a'), workpieceId: 'part' };
  const second = { ...operation('second', 'right', 'b', 'first'), workpieceId: 'part' };
  const process = { ...emptyProcess(), workpieces: [{ id: 'part', name: '工件 A', position: [0, 0, 0] }], operations: [second, first] };
  const report = analyzeTaskCycle(process, task);
  const [part] = report.workpieces;
  assert.equal(report.rows[0].startSeconds, report.rows[1].endSeconds);
  assert.equal(part.rows[0].operation.id, 'first');
  assert.equal(part.durationSeconds, part.workSeconds);
  assert.equal(part.waitSeconds, 0);
  const exported = JSON.parse(JSON.stringify(createTaskCycleExport(report, task, '2026-12-02T00:00:00Z')));
  assert.equal(exported.schemaVersion, 1);
  assert.equal(exported.units.time, 's');
  assert.equal(exported.workpieces[0].operations.length, 2);
  assert.equal(exported.workpieces[0].durationSeconds, report.totalSeconds);
  assert.ok(exported.workpieces[0].operations.every(row => row.segments.length === row.pointCount));
});

test('cycle report respects interference zones, loopWorkpieces and camera phase accounting', () => {
  const first = { ...operation('first', 'left', 'a'), workpieceId: 'part', interferenceZoneId: 'shared' };
  const second = { ...operation('second', 'right', 'b'), workpieceId: 'other', interferenceZoneId: 'shared' };
  const process = { ...emptyProcess(), workpieces: [{ id: 'part', position: [0, 0, 0] }, { id: 'other', position: [0, 0, 0] }], operations: [first, second] };
  const report = analyzeTaskCycle(process, { ...task, workpieceIds: ['part', 'other'] });
  assert.equal(report.rows[1].startSeconds, report.rows[0].endSeconds);
  const looped = analyzeTaskCycle({ ...process, operations: [{ ...first, interferenceZoneId: '' }, { ...second, interferenceZoneId: '' }], workflow: { loopWorkpieces: true } }, { ...task, workpieceIds: ['part', 'other'] });
  assert.equal(looped.rows[1].startSeconds, looped.rows[0].endSeconds);
});

test('failed point generation blocks descendants and marks the workpiece cycle incomplete', () => {
  const broken = { id: 'broken', taskId: task.id, type: 'unknown', workpieceId: 'part', name: '失败' };
  const next = { ...operation('next', 'right', 'b', 'broken'), workpieceId: 'part' };
  const report = analyzeTaskCycle({ ...emptyProcess(), workpieces: [{ id: 'part', position: [0, 0, 0] }], operations: [broken, next] }, task);
  assert.equal(report.complete, false);
  assert.equal(report.rows[0].startSeconds, null);
  assert.equal(report.workpieces[0].durationSeconds, null);
  assert.equal(report.outputIntervalSeconds, null);
});

test('workpiece cycles include marker capacity queues and measured sampled travel', () => {
  const first = { ...operation('leave', 'left', 'a'), workpieceId: 'first', destinationZoneId: 'unload', pickup: [1, 0, 0], place: [3, 0, 0] };
  const second = { ...operation('arrive', 'right', 'b'), workpieceId: 'second', destinationZoneId: 'place', pickup: [0, 0, 0], place: [1, 0, 0] };
  const trajectory = { axes: [], points: Array.from({ length: 6 }, () => []), steps: [1, 1, 1, 1, 1, 1], initialPosition: [0, 0, 0], segmentTcpPositions: [[[0, 1, 0], [1, 1, 0]]], tcpPositions: [[1, 1, 0], [1, 1, 0], [1, 1, 0], [1, 1, 0], [1, 1, 0], [1, 1, 0]] };
  const process = { ...emptyProcess(), workpieces: [{ id: 'first', position: [1, 0, 0], loadingZoneId: 'place' }, { id: 'second', position: [0, 0, 0], loadingZoneId: 'load' }], operations: [first, second], zoneCapacities: { place: { name: '放置区', capacity: 1 }, unload: { name: '下料区', capacity: 2 } }, trajectories: { leave: trajectory, arrive: trajectory } };
  const report = analyzeTaskCycle(process, { ...task, workpieceIds: ['first', 'second'] });
  assert.equal(report.complete, true);
  assert.equal(report.rows[0].startSeconds, 0);
  assert.equal(report.rows[1].startSeconds, report.rows[0].endSeconds);
  assert.equal(report.workpieces[1].queueSeconds, 3);
  assert.equal(report.workpieces[0].distanceMm, 2000);
});
