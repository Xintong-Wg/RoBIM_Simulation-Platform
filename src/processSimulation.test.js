import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { advancePlaybackClock, allOperationPoints, applyProcessUpdate, availableTcpTools, canUseOperationAsPredecessor, collisionSettings, cuttingPoseLimits, editablePointField, elapsedTickAdvance, emptyProcess, flangeAxisSign, flangeTargetZSign, handlingFlangeTiltLimit, handlingTcpTiltLimit, handlingWorkpiecePosition, handlingWorkpiecePositionAtTime, hasStaleActiveTrajectories, nextHandlingPickup, operationJointSample, operationJointSampleAtTime, operationPointSteps, operationPoints, operationSegmentWeights, orderOperationsByDependency, parseDxfWorkpiece, planRrtConnect, processSettings, processTasks, processTrajectoryVersion, removeProcessItem, resetProcessWorkpieces, resetSelectedProcessTasks, resetStation, scheduleStation, selectedOperations, setOperationGroupSpeed, solvePositionIK, stationSignals, stitchedContours, tickStation, transitWaypointTargets, updateProcessSettings, visibleOperation, visibleWorkpiece, workpieceForOperation } from './processSimulation.js';

test('process settings update matching operations and invalidate old trajectories', () => {
  const process = { ...emptyProcess(), operations: [{ id: 'carry', type: 'handling', travelSpeedMmS: 400 }, { id: 'cut', type: 'cutting', travelSpeedMmS: 150 }], trajectories: { carry: { version: processTrajectoryVersion } }, station: { state: 'running', active: ['carry'], completed: [], elapsed: {} } };
  const updated = updateProcessSettings(process, 'handling', { safeDistanceMm: 25, safeHeightMm: 180, tcpToleranceDeg: 12, travelSpeedMmS: 500 });
  assert.equal(processSettings(updated, 'handling').safeDistanceMm, 25);
  assert.equal(updated.operations[0].safeHeightMm, 180);
  assert.equal(processSettings({}, 'handling').safeHeightMm, 100);
  assert.equal(updated.operations[0].travelSpeedMmS, 500);
  assert.equal(updated.operations[0].tcpToleranceDeg, 12);
  assert.equal(updated.operations[1].travelSpeedMmS, 150);
  assert.deepEqual(updated.trajectories, {});
  assert.equal(updated.station.state, 'idle');
  assert.equal(processSettings({}, 'cutting').safeHeightMm, 100);
  const cuttingUpdated = updateProcessSettings(updated, 'cutting', { safeHeightMm: 220, tcpToleranceDeg: 25 });
  assert.equal(cuttingUpdated.operations[1].safeHeightMm, 220);
  assert.equal(cuttingUpdated.operations[1].tcpToleranceDeg, 25);
  assert.equal(cuttingUpdated.operations[0].safeHeightMm, 180);
  assert.equal(cuttingUpdated.operations[0].tcpToleranceDeg, 12);
  const saved = JSON.parse(JSON.stringify({ process: cuttingUpdated }));
  assert.equal(processSettings(saved.process, 'handling').tcpToleranceDeg, 12);
  assert.equal(processSettings(saved.process, 'cutting').tcpToleranceDeg, 25);
});

test('visibility does not change the checked task execution set', () => {
  const operation = { id: 'op', taskId: 'task', workpieceId: 'part' };
  const process = { tasks: [{ id: 'task', enabled: true, visible: false, workpieceIds: ['part'] }], workpieces: [{ id: 'part' }], operations: [operation] };
  assert.deepEqual(selectedOperations(process), [operation]);
  assert.equal(visibleWorkpiece(process, 'part'), false);
  assert.equal(visibleOperation(process, operation), false);
  process.tasks[0].visible = true;
  process.workpieces[0].visible = false;
  assert.equal(visibleWorkpiece(process, 'part'), false);
  assert.equal(visibleOperation(process, operation), false);
});

test('reset restores only checked task parts and preserves other trajectories', () => {
  const process = {
    tasks: [{ id: 'selected', enabled: true, workpieceIds: ['a'] }, { id: 'other', enabled: false, workpieceIds: ['b'] }],
    workpieces: [{ id: 'a', position: [1, 0, 0] }, { id: 'b', position: [2, 0, 0] }],
    operations: [{ id: 'move-a', taskId: 'selected', workpieceId: 'a' }, { id: 'move-b', taskId: 'other', workpieceId: 'b' }],
    trajectories: { 'move-a': { version: 1 }, 'move-b': { version: 1 } },
    station: { state: 'complete', active: [], completed: ['move-a', 'move-b'], elapsed: {} },
  };
  const saved = { workpieces: [{ id: 'a', position: [0, 0, 0] }, { id: 'b', position: [0, 0, 0] }] };
  const reset = resetSelectedProcessTasks(process, saved);
  assert.deepEqual(reset.workpieces.map(part => part.position), [[0, 0, 0], [2, 0, 0]]);
  assert.deepEqual(Object.keys(reset.trajectories), ['move-b']);
  assert.deepEqual(reset.station.completed, ['move-b']);
});

test('collision settings clamp scene and tool inflation independently to 0-100 mm', () => {
  assert.equal(collisionSettings({}).sceneInflationMm, 100);
  assert.equal(collisionSettings({}).toolInflationMm, 100);
  assert.equal(collisionSettings({ collision: { sceneInflationMm: 250, toolInflationMm: 150 } }).sceneInflationMm, 100);
  assert.equal(collisionSettings({ collision: { sceneInflationMm: -1, toolInflationMm: 0 } }).sceneInflationMm, 0);
  assert.equal(collisionSettings({ collision: { sceneInflationMm: 0, toolInflationMm: 0 } }).toolInflationMm, 0);
});

const dxf = `0
SECTION
2
ENTITIES
0
LWPOLYLINE
90
4
70
1
10
0
20
0
10
100
20
0
10
100
20
50
10
0
20
50
0
ENDSEC
0
EOF
`;

