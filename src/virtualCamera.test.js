import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { cameraSettings, emptyProcess, isFixedCamera, operationJointSampleAtTime, operationPointSteps, operationPoints, scheduleStation, tickStation } from './processSimulation.js';
import { cameraFrustum, capturePointCloud } from './virtualCamera.js';
import { updateProcessSettings } from './processSimulation.js';

const workpiece = { id: 'plate', name: 'plate', position: [0, 0, 0], size: [1, 1], thickness: 0.01, contours: [] };
const operation = { id: 'scan', type: 'camera', workpieceId: 'plate', robotId: 'robot', pointSpeedMmS: 200, camera: { imagingType: 'structured-light', distanceMm: 500, rangeMm: 1000, photoMs: 1000, computeMs: 1500 } };

test('camera strategy aims TCP +Z down at the workpiece and accounts for exposure and computation', () => {
  const process = { ...emptyProcess(), workpieces: [workpiece], operations: [operation] };
  const points = operationPoints(operation, process);
  assert.equal(points.length, 1);
  assert.deepEqual(points[0].position, [0.5, 0.5, 0.51]);
  const direction = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion().fromArray(points[0].tcpQuaternion));
  assert.ok(direction.distanceTo(new THREE.Vector3(0, 0, -1)) < 1e-9);
  const trajectory = { start: [0], points: [[1]], home: [0], homeDistanceMm: 100, axes: [{ type: 'revolute' }] };
  const steps = operationPointSteps(operation, process, trajectory);
  assert.equal(steps.length, 4);
  assert.equal(steps[1], 2);
  assert.equal(steps[2], 3);
  assert.deepEqual(operationJointSampleAtTime(operation, process, trajectory, steps[0] + 1), [1]);
  let running = scheduleStation({ ...process, trajectories: { scan: trajectory } });
  for (let index = 0; index < steps.slice(0, 3).reduce((sum, count) => sum + count, 0); index++) running = tickStation(running);
  assert.equal(running.station.state, 'running');
  for (let index = 0; index < steps[3]; index++) running = tickStation(running);
  assert.equal(running.station.state, 'complete');
});

test('To-hand camera keeps a fixed world pose and runs without robot axes', () => {
  const fixed = { ...operation, robotId: '', camera: { ...operation.camera, mount: 'tohand', fixedInstanceId: 'camera-stand', fixedTcpToolId: 'camera-tcp', position: [0.2, 0.3, 1], rotation: [Math.PI, 0, 0] } };
  const process = { ...emptyProcess(), workpieces: [workpiece], operations: [fixed] };
  const point = operationPoints(fixed, process)[0];
  assert.equal(isFixedCamera(fixed), true);
  assert.equal(cameraSettings(operation).mount, 'inhand');
  assert.deepEqual(point.position, [0.2, 0.3, 1]);
  assert.deepEqual(operationPoints(fixed, { workpieces: [{ ...workpiece, position: [5, 5, 5] }] })[0].position, point.position);
  const trajectory = { axes: [], start: [], points: [[]], home: null, initialDistanceMm: 0 };
  const steps = operationPointSteps(fixed, process, trajectory);
  assert.deepEqual(steps, [0, 2, 3]);
  let running = scheduleStation({ ...process, trajectories: { scan: trajectory } });
  for (let index = 0; index < steps[1] + steps[2] - 1; index++) running = tickStation(running);
  assert.equal(running.station.state, 'running');
  running = tickStation(running);
  assert.equal(running.station.state, 'complete');
  assert.deepEqual(operationJointSampleAtTime(fixed, process, trajectory, 2), []);
  assert.throws(() => operationPoints({ ...fixed, camera: { mount: 'tohand' } }, process), /绑定场景搭建中的相机 TCP/);
});

