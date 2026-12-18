import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { detachSceneBranch, moveSceneNode } from './sceneHierarchy.js';

test('reparent and detach preserve world pose including moving to another link of the same parent', () => {
  const instances = [{ id: 'a', position: [4, 0, 0] }, { id: 'b', parentId: 'a', parentLink: 'first' }];
  const world = new THREE.Matrix4().makeRotationZ(.6).setPosition(4, 5, 6);
  const matrices = { a: new THREE.Matrix4().makeTranslation(4, 0, 0), b: world,
    first: new THREE.Matrix4().makeTranslation(3, 2, 1), second: new THREE.Matrix4().makeRotationX(.4).setPosition(1, 8, 2) };
  const get = (id, link) => matrices[link || id];
  const moved = moveSceneNode(instances, 'b', { instanceId: 'a', link: 'second' }, get).find(item => item.id === 'b');
  const actual = matrices.second.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(...moved.position), new THREE.Quaternion().setFromEuler(new THREE.Euler(...moved.rotation, 'ZYX')), new THREE.Vector3(1, 1, 1)));
  assert.ok(actual.elements.every((value, index) => Math.abs(value - world.elements[index]) < 1e-10));
  const detached = moveSceneNode(instances, 'b', {}, get).at(-1);
  assert.equal(detached.parentId, null);
  assert.deepEqual(detached.position, [4, 5, 6]);
  assert.equal(instances[1].parentLink, 'first');
});

test('sibling sorting follows target parent while self, missing and descendant drops are rejected', () => {
  const instances = [{ id: 'a' }, { id: 'b' }, { id: 'c', parentId: 'a' }];
  const matrix = () => new THREE.Matrix4();
  const moved = moveSceneNode(instances, 'b', { instanceId: 'c', mode: 'before' }, matrix);
  assert.deepEqual(moved.map(item => item.id), ['a', 'b', 'c']);
  assert.equal(moved[1].parentId, 'a');
  assert.throws(() => moveSceneNode(instances, 'a', { instanceId: 'c' }, matrix), /子层级/);
  assert.throws(() => moveSceneNode(instances, 'a', { instanceId: 'a' }, matrix), /自身/);
  assert.throws(() => moveSceneNode(instances, 'a', { instanceId: 'missing' }, matrix), /不存在/);
});

test('detaching a branch moves mounted instances and clears branch tools without mutating the original', () => {
  const instances = [{ id: 'station', tcpTools: [{ id: 'tool', link: 'arm_tip' }, { id: 'other', link: 'base' }], activeTcpId: 'tool', snapPoints: [{ link: 'arm' }] },
    { id: 'mounted', parentId: 'station', parentLink: 'arm_tip', position: [0, 0, .2] }, { id: 'base-child', parentId: 'station', parentLink: 'base' }];
  const moved = detachSceneBranch(instances, 'station', { id: 'branch' }, ['arm', 'arm_tip']);
  assert.deepEqual(moved[0].removedLinks, ['arm', 'arm_tip']);
  assert.equal(moved[0].activeTcpId, 'other');
  assert.equal(moved[1].parentId, 'branch');
  assert.deepEqual(moved[1].position, [0, 0, .2]);
  assert.equal(moved[2].parentId, 'station');
  assert.equal(instances[1].parentId, 'station');
});
