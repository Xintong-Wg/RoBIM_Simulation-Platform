import assert from 'node:assert/strict';
import test from 'node:test';
import { copyProcessItems } from './processCopy.js';
import { collisionSettings, emptyProcess } from './processSimulation.js';

function example() {
  const part = { id: 'p', name: '板', position: [0, 0, 1], rotation: [0, 0, 0], thickness: .02, size: [1, 1], meshAssetId: 'mesh' };
  const load = { id: 'l', taskId: 't', workpieceId: 'p', type: 'handling', pickup: [0, 0, 1.02], place: [1, 1, 1], tcpToolId: 'tcp' };
  const grind = { id: 'g', taskId: 't', workpieceId: 'p', type: 'grinding', dependsOn: 'l' };
  return { instances: [], process: { ...emptyProcess(), tasks: [{ id: 't', name: '任务', workpieceIds: ['p'] }], workpieces: [part], operations: [load, grind], trajectories: { l: {} } } };
}

test('stacked copies move only the incoming pickup and run from the top of the stack', () => {
  const scene = example();
  const result = copyProcessItems(scene, { type: 'part', id: 'p' }, { count: 2 });
  const { workpieces, operations, tasks, trajectories } = result.process;
  assert.deepEqual(workpieces.map(part => part.position), [[0, 0, 1], [0, 0, 1.02], [0, 0, 1.04]]);
  assert.deepEqual(tasks[0].workpieceIds, workpieces.map(part => part.id).reverse());
  assert.deepEqual(operations.map(op => op.workpieceId), tasks[0].workpieceIds.flatMap(id => [id, id]));
  assert.equal(operations[0].pickup[2], 1.06);
  assert.equal(operations[0].tcpToolId, 'tcp');
  assert.equal(operations[2].dependsOn, operations[1].id);
  assert.equal(operations[4].dependsOn, operations[3].id);
  assert.ok(workpieces.every(part => part.meshAssetId === 'mesh'));
  assert.deepEqual(trajectories, {});
  const repeated = copyProcessItems({ ...scene, process: result.process }, { type: 'part', id: 'p' });
  assert.equal(repeated.process.operations[0].workpieceId, repeated.selection.id);
  const copiedTask = copyProcessItems({ ...scene, process: result.process }, { type: 'task', id: 't' }, { stack: false });
  const taskOperations = copiedTask.process.operations.filter(op => op.taskId === copiedTask.selection.id);
  assert.equal(taskOperations[2].dependsOn, taskOperations[1].id);
  assert.equal(taskOperations[4].dependsOn, taskOperations[3].id);
});

test('non-stacked batch uses separate places and whole-task copy remaps dependencies', () => {
  const scene = example();
  const batch = copyProcessItems(scene, { type: 'part', id: 'p' }, { stack: false, count: 2 }).process;
  assert.ok(batch.workpieces[1].position[0] > 1);
  assert.ok(batch.workpieces[2].position[0] > batch.workpieces[1].position[0] + 1);
  assert.ok(batch.workpieces.every(part => part.position[2] === 1));
  const task = copyProcessItems(scene, { type: 'task', id: 't' }, { stack: false });
  const [load, grind] = task.process.operations.filter(op => op.taskId === task.selection.id);
  assert.equal(grind.dependsOn, load.id);
  assert.equal(load.workpieceId, task.process.tasks[1].workpieceIds[0]);
});

test('missing collision display settings default off and explicit preferences survive', () => {
  assert.equal(collisionSettings({}).showCollision, false);
  assert.equal(collisionSettings(emptyProcess()).showDistance, false);
  assert.equal(collisionSettings({ collision: { showCollision: true } }).showCollision, true);
});
