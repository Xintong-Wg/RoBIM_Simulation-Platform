import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { cuttingPoints, cuttingSegmentMode, prepareWorkpiece, ProcessPlanning, workpiecesFromDrawing, workpieceSolid } from '@robim/cutting-library';
import { operationPointSteps, operationSegmentWeights } from './processSimulation.js';
import { processCartesianTargets } from './transitPlanning.js';
import { createProcessViewport } from './processViewport.js';

const imported = JSON.parse(fs.readFileSync(new URL('../cutting_library/bevel_cutting/drawing_import.json', import.meta.url), 'utf8'));
const entryCases = JSON.parse(fs.readFileSync(new URL('../cutting_library/bevel_cutting/features.json', import.meta.url), 'utf8'));
const dunjiao = JSON.parse(fs.readFileSync(new URL('../test/fixtures/cutting-dunjiao.json', import.meta.url), 'utf8'));

test('vertical contour cuts preserve roll through densely sampled short curved edges', () => {
  const points = [[0, 0], [2, 0], [2.05, 0.05], [2, 2], [0, 2]];
  const piece = { position: [0, 0, 0], thickness: 0.05, contours: [{ closed: true, points: points.map(point => point.map(value => value / 1000)) }] };
  const prepared = prepareWorkpiece(piece);
  for (const cut of prepared.cuts) {
    assert.equal(cut.planning_error, undefined);
    const active = cut.moves.filter(move => ProcessPlanning.active(move.cmd));
    assert.ok(active.every(move => ProcessPlanning.quaternionAngle(active[0].quaternion, move.quaternion) < 1e-6));
    assert.ok(active.every(move => Math.abs(move.axis[2] + 1) < 1e-8));
  }
});

test('dunjiao ignition, side exit and 200 mm axial safe points survive preparation and placement', () => {
  const near = (first, second) => assert.ok(Math.hypot(...first.map((value, index) => value-second[index])) < 1e-6, `${first} != ${second}`);
  for (const height of [5, 10, 16]) {
    const prepared = ProcessPlanning.prepare(dunjiao, { height, safeHeight: 300 });
    const again = ProcessPlanning.prepare(prepared, { height, safeHeight: 300 });
    assert.deepEqual(again.cuts[0].moves, prepared.cuts[0].moves);
    const cut = prepared.cuts[0];
    assert.equal(cut.planning_error, undefined);
    const ignition = cut.moves.find(move => move.cmd === 'PIERCE');
    near(ignition.impact, [3887.102267235121, -2740.342089895164, -26.875]);
    const approach = cut.moves.find(move => move.cmd === 'DESCEND');
    const arcOff = cut.moves.find(move => move.cmd === 'ARC_OFF');
    const retract = cut.moves.find(move => move.cmd === 'RETRACT');
    for (const [safe, active] of [[approach, ignition], [retract, arcOff]]) {
      near(safe.to, active.to.map((value, index) => value - active.axis[index] * 200));
      near(safe.quaternion, active.quaternion);
    }
    const edge = dunjiao.contours[0].edges[2];
    const [a,b] = edge.points;
    const length = Math.hypot(b[0]-a[0],b[1]-a[1]);
    const exit = cut.moves.filter(move => move.sever_phase === 'exit' || move.sever_phase === 'overrun');
    for (const move of exit) {
      const [x,y,z] = move.impact;
      assert.ok(Math.abs(((x-a[0])*(b[1]-a[1])-(y-a[1])*(b[0]-a[0]))/length) < 1e-6);
      assert.ok(Math.abs(y-a[1]+z+5) < 1e-6);
    }
    assert.ok(exit.every((move, index) => !index || move.impact[2] < exit[index-1].impact[2]));
  }
  const piece = { ...workpiecesFromDrawing({ cases: [dunjiao] })[0], position: [1,2,3], rotation: [.2,.5,.7] };
  const points = cuttingPoints({ includeContourDemo: false }, piece);
  const ignition = points.find(point => point.cutIndex === 0 && point.command === 'PIERCE');
  const approach = points.find(point => point.cutIndex === 0 && point.command === 'DESCEND');
  const axis = new THREE.Vector3(0,0,1).applyQuaternion(new THREE.Quaternion().fromArray(ignition.tcpQuaternion));
  near(approach.position, new THREE.Vector3(...ignition.position).addScaledVector(axis, -.2).toArray());
  assert.equal(cuttingSegmentMode(approach, ignition), 'process');
});