test('DXF workpiece uses millimetres and cutting strategy adds safe transitions', () => {
  const workpiece = parseDxfWorkpiece(dxf, 'plate.dxf', 10);
  assert.deepEqual(workpiece.size, [0.1, 0.05]);
  assert.equal(workpiece.thickness, 0.01);
  assert.deepEqual(workpiece.rotation, [0, 0, 0]);
  assert.equal(workpiece.contours[0].closed, true);
  const points = operationPoints({ type: 'cutting', workpieceId: workpiece.id, safeHeightMm: 100 }, { workpieces: [workpiece] });
  assert.equal(points[0].kind, 'approach');
  assert.equal(points.at(-1).pointType, 'safe_exit');
  assert.equal(points[0].position[2], 0.24);
  assert.equal(points[1].kind, 'descend');
  assert.equal(points.find(point => point.kind === 'pierce').position[2], 0.02);
  assert.ok(points.every(point => point.processSource === 'cutting-library'));
});

test('separate DXF edges form a closed contour with library authored vertical knives', () => {
  const contours = stitchedContours([
    { points: [[0, 0], [1, 0]], closed: false },
    { points: [[1, 1], [1, 0]], closed: false },
    { points: [[1, 1], [0, 1]], closed: false },
    { points: [[0, 1], [0, 0]], closed: false },
  ]);
  assert.equal(contours.length, 1);
  assert.equal(contours[0].closed, true);
  const workpiece = { id: 'plate', thickness: 0.01, position: [0, 0, 0], contours };
  const points = operationPoints({ type: 'cutting', workpieceId: 'plate', safeHeightMm: 20 }, { workpieces: [workpiece] });
  assert.ok(points.length > 7);
  assert.equal(new Set(points.map(point => point.cutId)).size, 4);
  const direction = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion().fromArray(points[1].tcpQuaternion));
  assert.ok(direction.distanceTo(new THREE.Vector3(0, 0, -1)) < 1e-9);
});

test('legacy fixed bevel angle cannot override unannotated library cuts', () => {
  const workpiece = parseDxfWorkpiece(dxf, 'plate.dxf', 10);
  const point = operationPoints({ type: 'cutting', workpieceId: workpiece.id, bevelAngleDeg: 30 }, { workpieces: [workpiece] })[1];
  const orientation = new THREE.Quaternion().fromArray(point.tcpQuaternion);
  const zAxis = new THREE.Vector3(0, 0, 1).applyQuaternion(orientation);
  const yAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(orientation);
  assert.ok(zAxis.distanceTo(new THREE.Vector3(0, 0, -1)) < 1e-9);
  assert.ok(Math.abs(yAxis.z) < 1e-9);
});

test('cutting pose limits allow separate TCP and flange tolerances', () => {
  const defaults = cuttingPoseLimits({});
  assert.ok(Math.abs(defaults.tcpTolerance - Math.PI / 9) < 1e-12);
  assert.ok(Math.abs(defaults.flangeTilt - 70 * Math.PI / 180) < 1e-12);
  const customized = cuttingPoseLimits({ tcpToleranceDeg: 15, flangeTiltLimitDeg: 110 });
  assert.ok(Math.abs(customized.tcpTolerance - Math.PI / 12) < 1e-12);
  assert.ok(Math.abs(customized.flangeTilt - 11 * Math.PI / 18) < 1e-12);
});

test('handling flange tilt defaults near downward and accepts a stricter setting', () => {
  assert.ok(Math.abs(handlingFlangeTiltLimit({}) - Math.PI / 9) < 1e-12);
  assert.ok(Math.abs(handlingFlangeTiltLimit({ flangeTiltLimitDeg: 25 }) - 25 * Math.PI / 180) < 1e-12);
});

test('handling TCP and flange angle limits remain independent', () => {
  assert.ok(Math.abs(handlingTcpTiltLimit({}) - 10 * Math.PI / 180) < 1e-12);
  assert.ok(Math.abs(handlingTcpTiltLimit({ tcpToleranceDeg: 35 }) - 35 * Math.PI / 180) < 1e-12);
  assert.ok(Math.abs(handlingTcpTiltLimit({ tcpToleranceDeg: 0 })) < 1e-12);
  assert.ok(Math.abs(handlingFlangeTiltLimit({ tcpToleranceDeg: 35 }) - 20 * Math.PI / 180) < 1e-12);
});

test('flange target direction is stored per independent robot system', () => {
  const instances = [{ id: 'station', flangeAxisSigns: { first: -1, second: 1 }, flangeWorldZSigns: { first: 1, second: -1 } }];
  assert.equal(flangeAxisSign({ robotId: 'station', robotSystemId: 'first' }, instances), -1);
  assert.equal(flangeAxisSign({ robotId: 'station', robotSystemId: 'second' }, instances), 1);
  assert.equal(flangeAxisSign({ robotId: 'station', robotSystemId: 'third' }, instances), 1);
  assert.equal(flangeTargetZSign({ robotId: 'station', robotSystemId: 'first' }, instances), 1);
  assert.equal(flangeTargetZSign({ robotId: 'station', robotSystemId: 'second' }, instances), -1);
  assert.equal(flangeTargetZSign({ robotId: 'station', robotSystemId: 'third' }, instances), -1);
});

test('task checkboxes limit station execution to enabled tasks', () => {
  const process = { ...emptyProcess(), tasks: [{ id: 'first', enabled: true }, { id: 'second', enabled: false }], operations: [{ id: 'cut', taskId: 'first' }, { id: 'move', taskId: 'second' }] };
  assert.deepEqual(selectedOperations(process).map(item => item.id), ['cut']);
  assert.deepEqual(scheduleStation(process).station.active, ['cut']);
});

test('disabled tasks do not invalidate a running trajectory', () => {
  const process = { ...emptyProcess(), tasks: [{ id: 'active', enabled: true }, { id: 'skipped', enabled: false }], operations: [{ id: 'cut', taskId: 'active' }, { id: 'other', taskId: 'skipped' }], trajectories: { cut: { version: processTrajectoryVersion } } };
  assert.equal(hasStaleActiveTrajectories(process), false);
  assert.equal(hasStaleActiveTrajectories({ ...process, trajectories: { cut: { version: processTrajectoryVersion - 1 } } }), true);
});

test('library paths reject individual point skips and preserve authored sequence', () => {
  const workpiece = parseDxfWorkpiece(dxf, 'plate.dxf', 10);
  const operation = { type: 'cutting', workpieceId: workpiece.id, safeHeightMm: 20, disabledPointIndices: [2], pointSpeeds: { 3: 12 } };
  const process = { workpieces: [workpiece] };
  const points = allOperationPoints(operation, process);
  assert.ok(points.length > 7);
  assert.throws(() => operationPoints(operation, process), /不能跳过单点/);
  assert.equal(points[3].speedMmS, 12);
});

