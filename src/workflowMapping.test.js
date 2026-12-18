import assert from 'node:assert/strict';
import test from 'node:test';
import { applyWorkflowToProcess, workflowFromProcess } from './workflowMapping.js';
import { emptyProcess, scheduleStation, selectedOperations, tickStation, workflowActiveNodes } from './processSimulation.js';
import { MARKER_ASSET_ID } from '../markerZone.js';
import { topDownWorkpieceIds, sequenceWorkflowWorkpieces } from './workflowSequence.js';
import { planWorkflowOperations } from './workflowPlanning.js';

const part = id => ({ id, name: id, position: [0, 0, 0], rotation: [0, 0, 0], thickness: .01, size: [1, 1], contours: [] });

test('cutting contour demo can be disabled in a component and survives workflow round-trip', () => {
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a'] }], workpieces: [part('a')], operations: [{ id: 'cut', taskId: 'task', workpieceId: 'a', type: 'cutting', name: 'cut', includeContourDemo: false }] };
  const workflow = workflowFromProcess(process);
  assert.equal(workflow.nodes[0].data.parameters.includeContourDemo, false);
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], workflow);
  assert.equal(mapped.operations[0].includeContourDemo, false);
});

test('workflow maps each part to independent operations and serializes a shared zone', () => {
  const workflow = { id: 'template', version: 2, name: '搬运', nodes: [
    { id: 'move', data: { type: 'handling', name: '入区搬运', zone: '干涉区 A', parameters: { safeHeightMm: 150 } } }], edges: [] };
  const process = { ...emptyProcess(), tasks: [{ id: 'task', name: '任务', workpieceIds: ['a', 'b'] }], workpieces: [part('a'), part('b')] };
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], workflow);
  assert.equal(mapped.operations.length, 2);
  assert.notEqual(mapped.operations[0].id, mapped.operations[1].id);
  assert.equal(mapped.operations[0].safeHeightMm, 150);
  assert.equal(mapped.operations[1].workflowVersion, 2);
  const started = scheduleStation({ ...mapped, trajectories: Object.fromEntries(mapped.operations.map(operation => [operation.id, { axes: [], points: [[]], steps: [2] }])) });
  assert.equal(started.station.active.length, 1);
  assert.equal(started.station.waiting.length, 1);
  assert.equal(started.station.waiting[0], mapped.operations[1].id);
  const released = tickStation(tickStation(started));
  assert.deepEqual(released.station.active, [mapped.operations[1].id]);
  assert.deepEqual(released.station.waiting, []);
});

test('camera result selects one decision branch for each workpiece', () => {
  const workflow = { nodes: [
    { id: 'camera', data: { type: 'camera' } },
    { id: 'decision', data: { type: 'decision', sourceId: 'camera', parameters: { field: 'pointCount', operator: '>', value: 10 } } },
    { id: 'yes', data: { type: 'cutting' } },
    { id: 'no', data: { type: 'handling' } }], edges: [
    { source: 'camera', target: 'decision' }, { source: 'decision', target: 'yes', branch: 'yes' },
    { source: 'decision', target: 'no', branch: 'no' }] };
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a'] }], workpieces: [part('a')] };
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], workflow);
  assert.deepEqual([...workflowActiveNodes(mapped, 'a')].sort(), ['camera', 'decision']);
  const camera = mapped.operations.find(operation => operation.workflowNodeId === 'camera');
  const planned = { ...mapped, trajectories: { [camera.id]: { cameraResult: { pointCount: 20 } } } };
  assert.deepEqual(selectedOperations(planned).map(operation => operation.workflowNodeId).sort(), ['camera', 'yes']);
  assert.equal(selectedOperations(planned).some(operation => operation.workflowNodeId === 'no'), false);
});

test('process operations round-trip into a reusable workflow template', () => {
  const process = { ...emptyProcess(), workpieces: [part('a')], operations: [{ id: 'wait', taskId: 'task', workpieceId: 'a', type: 'waiting', name: '等待位', robotId: 'robot', robotSystemId: 'system', useExternalAxes: true, tcpOffsetMm: [0, 0, 800], externalAxisOffsets: { rail: 0.2 }, dependsOn: '' }] };
  const template = workflowFromProcess(process);
  assert.equal(template.nodes[0].data.type, 'waiting');
  assert.deepEqual(template.nodes[0].data.parameters.tcpOffsetMm, [0, 0, 800]);
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], template);
  assert.equal(mapped.operations[0].type, 'waiting');
  assert.deepEqual(mapped.operations[0].tcpOffsetMm, [0, 0, 800]);
  assert.deepEqual(mapped.operations[0].externalAxisOffsets, { rail: 0.2 });
});