test('reverse bevel 130 degree boundary survives platform preparation and restores ignition height', () => {
  for (const alpha of [120, 129, 130, 179.9]) {
    const source = entryCases.find(item => item.id === `反坡起弧分界${alpha}°`);
    assert.ok(source);
    const prepared = ProcessPlanning.prepare(source, { height: 10, maxStep: 5, maxRate: 20 });
    const cut = prepared.cuts.find(item => Math.abs(item.start_corner_alpha-alpha) < .001);
    assert.ok(cut);
    assert.equal(cut.planning_error, undefined);
    assert.equal(cut.pierce_strategy, alpha < 130 ? '切线起弧' : '下沉起弧');
    const pierce = cut.moves.find(move => move.cmd === 'PIERCE');
    assert.ok(pierce.ray_length <= 15 + 1e-7);
    if (alpha < 130) {
      assert.ok(pierce.to[2]-pierce.impact[2] < 10);
      const leads = cut.moves.filter(move => move.cmd === 'LEAD');
      const gaps = [pierce, ...leads].map(move => move.to[2]-move.impact[2]);
      assert.ok(gaps.every((gap, index) => !index || gap >= gaps[index-1]-1e-7));
      assert.ok(Math.abs(gaps.at(-1)-10) < 1e-7);
    }
  }
});

test('short reverse chamfer keeps elevated junction through platform preparation and height changes', () => {
  const source = entryCases.find(item => item.id === '反坡短倒角跨越');
  const original = source.cuts[0].moves.find(move => move.cmd === 'PIERCE');
  for (const height of [5, 10, 16]) {
    const prepared = ProcessPlanning.prepare(source, { height, maxStep: 5, maxRate: 20 });
    const cut = prepared.cuts[0];
    assert.equal(cut.planning_error, undefined);
    const pierce = cut.moves.find(move => move.cmd === 'PIERCE');
    assert.deepEqual(pierce.impact, original.impact);
    assert.ok(Math.abs(pierce.impact[2] + 25) < 1e-7);
    assert.ok(pierce.ray_length <= 15 + 1e-7);
    const exit = cut.moves.filter(move => move.sever_phase === 'exit').at(-1);
    assert.ok(Math.abs(exit.impact[2] + 25) < 1e-7);
    const again = ProcessPlanning.prepare(prepared, { height, maxStep: 5, maxRate: 20 });
    assert.deepEqual(again.cuts[0].moves.find(move => move.cmd === 'PIERCE').impact, pierce.impact);
  }
});

test('import preview distinguishes drawing thickness from manual thickness including older API responses', () => {
  const source = structuredClone(imported.cases[0]);
  delete source.meta.thickness_source;
  source.name = 'PART/12*100*60/1/Q355C';
  assert.equal(workpiecesFromDrawing({ cases: [source] })[0].cuttingThicknessSource, 'drawing');
  source.name = 'plain drawing';
  assert.equal(workpiecesFromDrawing({ cases: [source] })[0].cuttingThicknessSource, 'input');
  source.meta.thickness_source = 'drawing';
  assert.equal(workpiecesFromDrawing({ cases: [source] })[0].cuttingThicknessSource, 'drawing');
});

test('library drawing cases keep annotation angles and real bevel mesh', () => {
  const pieces = workpiecesFromDrawing(imported);
  assert.equal(pieces.length, imported.cases.length);
  let bevels = 0;
  for (const piece of pieces) {
    const solid = workpieceSolid(piece);
    assert.ok(solid.plate.length > 0);
    const annotations = piece.cuttingSource.contours.flatMap(c => c.edges.flatMap(e => e.bevels || []));
    if (annotations.length) { assert.ok(solid.bevel.length > 0); bevels++; }
    const original = ProcessPlanning.prepare(piece.cuttingSource, { height: 10, safeHeight: 100, maxStep: 5, maxRate: 20, transitionLength: 20 });
    if (original.cuts.some(c => c.error || c.planning_error)) {
      assert.throws(() => prepareWorkpiece(piece), /工艺库刀路/);
      continue;
    }
    const prepared = prepareWorkpiece(piece);
    for (const cut of prepared.cuts.filter(c => c.annotation)) {
      assert.ok(annotations.some(a => a.angle === cut.annotation.angle && a.height === cut.annotation.height));
      assert.ok(cut.moves.every(m => m.quaternion.length === 4));
    }
  }
  assert.ok(bevels > 0);
});

test('unannotated holes are cut before the perimeter and remain open in library solid', () => {
  const piece = { thickness: .01, position: [0, 0, 0], contours: [
    { closed: true, points: [[0, 0], [.1, 0], [.1, .1], [0, .1]] },
    { closed: true, points: [[.04, .04], [.06, .04], [.06, .06], [.04, .06]] },
  ] };
  const prepared = prepareWorkpiece(piece);
  assert.ok(prepared.cuts[0].hole);
  assert.equal(prepared.cuts.at(-1).hole, false);
  const solid = workpieceSolid(piece);
  let area = 0;
  for (let i = 0; i < solid.plate.length; i += 9) {
    const triangle = [0, 3, 6].map(offset => new THREE.Vector3(...solid.plate.slice(i + offset, i + offset + 3)));
    if (!triangle.every(p => Math.abs(p.z - .01) < 1e-9)) continue;
    area += triangle[1].clone().sub(triangle[0]).cross(triangle[2].clone().sub(triangle[0])).length() / 2;
  }
  assert.ok(Math.abs(area - .0096) < 1e-9);
});