test('workpiece ABC rotation transforms cutting points and local safe direction', () => {
  const workpiece = parseDxfWorkpiece(dxf, 'rotated.dxf', 10);
  workpiece.position = [1, 2, 0.5];
  workpiece.rotation = [Math.PI / 2, 0, 0];
  const points = operationPoints({ type: 'cutting', workpieceId: workpiece.id, safeHeightMm: 100 }, { workpieces: [workpiece] });
  const approach = new THREE.Vector3(...points.find(point => point.kind === 'descend').position);
  const pierce = new THREE.Vector3(...points.find(point => point.kind === 'pierce').position);
  assert.ok(approach.clone().sub(pierce).distanceTo(new THREE.Vector3(0, -0.2, 0)) < 1e-9);
  assert.ok(Math.abs(pierce.z - 0.475) < 1e-9);
});

test('handling strategy includes pick, place and safe moves', () => {
  const points = operationPoints({ type: 'handling', pickup: [0, 0, 0], place: [1, 0, 0], safeHeightMm: 50 }, emptyProcess());
  assert.deepEqual(points.map(point => point.kind), ['approach-pick', 'pick', 'lift', 'transfer', 'place', 'retreat']);
  assert.deepEqual(points[3].position, [1, 0, 0.05]);
});

test('unloading pickup defaults to the prior handling destination', () => {
  const workpiece = { id: 'part', position: [0.02, 0.03, 0.01] };
  const carry = { id: 'load', type: 'handling', workpieceId: 'part', pickup: [0.1, 0.2, 0.3], place: [0.4, 0.5, 0.6] };
  const process = { ...emptyProcess(), workpieces: [workpiece], operations: [carry, { id: 'cut', type: 'cutting', workpieceId: 'part' }] };
  assert.ok(nextHandlingPickup(process, 'part').every((value, index) => Math.abs(value - [0.32, 0.33, 0.31][index]) < 1e-9));
  assert.deepEqual(nextHandlingPickup({ ...process, workpieces: [{ ...workpiece, position: [0.32, 0.33, 0.31] }], station: { ...resetStation(), completed: ['load'] } }, 'part'), [0.32, 0.33, 0.31]);
});

test('cutting uses the planned placement exactly once before and after handling playback', () => {
  const workpiece = parseDxfWorkpiece(dxf, 'task-2.dxf', 10);
  workpiece.position = [11.6800754378176, 7.01449045670916, 0.621];
  const loading = { id: 'load', type: 'handling', workpieceId: workpiece.id, pickup: [...workpiece.position], place: [13.8337, 10.7697887267396, 0.881] };
  const cutting = { id: 'cut', type: 'cutting', workpieceId: workpiece.id, safeHeightMm: 100, dependsOn: loading.id };
  const process = { ...emptyProcess(), workpieces: [workpiece], operations: [loading, cutting] };
  const predicted = workpieceForOperation(cutting, process);
  predicted.position.forEach((value, axis) => assert.ok(Math.abs(value - loading.place[axis]) < 1e-9));
  const pointBefore = operationPoints(cutting, process)[0].position;
  const reordered = { ...process, operations: [cutting, loading] };
  assert.deepEqual(operationPoints(cutting, reordered)[0].position, pointBefore);
  const afterPlayback = { ...process, workpieces: [{ ...workpiece, position: [...loading.place] }], station: { ...resetStation(), completed: [loading.id] } };
  const pointAfter = operationPoints(cutting, afterPlayback)[0].position;
  pointBefore.forEach((value, axis) => assert.ok(Math.abs(value - pointAfter[axis]) < 1e-9));
  assert.deepEqual(workpiece.position, loading.pickup);
});

test('planning later handling and other workpieces resolves preceding placements without double translation', () => {
  const workpieces = [{ id: 'top', position: [0, 0, 0.1] }, { id: 'bottom', position: [0, 0, 0] }];
  const load = { id: 'load', type: 'handling', workpieceId: 'top', pickup: [0, 0, 0.12], place: [2, 0, 1.02] };
  const unload = { id: 'unload', type: 'handling', workpieceId: 'top', pickup: [2, 0, 1.02], place: [4, 0, 0.02], dependsOn: 'load' };
  const next = { id: 'next', type: 'handling', workpieceId: 'bottom', dependsOn: 'unload' };
  const process = { ...emptyProcess(), workpieces, operations: [next, unload, load] };
  assert.deepEqual(workpieceForOperation(unload, process).position, [2, 0, 1]);
  const removedTop = workpieceForOperation({ ...next, workpieceId: 'top' }, process);
  removedTop.position.forEach((value, axis) => assert.ok(Math.abs(value - [4, 0, 0][axis]) < 1e-9));
  const completed = { ...process, workpieces: [removedTop, workpieces[1]], station: { ...resetStation(), completed: ['load', 'unload'] } };
  assert.deepEqual(workpieceForOperation({ ...next, workpieceId: 'top' }, completed).position, removedTop.position);
});

test('a handling operation created before cutting can select cutting as its predecessor', () => {
  const operations = [{ id: 'unload', type: 'handling', dependsOn: 'cut' }, { id: 'cut', type: 'cutting' }];
  assert.equal(canUseOperationAsPredecessor(operations, 'unload', 'cut'), true);
  assert.equal(canUseOperationAsPredecessor(operations, 'cut', 'unload'), false);
  assert.deepEqual(orderOperationsByDependency(operations).map(item => item.id), ['cut', 'unload']);
  assert.throws(() => orderOperationsByDependency([{ ...operations[0], dependsOn: 'cut' }, { ...operations[1], dependsOn: 'unload' }]));
});

