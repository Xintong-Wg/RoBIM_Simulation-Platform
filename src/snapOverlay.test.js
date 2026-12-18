import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createSnapOverlay } from './snapOverlay.js';

test('snap markers, connection and label stay hidden outside placement and can be shown again', t => {
  const context = {
    createRadialGradient: () => ({ addColorStop() {} }),
    fillRect() {}, beginPath() {}, arc() {}, fill() {}, stroke() {},
  };
  const originalDocument = globalThis.document;
  globalThis.document = {
    createElement: tag => tag === 'canvas'
      ? { getContext: () => context }
      : { hidden: false, style: {}, remove() { this.removed = true; } },
  };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.set(0, -5, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  let label;
  const container = { clientWidth: 600, clientHeight: 600, appendChild(element) { label = element; } };
  const overlay = createSnapOverlay(scene, camera, container);
  const root = scene.children[0];
  const instances = [
    { id: 'moving', snapPoints: [{ id: 'base', position: [0, 0, 0] }] },
    { id: 'target', snapPoints: [{ id: 'mount', position: [0.5, 0, 0] }] },
  ];
  const objects = new Map(instances.map(instance => [instance.id, new THREE.Group()]));
  overlay.update(instances, 'moving', objects);
  assert.equal(root.visible, false);
  assert.equal(label.hidden, true);
  assert.equal(root.children.filter(child => child.isSprite).length, 0);

  overlay.setVisible(true);
  overlay.update(instances, 'moving', objects);
  assert.equal(root.children.filter(child => child.isSprite).length, 2);
  assert.equal(root.children.find(child => child.isMesh).visible, true);
  assert.equal(label.hidden, false);
  assert.match(label.textContent, /500 mm/);

  overlay.setVisible(false);
  assert.equal(root.visible, false);
  assert.equal(label.hidden, true);
  instances[1].snapPoints = [];
  overlay.update(instances, 'moving', objects);
  assert.equal(label.hidden, true);

  overlay.setVisible(true);
  overlay.update(instances, 'moving', objects);
  assert.equal(root.visible, true);
  assert.equal(root.children.filter(child => child.isSprite).length, 1);
  assert.equal(root.children.find(child => child.isMesh).visible, false);
  assert.equal(label.hidden, true);

  overlay.dispose();
  assert.equal(scene.children.length, 0);
  assert.equal(label.removed, true);
});