test('virtual camera samples mesh surfaces within its ROI', () => {
  const near = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const far = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  near.position.z = 0.5;
  far.position.z = 0.8;
  near.updateMatrixWorld();
  far.updateMatrixWorld();
  const pose = { position: [0, 0, 0], quaternion: [0, 0, 0, 1] };
  const full = capturePointCloud({ camera: { rangeMm: 1000 } }, pose, [near, far]);
  const cropped = capturePointCloud({ camera: { rangeMm: 1000, roi: [-0.5, -0.5, 0.5, 0.5] } }, pose, [near, far]);
  assert.ok(full.pointCount > cropped.pointCount && cropped.pointCount > 0);
  assert.ok(full.positions.some((value, index) => index % 3 === 2 && Math.abs(value - 0.5) < 1e-9));
  assert.ok(full.positions.some((value, index) => index % 3 === 2 && Math.abs(value - 0.8) < 1e-9));
  assert.equal(full.colors.length, full.positions.length);
  const line = capturePointCloud({ camera: { imagingType: 'line-laser', rangeMm: 1000 } }, pose, [near]);
  assert.equal(line.height, 1);
  assert.ok(line.pointCount > 0);
  assert.deepEqual(cameraSettings({ camera: { roi: [0.5, 0.5, -0.5, -0.5] } }).roi, [-0.5, -0.5, 0.5, 0.5]);
});

test('automatic range covers the floor across an inclined field and respects fixed depths', () => {
  const pose = { position: [1, 0, 2], quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI - 0.3, 0, 0)).toArray() };
  const auto = cameraFrustum({}, pose);
  for (const y of [-auto.halfWidth, auto.halfWidth]) assert.ok(Math.abs(auto.endpoint([0, y, auto.depth]).z) < 1e-8);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.MeshBasicMaterial());
  assert.equal(capturePointCloud({}, pose, [floor]).pointCount, auto.rows * auto.columns);
  assert.equal(capturePointCloud({camera: {rangeMm: 800}}, pose, [floor]).pointCount, 0);
});

test('sample rays reach the actual mesh surface across the full axial frustum depth', () => {
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  surface.position.z = 0.98;
  surface.updateMatrixWorld();
  const pose = { position: [0, 0, 0], quaternion: [0, 0, 0, 1] };
  const operation = { camera: { rangeMm: 1000, fovDeg: 90 } };
  const frustum = cameraFrustum(operation);
  const cloud = capturePointCloud(operation, pose, [surface]);
  assert.equal(cloud.pointCount, frustum.columns * frustum.rows);
  assert.deepEqual(cloud.pose, pose);
  assert.ok(Math.max(...cloud.positions.filter((_, index) => index % 3 === 0)) > 0.9);
  assert.ok(cloud.positions.every((value, index) => index % 3 !== 2 || Math.abs(value - 0.98) < 1e-9));
});

test('camera samples a mesh even when its front face points away from the camera', () => {
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial());
  surface.position.z = 0.5;
  surface.updateMatrixWorld();
  const cloud = capturePointCloud({ camera: { rangeMm: 1000, fovDeg: 45 } }, { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }, [{ mesh: surface, name: '切割台' }]);
  assert.ok(cloud.pointCount > 0);
  assert.equal(surface.material.side, THREE.FrontSide);
});

test('accelerated camera sampling restores shared materials and raycast methods', () => {
  const material = new THREE.MeshBasicMaterial();
  const surfaces = [0.4, 0.6].map(depth => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2, 20, 20), material);
    mesh.position.z = depth;
    mesh.updateMatrixWorld();
    return mesh;
  });
  const originalRaycasts = surfaces.map(mesh => mesh.raycast);
  const cloud = capturePointCloud({ camera: { rangeMm: 800 } }, { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }, surfaces);
  assert.equal(material.side, THREE.FrontSide);
  assert.ok(surfaces.every((mesh, index) => mesh.raycast === originalRaycasts[index] && mesh.geometry.boundsTree));
  assert.equal(cloud.pointCount, cloud.width * cloud.height * 2);
});

test('ROI samples only contact points on a tilted mesh', () => {
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(3, 3), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  surface.position.z = 0.6;
  surface.rotation.y = 0.3;
  surface.updateMatrixWorld();
  const operation = { camera: { rangeMm: 1000, fovDeg: 60, roi: [-0.3, -0.4, 0.6, 0.5] } };
  const cloud = capturePointCloud(operation, { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }, [surface]);
  const halfWidth = cameraFrustum(operation).halfWidth;
  assert.ok(cloud.pointCount > 0 && cloud.pointCount < cameraFrustum(operation).columns * cameraFrustum(operation).rows);
  for (let index = 0; index < cloud.positions.length; index += 3) {
    const world = new THREE.Vector3(...cloud.positions.slice(index, index + 3));
    const local = surface.worldToLocal(world.clone());
    assert.ok(Math.abs(local.z) < 1e-8);
    const horizontal = world.x / world.z / (halfWidth / cameraFrustum(operation).depth);
    assert.ok(horizontal >= -0.3 - 1e-8 && horizontal <= 0.6 + 1e-8);
  }
});

