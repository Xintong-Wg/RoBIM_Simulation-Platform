import assert from 'node:assert/strict';
import test from 'node:test';
import { waitingAxisTarget, waitingPointPosition } from './waitingPoint.js';

test('waiting target adds TCP and external axis offsets to the retract pose', () => {
  assert.deepEqual(waitingPointPosition([1.2, -0.4, 0.3], [0, 0, 800]), [1.2, -0.4, 1.1]);
  assert.equal(waitingAxisTarget(0.5, 0, 'prismatic', 0, 2), 0.5);
  assert.equal(waitingAxisTarget(0.5, 100, 'prismatic', 0, 2), 0.6);
});
