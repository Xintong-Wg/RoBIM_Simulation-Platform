import assert from 'node:assert/strict';
import test from 'node:test';
import { jointInterpolation, kinematicJointDistance, sixthAxisUnwind, worldLiftTargets } from './transitPlanning.js';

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