test('handling carries the workpiece, places it, then returns home before completion', () => {
  const operation = { id: 'carry', type: 'handling', robotId: 'robot', workpieceId: 'part', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50, pointSpeedMmS: 1000 };
  const trajectory = { axes: [{ instanceId: 'robot', jointName: 'joint_1' }], start: [0], home: [0], homeDistanceMm: 100, points: [[0.1], [0.2], [0.3], [0.4], [0.5], [0.6]] };
  let process = scheduleStation({ ...emptyProcess(), workpieces: [{ id: 'part', position: [0.02, 0, 0] }], operations: [operation], trajectories: { carry: trajectory } });
  const preview = handlingWorkpiecePosition(operation, process, trajectory, 3);
  assert.ok(preview[0] > 0.02);
  const placeTicks = operationPointSteps(operation, process, trajectory).slice(0, 5).reduce((total, count) => total + count, 0);
  for (let index = 0; index < placeTicks; index++) process = tickStation(process);
  assert.ok(Math.abs(process.workpieces[0].position[0] - 0.12) < 1e-9);
  assert.equal(process.station.state, 'running');
  const pointTicks = operationPointSteps(operation, process, trajectory).slice(0, 6).reduce((total, count) => total + count, 0);
  for (let index = placeTicks; index < pointTicks; index++) process = tickStation(process);
  assert.ok(operationJointSampleAtTime(operation, process, trajectory, pointTicks)[0] > 0);
  assert.equal(process.station.state, 'running');
  for (let index = 0; index < 10 && process.station.state === 'running'; index++) process = tickStation(process);
  assert.equal(operationJointSampleAtTime(operation, process, trajectory, operationPointSteps(operation, process, trajectory).reduce((total, count) => total + count, 0))[0], 0);
  assert.equal(process.station.state, 'complete');
});

test('cutting returns home after the final process point before completing', () => {
  const workpiece = parseDxfWorkpiece(dxf, 'cut.dxf', 10);
  const operation = { id: 'cut', type: 'cutting', robotId: 'robot', workpieceId: workpiece.id, pointSpeedMmS: 100 };
  const points = operationPoints(operation, { workpieces: [workpiece] });
  const trajectory = { axes: [{ instanceId: 'robot', jointName: 'joint_1', type: 'revolute' }], start: [0], home: [0], homeDistanceMm: 100, points: points.map((_, index) => [(index + 1) * 0.1]) };
  let process = scheduleStation({ ...emptyProcess(), workpieces: [workpiece], operations: [operation], trajectories: { cut: trajectory } });
  const steps = operationPointSteps(operation, process, trajectory);
  assert.equal(steps.length, points.length + 1);
  const pointTicks = steps.slice(0, -1).reduce((total, count) => total + count, 0);
  for (let index = 0; index < pointTicks; index++) process = tickStation(process);
  assert.equal(process.station.state, 'running');
  const halfway = operationJointSampleAtTime(operation, process, trajectory, pointTicks + steps.at(-1) / 2)[0];
  assert.ok(halfway > 0 && halfway < trajectory.points.at(-1)[0]);
  assert.ok(operationJointSample(operation, process, trajectory, pointTicks)[0] < trajectory.points.at(-1)[0]);
  for (let index = 0; index < steps.at(-1); index++) process = tickStation(process);
  assert.equal(process.station.state, 'complete');
  assert.deepEqual(operationJointSample(operation, process, trajectory, pointTicks + steps.at(-1)), trajectory.home);
});

test('TCP tools on robot descendants are available to process planning', () => {
  const instances = [{ id: 'robot' }, { id: 'tool', parentId: 'robot', tcpTools: [{ id: 'tcp', kind: 'handling' }], activeTcpId: 'tcp' }, { id: 'unrelated', tcpTools: [{ id: 'other' }] }];
  assert.deepEqual(availableTcpTools(instances, 'robot').map(item => item.id), ['tcp']);
});

test('cutting TCP on a robot child without an explicit flange link remains selectable', () => {
  const instances = [{ id: 'robot' }, { id: 'torch', parentId: 'robot', tcpTools: [{ id: 'cut-tcp', kind: 'cutting', link: 'torch-tip' }] }];
  const system = { linkNames: ['base', 'flange'] };
  assert.deepEqual(availableTcpTools(instances, 'robot', system).map(item => item.id), ['cut-tcp']);
});

test('starting a station keeps generated joint trajectories for playback', () => {
  const operation = { id: 'move', type: 'handling', robotId: 'robot', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50 };
  const current = { ...emptyProcess(), operations: [operation] };
  const trajectory = { axes: [{ instanceId: 'robot', jointName: 'joint_1' }], start: [0], points: [[0.1], [0.2], [0.3], [0.4], [0.5], [0.6]] };
  const trajectories = { move: trajectory };
  const station = scheduleStation({ ...current, trajectories, station: resetStation() }).station;
  const running = applyProcessUpdate(current, { trajectories, station });
  assert.equal(running.station.state, 'running');
  assert.equal(running.trajectories.move, trajectory);
  assert.ok(operationJointSample(operation, running, running.trajectories.move, 0)[0] > 0);
  assert.deepEqual(applyProcessUpdate(running, { operations: [] }).trajectories, {});
});

test('only handling pick and place are editable; transitions derive from them', () => {
  const operation = { type: 'handling', pickup: [0, 0, 0.02], place: [1, 0, 0.03], safeHeightMm: 50, pointOverrides: { 0: [9, 9, 9], 1: [9, 9, 9], 3: [9, 9, 9] } };
  assert.deepEqual(Array.from({ length: 6 }, (_, index) => editablePointField(operation, index)), [null, 'pickup', null, null, 'place', null]);
  const points = operationPoints(operation, emptyProcess());
  assert.deepEqual(points.map(point => point.position), [[0, 0, 0.07], [0, 0, 0.02], [0, 0, 0.07], [1, 0, 0.08], [1, 0, 0.03], [1, 0, 0.08]]);
  assert.equal(editablePointField({ type: 'cutting' }, 1), null);
});

test('legacy workpieces remain visible in a default task and points expose speed', () => {
  const workpiece = parseDxfWorkpiece(dxf, 'legacy.dxf', 8);
  const process = { ...emptyProcess(), workpieces: [workpiece] };
  assert.deepEqual(processTasks(process)[0].workpieceIds, [workpiece.id]);
  const points = operationPoints({ type: 'cutting', workpieceId: workpiece.id, pointSpeedMmS: 40, pointSpeeds: { 1: 12 } }, process);
  assert.equal(points[0].speedMmS, 40);
  assert.equal(points[1].speedMmS, 12);
  const slow = operationPointSteps({ type: 'handling', pickup: [0, 0, 0], place: [1, 0, 0], pointSpeedMmS: 100 }, process);
  const fast = operationPointSteps({ type: 'handling', pickup: [0, 0, 0], place: [1, 0, 0], pointSpeedMmS: 1000 }, process);
  assert.ok(slow.reduce((sum, value) => sum + value, 0) > fast.reduce((sum, value) => sum + value, 0));
});

