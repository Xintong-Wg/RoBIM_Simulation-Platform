import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyProcess, operationJointSampleAtTime, resetStation, scheduleStation, tickStation } from './processSimulation.js';
import { buildPlaybackTimeline, playbackTimeLabel, samplePlaybackTimeline } from './processPlayback.js';

test('long playback reuses timing indices for forward and backward seeks', () => {
  let reads = 0;
  const steps = new Proxy(Array(10000).fill(2), { get(target, property, receiver) { if (/^\d+$/.test(String(property))) reads++; return Reflect.get(target, property, receiver); } });
  const trajectory = { steps, start: [-1], points: Array.from({ length: steps.length }, (_, index) => [index]) };
  assert.deepEqual(operationJointSampleAtTime({}, {}, trajectory, 19999), [9998.5]);
  reads = 0;
  for (const time of [0, 1, 2, 99, 19999, 20, 20000, 30000]) {
    assert.deepEqual(operationJointSampleAtTime({}, {}, trajectory, time), [Math.max(-1, Math.min(9999, time / 2 - 1))]);
  }
  assert.ok(reads < 40, `cached samples should not scan ${steps.length} stages: ${reads} reads`);
});

test('weighted sample timing is reused and replaced when trajectory weights change', () => {
  const trajectory = { steps: [4], start: [0], points: [[4]], segments: [[[1], [2], [4]]], segmentWeights: [[1, 1, 2]] };
  for (const time of [0, 0.5, 1, 2, 3, 4, 3, 1]) assert.deepEqual(operationJointSampleAtTime({}, {}, trajectory, time), [time]);
  trajectory.segmentWeights = [[2, 1, 1]];
  assert.deepEqual(operationJointSampleAtTime({}, {}, trajectory, 1), [0.5]);
  delete trajectory.segmentWeights;
  assert.deepEqual(operationJointSampleAtTime({}, {}, trajectory, 4 / 3), [1]);
});

test('fixed camera zero duration positioning holds a finite pose during capture and compute', () => {
  const trajectory = { steps: [0, 1, 2], start: [0], points: [[1]] };
  for (const time of [0, 0.5, 1, 2, 3]) assert.deepEqual(operationJointSampleAtTime({}, {}, trajectory, time), [1]);
});

function fixture() {
  return { ...emptyProcess(), workpieces: [{ id: 'part', position: [0, 0, 0] }, { id: 'other', position: [0, 1, 0] }], operations: [
    { id: 'carry', type: 'handling', workpieceId: 'part', robotId: 'robot', zone: 'a', pickup: [0, 0, 0], place: [1, 0, 0] },
    { id: 'other', type: 'camera', workpieceId: 'other', robotId: 'camera', zone: 'b' },
    { id: 'cut', type: 'cutting', workpieceId: 'part', robotId: 'robot', zone: 'a', dependsOn: 'carry' },
  ], trajectories: {
    carry: { steps: [1, 2, 1, 2, 2, 2], axes: [], points: [[0], [1], [2], [3], [4], [5]], start: [-1] },
    other: { steps: [12], axes: [], points: [[]] },
    cut: { steps: [3, 2], axes: [], points: [[6], [7]] },
  } };
}

test('seeking matches scheduler ticks including parallel operations, placement and dependencies', () => {
  const process = fixture();
  const timeline = buildPlaybackTimeline(process);
  let reference = scheduleStation({ ...process, station: resetStation() });
  for (let tick = 0; tick <= timeline.duration * 2; tick++) {
    const sample = samplePlaybackTimeline(timeline, tick / 2);
    assert.deepEqual(sample.process.station, reference.station, `station at tick ${tick}`);
    assert.deepEqual(sample.process.workpieces, reference.workpieces, `workpieces at tick ${tick}`);
    reference = tickStation(reference);
  }
  assert.deepEqual(timeline.events.map(event => event.tick), [0, 8, 10, 12, 15]);
  assert.equal(timeline.blocked, false);
});

test('backward seeks and replay restore original workpiece positions without accumulating moves', () => {
  const process = fixture();
  const timeline = buildPlaybackTimeline(process);
  const finished = samplePlaybackTimeline(timeline, timeline.duration).process;
  assert.deepEqual(finished.workpieces[0].position, [1, 0, 0]);
  for (let repeat = 0; repeat < 3; repeat++) {
    assert.deepEqual(samplePlaybackTimeline(timeline, 0).process.workpieces[0].position, [0, 0, 0]);
    assert.deepEqual(samplePlaybackTimeline(timeline, timeline.duration).process.workpieces[0].position, [1, 0, 0]);
  }
  const rebuilt = buildPlaybackTimeline(finished, null, new Map([['part', [0, 0, 0]]]));
  assert.deepEqual(samplePlaybackTimeline(rebuilt, rebuilt.duration).process.workpieces[0].position, [1, 0, 0]);
  assert.deepEqual(process.workpieces[0].position, [0, 0, 0]);
});

test('fractional seeks interpolate within the correct operation and clamp to endpoints', () => {
  const timeline = buildPlaybackTimeline(fixture());
  const sample = samplePlaybackTimeline(timeline, 0.125);
  assert.equal(sample.fraction, 0.25);
  const trajectory = sample.process.trajectories.carry;
  assert.deepEqual(operationJointSampleAtTime(sample.process.operations[0], sample.process, trajectory, sample.process.station.elapsed.carry + sample.fraction), [-0.75]);
  assert.equal(samplePlaybackTimeline(timeline, -10).time, 0);
  assert.equal(samplePlaybackTimeline(timeline, Infinity).time, timeline.duration);
});

test('long trajectories use event jumps and high speed seeks retain placement events', () => {
  const process = fixture();
  process.trajectories.cut.steps = [10000000];
  const timeline = buildPlaybackTimeline(process);
  assert.equal(timeline.events.length, 5);
  assert.deepEqual(samplePlaybackTimeline(timeline, timeline.duration).process.workpieces[0].position, [1, 0, 0]);
  assert.equal(samplePlaybackTimeline(timeline, 5).process.station.active.includes('cut'), true);
});

test('unplanned and blocked workflows cannot produce an executable player', () => {
  assert.equal(buildPlaybackTimeline(emptyProcess()), null);
  const process = fixture();
  delete process.trajectories.cut;
  assert.equal(buildPlaybackTimeline(process), null);
  const blocked = fixture();
  blocked.operations[0].dependsOn = 'cut';
  assert.equal(buildPlaybackTimeline(blocked).blocked, true);
});

test('time labels preserve tenths and support long simulations', () => {
  assert.equal(playbackTimeLabel(0), '0:00.0');
  assert.equal(playbackTimeLabel(65.125), '1:05.1');
  assert.equal(playbackTimeLabel(3600), '60:00.0');
});
