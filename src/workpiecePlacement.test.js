import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyProcess } from './processSimulation.js';
import { confirmWorkpiecePlacement, workpiecePlacementDraft } from './workpiecePlacement.js';

const fixture = () => ({ id: 'scene', process: { ...emptyProcess(),
  workpieces: [{ id: 'part', name: 'plate', position: [1, 2, 3] }, { id: 'other', position: [0, 0, 0] }],
  trajectories: { cut: { points: [[1, 2, 3]] } }, station: { state: 'paused', completed: ['cut'], active: ['wait'] },
} });

test('a placement preview can be cancelled without changing saved placement, trajectories or station', () => {
  const scene = fixture(), original = structuredClone(scene), position = [4, 5, 6];
  const draft = workpiecePlacementDraft(scene, 'part', position);
  position[0] = 99;
  assert.deepEqual(draft.position, [4, 5, 6]);
  assert.deepEqual(draft.originalPosition, [1, 2, 3]);
  assert.deepEqual(scene, original);
  assert.equal(confirmWorkpiecePlacement(scene, null), scene);
});

test('confirmed placement clears old joint paths and resets station for replanning', () => {
  const scene = fixture(), draft = workpiecePlacementDraft(scene, 'part', [4, 5, 6]);
  const next = confirmWorkpiecePlacement(scene, draft);
  assert.deepEqual(next.process.workpieces[0].position, [4, 5, 6]);
  assert.equal(next.process.workpieces[1], scene.process.workpieces[1]);
  assert.deepEqual(next.process.trajectories, {});
  assert.equal(next.process.station.state, 'idle');
  assert.deepEqual(next.process.station.completed, []);
  assert.deepEqual(scene.process.workpieces[0].position, [1, 2, 3]);
});

test('invalid, unchanged or obsolete placement drafts cannot update another scene or part', () => {
  const scene = fixture();
  for (const position of [[1, 2, 3], [NaN, 0, 0], [1, 2]]) assert.equal(workpiecePlacementDraft(scene, 'part', position), null);
  const draft = workpiecePlacementDraft(scene, 'part', [4, 5, 6]);
  const anotherScene = { ...scene, id: 'another' };
  assert.equal(confirmWorkpiecePlacement(anotherScene, draft), anotherScene);
  const newer = confirmWorkpiecePlacement(scene, workpiecePlacementDraft(scene, 'part', [7, 8, 9]));
  assert.equal(confirmWorkpiecePlacement(newer, draft), newer);
});

test('moving a part shifts its first pickup and pre-loading camera without moving fixed destinations', () => {
  const scene = fixture();
  scene.process.operations = [
    { id: 'photo', type: 'camera', workpieceId: 'part', camera: { position: [1, 2, 4] } },
    { id: 'load', type: 'handling', workpieceId: 'part', dependsOn: 'photo', pickup: [1, 2, 3.02], place: [8, 9, 1] },
    { id: 'unload', type: 'handling', workpieceId: 'part', dependsOn: 'load', pickup: [8, 9, 1], place: [12, 9, 1] },
  ];
  const next = confirmWorkpiecePlacement(scene, workpiecePlacementDraft(scene, 'part', [4, 5, 6]));
  assert.deepEqual(next.process.operations[0].camera.position, [4, 5, 7]);
  assert.deepEqual(next.process.operations[1].pickup, [4, 5, 6.02]);
  assert.deepEqual(next.process.operations[1].place, [8, 9, 1]);
  assert.deepEqual(next.process.operations[2], scene.process.operations[2]);
});
