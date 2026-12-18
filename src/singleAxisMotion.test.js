import assert from 'node:assert/strict';
import test from 'node:test';
import { handlingGantryAsset } from '../parametricHandlingGantry.js';
import { jointInterpolation } from './transitPlanning.js';
import { assertSingleAxisTrajectory, motionAxesConflict } from './singleAxisMotion.js';
import { emptyProcess, operationJointSample, operationJointSampleAtTime, resetStation, scheduleStation, tickStation } from './processSimulation.js';

const axes = ['x', 'y', 'z', 'r'].map(axis => ({ name: `handling_${axis}_1`, jointName: `handling_${axis}_1`, instanceId: 'gantry', type: axis === 'r' ? 'revolute' : 'prismatic', motionPolicy: 'single-axis' }));

test('each interpolation chord changes one axis and reaches its target before switching', () => {
  for (const [start, goal, order] of [
    [[0, 0, 1, 0], [2, 3, 0, Math.PI / 2], [2, 0, 1, 3]],
    [[2, 3, 0, Math.PI / 2], [0, 0, 1, 0], [0, 1, 3, 2]],
  ]) {
    const segments = jointInterpolation(start, goal, axes);
    let previous = start;
    const changedAxes = [];
    for (const sample of segments) {
      const changed = sample.flatMap((value, index) => value !== previous[index] ? [index] : []);
      assert.equal(changed.length, 1);
      if (changedAxes.at(-1) !== changed[0]) {
        if (changedAxes.length) assert.equal(previous[changedAxes.at(-1)], goal[changedAxes.at(-1)]);
        changedAxes.push(changed[0]);
      }
      previous = sample;
    }
    assert.deepEqual(changedAxes, order);
    assert.deepEqual(segments.at(-1), goal);
    assertSingleAxisTrajectory({ axes, start, points: [goal], segments: [segments] });
  }
});

test('fractional playback, integer ticks and return HOME preserve separate axis stages', () => {
  const start = [0, 0, 0, 0], goal = [1, 2, 1, 1];
  const outbound = jointInterpolation(start, goal, axes), home = jointInterpolation(goal, start, axes);
  const trajectory = { axes, start, home: start, points: [goal], segments: [outbound, home], steps: [outbound.length, home.length] };
  const operation = { id: 'carry', type: 'handling', pickup: [0, 0, 0], place: [1, 2, 1] };
  const process = emptyProcess();
  assertSingleAxisTrajectory(trajectory);
  for (const [segmentIndex, samples, origin] of [[0, outbound, start], [1, home, goal]]) {
    const offset = segmentIndex ? outbound.length : 0;
    samples.forEach((sample, index) => {
      const previous = index ? samples[index - 1] : origin;
      for (const fraction of [0.1, 0.5, 0.9, 1]) {
        const actual = operationJointSampleAtTime(operation, process, trajectory, offset + index + fraction);
        actual.forEach((value, axis) => assert.ok(Math.abs(value - (previous[axis] + (sample[axis] - previous[axis]) * fraction)) < 1e-10));
      }
      assert.deepEqual(operationJointSample(operation, process, trajectory, offset + index), sample);
    });
  }
});

test('playback rejects simultaneous axes, missing stages and unreached waypoints', () => {
  assert.throws(() => assertSingleAxisTrajectory({ axes, start: [0, 0, 0, 0], points: [[1, 1, 0, 0]], segments: [] }), /多轴同时/);
  assert.throws(() => assertSingleAxisTrajectory({ axes, start: [0, 0, 0, 0], points: [[1, 0, 0, 0]], segments: [[[.5, 0, 0, 0]]] }), /未到位/);
  assertSingleAxisTrajectory({ axes, start: [0, 0, 0, 0], points: [[0, 0, 0, 0]], segments: [[[0, 0, 0, 0]]] });
});

test('both heads of the same gantry share a motion lock, separate gantries remain independent', () => {
  const first = [axes[0]], second = [{ ...axes[0], jointName: 'handling_x_2' }];
  assert.equal(motionAxesConflict(first, second), true);
  assert.equal(motionAxesConflict(first, [{ ...second[0], instanceId: 'other' }]), false);
  const process = { ...emptyProcess(), workpieces: [], operations: [
    { id: 'first', type: 'home', robotId: 'gantry', robotSystemId: 'handling_head_1', zone: 'a' },
    { id: 'second', type: 'home', robotId: 'gantry', robotSystemId: 'handling_head_2', zone: 'b' },
  ], trajectories: { first: { axes: first, steps: [1], points: [[1]] }, second: { axes: second, steps: [1], points: [[1]] } }, station: resetStation() };
  const scheduled = scheduleStation(process);
  assert.deepEqual(scheduled.station.active, ['first']);
  assert.deepEqual(scheduled.station.waiting, ['second']);
  assert.deepEqual(tickStation(scheduled).station.active, ['second']);
  assert.equal(handlingGantryAsset().metadata.motionPolicy, 'single-axis');
});
