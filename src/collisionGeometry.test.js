import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { meshesIntersect } from './collisionGeometry.js';

test('merged fixtures leave their empty interior available to the tool', () => {
  const left = new THREE.BoxGeometry(1, 1, 1).translate(-2, 0, 0);
  const right = new THREE.BoxGeometry(1, 1, 1).translate(2, 0, 0);
  const fixture = new THREE.Mesh(mergeGeometries([left, right]));
  const tool = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2));
  fixture.updateMatrixWorld(true);
  tool.updateMatrixWorld(true);
  assert.equal(meshesIntersect(fixture, tool), false);
  assert.equal(meshesIntersect(tool, fixture), false);
  tool.position.x = 1.5;
  tool.updateMatrixWorld(true);
  assert.equal(meshesIntersect(tool, fixture), true);
  tool.position.x = 2;
  tool.updateMatrixWorld(true);
  assert.equal(meshesIntersect(fixture, tool), true);
});