test('process and transit speeds remain separate with point overrides', () => {
  const process = emptyProcess();
  const operation = { type: 'handling', pickup: [0, 0, 0], place: [0.2, 0, 0], safeHeightMm: 50, pointSpeedMmS: 200, travelSpeedMmS: 400, pointSpeeds: { 0: 120, 1: 80 } };
  assert.deepEqual(operationPoints(operation, process).map(point => point.speedMmS), [120, 80, 400, 400, 200, 400]);
  const travel = { ...operation, ...setOperationGroupSpeed(operation, 'travel', 500, operationPoints(operation, process)) };
  assert.deepEqual(operationPoints(travel, process).map(point => point.speedMmS), [500, 80, 500, 500, 200, 500]);
  const updated = { ...travel, ...setOperationGroupSpeed(travel, 'process', 90, operationPoints(travel, process)) };
  assert.deepEqual(operationPoints(updated, process).map(point => point.speedMmS), [500, 90, 500, 500, 90, 500]);
  const slowerTravel = { ...updated, travelSpeedMmS: 100 };
  assert.ok(operationPointSteps(slowerTravel, process).reduce((total, step) => total + step, 0) > operationPointSteps(updated, process).reduce((total, step) => total + step, 0));
});

test('transit candidates remain near the nominal waypoint', () => {
  const origin = [1, 2, 3];
  const targets = transitWaypointTargets(origin);
  assert.deepEqual(targets[0], origin);
  assert.ok(targets.every(target => Math.hypot(...target.map((value, axis) => value - origin[axis])) <= 0.09));
});

test('deleting a part removes its operations and clears dependent links', () => {
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a', 'b'] }], workpieces: [{ id: 'a' }, { id: 'b' }], operations: [{ id: 'cut', taskId: 'task', workpieceId: 'a' }, { id: 'move', taskId: 'task', workpieceId: 'b', dependsOn: 'cut' }], trajectories: { cut: {}, move: {} }, station: { state: 'running', active: ['cut'], completed: [], elapsed: { cut: 1 } } };
  const result = removeProcessItem(process, { type: 'part', id: 'a' });
  assert.deepEqual(result.tasks[0].workpieceIds, ['b']);
  assert.deepEqual(result.workpieces.map(item => item.id), ['b']);
  assert.deepEqual(result.operations, [{ id: 'move', taskId: 'task', workpieceId: 'b', dependsOn: '' }]);
  assert.deepEqual(result.trajectories, {});
  assert.deepEqual(result.station, resetStation());
});

test('deleting a task preserves workpieces referenced by another task', () => {
  const process = { ...emptyProcess(), tasks: [{ id: 'first', workpieceIds: ['shared', 'only-first'] }, { id: 'second', workpieceIds: ['shared'] }], workpieces: [{ id: 'shared' }, { id: 'only-first' }], operations: [{ id: 'a', taskId: 'first', workpieceId: 'shared' }, { id: 'b', taskId: 'second', workpieceId: 'shared', dependsOn: 'a' }] };
  const result = removeProcessItem(process, { type: 'task', id: 'first' });
  assert.deepEqual(result.tasks.map(item => item.id), ['second']);
  assert.deepEqual(result.workpieces.map(item => item.id), ['shared']);
  assert.deepEqual(result.operations, [{ id: 'b', taskId: 'second', workpieceId: 'shared', dependsOn: '' }]);
});

test('station runs independent zones together and locks shared zones', () => {
  const operations = [
    { id: 'load', type: 'handling', zone: 'cell', robotId: 'robot-a', pointSpeedMmS: 10000 },
    { id: 'cut', type: 'cutting', zone: 'cell', robotId: 'robot-b' },
    { id: 'unload', type: 'handling', zone: 'other', robotId: 'robot-c', pointSpeedMmS: 10000 },
  ];
  let process = scheduleStation({ ...emptyProcess(), operations, station: resetStation() });
  assert.deepEqual(process.station.active, ['load', 'unload']);
  assert.equal(stationSignals(process, operations[1]).blocked, true);
  for (let index = 0; index < 6; index++) process = tickStation(process);
  assert.ok(process.station.completed.includes('load'));
  assert.ok(process.station.active.includes('cut'));
});

test('second part handling starts alongside first part cutting after its prerequisite completes', () => {
  const workpieces = ['first', 'second'].map(id => ({ id, position: [0, 0, 0], thickness: 0.01, contours: [{ closed: true, points: [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]] }] }));
  const operations = [
    { id: 'carry-first', taskId: 'task', workpieceId: 'first', type: 'handling', zone: 'shared', robotId: 'handler', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50, pointSpeedMmS: 1000 },
    { id: 'cut-first', taskId: 'task', workpieceId: 'first', type: 'cutting', zone: 'shared', robotId: 'cutter', dependsOn: 'carry-first', pointSpeedMmS: 10 },
    { id: 'carry-second', taskId: 'task', workpieceId: 'second', type: 'handling', zone: 'shared', robotId: 'handler', dependsOn: 'carry-first', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50, pointSpeedMmS: 1000 },
    { id: 'cut-second', taskId: 'task', workpieceId: 'second', type: 'cutting', zone: 'shared', robotId: 'cutter', dependsOn: 'carry-second', pointSpeedMmS: 10 },
  ];
  let process = scheduleStation({ ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['first', 'second'] }], workpieces, operations });
  assert.deepEqual(process.station.active, ['carry-first']);
  const firstDuration = operationPointSteps(operations[0], process).reduce((total, steps) => total + steps, 0);
  for (let index = 0; index < firstDuration; index++) process = tickStation(process);
  assert.ok(process.station.completed.includes('carry-first'));
  assert.deepEqual(process.station.active, ['cut-first', 'carry-second']);
  assert.equal(stationSignals(process, operations[3]).blocked, true);
});

