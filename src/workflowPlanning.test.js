import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyProcess, selectedOperations } from './processSimulation.js';
import { planWorkflowOperations } from './workflowPlanning.js';

const workflow = { nodes: [
  { id: 'camera', data: { type: 'camera' } },
  { id: 'decision', data: { type: 'decision', sourceId: 'camera', parameters: { field: 'pointCount', operator: '>', value: 10 } } },
  { id: 'yes', data: { type: 'cutting' } },
  { id: 'no', data: { type: 'handling' } },
  { id: 'finish', data: { type: 'camera' } },
], edges: [
  { source: 'camera', target: 'decision' },
  { source: 'decision', target: 'yes', branch: 'yes' },
  { source: 'decision', target: 'no', branch: 'no' },
  { source: 'yes', target: 'finish' },
  { source: 'no', target: 'finish' },
] };

const operations = [
  { id: 'camera-op', name: '拍照', workpieceId: 'part', workflowNodeId: 'camera' },
  { id: 'yes-op', name: '切割', workpieceId: 'part', workflowNodeId: 'yes', dependsOn: 'camera-op' },
  { id: 'no-op', name: '搬运', workpieceId: 'part', workflowNodeId: 'no', dependsOn: 'camera-op' },
  { id: 'finish-op', name: '复检', workpieceId: 'part', workflowNodeId: 'finish', dependsOnIds: ['yes-op', 'no-op'] },
];

test('camera result plans only the chosen branch and its downstream operation', () => {
  const process = { ...emptyProcess(), workpieces: [{ id: 'part' }], operations, workflow };
  const visited = [];
  const result = planWorkflowOperations(process, (operation, current) => {
    visited.push(operation.id);
    if (operation.id === 'finish-op') assert.ok(current.trajectories['yes-op']);
    return { trajectory: { cameraResult: operation.id === 'camera-op' ? { pointCount: 20 } : undefined } };
  });
  assert.deepEqual(visited, ['camera-op', 'yes-op', 'finish-op']);
  assert.equal(result.reachability.length, 3);
  assert.deepEqual(selectedOperations({ ...process, trajectories: result.trajectories }).map(item => item.id), visited);
});

test('replanning replaces obsolete branch trajectories', () => {
  const process = { ...emptyProcess(), workpieces: [{ id: 'part' }], operations, workflow, trajectories: {
    'camera-op': { cameraResult: { pointCount: 20 } }, 'yes-op': { stale: true }, 'finish-op': { stale: true },
  } };
  const result = planWorkflowOperations(process, operation => ({ trajectory: { cameraResult: operation.id === 'camera-op' ? { pointCount: 0 } : undefined } }));
  assert.deepEqual(result.operations.map(item => item.id), ['camera-op', 'no-op', 'finish-op']);
  assert.equal(result.trajectories['yes-op'], undefined);
  assert.ok(result.trajectories['no-op']);
});

test('failed camera does not plan a branch', () => {
  const process = { ...emptyProcess(), workpieces: [{ id: 'part' }], operations, workflow };
  const result = planWorkflowOperations(process, () => { throw new Error('相机不可达'); });
  assert.deepEqual(result.operations.map(item => item.id), ['camera-op']);
  assert.equal(result.reachability[0].error, '相机不可达');
});

test('a process before its waiting point keeps the retract pose instead of HOME', () => {
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['part'] }], workpieces: [{ id: 'part' }], operations: [
    { id: 'cut', name: '切割', type: 'cutting', workpieceId: 'part', taskId: 'task', robotId: 'robot', robotSystemId: 'arm' },
    { id: 'wait', name: '等待', type: 'waiting', workpieceId: 'part', taskId: 'task', robotId: 'robot', robotSystemId: 'arm', dependsOn: 'cut' },
    { id: 'next', name: '后续', type: 'handling', workpieceId: 'part', taskId: 'task', robotId: 'robot', robotSystemId: 'arm', dependsOn: 'wait' },
  ] };
  const returnHome = [];
  planWorkflowOperations(process, operation => {
    returnHome.push([operation.id, operation.returnHome]);
    return { trajectory: { axes: [], points: [[]] } };
  });
  assert.deepEqual(returnHome, [['cut', false], ['wait', undefined], ['next', undefined]]);
});

test('an unrelated robot waiting point does not suppress HOME', () => {
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['part'] }], workpieces: [{ id: 'part' }], operations: [
    { id: 'cut', name: '切割', type: 'cutting', workpieceId: 'part', taskId: 'task', robotId: 'robot-a', robotSystemId: 'arm-a' },
    { id: 'wait', name: '等待', type: 'waiting', workpieceId: 'part', taskId: 'task', robotId: 'robot-b', robotSystemId: 'arm-b', dependsOn: 'cut' },
  ] };
  const returnHome = [];
  planWorkflowOperations(process, operation => {
    returnHome.push([operation.id, operation.returnHome]);
    return { trajectory: { axes: [], points: [[]] } };
  });
  assert.deepEqual(returnHome, [['cut', undefined], ['wait', undefined]]);
});
