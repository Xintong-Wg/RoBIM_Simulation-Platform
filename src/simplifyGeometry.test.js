import assert from 'node:assert/strict';
import test from 'node:test';
import { simplifySource, exportStl } from './simplifyGeometry.js';

test('simplifies a mesh and exports millimetre Z-up STL', async () => {
  const positions = new Float32Array([
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ]);
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5,
    2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
  ]);
  const source = { positions, indices };
  const original = await simplifySource(source, 100);
  assert.deepEqual([...original.indices], [...indices]);
  const reduced = await simplifySource(source, 50);
  assert.ok(reduced.indices.length > 0);
  assert.ok(reduced.indices.length <= indices.length);
  assert.equal(reduced.indices.length % 3, 0);
  assert.ok([...reduced.indices].every(index => index < positions.length / 3));

  const gridPositions = [];
  const gridIndices = [];
  for (let row = 0; row <= 10; row++) for (let column = 0; column <= 10; column++) gridPositions.push(column, row, 0);
  for (let row = 0; row < 10; row++) for (let column = 0; column < 10; column++) {
    const corner = row * 11 + column;
    gridIndices.push(corner, corner + 1, corner + 11, corner + 1, corner + 12, corner + 11);
  }
  const grid = await simplifySource({ positions: new Float32Array(gridPositions), indices: new Uint32Array(gridIndices) }, 50);
  const padded = await simplifySource({ positions: new Float32Array([100, 100, 100, ...gridPositions]), indices: Uint32Array.from(gridIndices, index => index + 1) }, 50);
  assert.ok(grid.indices.length < gridIndices.length);
  assert.deepEqual([...padded.indices].map(index => index - 1), [...grid.indices]);

  const result = await exportStl([{ positions, indices: original.indices }]);
  const view = new DataView(await result.blob.arrayBuffer());
  assert.equal(view.getUint32(80, true), 12);
  assert.equal(result.bytes, 84 + 12 * 50);
  assert.equal(view.getFloat32(84 + 50 * 2 + 12 + 8, true), 1000);
});