test('RRT boundaries preserve safe entry while descend/cut/retract stay on process route', () => {
  const piece = workpiecesFromDrawing(imported).find(p => p.cuttingSource.cuts.length);
  const points = cuttingPoints({ safeHeightMm: 150 }, piece);
  assert.equal(cuttingSegmentMode(undefined, points[0]), 'rrt');
  for (let i = 1; i < points.length; i++) {
    const point = points[i];
    const mode = cuttingSegmentMode(points[i - 1], point);
    if (['DESCEND', 'PIERCE', 'LEAD', 'CUT', 'ARC_OFF', 'RETRACT'].includes(point.command)) assert.equal(mode, 'process');
    if (point.command === 'RAPID') assert.equal(mode, 'rrt');
  }
  assert.throws(() => cuttingSegmentMode(undefined, points.find(p => p.command === 'CUT')), /安全进点/);
  assert.ok(points.filter(p => p.command === 'RAPID').every(p => p.position[2] >= piece.thickness + .15 - 1e-9));
});

test('drawing coordinates and full poses follow workpiece placement and ABC rotation exactly once', () => {
  const piece = workpiecesFromDrawing(imported)[0];
  const original = cuttingPoints({}, piece);
  const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(.2, .5, .7, 'ZYX'));
  const moved = cuttingPoints({}, { ...piece, position: [1, 2, 3], rotation: [.2, .5, .7] });
  original.forEach((p, i) => {
    const expected = new THREE.Vector3(...p.position).applyQuaternion(rotation).add(new THREE.Vector3(1, 2, 3));
    assert.ok(expected.distanceTo(new THREE.Vector3(...moved[i].position)) < 1e-9);
    assert.ok(rotation.clone().multiply(new THREE.Quaternion().fromArray(p.tcpQuaternion)).angleTo(new THREE.Quaternion().fromArray(moved[i].tcpQuaternion)) < 1e-7);
  });
});

test('Cartesian sampling preserves library line and quaternion, pierce dwell reaches playback', () => {
  const targets = processCartesianTargets({ position: [0, 0, 0], tcpQuaternion: [0, 0, 0, 1] }, { position: [.01, 0, 0], tcpQuaternion: [0, 0, 1, 0] });
  assert.equal(targets.length, 90);
  assert.deepEqual(targets.at(-1).position, [.01, 0, 0]);
  assert.ok(targets.every(p => p.position[1] === 0 && p.position[2] === 0));
  const piece = workpiecesFromDrawing(imported)[0], operation = { type: 'cutting', workpieceId: piece.id };
  const points = cuttingPoints(operation, piece), process = { workpieces: [piece] };
  const index = points.findIndex(p => p.kind === 'pierce');
  assert.ok(operationPointSteps(operation, process)[index] >= 3);
  const trajectory = { points: points.map(() => [0]), start: [0], axes: [{ type: 'revolute' }], segments: points.map(() => [[0]]) };
  assert.ok(operationSegmentWeights(operation, process, trajectory)[index][0] >= 1.2);
});

test('a rejected library knife keeps the part visible across viewport updates', () => {
  const piece = workpiecesFromDrawing(imported).find(p => p.name.startsWith('121-000-C12'));
  const operation = { id: 'invalid-cut', type: 'cutting', workpieceId: piece.id };
  const process = { workpieces: [piece], operations: [operation], trajectories: {} };
  const scene = new THREE.Scene(), viewport = createProcessViewport(scene);
  assert.throws(() => cuttingPoints(operation, piece), /工艺库刀路/);
  assert.doesNotThrow(() => { viewport.update(process); viewport.update(process); });
  assert.ok(scene.children.some(root => root.children.some(child => child.userData.workpieceId === piece.id)));
});

test('contour demo switch keeps only authored bevel knives and invalidates the preparation cache', () => {
  const piece = workpiecesFromDrawing(imported).find(p => p.cuttingSource.cuts.length);
  const full = cuttingPoints({}, piece);
  assert.ok(full.some(point => point.cutId.startsWith('straight-')));
  const bevelOnly = cuttingPoints({ includeContourDemo: false }, piece);
  assert.ok(bevelOnly.length > 0 && bevelOnly.length < full.length);
  assert.ok(bevelOnly.every(point => !point.cutId.startsWith('straight-')));
  assert.deepEqual(bevelOnly.filter(point => point.command === 'CUT'), full.filter(point => point.command === 'CUT' && !point.cutId.startsWith('straight-')));
  assert.equal(cuttingSegmentMode(undefined, bevelOnly[0]), 'rrt');
  assert.ok(bevelOnly.some(point => point.command === 'RETRACT'));
  assert.deepEqual(cuttingPoints({ includeContourDemo: true }, piece), full);
});

test('disabling contour demo on a drawing without bevels does not invent a cutting path', () => {
  const piece = { thickness: .01, position: [0, 0, 0], contours: [{ closed: true, points: [[0, 0], [.1, 0], [.1, .1], [0, .1]] }] };
  assert.ok(cuttingPoints({}, piece).length > 0);
  assert.deepEqual(cuttingPoints({ includeContourDemo: false }, piece), []);
  assert.ok(workpieceSolid(piece).plate.length > 0);
});