test('waiting point inherits the preceding cutting robot and TCP', () => {
  const robotAsset = { id: 'robot-asset', joints: Array.from({ length: 4 }, (_, index) => ({ name: `joint-${index}`, type: 'revolute' })), links: ['flange'] };
  const scene = { instances: [
    { id: 'handling-robot', assetId: robotAsset.id, name: '搬运机器人', tcpTools: [{ id: 'handling-tcp', link: 'flange', kind: 'handling' }] },
    { id: 'cutting-robot', assetId: robotAsset.id, name: '切割机器人', tcpTools: [{ id: 'cutting-tcp', link: 'flange', kind: 'cutting' }] },
  ], process: { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a'] }], workpieces: [part('a')] } };
  const workflow = { nodes: [
    { id: 'cut', data: { type: 'cutting' } },
    { id: 'wait', data: { type: 'waiting', parameters: { tcpOffsetMm: [0, 0, 800] } } },
    { id: 'next', data: { type: 'handling' } },
  ], edges: [{ source: 'cut', target: 'wait' }, { source: 'wait', target: 'next' }] };
  const mapped = applyWorkflowToProcess(scene, [robotAsset], workflow);
  const [cut, wait, next] = mapped.operations;
  assert.equal(cut.robotId, 'cutting-robot');
  assert.equal(wait.robotId, cut.robotId);
  assert.equal(wait.robotSystemId, cut.robotSystemId);
  assert.equal(wait.tcpToolId, cut.tcpToolId);
  assert.equal(wait.dependsOn, cut.id);
  assert.equal(next.dependsOn, wait.id);
});

test('handling and cutting cone limits apply to every selected workpiece and round-trip', () => {
  const workflow = { nodes: [
    { id: 'load', data: { type: 'handling', parameters: { flangeReferenceAngleDeg: 30, flangeTiltLimitDeg: 45, tcpReferenceAngleDeg: 20, tcpTiltLimitDeg: 5 } } },
    { id: 'cut', data: { type: 'cutting', parameters: { tcpToleranceDeg: 12, flangeReferenceAngleDeg: 65, flangeTiltLimitDeg: 10, tcpReferenceAngleDeg: 70, tcpTiltLimitDeg: 8 } } },
  ], edges: [{ source: 'load', target: 'cut' }] };
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a', 'b'] }], workpieces: [part('a'), part('b')] };
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], workflow);
  assert.deepEqual(mapped.operations.map(operation => [operation.flangeReferenceAngleDeg, operation.flangeTiltLimitDeg, operation.tcpReferenceAngleDeg, operation.tcpTiltLimitDeg]), [[30, 45, 20, 5], [65, 10, 70, 8], [30, 45, 20, 5], [65, 10, 70, 8]]);
  const template = workflowFromProcess(mapped, 'a');
  assert.deepEqual(template.nodes.map(node => [node.data.parameters.flangeReferenceAngleDeg, node.data.parameters.flangeTiltLimitDeg, node.data.parameters.tcpReferenceAngleDeg, node.data.parameters.tcpTiltLimitDeg]), [[30, 45, 20, 5], [65, 10, 70, 8]]);
});

test('workflow home component stays an explicit home operation', () => {
  const workflow = { id: 'home-template', version: 1, nodes: [{ id: 'home', data: { type: 'home', name: '回 HOME', parameters: { useExternalAxes: true, flangeReferenceAngleDeg: 40, flangeTiltLimitDeg: 360, tcpReferenceAngleDeg: 50, tcpTiltLimitDeg: 360 } } }], edges: [] };
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a'] }], workpieces: [part('a')] };
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], workflow);
  assert.equal(mapped.operations[0].type, 'home');
  assert.equal(mapped.operations[0].useExternalAxes, true);
  assert.equal(mapped.operations[0].flangeReferenceAngleDeg, 40);
  assert.equal(mapped.operations[0].tcpReferenceAngleDeg, 50);
  assert.equal(mapped.operations[0].flangeTiltLimitDeg, 360);
  assert.equal(mapped.operations[0].tcpTiltLimitDeg, 360);
});

