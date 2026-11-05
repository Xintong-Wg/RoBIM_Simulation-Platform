import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { OBB } from 'three/addons/math/OBB.js';
import { meshesIntersect } from './collisionGeometry.js';

test('overlapping collision boxes do not imply intersecting mesh surfaces', () => {
  const first = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12));
  const second = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12));
  second.position.set(1.8, 1.8, 0);
  first.updateMatrixWorld(true);
  second.updateMatrixWorld(true);
  first.geometry.computeBoundingBox();
  second.geometry.computeBoundingBox();
  const firstBox = new OBB().fromBox3(first.geometry.boundingBox).applyMatrix4(first.matrixWorld);
  const secondBox = new OBB().fromBox3(second.geometry.boundingBox).applyMatrix4(second.matrixWorld);
  assert.equal(firstBox.intersectsOBB(secondBox), true);
  assert.equal(meshesIntersect(first, second), false);
  second.position.set(1, 0, 0);
  second.updateMatrixWorld(true);
  assert.equal(meshesIntersect(first, second), true);
});

test('a fully enclosed mesh still counts as a collision', () => {
  const outer = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12));
  const inner = new THREE.Mesh(new THREE.SphereGeometry(0.2, 16, 12));
  outer.updateMatrixWorld(true);
  inner.updateMatrixWorld(true);
  assert.equal(meshesIntersect(outer, inner), true);
});
