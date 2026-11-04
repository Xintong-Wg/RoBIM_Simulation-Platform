import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { alignedTcpEuler, flangeFaceDirection, flangeMountDirection, flangeWorldTilt } from './toolOrientation.js';

test('ABB flange face normal follows the fixed offset along local X', () => {
  const direction = flangeMountDirection(new THREE.Vector3(0.0345, 0, 0), new THREE.Quaternion());
  assert.deepEqual(direction.toArray(), [1, 0, 0]);
  const flange = new THREE.Group();
  const faceFrame = new THREE.Group();
  faceFrame.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction);
  flange.add(faceFrame);
  flange.rotation.y = Math.PI / 2;
  faceFrame.updateWorldMatrix(true, false);
  assert.ok(new THREE.Vector3(0, 0, 1).transformDirection(faceFrame.matrixWorld).z < -0.999);
});

test('TCP direction calibration aligns green Z with the flange face', () => {
  const rotation = alignedTcpEuler(new THREE.Vector3(1, 0, 0), [Math.PI, 0, 0]);
  const direction = new THREE.Vector3(0, 0, 1).applyEuler(new THREE.Euler(...rotation, 'ZYX'));
  assert.ok(direction.distanceTo(new THREE.Vector3(1, 0, 0)) < 1e-8);
});

test('KUKA tool0 face follows local positive Z even when the last joint axis is opposite', () => {
  const flange = new THREE.Group();
  flange.rotation.x = Math.PI;
  const faceFrame = new THREE.Group();
  faceFrame.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), flangeFaceDirection(flange));
  flange.add(faceFrame);
  faceFrame.updateWorldMatrix(true, false);
  assert.ok(new THREE.Vector3(0, 0, 1).transformDirection(faceFrame.matrixWorld).z < -0.999);
  flange.userData.mountDirection = new THREE.Vector3(1, 0, 0);
  assert.deepEqual(flangeFaceDirection(flange).toArray(), [1, 0, 0]);
});

test('flange tilt uses the selected world Z sign', () => {
  assert.equal(flangeWorldTilt(new THREE.Vector3(0, 0, 1), 1), 0);
  assert.equal(flangeWorldTilt(new THREE.Vector3(0, 0, -1), -1), 0);
  assert.equal(flangeWorldTilt(new THREE.Vector3(0, 0, 1), -1), Math.PI);
});
