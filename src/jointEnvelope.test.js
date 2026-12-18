import assert from 'node:assert/strict';
import test from 'node:test';
import { jointEnvelope, checkSavedJoints } from './jointEnvelope.js';
import { buildPlaybackTimeline } from './processPlayback.js';
import { ikSearchSeeds } from './transitPlanning.js';

const rad = Math.PI / 180;
const handling = 'abb-irb6740-310-280';
const grinding = 'abb-irb4600-40-255';
const axesFor = assetId => [
  { instanceId: 'rail', name: 'travel', lower: -3.15, upper: 3.15 },
  ...['joint_3', 'joint_2'].map(name => ({ assetId, instanceId: 'arm', name, lower: -Math.PI, upper: Math.PI })),
];

test('shoulder and elbow limits apply to every seed with a rail and reordered axes', () => {
  const axes = axesFor(handling);
  const bounds = jointEnvelope(axes);
  assert.throws(() => bounds.check([0, .1, -.8]), /joint_2/);
  assert.throws(() => bounds.check([0, 80 * rad, 0]), /joint_3/);
  assert.throws(() => bounds.check([0, 75 * rad, 80 * rad]), /J2/);
  assert.ok(bounds.allows([3.15, 75 * rad, 65 * rad]));
  const seeds = ikSearchSeeds(axes, [1.6, .1, -.8], 256);
  assert.equal(seeds.length, 256);
  assert.ok(seeds.every(bounds.allows));
  assert.equal(seeds[0][0], 1.6);
  assert.equal(seeds[0][2], -25 * rad);
});

test('locked axes remain fixed and infeasible local searches yield no seed', () => {
  const axes = axesFor(grinding);
  axes[1].lower = axes[1].upper = 70 * rad;
  const candidate = jointEnvelope(axes).project([0, 0, 80 * rad]);
  assert.equal(candidate[1], 70 * rad);
  assert.ok(Math.abs(candidate[2] - 55 * rad) < 1e-9);
  axes[2].lower = 60 * rad;
  assert.deepEqual(ikSearchSeeds(axes, candidate), []);
});

test('an unsafe saved intermediate pose is rejected with both bypasses active', () => {
  const axes = axesFor(handling).map(axis => ({ instanceId: axis.instanceId, jointName: axis.name }));
  const saved = { axes, start: [0, 0, 0], points: [[0, 0, 0]], segments: [[[0, .1, -.8]]], ignoreProcessLimits: true, ignorePlanningCollisions: true };
  assert.throws(() => checkSavedJoints(saved, [{ id: 'arm', assetId: handling }], []), /防自碰/);
  const process = {
    tasks: [{ id: 'demo', ignoreProcessLimits: true, ignorePlanningCollisions: true }],
    operations: [{ id: 'move', taskId: 'demo' }], trajectories: { move: saved },
  };
  const scene = { instances: [{ id: 'arm', assetId: handling }] };
  assert.throws(() => buildPlaybackTimeline(process, scene), /防自碰/);
  assert.ok(jointEnvelope(axesFor(grinding)).allows([0, .1, -.8]));
});
