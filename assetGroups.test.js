import assert from 'node:assert/strict';
import test from 'node:test';
import { assetGroups, defaultAssetGroup } from './assetGroups.js';
import { markerAsset } from './markerZone.js';

test('existing equipment has sensible initial resource groups', () => {
  assert.deepEqual(assetGroups.map(group => group.id), ['arms', 'scene', 'tools']);
  assert.equal(defaultAssetGroup(markerAsset), 'tools');
  assert.equal(defaultAssetGroup({ id: 'robot', joints: Array.from({ length: 6 }, () => ({ type: 'revolute' })) }), 'arms');
  assert.equal(defaultAssetGroup({ id: 'station', urdfSystems: { systems: [{}, {}] }, joints: Array.from({ length: 12 }, () => ({ type: 'revolute' })) }), 'scene');
  assert.equal(defaultAssetGroup({ id: 'rail', kind: 'parametric-rail', joints: [{ type: 'prismatic' }] }), 'scene');
});
