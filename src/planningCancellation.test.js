import assert from 'node:assert/strict';
import test from 'node:test';
import { planningCheckpoint } from './planningCancellation.js';
import { emptyProcess, planRrtConnect, planRrtConnectAsync } from './processSimulation.js';
import { planWorkflowOperations } from './workflowPlanning.js';
import { traceCartesianSegment } from './transitPlanning.js';

test('RRT async uses the same deterministic algorithm as the synchronous planner', async () => {
  const args = [[0, 0], [1, 1], [[0, 1], [0, 1]], () => true];
  assert.deepEqual(await planRrtConnectAsync(...args), planRrtConnect(...args));
});

test('RRT releases the event loop and aborts an in-flight search', async () => {
  const controller = new AbortController();
  let checked = 0;
  const pending = planRrtConnectAsync([0, 0], [1, 1], [[0, 1], [0, 1]], values => { checked++; return values[0] < 0.4 || values[0] > 0.6; }, {
    signal: controller.signal, checkpoint: planningCheckpoint(controller.signal, 0), step: 0.02,
  });
  setTimeout(() => controller.abort(), 5);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.ok(checked > 0 && checked < 3000);
});

test('cancelled workflow rejects the batch without changing previous trajectories or starting successors', async () => {
  const process = { ...emptyProcess(), operations: [{ id: 'first' }, { id: 'second', dependsOn: 'first' }], trajectories: { first: { previous: true } } };
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(planWorkflowOperations(process, async () => {
    calls++;
    controller.abort();
    return { trajectory: { partial: true } };
  }, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls, 1);
  assert.deepEqual(process.trajectories, { first: { previous: true } });
});

test('AbortError is never converted to an unreachable operation', async () => {
  const process = { ...emptyProcess(), operations: [{ id: 'first' }] };
  await assert.rejects(planWorkflowOperations(process, () => { throw new DOMException('cancelled', 'AbortError'); }), { name: 'AbortError' });
});

test('Cartesian subdivision propagates cancellation before accepting a segment', async () => {
  const controller = new AbortController();
  controller.abort();
  const point = { position: [0, 0, 0], tcpQuaternion: [0, 0, 0, 1] };
  await assert.rejects(traceCartesianSegment(point, { ...point, position: [1, 0, 0] }, [0], [], {
    yieldControl: planningCheckpoint(controller.signal),
    solve: () => { throw new Error('should not solve'); },
  }), { name: 'AbortError' });
});