test('handling type chooses placement or unloading markers and repeats per workpiece', () => {
  const marker = (id, markerType, position) => ({ id, name: id, assetId: MARKER_ASSET_ID, markerType, markerCapacity: 1, position });
  const scene = { instances: [marker('place-a', 'placement', [1, 0, 0]), marker('place-b', 'placement', [2, 0, 0]), marker('unload-a', 'unloading', [3, 0, 0]), marker('unload-b', 'unloading', [4, 0, 0])] };
  const workflow = { loopWorkpieces: true, nodes: [
    { id: 'load', data: { type: 'handling', parameters: { handlingType: 'loading', destinationMode: 'auto' } } },
    { id: 'unload', data: { type: 'handling', parameters: { handlingType: 'unloading', destinationMode: 'auto' } } }], edges: [{ source: 'load', target: 'unload' }] };
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a', 'b'] }], workpieces: [part('a'), part('b')] };
  const mapped = applyWorkflowToProcess({ ...scene, process }, [], workflow);
  assert.deepEqual(mapped.operations.map(item => item.destinationZoneId), ['place-a', 'unload-a', 'place-b', 'unload-b']);
  assert.deepEqual(mapped.operations.map(item => item.pickup), [[0, 0, 0], [1, 0, 0], [0, 0, 0], [2, 0, 0]]);
  assert.ok(mapped.operations[2].dependsOnIds.includes(mapped.operations[1].id));
});

test('later handling pickup follows each workpiece placement after workflow round-trip', () => {
  const marker = (id, markerType, position) => ({ id, name: id, assetId: MARKER_ASSET_ID, markerType, markerCapacity: 1, position });
  const scene = { instances: [marker('place-a', 'placement', [1, 0, 0]), marker('place-b', 'placement', [2, 0, 0]), marker('unload-a', 'unloading', [3, 0, 0]), marker('unload-b', 'unloading', [4, 0, 0])] };
  const workflow = { loopWorkpieces: true, nodes: [
    { id: 'load', data: { type: 'handling', parameters: { handlingType: 'loading' } } },
    { id: 'unload', data: { type: 'handling', parameters: { handlingType: 'unloading' } } },
  ], edges: [{ source: 'load', target: 'unload' }] };
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a', 'b'] }], workpieces: [part('a'), { ...part('b'), position: [5, 0, 0] }] };
  const first = applyWorkflowToProcess({ ...scene, process }, [], workflow);
  const template = workflowFromProcess(first, 'a');
  assert.deepEqual(template.nodes.find(node => node.id === 'unload').data.parameters.pickupOffsetMm, [0, 0, 0]);
  const second = applyWorkflowToProcess({ ...scene, process }, [], template);
  for (const workpieceId of ['a', 'b']) {
    const [load, unload] = second.operations.filter(operation => operation.workpieceId === workpieceId);
    assert.ok(Math.hypot(...unload.pickup.map((value, axis) => value - load.place[axis])) < 1e-8);
  }
  assert.notDeepEqual(second.operations[0].place, second.operations[2].place);
});

test('later handling offset is relative to the previous handling destination', () => {
  const workflow = { nodes: [
    { id: 'load', data: { type: 'handling', parameters: { pickupOffsetMm: [0, 0, 0], placeOffsetMm: [1000, 0, 0] } } },
    { id: 'unload', data: { type: 'handling', parameters: { pickupOffsetMm: [0, 100, 0], placeOffsetMm: [1000, 0, 0] } } },
  ], edges: [{ source: 'load', target: 'unload' }] };
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a'] }], workpieces: [part('a')] };
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], workflow);
  assert.deepEqual(mapped.operations[1].pickup, [1, 0.1, 0]);
  assert.deepEqual(workflowFromProcess(mapped).nodes[1].data.parameters.pickupOffsetMm, [0, 100, 0]);
});

