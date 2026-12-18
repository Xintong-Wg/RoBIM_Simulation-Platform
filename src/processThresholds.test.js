import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { processPoseLimits, withProcessThresholdFields } from './processThresholds.js';
import { flangePlanningOrientation, tcpPlanningOrientation } from './planningOrientation.js';
import { emptyProcess, operationPoints, registerProcessStrategy, selectedOperations, setTaskProcessLimitsIgnored } from './processSimulation.js';
import { planWorkflowOperations } from './workflowPlanning.js';
import { applyWorkflowToProcess, workflowFromProcess } from './workflowMapping.js';

test('custom process cards expose every threshold with permissive new defaults', () => {
  const fields = withProcessThresholdFields({ type: 'grinding', parameters: [{ key: 'stepMm', default: 25 }, { key: 'tcpToleranceDeg', default: 5 }] });
  const defaults = Object.fromEntries(fields.map(field => [field.key, field.default]));
  assert.equal(defaults.stepMm, 25);
  assert.equal(defaults.tcpToleranceDeg, 180);
  assert.equal(defaults.tcpTiltLimitDeg, 360);
  assert.equal(defaults.flangeTiltLimitDeg, 360);
  assert.equal(defaults.ignoreProcessLimits, false);
  assert.equal(fields.filter(field => field.key === 'tcpToleranceDeg').length, 1);
  assert.deepEqual(withProcessThresholdFields({ type: 'decision', parameters: [] }), []);
});

test('extreme sampling admits a 96.6 degree TCP deviation and restores strict limits when disabled', () => {
  const strict = { type: 'handling', tcpTiltLimitDeg: 10, flangeTiltLimitDeg: 20, tcpToleranceDeg: 5 };
  const limits = { tcpTolerance: THREE.MathUtils.degToRad(5), flangeTilt: THREE.MathUtils.degToRad(20), tcpTilt: THREE.MathUtils.degToRad(10) };
  assert.ok(THREE.MathUtils.degToRad(96.6) > processPoseLimits(strict, limits).tcpTilt);
  const extreme = { ...strict, ignoreProcessLimits: true };
  assert.ok(THREE.MathUtils.degToRad(96.6) < processPoseLimits(extreme, limits).tcpTilt);
  assert.equal(processPoseLimits(extreme, limits).tcpTolerance, Math.PI);
  assert.equal(tcpPlanningOrientation(extreme).toleranceDeg, 360);
  assert.equal(flangePlanningOrientation(extreme, []).toleranceDeg, 360);
  assert.equal(tcpPlanningOrientation({ ...extreme, ignoreProcessLimits: false }).toleranceDeg, 10);
  assert.deepEqual(processPoseLimits(strict, limits), limits);
});

test('thresholds and extreme option survive workflow dispatch and round trip', () => {
  const operation = { id: 'op', taskId: 'task', workpieceId: 'part', type: 'handling', name: 'sample', ignoreProcessLimits: true, tcpToleranceDeg: 155, tcpTiltLimitDeg: 101, flangeTiltLimitDeg: 160 };
  const process = { ...emptyProcess(), tasks: [{ id: 'task', workpieceIds: ['part'] }], workpieces: [{ id: 'part', position: [0, 0, 0], rotation: [0, 0, 0], size: [1, 1], thickness: .01 }], operations: [operation] };
  const workflow = workflowFromProcess(process);
  assert.equal(workflow.nodes[0].data.parameters.ignoreProcessLimits, true);
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], workflow);
  for (const key of ['ignoreProcessLimits', 'tcpToleranceDeg', 'tcpTiltLimitDeg', 'flangeTiltLimitDeg']) assert.equal(mapped.operations[0][key], operation[key]);
});

test('a task override reaches every sample and is reversible without changing saved operations', async () => {
  registerProcessStrategy({
    type: 'threshold_test',
    label: 'Threshold test',
    defaults: { allowSkipPoints: true },
    generate: () => [{ position: [0, 0, 0] }, { position: [1, 0, 0] }],
  });
  const operation = { id: 'op', taskId: 'task', type: 'threshold_test', tcpToleranceDeg: 8, disabledPointIndices: [1] };
  const process = { ...emptyProcess(), tasks: [{ id: 'task' }], operations: [operation], trajectories: { op: {} } };
  assert.equal(operationPoints(operation, process).length, 1);
  const enabled = setTaskProcessLimitsIgnored(process, 'task', true);
  assert.deepEqual(enabled.trajectories, {});
  const result = await planWorkflowOperations(enabled, (effective, state) => {
    assert.equal(effective.ignoreProcessLimits, true);
    return { trajectory: operationPoints(effective, state) };
  });
  assert.deepEqual(result.reachability, [{ operationId: 'op', name: undefined }]);
  assert.equal(result.trajectories.op.length, 2);
  const restored = setTaskProcessLimitsIgnored({ ...enabled, trajectories: result.trajectories }, 'task', false);
  assert.deepEqual(restored.trajectories, {});
  assert.equal(selectedOperations(restored)[0], operation);
  assert.equal(operation.tcpToleranceDeg, 8);
  assert.equal(operationPoints(operation, restored).length, 1);
});
