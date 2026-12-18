import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createMeasurement } from './measurement.js';

function setup(t) {
  const originalDocument = globalThis.document;
  const label = { style: {}, remove() { this.removed = true; } };
  globalThis.document = { createElement: () => label };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, -10, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const updates = [];
  const measurement = createMeasurement(scene, camera, { clientWidth: 600, clientHeight: 600, appendChild() {} }, (...args) => updates.push(args));
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 1, 1, -2, -3, -4], 3));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  mesh.position.set(1, 2, 3);
  mesh.rotation.z = Math.PI / 2;
  mesh.scale.set(2, 3, 4);
  mesh.updateMatrixWorld();
  const hit = index => ({ object: mesh, face: { a: 0, b: 1, c: 2 }, point: new THREE.Vector3().fromBufferAttribute(geometry.attributes.position, index).applyMatrix4(mesh.matrixWorld) });
  t.after(() => { measurement.dispose(); geometry.dispose(); mesh.material.dispose(); });
  return { measurement, scene, updates, label, hit };
}

test('point measurement reports world axis distances and straight length in either pick order', t => {
  const { measurement, updates, label, hit } = setup(t);
  for (const order of [[0, 1], [1, 0]]) {
    measurement.setMode('point');
    measurement.pick(hit(order[0]));
    assert.deepEqual(updates.at(-1), [null, null]);
    measurement.pick(hit(order[1]));
    const [distance, result] = updates.at(-1);
    assert.ok(Math.abs(distance - Math.sqrt(29)) < 1e-10);
    for (const [axis, expected] of Object.entries({ dx: 3, dy: 2, dz: 4 })) {
      assert.ok(Math.abs(result[axis] - expected) < 1e-10);
    }
    assert.equal(result.distance, distance);
    assert.equal(label.textContent, '直线长度  5385.16 mm\ndx  3000.00 mm\ndy  2000.00 mm\ndz  4000.00 mm');
    assert.equal(label.hidden, false);
    measurement.update();
    assert.match(label.style.left, /^-?[\d.]+px$/);
  }
});

test('new measurement, mode changes and exit clear previous results and geometry', t => {
  const { measurement, scene, updates, label, hit } = setup(t);
  measurement.setMode('point');
  measurement.pick(hit(0));
  measurement.pick(hit(1));
  assert.equal(scene.children.length, 3);
  measurement.pick(hit(2));
  assert.equal(scene.children.length, 1);
  assert.equal(label.hidden, true);
  assert.deepEqual(updates.at(-1), [null, null]);
  measurement.setMode('face');
  assert.equal(scene.children.length, 0);
  measurement.pick(hit(0));
  measurement.setMode(null);
  assert.equal(measurement.pick(hit(1)), false);
  assert.equal(scene.children.length, 0);
  assert.deepEqual(updates.at(-1), [null, null]);
});

test('face measurement preserves face center picking and numeric callback for other viewports', t => {
  const { measurement, updates, label, hit } = setup(t);
  measurement.setMode('face');
  measurement.pick(hit(0));
  const second = hit(1);
  second.object = second.object.clone();
  second.object.position.x += 0.5;
  second.object.updateMatrixWorld();
  measurement.pick(second);
  assert.equal(updates.at(-1)[0], 0.5);
  assert.deepEqual(updates.at(-1)[1], { distance: 0.5, dx: 0.5, dy: 0, dz: 0 });
  assert.equal(label.textContent, '500.00 mm');
});