test('a full placement marker queues handling until another part leaves', () => {
  const first = { ...part('a'), loadingZoneId: 'place' };
  const second = { ...part('b'), loadingZoneId: 'load' };
  const operations = [
    { id: 'leave', workpieceId: 'a', type: 'handling', robotId: 'one', destinationZoneId: 'unload', pickup: [1, 0, 0], place: [3, 0, 0] },
    { id: 'arrive', workpieceId: 'b', type: 'handling', robotId: 'two', destinationZoneId: 'place', pickup: [0, 0, 0], place: [1, 0, 0] },
  ];
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a', 'b'] }], workpieces: [first, second], operations,
    zoneCapacities: { place: { name: '放置区', capacity: 1 }, unload: { name: '下料区', capacity: 1 } },
    trajectories: { leave: { axes: [], points: [[]], steps: [1] }, arrive: { axes: [], points: [[]], steps: [1] } } };
  const started = scheduleStation(process);
  assert.deepEqual(started.station.active, ['leave']);
  assert.match(started.station.waitingReasons.arrive, /放置区 已满（1\/1）/);
  const released = tickStation(started);
  assert.deepEqual(released.station.active, ['arrive']);
  assert.equal(released.station.waitingReasons.arrive, undefined);
});

test('surface pickup offsets preserve placement and remain reusable across different plate thicknesses', () => {
  const workflow = { nodes: [{ id: 'load', data: { type: 'handling', parameters: { pickupAnchor: 'surface-center' } } }, { id: 'unload', data: { type: 'handling', parameters: { pickupAnchor: 'surface-center', handlingType: 'unloading' } } }], edges: [{ source: 'load', target: 'unload' }] };
  const scene = { instances: [{ id: 'place', assetId: MARKER_ASSET_ID, markerType: 'placement', position: [10, 2, 1] }, { id: 'unload', assetId: MARKER_ASSET_ID, markerType: 'unloading', position: [12, 2, 0] }], process: { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a', 'b'] }], workpieces: [{ ...part('a'), thickness: 0.02, cuttingOriginMm: [500, 500] }, { ...part('b'), thickness: 0.05, cuttingOriginMm: [500, 500] }] } };
  const mapped = applyWorkflowToProcess(scene, [], workflow);
  for (const workpiece of scene.process.workpieces) {
    const [load, unload] = mapped.operations.filter(item => item.workpieceId === workpiece.id);
    assert.ok(Math.abs(load.pickup[2] - workpiece.position[2] - workpiece.thickness) < 1e-9);
    assert.ok(Math.abs(load.place[2] - load.pickup[2] + workpiece.position[2] - 1) < 1e-9);
    assert.deepEqual(unload.pickup, load.place);
  }
  const template = workflowFromProcess(mapped, 'a');
  assert.ok(template.nodes.every(node => node.data.parameters.pickupOffsetMm.every(value => Math.abs(value) < 1e-8)));
});

test('camera timing and TCP bounds apply to every workpiece and survive workflow round-trip', () => {
  const workflow = { nodes: [{ id: 'camera', data: { type: 'camera', camera: { photoMs: 500 }, parameters: { photoMs: 2500, computeMs: 4000, tcpToleranceDeg: 8, tcpReferenceAngleDeg: 15, tcpTiltLimitDeg: 5 } } }], edges: [] };
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a', 'b'] }], workpieces: [part('a'), part('b')] };
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], workflow);
  for (const operation of mapped.operations) {
    assert.equal(operation.camera.photoMs, 2500);
    assert.equal(operation.camera.computeMs, 4000);
    assert.equal(operation.tcpTiltLimitDeg, 5);
  }
  const template = workflowFromProcess(mapped, 'a');
  assert.equal(template.nodes[0].data.parameters.photoMs, 2500);
  assert.equal(template.nodes[0].data.parameters.tcpToleranceDeg, 8);
});

test('stack order preserves the slots of independent piles and side-by-side workpieces', () => {
  const workpieces = [
    { ...part('bottom'), loadingZoneId: 'load', position: [0, 0, 0] },
    { ...part('other'), loadingZoneId: 'other', position: [0, 0, 5] },
    { ...part('side'), loadingZoneId: 'load', position: [2, 0, 0] },
    { ...part('top'), loadingZoneId: 'load', position: [0, 0, .01] },
  ];
  assert.deepEqual(topDownWorkpieceIds(workpieces, workpieces.map(item => item.id)), ['top', 'other', 'side', 'bottom']);
});

