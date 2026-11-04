import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { computeBoundsTree } from 'three-mesh-bvh';
import { triangleIntersectsRectangle } from './selectionGeometry.js';

const bounds = { left: 0, top: 0, right: 10, bottom: 10 };

test('selects a face that crosses the box while its center stays outside', () => {
  assert.equal(triangleIntersectsRectangle([{ x: -20, y: 5 }, { x: 20, y: 5 }, { x: 0, y: 30 }], bounds), true);
});

test('selects a face enclosing the box', () => {
  assert.equal(triangleIntersectsRectangle([{ x: -20, y: -20 }, { x: 50, y: -20 }, { x: -20, y: 50 }], bounds), true);
});

test('ignores a nearby face whose bounding box overlaps but triangle does not', () => {
  assert.equal(triangleIntersectsRectangle([{ x: 9, y: 12 }, { x: 12, y: 9 }, { x: 12, y: 12 }], bounds), false);
});

test('BVH selection keeps source face indices unchanged', () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    10, 0, 0, 11, 0, 0, 10, 1, 0,
    0, 0, 0, 1, 0, 0, 0, 1, 0,
    20, 0, 0, 21, 0, 0, 20, 1, 0,
  ], 3));
  const indices = Uint32Array.from({ length: 9 }, (_, index) => index);
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundsTree = computeBoundsTree;
  geometry.computeBoundsTree({ indirect: true, targetLeafSize: 1 });
  const selectedFaces = [];
  geometry.boundsTree.shapecast({
    intersectsBounds: box => box.min.x < 2,
    intersectsTriangle: (_triangle, face) => { selectedFaces.push(face); return false; },
  });
  assert.deepEqual(selectedFaces, [1]);
  assert.deepEqual([...indices], [0, 1, 2, 3, 4, 5, 6, 7, 8]);
});
