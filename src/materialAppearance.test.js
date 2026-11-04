import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { applyMaterialAppearance, materialAppearance } from './materialAppearance.js';

test('material presets preserve original finish and clamp opacity', () => {
  const original = { metalness: 0.32, roughness: 0.56 };
  assert.deepEqual(materialAppearance(undefined, original), { ...original, opacity: 1, transparent: false, depthWrite: true });
  assert.deepEqual(materialAppearance({ type: 'metal', opacity: 1 }, original), { metalness: 0.55, roughness: 0.2, opacity: 1, transparent: false, depthWrite: true });
  assert.deepEqual(materialAppearance({ type: 'matte', opacity: 2 }, original), { metalness: 0, roughness: 0.9, opacity: 1, transparent: false, depthWrite: true });
  assert.deepEqual(materialAppearance({ type: 'transparent-plastic' }, original), { metalness: 0, roughness: 0.18, opacity: 0.45, transparent: true, depthWrite: false });
});

test('switching from transparent plastic restores opaque material behavior', () => {
  const material = new THREE.MeshStandardMaterial({ metalness: 0.32, roughness: 0.56 });
  const original = { metalness: material.metalness, roughness: material.roughness };
  applyMaterialAppearance(material, { type: 'transparent-plastic', opacity: 0.3 }, original);
  assert.equal(material.transparent, true);
  assert.equal(material.depthWrite, false);
  assert.equal(material.opacity, 0.3);
  applyMaterialAppearance(material, undefined, original);
  assert.equal(material.transparent, false);
  assert.equal(material.depthWrite, true);
  assert.equal(material.opacity, 1);
  assert.equal(material.metalness, original.metalness);
  assert.equal(material.roughness, original.roughness);
  material.dispose();
});
