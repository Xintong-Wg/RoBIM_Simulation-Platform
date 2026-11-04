import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { rotateTcpAroundLocalAxis } from './tcpRotation.js';

test('C rotates around the current TCP Z axis after A tilts the frame', () => {
  const initial = [Math.PI / 2, 0, 0];
  const rotated = rotateTcpAroundLocalAxis(initial, 2, 45);
  const before = new THREE.Quaternion().setFromEuler(new THREE.Euler(...initial, 'ZYX'));
  const after = new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotated, 'ZYX'));
  const expected = before.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 4));
  assert.ok(Math.abs(after.dot(expected)) > 1 - 1e-12);
  const localZ = new THREE.Vector3(0, 0, 1);
  assert.ok(localZ.clone().applyQuaternion(before).distanceTo(localZ.clone().applyQuaternion(after)) < 1e-12);
});

test('signed angle changes compose around the updated local axes', () => {
  const first = rotateTcpAroundLocalAxis([0.2, -0.4, 0.1], 1, -30);
  const second = rotateTcpAroundLocalAxis(first, 0, 15);
  const expected = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, -0.4, 0.1, 'ZYX'))
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 6))
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 12));
  const actual = new THREE.Quaternion().setFromEuler(new THREE.Euler(...second, 'ZYX'));
  assert.ok(Math.abs(actual.dot(expected)) > 1 - 1e-12);
});