test('different process zones still serialize operations on the same robot', () => {
  const operations = [
    { id: 'carry', type: 'handling', workpieceId: 'first', robotId: 'same-robot' },
    { id: 'cut', type: 'cutting', workpieceId: 'second', robotId: 'same-robot' },
  ];
  assert.deepEqual(scheduleStation({ ...emptyProcess(), operations }).station.active, ['carry']);
});

test('station serializes robots sharing an external rail axis', () => {
  const operations = [
    { id: 'first', type: 'handling', zone: 'one', robotId: 'a' },
    { id: 'second', type: 'handling', zone: 'two', robotId: 'b' },
  ];
  const trajectories = {
    first: { axes: [{ instanceId: 'rail', jointName: 'carriage' }] },
    second: { axes: [{ instanceId: 'rail', jointName: 'carriage' }] },
  };
  const process = scheduleStation({ ...emptyProcess(), operations, trajectories });
  assert.deepEqual(process.station.active, ['first']);
});

test('station keeps handling and cutting on the same workpiece sequential', () => {
  const operations = [
    { id: 'carry', type: 'handling', workpieceId: 'part', robotId: 'robot-a', zone: 'load' },
    { id: 'cut', type: 'cutting', workpieceId: 'part', robotId: 'robot-b', zone: 'cut' },
  ];
  const process = scheduleStation({ ...emptyProcess(), operations });
  assert.deepEqual(process.station.active, ['carry']);
  assert.equal(stationSignals(process, operations[1]).blocked, true);
});

test('unloading waits until its configured cutting predecessor finishes', () => {
  const workpiece = parseDxfWorkpiece(dxf, 'unload.dxf', 10);
  const cutting = { id: 'cut', type: 'cutting', workpieceId: workpiece.id, pointSpeedMmS: 1000 };
  const unloading = { id: 'unload', type: 'handling', workpieceId: workpiece.id, robotId: 'handler', dependsOn: cutting.id, pickup: [...workpiece.position], place: [0.3, 0, 0], safeHeightMm: 50, pointSpeedMmS: 1000 };
  let process = scheduleStation({ ...emptyProcess(), workpieces: [workpiece], operations: [cutting, unloading] });
  assert.deepEqual(process.station.active, ['cut']);
  const cutDuration = operationPointSteps(cutting, process).reduce((total, steps) => total + steps, 0);
  for (let index = 0; index < cutDuration; index++) process = tickStation(process);
  assert.ok(process.station.completed.includes('cut'));
  assert.deepEqual(process.station.active, ['unload']);
});

test('RRTConnect respects joint limits and validity callback', () => {
  const ranges = [[-1, 1], [-1, 1]];
  const valid = point => !(Math.abs(point[0]) < 0.2 && Math.abs(point[1]) < 0.2);
  let seed = 1;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const path = planRrtConnect([-0.8, -0.8], [0.8, 0.8], ranges, valid, { maxIterations: 10000, random });
  assert.deepEqual(path[0], [-0.8, -0.8]);
  assert.deepEqual(path.at(-1), [0.8, 0.8]);
  assert.ok(path.every(valid));
  assert.throws(() => planRrtConnect([2, 0], [0, 0], ranges, valid));
});

test('position IK solves a reachable tool point and restores the preview robot', () => {
  const root = new THREE.Group();
  const slide = new THREE.Group();
  root.add(slide);
  const shoulderMount = new THREE.Group();
  slide.add(shoulderMount);
  const shoulder = new THREE.Group();
  shoulderMount.add(shoulder);
  const elbowMount = new THREE.Group();
  elbowMount.position.x = 1;
  shoulder.add(elbowMount);
  const elbow = new THREE.Group();
  elbowMount.add(elbow);
  const tool = new THREE.Group();
  tool.position.x = 1;
  elbow.add(tool);
  const axes = [
    { motion: slide, type: 'prismatic', axis: new THREE.Vector3(0, 0, 1), lower: 0, upper: 1, value: 0 },
    { motion: shoulder, type: 'revolute', axis: new THREE.Vector3(0, 0, 1), lower: -Math.PI, upper: Math.PI, value: 0 },
    { motion: elbow, type: 'revolute', axis: new THREE.Vector3(0, 0, 1), lower: -Math.PI, upper: Math.PI, value: 0 },
  ];
  const solution = solvePositionIK(axes, tool, [1, 1, 0.5]);
  assert.ok(solution);
  assert.ok(solution.error < 0.002);
  assert.deepEqual(axes.map(axis => axis.value), [0, 0, 0]);
  assert.equal(slide.position.z, 0);
  assert.ok(Math.abs(shoulder.rotation.z) < 1e-12);
  assert.ok(Math.abs(elbow.rotation.z) < 1e-12);
  assert.equal(solvePositionIK(axes, tool, [10, 10, 0.5]), null);
});

test('position IK prefers a downward tool direction without changing its target point', () => {
  const mount = new THREE.Group();
  const motion = new THREE.Group();
  const tool = new THREE.Group();
  mount.add(motion);
  motion.add(tool);
  const axis = { type: 'revolute', axis: new THREE.Vector3(0, 1, 0), motion, lower: -Math.PI, upper: Math.PI, value: 0 };
  const result = solvePositionIK([axis], tool, [0, 0, 0], { preferredDirection: [0, 0, -1], orientationIterations: 40 });
  assert.ok(result);
  assert.ok(result.angularError < Math.PI / 4);
  assert.equal(motion.rotation.y, 0);
});

test('position IK can orient the flange independently of a rotated TCP', () => {
  const mount = new THREE.Group();
  const motion = new THREE.Group();
  const flange = new THREE.Group();
  const tool = new THREE.Group();
  mount.add(motion);
  motion.add(flange);
  flange.add(tool);
  tool.rotation.x = Math.PI;
  const axis = { type: 'revolute', axis: new THREE.Vector3(1, 0, 0), motion, lower: -Math.PI, upper: Math.PI, value: 0 };
  const result = solvePositionIK([axis], tool, [0, 0, 0], { preferredDirection: [0, 0, -1], orientationFrame: flange, orientationIterations: 60 });
  assert.ok(result);
  assert.ok(result.angularError < Math.PI / 4);
  assert.ok(Math.abs(result.values[0]) > Math.PI / 2);
  motion.rotation.x = result.values[0];
  flange.updateWorldMatrix(true, false);
  tool.updateWorldMatrix(true, false);
  assert.ok(new THREE.Vector3(0, 0, 1).transformDirection(flange.matrixWorld).z < -0.7);
  assert.ok(new THREE.Vector3(0, 0, 1).transformDirection(tool.matrixWorld).z > 0.7);
  motion.rotation.x = 0;
  assert.ok(Math.abs(motion.rotation.x) < 1e-12);
});

