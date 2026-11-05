import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { markerAsset, markerZones, nextDestination, nextLoadingPlacement, shiftMarkerBindings } from './markerZone.js';
import { exportScene } from './server/urdf.js';
import { allOperationPoints } from './src/processSimulation.js';
import { createZoneWorkflow } from './src/zoneWorkflow.js';

const zone = (id, markerType, position) => ({ id, assetId: markerAsset.id, markerType, markerSize: [1.2, 1.2], markerCapacity: 10, name: id, position, rotation: [0, 0, 0] });
const centerFor = item => item.position;

test('loading zones alternate and stack imported workpieces by thickness', () => {
  const scene = { instances: [zone('load-a', 'loading', [1, 2, 0.5]), zone('load-b', 'loading', [4, 2, 0.6])] };
  const process = { workpieces: [], operations: [] };
  for (let index = 0; index < 3; index++) {
    const workpiece = nextLoadingPlacement(scene, process, { id: `part-${index}`, thickness: 0.01, position: [0, 0, 0] }, centerFor);
    process.workpieces.push(workpiece);
  }
  assert.deepEqual(process.workpieces.map(item => item.loadingZoneId), ['load-a', 'load-b', 'load-a']);
  assert.deepEqual(process.workpieces.map(item => item.position), [[1, 2, 0.5], [4, 2, 0.6], [1, 2, 0.51]]);
});

test('loading capacity uses another free marker and reports overflow', () => {
  const scene = { instances: [{ ...zone('load-a', 'loading', [1, 0, 0]), markerCapacity: 1 }, { ...zone('load-b', 'loading', [2, 0, 0]), markerCapacity: 1 }] };
  const process = { workpieces: [], operations: [], station: { completed: [] } };
  for (const id of ['first', 'second']) process.workpieces.push(nextLoadingPlacement(scene, process, { id, thickness: 0.01, position: [0, 0, 0] }, centerFor));
  assert.deepEqual(process.workpieces.map(item => item.loadingZoneId), ['load-a', 'load-b']);
  assert.throws(() => nextLoadingPlacement(scene, process, { id: 'third', thickness: 0.01, position: [0, 0, 0] }, centerFor), /上料区容量已满/);
});

test('placement and unloading destinations stack workpieces independently', () => {
  const scene = { instances: [zone('place', 'placement', [5, 0, 1]), zone('unload', 'unloading', [8, 0, 0.2])] };
  const part = { id: 'first', thickness: 0.02 };
  const second = { id: 'second', thickness: 0.03 };
  const process = { workpieces: [part, second], operations: [] };
  const firstPlace = nextDestination(scene, process, part, 'placement', centerFor);
  process.operations.push({ type: 'handling', workpieceId: part.id, destinationType: 'placement', destinationZoneId: firstPlace.zoneId });
  assert.deepEqual(nextDestination(scene, process, second, 'placement', centerFor).position, [5, 0, 1.02]);
  assert.deepEqual(nextDestination(scene, process, part, 'unloading', centerFor).position, [8, 0, 0.2]);
  assert.equal(markerZones(scene, 'loading').length, 0);
});

test('cutting points follow the preceding placement before playback', () => {
  const part = { id: 'part', thickness: 0.01, position: [0, 0, 0], rotation: [0, 0, 0], contours: [{ closed: true, points: [[0, 0], [1, 0], [1, 1], [0, 1]] }] };
  const handling = { id: 'move', type: 'handling', workpieceId: part.id, pickup: [0, 0, 0], place: [5, 2, 1] };
  const cutting = { id: 'cut', type: 'cutting', workpieceId: part.id, safeHeightMm: 100, bevelAngleDeg: 45 };
  const process = { workpieces: [part], operations: [handling, cutting], station: { completed: [] } };
  const point = allOperationPoints(cutting, process)[0].position;
  assert.ok(point[0] >= 5 && point[1] >= 2 && point[2] >= 1);
});

test('new workpieces receive linked loading, cutting and unloading operations', () => {
  const scene = { instances: [zone('loading', 'loading', [1, 0, 0]), zone('placement', 'placement', [3, 0, 0]), zone('unloading', 'unloading', [7, 0, 0])] };
  const first = { id: 'first', thickness: 0.02, position: [1, 0, 0] };
  const process = { workpieces: [first], operations: [] };
  const workflow = createZoneWorkflow(scene, process, first, 'task', [markerAsset], centerFor);
  assert.deepEqual(workflow.map(item => item.type), ['handling', 'cutting', 'handling']);
  assert.deepEqual(workflow.map(item => item.dependsOn), ['', workflow[0].id, workflow[1].id]);
  assert.deepEqual(workflow[0].place, [3, 0, 0]);
  assert.deepEqual(workflow[2].pickup, [3, 0, 0]);
  assert.deepEqual(workflow[2].place, [7, 0, 0]);
  const second = { id: 'second', thickness: 0.03, position: [1, 0, 0.02] };
  const next = createZoneWorkflow(scene, { workpieces: [first, second], operations: workflow }, second, 'task', [markerAsset], centerFor);
  assert.deepEqual(next[0].place, [3, 0, 0]);
  assert.deepEqual(next[2].place, [7, 0, 0.02]);
});

test('moving a marker updates bound workpieces and downstream handling points', () => {
  const process = {
    workpieces: [{ id: 'part', loadingZoneId: 'loading', position: [1, 0, 0], thickness: 0.02 }],
    operations: [
      { type: 'handling', workpieceId: 'part', pickup: [1, 0, 0], place: [3, 0, 0], destinationZoneId: 'placement' },
      { type: 'cutting', workpieceId: 'part' },
      { type: 'handling', workpieceId: 'part', pickup: [3, 0, 0], place: [7, 0, 0], destinationZoneId: 'unloading' },
    ],
    trajectories: { stale: {} }, station: { state: 'idle', completed: [] },
  };
  const shifted = shiftMarkerBindings(process, 'placement', [0, 2, 0]);
  assert.deepEqual(shifted.operations[0].place, [3, 2, 0]);
  assert.deepEqual(shifted.operations[2].pickup, [3, 2, 0]);
  assert.deepEqual(shifted.operations[2].place, [7, 0, 0]);
  assert.deepEqual(shifted.trajectories, {});
  const loading = shiftMarkerBindings(process, 'loading', [1, 0, 0]);
  assert.deepEqual(loading.workpieces[0].position, [2, 0, 0]);
  assert.deepEqual(loading.operations[0].pickup, [2, 0, 0]);
});

test('marker rectangles export as sized URDF links with scene metadata', () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'marker-zone-export-'));
  try {
    fs.mkdirSync(path.join(output, 'urdf'));
    fs.mkdirSync(path.join(output, 'meshes'));
    const marker = { ...zone('marker', 'loading', [2, 3, 0.4]), markerSize: [2, 3] };
    exportScene({ instances: [marker] }, [markerAsset], output, output);
    const document = new DOMParser().parseFromString(fs.readFileSync(path.join(output, 'urdf', 'scene.urdf'), 'utf8'), 'text/xml');
    assert.equal(document.getElementsByTagName('box')[0].getAttribute('size'), '2 3 0.012');
    assert.equal(document.getElementsByTagName('joint')[0].getElementsByTagName('origin')[0].getAttribute('xyz'), '2 3 0.4');
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
});
