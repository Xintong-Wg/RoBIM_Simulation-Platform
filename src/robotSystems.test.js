import assert from 'node:assert/strict';
import test from 'node:test';
import { fixedCameraTcpTools, robotFlangeLink } from './robotSystems.js';

test('flange orientation uses the robot flange before the attached TCP', () => {
  assert.equal(robotFlangeLink({ linkNames: ['link_6', 'flange', 'magnet_tcp'], tipLink: 'magnet_tcp' }), 'flange');
  assert.equal(robotFlangeLink({ linkNames: ['arm_link_6', 'arm_tool0', '搬运头.stl_base_link'], tipLink: '搬运头.stl_base_link' }), 'arm_tool0');
});

test('fixed camera TCP choices exclude robot-mounted camera tools', () => {
  const assets = [{ id: 'arm', joints: Array.from({ length: 6 }, (_, index) => ({ name: `joint_${index}`, type: 'revolute' })), links: ['base', 'flange'] }, { id: 'camera', joints: [], links: ['body'] }];
  const instances = [
    { id: 'robot', assetId: 'arm', name: 'robot', tcpTools: [{ id: 'robot-tcp', kind: 'camera', link: 'flange' }] },
    { id: 'hand-camera', assetId: 'camera', name: 'hand', parentId: 'robot', parentLink: 'flange', tcpTools: [{ id: 'hand-tcp', kind: 'camera', link: 'body' }] },
    { id: 'fixed-camera', assetId: 'camera', name: 'fixed', tcpTools: [{ id: 'fixed-tcp', kind: 'camera', link: 'body' }, { id: 'cut-tcp', kind: 'cutting', link: 'body' }] },
  ];
  assert.deepEqual(fixedCameraTcpTools(instances, assets).map(tool => tool.id), ['fixed-tcp']);
});
