import assert from 'node:assert/strict';
import test from 'node:test';
import { registerProcessStrategy, getProcessStrategy, listProcessStrategies } from './processStrategyRegistry.js';
import { allOperationPoints, operationPoints, operationSpeed, operationZone, processSettings, processStrategies } from './processSimulation.js';
import { applyWorkflowToProcess, workflowFromProcess } from './workflowMapping.js';

test('custom process package registers without touching core planner branches', () => {
  registerProcessStrategy({
    type: 'grinding',
    label: '打磨',
    description: '沿工件表面生成等距打磨路径',
    defaults: { zone: '打磨区', pointSpeedMmS: 40, travelSpeedMmS: 120, tcpToleranceDeg: 5, flangeTiltLimitDeg: 25 },
    poseConstraints: { workingAxis: '+Z', referenceFrame: 'surface-normal', freeRotation: 'roll' },
    parameters: [
      { key: 'overlapPercent', label: '搭接率', type: 'number', default: 30 },
      { key: 'stepMm', label: '步距', unit: 'mm', default: 20 },
    ],
    generate(operation, workpiece) {
      const [x, y, z] = workpiece?.position || [0, 0, 0];
      const step = Number(operation.stepMm) || 20;
      return [
        { kind: 'approach', position: [x, y, z + 0.1] },
        { kind: 'grind', position: [x + step / 1000, y, z], tcpQuaternion: [0, 0, 0, 1] },
        { kind: 'retract', position: [x, y, z + 0.1] },
      ];
    },
  });
  assert.ok(getProcessStrategy('grinding'));
  assert.ok(processStrategies.grinding);
  assert.ok(listProcessStrategies().some(item => item.type === 'grinding'));

  const workpiece = { id: 'part', name: 'Part', position: [0, 0, 0], rotation: [0, 0, 0], contours: [] };
  const process = { tasks: [{ id: 'task', workpieceIds: ['part'] }], workpieces: [workpiece], operations: [] };
  const workflow = {
    id: 'grind-flow', version: 1, name: '打磨流程',
    nodes: [{ id: 'grind', data: { type: 'grinding', runtimeType: 'grinding', name: '表面打磨', parameters: { overlapPercent: 45, stepMm: 25 } } }],
    edges: [],
  };
  const mapped = applyWorkflowToProcess({ process, instances: [] }, [], workflow);
  const operation = mapped.operations[0];
  assert.equal(operation.type, 'grinding');
  assert.equal(operation.pointSpeedMmS, 40);
  assert.equal(operation.travelSpeedMmS, 120);
  assert.equal(operation.tcpToleranceDeg, 180);
  assert.equal(operation.flangeTiltLimitDeg, 360);
  assert.equal(operation.overlapPercent, 45);
  assert.equal(operationZone(operation), '打磨区');
  assert.equal(operationSpeed(operation, { kind: 'grind', sourceIndex: 1 }), 40);
  assert.equal(operationSpeed(operation, { kind: 'approach', sourceIndex: 0 }), 120);

  const points = operationPoints(operation, { ...mapped, process: { ...mapped, operations: [operation] } });
  assert.equal(points.length, 3);
  const all = allOperationPoints(operation, { ...mapped, operations: [operation] });
  assert.equal(all[1].position[0], 0.025);
  assert.equal(processSettings(mapped, 'grinding').tcpToleranceDeg, 180);

  const roundTrip = workflowFromProcess({ ...mapped, operations: [operation] });
  assert.equal(roundTrip.nodes[0].data.parameters.overlapPercent, 45);
  assert.equal(roundTrip.nodes[0].data.parameters.stepMm, 25);
});

test('registry rejects invalid or duplicate strategy types', () => {
  assert.throws(() => registerProcessStrategy({ type: 'decision', label: 'bad', generate: () => [] }), /非法工艺类型/);
  assert.throws(() => registerProcessStrategy({ type: 'Grinding', label: 'bad', generate: () => [] }), /非法工艺类型/);
  registerProcessStrategy({ type: 'polishing', label: '抛光', generate: () => [] });
  assert.throws(() => registerProcessStrategy({ type: 'polishing', label: '抛光2', generate: () => [] }), /重复注册/);
});