test('position IK can aim a rotated TCP down instead of aiming its flange', () => {
  const mount = new THREE.Group();
  const motion = new THREE.Group();
  const flange = new THREE.Group();
  const tool = new THREE.Group();
  mount.add(motion);
  motion.add(flange);
  flange.add(tool);
  tool.rotation.y = Math.PI / 2;
  const axis = { type: 'revolute', axis: new THREE.Vector3(0, 1, 0), motion, lower: -Math.PI, upper: Math.PI, value: 0 };
  const result = solvePositionIK([axis], tool, [0, 0, 0], { preferredDirection: [0, 0, -1], orientationIterations: 60 });
  assert.ok(result);
  assert.ok(result.angularError < Math.PI / 6);
  assert.ok(Math.abs(result.values[0] - Math.PI / 2) < Math.PI / 6);
});

test('position IK preserves a reachable location when downward posture is impossible', () => {
  const root = new THREE.Group();
  const slide = new THREE.Group();
  const shoulder = new THREE.Group();
  const tool = new THREE.Group();
  root.add(slide);
  slide.add(shoulder);
  shoulder.add(tool);
  tool.position.x = 1;
  const axes = [
    { type: 'prismatic', axis: new THREE.Vector3(1, 0, 0), motion: slide, lower: 0, upper: 0.5, value: 0 },
    { type: 'revolute', axis: new THREE.Vector3(0, 1, 0), motion: shoulder, lower: -Math.PI, upper: Math.PI, value: 0 },
  ];
  const result = solvePositionIK(axes, tool, [1.2, 0, 0], { preferredDirection: [0, 0, -1], orientationIterations: 60 });
  assert.ok(result);
  assert.ok(result.error < 0.002);
  assert.ok(result.angularError > Math.PI / 2);
});

test('position IK matches both TCP Y and Z axes for bevel cuts', () => {
  const root = new THREE.Group();
  const first = new THREE.Group();
  const second = new THREE.Group();
  const tool = new THREE.Group();
  root.add(first);
  first.add(second);
  second.add(tool);
  const axes = [
    { type: 'revolute', axis: new THREE.Vector3(0, 0, 1), motion: first, lower: -Math.PI, upper: Math.PI, value: 0 },
    { type: 'revolute', axis: new THREE.Vector3(1, 0, 0), motion: second, lower: -Math.PI, upper: Math.PI, value: 0 },
  ];
  const target = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 4, 0, Math.PI / 6, 'ZYX'));
  const result = solvePositionIK(axes, tool, [0, 0, 0], {
    preferredDirection: new THREE.Vector3(0, 0, 1).applyQuaternion(target).toArray(),
    preferredY: new THREE.Vector3(0, 1, 0).applyQuaternion(target).toArray(),
    orientationIterations: 90,
  });
  assert.ok(result);
  assert.ok(result.angularError < 0.1);
});

test('joint samples interpolate between inverse kinematics waypoints', () => {
  const operation = { type: 'handling', pickup: [0, 0, 0], place: [1, 0, 0], pointSpeedMmS: 100 };
  const process = emptyProcess();
  const trajectory = { points: [[0], [1], [2], [3], [4], [5]] };
  assert.deepEqual(operationJointSample(operation, process, trajectory, 0), [0]);
  assert.ok(operationJointSample(operation, process, trajectory, 1)[0] > 0);
  assert.deepEqual(operationJointSample(operation, process, trajectory, 1000), [5]);
  const withApproach = { ...trajectory, start: [-2], initialDistanceMm: 100 };
  assert.ok(operationJointSample(operation, process, withApproach, 0)[0] < 0);
});

test('continuous playback crosses waypoint boundaries without overshoot', () => {
  const trajectory = { start: [0], points: [[1], [3]], steps: [2, 2] };
  const operation = { type: 'cutting' };
  const process = emptyProcess();
  assert.deepEqual(operationJointSampleAtTime(operation, process, trajectory, 0), [0]);
  assert.deepEqual(operationJointSampleAtTime(operation, process, trajectory, 1), [0.5]);
  assert.deepEqual(operationJointSampleAtTime(operation, process, trajectory, 2), [1]);
  assert.ok(Math.abs(operationJointSampleAtTime(operation, process, trajectory, 2.001)[0] - 1.001) < 1e-9);
  assert.deepEqual(operationJointSampleAtTime(operation, process, trajectory, 4), [3]);
});

test('trajectory timing respects joint motion as well as TCP speed', () => {
  const operation = { type: 'handling', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50, pointSpeedMmS: 1000 };
  const process = emptyProcess();
  const trajectory = { axes: [{ type: 'revolute' }, { type: 'prismatic' }], start: [0, 0], home: [0, 0], points: [[Math.PI / 2, 0.5], [Math.PI / 2, 0.5], [Math.PI / 2, 0.5], [Math.PI / 2, 0.5], [Math.PI / 2, 0.5], [Math.PI / 2, 0.5]], initialDistanceMm: 0, homeDistanceMm: 0 };
  const steps = operationPointSteps(operation, process, trajectory);
  assert.equal(steps[0], 3);
  assert.equal(steps.at(-1), 3);
});

test('handling playback follows constrained intermediate joint poses', () => {
  const operation = { type: 'handling', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50, pointSpeedMmS: 1000 };
  const process = emptyProcess();
  const trajectory = { start: [0], points: [[0], [2], [2], [2], [2], [2]], segments: [null, [[0.2], [0.4], [2]]] };
  const firstSteps = operationPointSteps(operation, process, trajectory)[0];
  const secondSteps = operationPointSteps(operation, process, trajectory)[1];
  const halfway = operationJointSampleAtTime(operation, process, trajectory, firstSteps + secondSteps / 2)[0];
  assert.ok(halfway < 0.4);
  assert.deepEqual(operationJointSampleAtTime(operation, process, trajectory, firstSteps + secondSteps), [2]);
});

