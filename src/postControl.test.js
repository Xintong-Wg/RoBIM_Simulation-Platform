import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { buildPostControl, parsePostSignalCsv, validatePostSignals } from './postControl.js';

const system = { instanceId: 'station', id: 'handler' };
const operations = [
  { id: 'load', name: '上料', type: 'handling', taskId: 'task', robotId: 'station', robotSystemId: 'handler', workpieceId: 'part', interferenceZoneId: 'shared', destinationZoneId: 'table' },
  { id: 'cut', name: '切割', type: 'cutting', taskId: 'task', robotId: 'station', robotSystemId: 'cutter', workpieceId: 'part', dependsOn: 'load' },
  { id: 'unload', name: '下料', type: 'handling', taskId: 'task', robotId: 'station', robotSystemId: 'handler', workpieceId: 'part', dependsOnIds: ['cut'], tcpReferenceAngleDeg: 30, tcpTiltLimitDeg: 15 },
];
const scene = { instances: [{ id: 'station', flangeWorldZSigns: { handler: 1 } }, { id: 'table', assetId: 'builtin-marker-zone', name: '工作台', markerCapacity: 1 }], process: {
  tasks: [{ id: 'task', workpieceIds: ['part'] }], workpieces: [{ id: 'part', loadingZoneId: 'loading' }], operations,
  trajectories: { load: { axes: [{ instanceId: 'station', jointName: 'j1' }], interferenceZoneIds: ['sweep'] } },
} };

test('post preserves external predecessor and complete operation resource sets', () => {
  const control = buildPostControl(scene, system);
  assert.deepEqual(control.operations.map(operation => operation.id), ['load', 'unload']);
  assert.deepEqual(control.operations[1].dependsOnIds, ['cut']);
  assert.ok(control.signals.some(signal => signal.key === 'op:cut:done' && signal.direction === 'DI'));
  const load = control.operations[0];
  for (const resource of ['interference:shared', 'interference:sweep', 'workpiece:part', 'robot:station:handler', 'axis:station:j1']) assert.ok(load.resources.includes(resource));
  assert.equal(load.destination.id, 'table');
  assert.equal(load.destination.capacity, 1);
  assert.deepEqual(control.operations[1].orientation.tcp, { angleDeg: 30, toleranceDeg: 15 });
  assert.equal(load.orientation.flange.angleDeg, 180);
});

test('loop-workpiece predecessors are not lost across robot exports', () => {
  const next = structuredClone(scene);
  next.process.tasks[0].workpieceIds.push('second');
  next.process.workflow = { loopWorkpieces: true };
  next.process.operations.push({ ...operations[0], id: 'load2', workpieceId: 'second' });
  const control = buildPostControl(next, system);
  assert.deepEqual(new Set(control.operations.find(operation => operation.id === 'load2').dependsOnIds), new Set(['load', 'cut', 'unload']));
});

test('missing or duplicate IO prevents export, same DI/DO number is allowed', () => {
  const control = buildPostControl(scene, system);
  assert.throws(() => validatePostSignals(control, {}), /请配置/);
  const counts = { DI: 0, DO: 0 };
  const signals = Object.fromEntries(control.signals.map(signal => [signal.key, ++counts[signal.direction]]));
  validatePostSignals(control, { signals });
  signals['cycle:start'] = signals['cycle:reset'];
  assert.throws(() => validatePostSignals(control, { signals }), /多个不同信号/);
});

test('camera decisions cannot silently freeze the selected simulation branch', () => {
  const next = structuredClone(scene);
  next.process.workflow = { nodes: [{ id: 'decision', data: { type: 'decision' } }] };
  assert.throws(() => buildPostControl(next, system), /相机条件分支/);
});

test('IO CSV import supports Excel quotes and refuses a different controller or duplicate address', () => {
  const control = buildPostControl(scene, system);
  const counts = { DI: 0, DO: 0 };
  const rows = control.signals.map(signal => `"${signal.key}","${signal.direction}",${++counts[signal.direction]},"说明,含""引号"""`);
  const csv = '\uFEFFsignal,direction,number,description\r\n' + rows.join('\r\n');
  const mapped = parsePostSignalCsv(csv, control);
  validatePostSignals(control, { signals: mapped });
  assert.throws(() => parsePostSignalCsv(csv.replace('cycle:reset', 'foreign:reset'), control), /不属于当前机器人/);
  assert.throws(() => parsePostSignalCsv(csv + '\r\n' + rows[0], control), /重复信号/);
  assert.throws(() => parsePostSignalCsv(csv.replace('"cycle:start","DI",2', '"cycle:start","DI",1'), control), /多个不同信号/);
});

test('small bevel station handling retains upstream cutting waits and pose limits', { skip: !process.env.POST_STATION_FIXTURE }, () => {
  const station = JSON.parse(readFileSync(process.env.POST_STATION_FIXTURE, 'utf8'));
  const control = buildPostControl(station, { instanceId: 'b653b1ac', id: 'kuka_kr210_r2700_extra_manipulator_joint_1' });
  const unload = control.operations.find(operation => operation.id === '06944269');
  assert.ok(unload.dependsOnIds.includes('0d7160ed'));
  assert.ok(control.signals.some(signal => signal.key === 'op:0d7160ed:done' && signal.direction === 'DI'));
  assert.ok(unload.resources.some(resource => resource.startsWith('workpiece:')));
  assert.equal(unload.orientation.enabled, true);
});
