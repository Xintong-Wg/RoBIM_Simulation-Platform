import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyProcess } from './processSimulation.js';
import { defaultWorkflowTask, dispatchWorkflow, workflowDocument, workflowFolderPath, workflowTargetParts } from './workflowLibrary.js';

const scene = () => ({ id: 'scene', instances: [], process: { ...emptyProcess(), tasks: [
  { id: 'task-a', name: '任务 A', workpieceIds: ['a', 'b'] },
  { id: 'task-b', name: '任务 B', workpieceIds: ['c'] },
], workpieces: ['a', 'b', 'c'].map(id => ({ id, name: id, position: [0, 0, 0], rotation: [0, 0, 0], thickness: .01, size: [1, 1] })),
operations: [{ id: 'keep', taskId: 'task-b', workpieceId: 'c', type: 'handling', pickup: [0, 0, 0], place: [1, 0, 0] }], trajectories: { old: {} } } });
const workflow = { id: 'flow', version: 2, name: '上料', loopWorkpieces: false,
  nodes: [{ id: 'pick', data: { type: 'handling', parameters: { safeHeightMm: 200 } } }], edges: [] };

test('dispatch defaults to selected task or the task containing the selected part', () => {
  assert.equal(defaultWorkflowTask(scene(), { type: 'task', id: 'task-b' }), 'task-b');
  assert.equal(defaultWorkflowTask(scene(), { type: 'part', id: 'b' }), 'task-a');
  assert.equal(defaultWorkflowTask(scene(), null), 'task-a');
  assert.deepEqual(workflowTargetParts(scene(), 'task-a').map(part => part.id), ['a', 'b']);
  assert.deepEqual(workflowTargetParts(scene(), 'missing'), []);
});

test('dispatch pins the saved version and retains other task operations without mutating source', () => {
  const source = scene();
  const before = structuredClone(source);
  const result = dispatchWorkflow(source, [], workflow, { taskId: 'task-a', workpieceIds: ['a', 'b'] });
  assert.deepEqual(source, before);
  assert.equal(result.process.operations.length, 3);
  assert.equal(result.process.operations.find(operation => operation.id === 'keep').workpieceId, 'c');
  assert.equal(result.process.operations.find(operation => operation.workpieceId === 'a').workflowVersion, 2);
  assert.deepEqual(result.process.trajectories, {});
  assert.equal(result.process.workflowDeployments[0].version, 2);
  assert.equal(result.process.workflowDeployments[0].taskId, 'task-a');
  assert.notEqual(result.process.workflowsByWorkpiece.a, workflow);
});

test('dispatch rejects empty selection, wrong task, draft, active simulation and foreign robot binding', () => {
  for (const ids of [[], ['c'], ['a', 'a'], ['missing']]) assert.throws(() => dispatchWorkflow(scene(), [], workflow, { taskId: 'task-a', workpieceIds: ids }), /有效工件/);
  assert.throws(() => dispatchWorkflow(scene(), [], { ...workflow, id: '' }, { taskId: 'task-a', workpieceIds: ['a'] }), /已保存/);
  const running = scene(); running.process.station.state = 'running';
  assert.throws(() => dispatchWorkflow(running, [], workflow, { taskId: 'task-a', workpieceIds: ['a'] }), /正在仿真/);
  const bound = { ...workflow, nodes: [{ id: 'pick', data: { type: 'handling', robotKey: 'other:robot' } }] };
  assert.throws(() => dispatchWorkflow(scene(), [], bound, { taskId: 'task-a', workpieceIds: ['a'] }), /不在目标场景/);
});

test('legacy scenes receive a default task and empty scenes cannot be dispatched', () => {
  const legacy = scene(); delete legacy.process.tasks;
  assert.equal(defaultWorkflowTask(legacy), 'legacy');
  assert.deepEqual(workflowTargetParts(legacy, 'legacy').map(part => part.id), ['a', 'b', 'c']);
  assert.equal(defaultWorkflowTask({}), '');
});

test('saved document ignores viewport selection and preserves decision branch semantics', () => {
  const original = workflowDocument({ ...workflow, nodes: [{ id: 'a', position: { x: 1, y: 2 }, selected: true, measured: { width: 100 }, data: { type: 'decision', icon: () => {} } }],
    edges: [{ id: 'edge', source: 'a', target: 'b', sourceHandle: 'yes', selected: true, data: { branch: 'yes' } }] });
  assert.deepEqual(original.nodes[0], { id: 'a', type: 'workflow', position: { x: 1, y: 2 }, data: { type: 'decision' } });
  assert.equal(original.edges[0].branch, 'yes');
  assert.equal(original.edges[0].selected, undefined);
});

test('folder breadcrumb follows hierarchy', () => {
  assert.deepEqual(workflowFolderPath([{ id: 'line', name: '产品线', parentId: null }, { id: 'layout', name: '构型', parentId: 'line' }], 'layout'), ['产品线', '构型']);
});