test('joint segments receive time according to their actual motion', () => {
  const operation = { type: 'handling', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50, pointSpeedMmS: 1000 };
  const process = emptyProcess();
  const trajectory = { axes: [{ type: 'revolute' }], start: [0], points: [[0], [1.1], [1.1], [1.1], [1.1], [1.1]], segments: [null, [[0.1], [1.1]]] };
  trajectory.segmentWeights = operationSegmentWeights(operation, process, trajectory);
  trajectory.steps = operationPointSteps(operation, process, trajectory);
  assert.ok(trajectory.segmentWeights[1][1] > trajectory.segmentWeights[1][0] * 5);
  const halfway = operationJointSampleAtTime(operation, process, trajectory, trajectory.steps[0] + trajectory.steps[1] / 2)[0];
  assert.ok(halfway > 0.4 && halfway < 0.7);
});

test('home return replays collision checked intermediate joint samples', () => {
  const operation = { type: 'handling', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50, pointSpeedMmS: 1000 };
  const trajectory = { axes: [{ type: 'revolute' }], start: [0], points: Array.from({ length: 6 }, () => [1]), home: [0], segments: [null, null, null, null, null, null, [[1.5], [0]]], segmentTcpPositions: [null, null, null, null, null, null, [[0.1, 0, 0.1], [0, 0, 0]]], tcpPositions: [[0, 0, 0.05], [0, 0, 0], [0, 0, 0.05], [0.1, 0, 0.05], [0.1, 0, 0], [0.1, 0, 0.05]], initialDistanceMm: 0, homeDistanceMm: 300 };
  trajectory.segmentWeights = operationSegmentWeights(operation, emptyProcess(), trajectory);
  trajectory.steps = operationPointSteps(operation, emptyProcess(), trajectory);
  const start = trajectory.steps.slice(0, -1).reduce((total, step) => total + step, 0);
  assert.ok(operationJointSampleAtTime(operation, emptyProcess(), trajectory, start + 0.1)[0] > 1);
  assert.deepEqual(operationJointSampleAtTime(operation, emptyProcess(), trajectory, start + trajectory.steps.at(-1)), [0]);
});

test('parallel station progress advances the playback clock once per tick', () => {
  assert.equal(elapsedTickAdvance({ first: 2, second: 2 }, { first: 3, second: 3 }), 1);
  assert.equal(elapsedTickAdvance({ first: 2, second: 2 }, { first: 4, second: 4 }), 2);
  assert.equal(elapsedTickAdvance({ first: 3 }, { first: 3, second: 0 }), 0);
});

test('playback time stays continuous when a station tick commits', () => {
  const initial = { remainder: 490, pending: 0, committed: { move: 0 } };
  const before = advancePlaybackClock(initial, { move: 0 }, 20, 1);
  assert.equal(before.due, 1);
  assert.ok(Math.abs(before.fraction - 1.02) < 1e-9);
  const after = advancePlaybackClock(before.clock, { move: 1 }, 10, 1);
  assert.ok(Math.abs(after.fraction - 0.04) < 1e-9);
  assert.ok(Math.abs(1 + after.fraction - (before.fraction + 0.02)) < 1e-9);
});

test('long render stalls cannot skip an entire simulation step', () => {
  const result = advancePlaybackClock({ remainder: 0, pending: 0, committed: {} }, {}, 800, 4);
  assert.equal(result.due, 0);
  assert.ok(result.fraction <= 0.8);
});

test('carried part stays at place while station placement commits', () => {
  const operation = { id: 'move', type: 'handling', workpieceId: 'part', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50 };
  const trajectory = { points: Array.from({ length: 6 }, () => []), steps: [1, 1, 1, 1, 1, 1] };
  const process = { ...emptyProcess(), workpieces: [{ id: 'part', position: [0.02, 0, 0] }], station: { state: 'running', active: ['move'], elapsed: { move: 4 } } };
  assert.ok(handlingWorkpiecePositionAtTime(operation, process, trajectory, 4.9)[0] > 0.11);
  assert.ok(Math.abs(handlingWorkpiecePositionAtTime(operation, process, trajectory, 5)[0] - 0.12) < 1e-9);
  const placed = { ...process, workpieces: [{ id: 'part', position: [0.12, 0, 0] }], station: { ...process.station, elapsed: { move: 5 } } };
  assert.equal(handlingWorkpiecePositionAtTime(operation, placed, trajectory, 5), null);
});

test('carried part follows reached TCP positions and placement commits the same delta', () => {
  const operation = { id: 'move', type: 'handling', workpieceId: 'part', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50 };
  const trajectory = { points: Array.from({ length: 6 }, () => []), steps: [1, 1, 1, 1, 1, 1], tcpPositions: [[0.001, 0, 0.05], [0.001, 0, 0], [0.02, 0, 0.05], [0.105, 0, 0.05], [0.101, 0, 0], [0.101, 0, 0.05]] };
  const process = { ...emptyProcess(), workpieces: [{ id: 'part', position: [0.02, 0, 0] }], operations: [operation], trajectories: { move: trajectory }, station: { state: 'running', active: ['move'], completed: [], elapsed: { move: 4 } } };
  assert.ok(Math.abs(handlingWorkpiecePositionAtTime(operation, process, trajectory, 4.5)[0] - 0.122) < 1e-9);
  const placed = tickStation(process);
  assert.ok(Math.abs(placed.workpieces[0].position[0] - 0.12) < 1e-9);
  assert.equal(handlingWorkpiecePositionAtTime(operation, placed, trajectory, 5), null);
});

test('reset restores last saved workpiece positions after handling', () => {
  const process = { ...emptyProcess(), workpieces: [{ id: 'saved', position: [3, 0, 0] }, { id: 'new', position: [5, 0, 0] }], trajectories: { carry: { points: [] } }, station: { state: 'complete', active: [], completed: ['carry'], elapsed: { carry: 6 } } };
  const saved = { workpieces: [{ id: 'saved', position: [1, 0, 0] }] };
  const reset = resetProcessWorkpieces(process, saved, new Map([['saved', [2, 0, 0]], ['new', [4, 0, 0]]]));
  assert.deepEqual(reset.workpieces.map(part => part.position), [[1, 0, 0], [4, 0, 0]]);
  assert.deepEqual(reset.trajectories, {});
  assert.equal(reset.station.state, 'idle');
});
