import assert from 'node:assert/strict';
import test from 'node:test';
import { applyWorkflowToProcess, workflowFromProcess } from './workflowMapping.js';
import { emptyProcess, scheduleStation, selectedOperations, tickStation, workflowActiveNodes } from './processSimulation.js';
import { MARKER_ASSET_ID } from '../markerZone.js';

const part = id => ({ id, name: id, position: [0, 0, 0], rotation: [0, 0, 0], thickness: .01, size: [1, 1], contours: [] });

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

test('handling and cutting component pose limits apply to every selected workpiece and round-trip', () => {
  const workflow = { nodes: [
    { id: 'load', data: { type: 'handling', parameters: { tcpToleranceDeg: 35, flangeTiltLimitDeg: 45 } } },
    { id: 'cut', data: { type: 'cutting', parameters: { tcpToleranceDeg: 12, flangeTiltLimitDeg: 60 } } },
  ], edges: [{ source: 'load', target: 'cut' }] };
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a', 'b'] }], workpieces: [part('a'), part('b')] };
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], workflow);
  assert.deepEqual(mapped.operations.map(operation => [operation.tcpToleranceDeg, operation.flangeTiltLimitDeg]), [[35, 45], [12, 60], [35, 45], [12, 60]]);
  const template = workflowFromProcess(mapped, 'a');
  assert.deepEqual(template.nodes.map(node => [node.data.parameters.tcpToleranceDeg, node.data.parameters.flangeTiltLimitDeg]), [[35, 45], [12, 60]]);
});

test('workflow home component stays an explicit home operation', () => {
  const workflow = { id: 'home-template', version: 1, nodes: [{ id: 'home', data: { type: 'home', name: '回 HOME', parameters: { useExternalAxes: true } } }], edges: [] };
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['a'] }], workpieces: [part('a')] };
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], workflow);
  assert.equal(mapped.operations[0].type, 'home');
  assert.equal(mapped.operations[0].useExternalAxes, true);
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
