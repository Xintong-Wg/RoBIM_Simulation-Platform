import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { autoTcpFromGeometry, detectTcpKind } from './tcpGeometry.js';

test('automatic TCP finds the far end and magnetic contact face center', () => {
  const group = new THREE.Group();
  const link = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.4), new THREE.MeshBasicMaterial());
  mesh.userData.meshLink = 'tool';
  link.add(mesh);
  group.add(link);
  group.userData.links = new Map([['tool', link]]);
  group.updateMatrixWorld(true);
  const cutting = autoTcpFromGeometry(group, 'tool', 'cutting');
  const handling = autoTcpFromGeometry(group, 'tool', 'handling');
  assert.ok(Math.abs(cutting.position[2] - 0.2) < 1e-6);
  assert.ok(Math.abs(handling.position[0]) < 1e-6);
  assert.ok(Math.abs(handling.position[1]) < 1e-6);
  assert.ok(Math.abs(handling.position[2] - 0.2) < 1e-6);
  assert.equal(detectTcpKind('搬运磁铁'), 'handling');
  assert.equal(detectTcpKind('结构光相机'), 'camera');
  assert.deepEqual(autoTcpFromGeometry(group, 'tool', 'camera').position, handling.position);
  mesh.geometry.dispose(); mesh.material.dispose();
});
