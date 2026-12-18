import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { coneDirectionFor, flangePlanningOrientation, orientationDeviation, tcpPlanningOrientation, worldDownAngleDeg } from './planningOrientation.js';

test('cone constraint measures polar angle without fixing azimuth', () => {
  assert.ok(Math.abs(worldDownAngleDeg([0, 1, -1]) - 45) < 1e-10);
  assert.ok(Math.abs(orientationDeviation(new THREE.Vector3(1, 0, -1), 45)) < 1e-8);
  assert.ok(Math.abs(orientationDeviation(new THREE.Vector3(0, 1, -1), 45)) < 1e-8);
  assert.ok(Math.abs(orientationDeviation(new THREE.Vector3(0, 0, -1), 45) - Math.PI / 4) < 1e-8);
  assert.ok(Math.abs(worldDownAngleDeg(coneDirectionFor([0, 1, -1], 60)) - 60) < 1e-10);
});

test('workflow angle overrides the legacy world Z setting', () => {
  const instances = [{ id: 'robot', flangeWorldZSigns: { first: 1 } }];
  assert.deepEqual(flangePlanningOrientation({ robotId: 'robot', robotSystemId: 'first', flangeTiltLimitDeg: 25 }, instances), { angleDeg: 180, toleranceDeg: 25 });
  assert.deepEqual(flangePlanningOrientation({ robotId: 'robot', robotSystemId: 'first', flangeReferenceAngleDeg: 60, flangeTiltLimitDeg: 15 }, instances), { angleDeg: 60, toleranceDeg: 15 });
});

test('TCP workflow angle keeps zero tolerance and legacy fallback', () => {
  assert.deepEqual(tcpPlanningOrientation({ tcpReferenceAngleDeg: 75, tcpTiltLimitDeg: 0, tcpToleranceDeg: 10 }), { angleDeg: 75, toleranceDeg: 0 });
  assert.deepEqual(tcpPlanningOrientation({ tcpToleranceDeg: 10 }), { angleDeg: 0, toleranceDeg: 10 });
});

test('360 degree limits remain unlimited for handling and HOME', () => {
  const instances = [{ id: 'robot' }];
  const home = { robotId: 'robot', type: 'home', flangeReferenceAngleDeg: 90, flangeTiltLimitDeg: 360, tcpReferenceAngleDeg: 90, tcpTiltLimitDeg: 360 };
  assert.deepEqual(flangePlanningOrientation(home, instances), { angleDeg: 90, toleranceDeg: 360 });
  assert.deepEqual(tcpPlanningOrientation(home), { angleDeg: 90, toleranceDeg: 360 });
  assert.ok(orientationDeviation(new THREE.Vector3(0, 0, 1), 0) < THREE.MathUtils.degToRad(360));
  assert.equal(flangePlanningOrientation({ ...home, flangeReferenceAngleDeg: 360 }, instances).angleDeg, 180);
});