test('camera frustum follows the actual TCP orientation in world coordinates', () => {
  const surface = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  surface.rotation.y = Math.PI / 2;
  surface.position.x = 0.5;
  surface.updateMatrixWorld();
  const quaternion = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2).toArray();
  const cloud = capturePointCloud({ camera: { rangeMm: 800 } }, { position: [0, 0, 0], quaternion }, [surface]);
  assert.equal(cloud.pointCount, cloud.width * cloud.height);
  assert.ok(cloud.positions.every((value, index) => index % 3 !== 0 || Math.abs(value - 0.5) < 1e-9));
});

test('camera density changes ray count for structured light and line laser', () => {
  const low = cameraFrustum({ camera: { densityPercent: 300 } });
  const high = cameraFrustum({ camera: { densityPercent: 1200 } });
  assert.ok(low.columns * low.rows < high.columns * high.rows);
  assert.ok(cameraFrustum({ camera: { imagingType: 'line-laser', densityPercent: 300 } }).columns < cameraFrustum({ camera: { imagingType: 'line-laser', densityPercent: 1200 } }).columns);
  assert.equal(cameraSettings({ camera: { densityPercent: 100 } }).densityPercent, 300);
  assert.equal(cameraSettings({ camera: { densityPercent: 9999 } }).densityPercent, 1200);
});

test('camera targets the upper surface center of centered and rotated drawing geometry', () => {
  const plate = { ...workpiece, thickness: 0.05, contours: [{ points: [[-0.5, -0.4], [0.5, -0.4], [0.5, 0.4], [-0.5, 0.4]] }], position: [3, 2, 1], rotation: [0, Math.PI / 2, 0] };
  const point = operationPoints(operation, { ...emptyProcess(), workpieces: [plate], operations: [operation] })[0];
  assert.ok(new THREE.Vector3(...point.position).distanceTo(new THREE.Vector3(3.55, 2, 1)) < 1e-9);
  assert.equal(point.freeRoll, true);
  const explicit = { ...operation, camera: { ...operation.camera, rotation: [0.2, 0.1, 0] } };
  assert.equal(operationPoints(explicit, { ...emptyProcess(), workpieces: [plate], operations: [explicit] })[0].freeRoll, false);
});

test('camera global settings update exposure used by playback and preserve camera bindings', () => {
  const process = { ...emptyProcess(), workpieces: [workpiece], operations: [operation] };
  const updated = updateProcessSettings(process, 'camera', { photoMs: 2500, computeMs: 2000, tcpTiltLimitDeg: 12 });
  assert.equal(cameraSettings(updated.operations[0]).photoMs, 2500);
  assert.equal(cameraSettings(updated.operations[0]).computeMs, 2000);
  assert.equal(updated.operations[0].tcpTiltLimitDeg, 12);
  assert.equal(updated.operations[0].camera.rangeMm, 1000);
  assert.deepEqual(operationPointSteps(updated.operations[0], updated).slice(1), [5, 4]);
});

test('camera cloud includes visible surfaces from multiple scene meshes', () => {
  const left = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 2), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const right = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 2), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  left.position.set(-0.5, 0, 0.5);
  right.position.set(0.5, 0, 0.5);
  left.updateMatrixWorld();
  right.updateMatrixWorld();
  const cloud = capturePointCloud({ camera: { rangeMm: 1000, fovDeg: 90 } }, { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }, [{ mesh: left, name: '其他设备' }, { mesh: right, name: '目标零件' }]);
  assert.deepEqual(new Set(cloud.sources.map(source => source.name)), new Set(['其他设备', '目标零件']));
  assert.equal(cloud.sources.reduce((sum, source) => sum + source.pointCount, 0), cloud.pointCount);
  assert.ok(cloud.colors.some((value, index) => index % 3 === 0 && value === 1 && cloud.colors[index + 1] === 0.35));
  assert.ok(cloud.colors.some((value, index) => index % 3 === 0 && value === 0.08 && cloud.colors[index + 1] === 0.3));
  assert.ok(cloud.positions.some((value, index) => index % 3 === 0 && value < 0));
  assert.ok(cloud.positions.some((value, index) => index % 3 === 0 && value > 0));
});