test('incremental stacked imports rewire retained operations and unload from the new execution order', async () => {
  const workflow = { id: 'stack-template', loopWorkpieces: true, nodes: [
    { id: 'camera', data: { type: 'camera', parameters: { photoMs: 10000, computeMs: 5000 } } },
    { id: 'load', data: { type: 'handling', parameters: { pickupAnchor: 'surface-center', safeHeightMm: 1300 } } },
    { id: 'unload', data: { type: 'handling', parameters: { pickupAnchor: 'surface-center', handlingType: 'unloading' } } },
  ], edges: [{ source: 'camera', target: 'load' }, { source: 'load', target: 'unload' }] };
  const scene = { instances: [
    { id: 'placement', assetId: MARKER_ASSET_ID, markerType: 'placement', position: [3, 0, 1] },
    { id: 'unloading', assetId: MARKER_ASSET_ID, markerType: 'unloading', position: [5, 0, 0] },
  ] };
  let process = { ...emptyProcess(), workflow, tasks: [{ id: 'task', workpieceIds: [] }] };
  const originalCameras = new Map();
  let stackHeight = 0;
  for (const [index, thickness] of [.03, .04, .02, .02, .05, .02].entries()) {
    const workpiece = { ...part(`part-${index}`), loadingZoneId: 'loading', thickness, position: [0, 0, stackHeight] };
    stackHeight += thickness;
    process = { ...process, tasks: [{ ...process.tasks[0], workpieceIds: [...process.tasks[0].workpieceIds, workpiece.id] }], workpieces: [...process.workpieces, workpiece] };
    process = applyWorkflowToProcess({ ...scene, process }, [], workflow, [workpiece.id]);
    originalCameras.set(workpiece.id, process.operations.find(operation => operation.workpieceId === workpiece.id && operation.type === 'camera').id);
  }
  const executionOrder = [...process.workpieces].reverse().map(item => item.id);
  assert.deepEqual(process.tasks[0].workpieceIds, executionOrder);
  let unloadingHeight = 0;
  for (const workpieceId of executionOrder) {
    const workpiece = process.workpieces.find(item => item.id === workpieceId);
    const [camera, load, unload] = process.operations.filter(operation => operation.workpieceId === workpieceId);
    assert.equal(camera.id, originalCameras.get(workpieceId));
    assert.equal(camera.camera.photoMs, 10000);
    assert.equal(camera.camera.computeMs, 5000);
    assert.equal(load.safeHeightMm, 1300);
    assert.ok(Math.abs(load.pickup[2] - workpiece.position[2] - workpiece.thickness) < 1e-8);
    assert.ok(Math.hypot(...unload.pickup.map((value, axis) => value - load.place[axis])) < 1e-8);
    unloadingHeight += workpiece.thickness;
    assert.ok(Math.abs(unload.place[2] - unloadingHeight) < 1e-8);
  }
  const visited = [];
  const result = await planWorkflowOperations(process, async operation => {
    visited.push(operation.workpieceId);
    return { trajectory: { axes: [], points: [[]], steps: [1] }, reachability: {} };
  });
  assert.equal(result.reachability.filter(item => item.error).length, 0);
  assert.deepEqual(visited, executionOrder.flatMap(id => [id, id, id]));
  let replay = scheduleStation({ ...process, trajectories: result.trajectories });
  for (let index = 0; index < 18; index++) replay = tickStation(replay);
  assert.equal(replay.station.completed.length, 18);
  assert.deepEqual(sequenceWorkflowWorkpieces(scene, process), process);
  const middle = executionOrder[2];
  const reapplied = applyWorkflowToProcess({ ...scene, process }, [], workflow, [middle]);
  const newIds = new Set(reapplied.operations.map(operation => operation.id));
  assert.ok(reapplied.operations.every(operation => operation.dependsOnIds.every(id => newIds.has(id))));
  const replanned = await planWorkflowOperations(reapplied, async () => ({ trajectory: { axes: [], points: [[]] }, reachability: {} }));
  assert.equal(replanned.reachability.filter(item => item.error).length, 0);
});
