import assert from 'node:assert/strict';
import test from 'node:test';
import { processPointPreview } from './processPointPreview.js';
import { processTrajectoryVersion } from './processSimulation.js';

const operation = { id: 'cut', type: 'handling', pickup: [1, 2, 3], place: [4, 5, 6], safeHeightMm: 100 };
const axes = [{ instanceId: 'robot', jointName: 'joint_1', type: 'revolute' }, { instanceId: 'gantry', jointName: 'slide', type: 'prismatic' }];
const solution = { axes, points: [[0.5, 2]], tcpPositions: [[1, 2, 3.1]], tcpFrames: [[0, 0, 0, 1]] };

test('unplanned point preview uses standalone IK and never creates a valid operation trajectory', async () => {
  const process = { operations: [operation], workpieces: [], trajectories: {} };
  const before = structuredClone(process);
  const viewport = { planProcessOperation: async (op, points, seeds, options) => {
    assert.equal(op.id, 'cut'); assert.equal(points.length, 1);
    assert.deepEqual(points[0].position, [1, 2, 3.1]);
    assert.deepEqual(options, { pointPreview: true });
    return { ...solution, collision: true };
  } };
  const result = await processPointPreview(viewport, process, { operationId: 'cut', index: 0 });
  assert.equal(result.source, '单点逆解预览');
  assert.equal(result.collision, true);
  assert.equal(result.positionErrorMm, 0);
  assert.deepEqual(result.updates.get('robot'), { joint_1: 0.5 });
  assert.deepEqual(result.updates.get('gantry'), { slide: 2 });
  assert.deepEqual(process, before);
});

test('point preview reuses the exact planned branch, ignores stale versions and propagates failed IK', async () => {
  const process = { operations: [operation], workpieces: [], trajectories: { cut: { ...solution, version: processTrajectoryVersion } } };
  const viewport = { planProcessOperation: async () => { throw new Error('unreachable'); } };
  const result = await processPointPreview(viewport, process, { operationId: 'cut', index: 0 });
  assert.equal(result.source, '已规划轨迹'); assert.deepEqual(result.values, [0.5, 2]);
  process.trajectories.cut.version--;
  await assert.rejects(processPointPreview(viewport, process, { operationId: 'cut', index: 0 }), /unreachable/);
  await assert.rejects(processPointPreview(viewport, process, { operationId: 'cut', index: 99 }), /失效/);
});
