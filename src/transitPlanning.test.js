import assert from 'node:assert/strict';
import test from 'node:test';
import { ikSearchSeeds, jointInterpolation, kinematicJointDistance, planningRandom, sixthAxisUnwind, traceCartesianSegment, worldLiftTargets } from './transitPlanning.js';

test('two transit waypoints rise along world positive Z', () => {
  assert.deepEqual(worldLiftTargets([1, 2, 0.6], [3, 4, 0.9], 0.25), [[1, 2, 1.15], [3, 4, 1.15]]);
});

test('joint interpolation samples large wrist turns before playback', () => {
  const samples = jointInterpolation([0, 0], [0.2, Math.PI], [{ type: 'prismatic' }, { type: 'revolute' }]);
  assert.ok(samples.length >= 27);
  assert.deepEqual(samples.at(-1), [0.2, Math.PI]);
});

test('sixth axis can unwind by one full turn within its limits', () => {
  const axes = Array.from({ length: 6 }, (_, index) => ({ name: `robot_joint_${index + 1}`, type: 'revolute', lower: -6.11, upper: 6.11 }));
  const values = [0, 0, 0, 0, 0, 5];
  const unwound = sixthAxisUnwind(values, axes);
  assert.ok(Math.abs(unwound[5] - (5 - 2 * Math.PI)) < 1e-12);
  assert.deepEqual(unwound.slice(0, 5), values.slice(0, 5));
  assert.equal(sixthAxisUnwind([0, 0, 0, 0, 0, 0.5], axes), null);
});

test('IK restart seeds cover joint limits reproducibly', () => {
  const axes = [{ lower: -2, upper: 2 }, { lower: 0, upper: 4 }];
  const seeds = ikSearchSeeds(axes, [1, 3], 12);
  assert.deepEqual(seeds, ikSearchSeeds(axes, [1, 3], 12));
  assert.deepEqual(seeds[0], [1, 3]);
  assert.equal(seeds.length, 12);
  assert.ok(seeds.every(values => values.every((value, index) => value >= axes[index].lower && value <= axes[index].upper)));
  const first = planningRandom([1, 2, 3]);
  const second = planningRandom([1, 2, 3]);
  assert.deepEqual(Array.from({ length: 5 }, () => first()), Array.from({ length: 5 }, () => second()));
});

test('self collision excludes adjacent moving joints and fixed tool links', () => {
  const parents = new Map([
    ['link1', { name: 'base', moving: true }],
    ['link2', { name: 'link1', moving: true }],
    ['link3', { name: 'link2', moving: true }],
    ['tool', { name: 'link3', moving: false }],
  ]);
  assert.equal(kinematicJointDistance('tool', 'link3', parents), 0);
  assert.equal(kinematicJointDistance('tool', 'link2', parents), 1);
  assert.equal(kinematicJointDistance('tool', 'link1', parents), 2);
});

test('Cartesian tracing subdivides curved joint chords while preserving the authored line', async () => {
  const from = { position: [0, 0, 0], tcpQuaternion: [0, 0, 0, 1] };
  const to = { ...from, position: [0.002, 0, 0] };
  const axes = [{ name: 'slide', type: 'prismatic', lower: -1, upper: 1 }, { name: 'compensator', type: 'prismatic', lower: -1, upper: 1 }];
  const curve = x => 0.01 * Math.sin(Math.PI * x / 0.002);
  const result = await traceCartesianSegment(from, to, [0, 0], axes, {
    angularTolerance: 0.01,
    solve: target => ({ values: [target.position[0], -curve(target.position[0])], angularError: 0 }),
    inspect: values => ({ position: [values[0], values[1] + curve(values[0]), 0], quaternion: from.tcpQuaternion }),
  });
  assert.ok(result.samples.length > 1, 'the original joint chord deviates by 10 mm');
  assert.ok(result.maxPositionError <= 0.002);
  assert.ok(Math.abs(result.positions.at(-1)[0] - 0.002) < 1e-12);
  assert.deepEqual(from.position, [0, 0, 0]);
  assert.deepEqual(to.position, [0.002, 0, 0]);
});

test('Cartesian tracing rejects real IK, collision and complete orientation failures after refinement', async () => {
  const from = { position: [0, 0, 0], tcpQuaternion: [0, 0, 0, 1] };
  const to = { ...from, position: [0.002, 0, 0] };
  const axes = [{ name: 'joint_at_limit', type: 'prismatic', lower: 0, upper: 1 }];
  const solve = target => ({ values: [target.position[0]], angularError: 0 });
  await assert.rejects(traceCartesianSegment(from, to, [0], axes, { angularTolerance: 0.01, solve: () => null, inspect: () => null }), /无法连续逆解.*接近限位.*joint_at_limit/);
  await assert.rejects(traceCartesianSegment(from, to, [0], axes, { angularTolerance: 0.01, solve, inspect: () => null }), /碰撞或姿态约束检查失败/);
  await assert.rejects(traceCartesianSegment(from, to, [0], axes, { angularTolerance: 0.01, solve, inspect: values => ({ position: [values[0], 0, 0], quaternion: [1, 0, 0, 0] }) }), /完整 TCP 姿态偏差/);
});
