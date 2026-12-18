import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createProcessViewport } from './processViewport.js';

test('legacy plate polygons produce faces while explicitly open contours remain lines', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  const polygon = { hole: false, points: [[0, 0], [1, 0], [1, 1], [0, 1]] };
  const plate = { id: 'plate', position: [0, 0, 0], thickness: 0.012, contours: [polygon] };
  viewport.update({ workpieces: [plate, { ...plate, id: 'open', contours: [{ ...polygon, closed: false }] }], operations: [] });
  const root = scene.children.find(item => item.userData.processViewportRoot);
  assert.ok(root.children.find(item => item.userData.workpieceId === 'plate').children.some(item => item.isMesh));
  assert.ok(root.children.find(item => item.userData.workpieceId === 'open').children.every(item => item.isLine));
  viewport.dispose();
});

test('placement and playback keep workpiece meshes and planned paths until the shape changes', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  const part = { id: 'part', position: [0, 0, 0], thickness: 0.01, contours: [{ closed: true, points: [[0, 0], [1, 0], [1, 1], [0, 1]] }] };
  const operation = { id: 'move', type: 'handling', workpieceId: part.id, pickup: [0, 0, 0], place: [1, 0, 0], safeHeightMm: 50 };
  const process = { workpieces: [part], operations: [operation], trajectories: { move: {} } };
  viewport.update(process);
  const root = scene.children.find(item => item.userData.processViewportRoot);
  const group = root.children.find(item => item.userData.workpieceId === part.id);
  const geometry = group.children.find(item => item.isMesh).geometry;
  const path = root.children.find(item => item.isLine);
  let disposed = 0;
  geometry.addEventListener('dispose', () => disposed++);
  viewport.select(part.id);
  const moved = { ...part, position: [2, 3, 4], rotation: [0, 0, Math.PI / 2] };
  viewport.update({ ...process, workpieces: [moved], station: { state: 'running', active: ['move'], elapsed: {} } });
  assert.equal(root.children.find(item => item.userData.workpieceId === part.id), group);
  assert.equal(root.children.find(item => item.isLine), path);
  assert.deepEqual(group.position.toArray(), moved.position);
  assert.equal(group.rotation.z, Math.PI / 2);
  assert.equal(disposed, 0);
  viewport.update({ ...process, workpieces: [{ ...moved, thickness: 0.02 }] });
  assert.equal(disposed, 1);
  assert.notEqual(root.children.find(item => item.userData.workpieceId === part.id), group);
  assert.equal(root.children.find(item => item.userData.workpieceId === part.id).children[0].material.emissive.getHexString(), '4d2410');
  viewport.update(null);
  assert.equal(root.children.length, 0);
  viewport.dispose();
});

test('unplanned cutting paths follow moved workpieces while retaining the solid geometry', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  const part = { id: 'part', position: [0, 0, 0], thickness: 0.01, contours: [{ closed: true, points: [[0, 0], [1, 0], [1, 1], [0, 1]] }] };
  const process = { workpieces: [part], operations: [{ id: 'cut', type: 'cutting', workpieceId: part.id, safeHeightMm: 100 }] };
  viewport.update(process);
  const root = scene.children.find(item => item.userData.processViewportRoot);
  const group = root.children.find(item => item.userData.workpieceId === part.id);
  const firstPoint = viewport.pointPosition('cut', 0);
  viewport.update({ ...process, workpieces: [{ ...part, position: [1, 2, 3] }] });
  assert.equal(root.children.find(item => item.userData.workpieceId === part.id), group);
  assert.ok(viewport.pointPosition('cut', 0).distanceTo(firstPoint.add(new THREE.Vector3(1, 2, 3))) < 1e-9);
  viewport.dispose();
});

test('bottom snap finds the upward support surface and ignores the workpiece itself', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  viewport.update({ workpieces: [{ id: 'plate', position: [0, 0, 2], thickness: 0.01, contours: [{ closed: true, points: [[-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]] }] }], operations: [] });
  const table = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 1), new THREE.MeshBasicMaterial());
  table.position.z = 0.5;
  scene.add(table);
  scene.updateMatrixWorld(true);
  assert.equal(viewport.snapHeight('plate', [table]), 1);
  assert.equal(viewport.snapHeight('missing', [table]), null);
  viewport.dispose();
  table.geometry.dispose();
  table.material.dispose();
});

test('hover previews a face center or nearest edge before confirming snap', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 1), new THREE.MeshBasicMaterial());
  mesh.position.z = 0.5;
  scene.add(mesh);
  scene.updateMatrixWorld(true);
  const raycaster = new THREE.Raycaster(new THREE.Vector3(0.2, 0.1, 3), new THREE.Vector3(0, 0, -1));
  const center = viewport.hoverAnchor(raycaster, [mesh], null, 'center');
  const edge = viewport.hoverAnchor(raycaster, [mesh], null, 'edge');
  assert.ok(center);
  assert.ok(edge);
  assert.notDeepEqual(center, edge);
  assert.equal(center[2], 1);
  assert.equal(edge[2], 1);
  viewport.clearAnchor();
  viewport.dispose();
  mesh.geometry.dispose();
  mesh.material.dispose();
});

test('dragging a handling point previews only nearby mesh surfaces', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 1), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.position.z = 0.5;
  scene.add(mesh);
  scene.updateMatrixWorld(true);
  assert.deepEqual(viewport.nearbyAnchor([0, 0, 1.04], [mesh]), [0, 0, 1]);
  assert.equal(viewport.nearbyAnchor([0, 0, 1.2], [mesh]), null);
  viewport.dispose();
  mesh.geometry.dispose();
  mesh.material.dispose();
});

test('rendered workpiece uses its saved ABC orientation', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  viewport.update({ workpieces: [{ id: 'rotated', position: [1, 2, 3], rotation: [0.1, 0.2, 0.3], thickness: 0.01, contours: [{ closed: true, points: [[-0.1, -0.1], [0.1, -0.1], [0.1, 0.1], [-0.1, 0.1]] }] }], operations: [] });
  let group;
  scene.traverse(node => { if (node.userData.workpieceId === 'rotated') group = node; });
  assert.ok(group);
  assert.deepEqual(group.position.toArray(), [1, 2, 3]);
  assert.deepEqual([group.rotation.x, group.rotation.y, group.rotation.z, group.rotation.order], [0.1, 0.2, 0.3, 'ZYX']);
  viewport.dispose();
});

test('separate drawing edges extrude to the assigned plate thickness', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  viewport.update({ workpieces: [{ id: 'plate', position: [0, 0, 0], thickness: 0.025, contours: [
    { closed: false, points: [[0, 0], [0.1, 0]] },
    { closed: false, points: [[0.1, 0], [0.1, 0.1]] },
    { closed: false, points: [[0.1, 0.1], [0, 0.1]] },
    { closed: false, points: [[0, 0.1], [0, 0]] },
  ] }], operations: [] });
  let mesh;
  scene.traverse(node => { if (node.isMesh && node.parent?.userData.workpieceId === 'plate') mesh = node; });
  assert.ok(mesh);
  mesh.geometry.computeBoundingBox();
  assert.ok(Math.abs(mesh.geometry.boundingBox.max.z - mesh.geometry.boundingBox.min.z - 0.025) < 1e-9);
  viewport.dispose();
});

test('process geometry is hidden outside the process workspace', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  viewport.update({ workpieces: [{ id: 'part', position: [0, 0, 0], thickness: 0.01, contours: [{ closed: true, points: [[0, 0], [0.1, 0], [0.1, 0.1]] }] }], operations: [] });
  const root = scene.children.find(item => item.children.some(child => child.userData.workpieceId === 'part'));
  assert.equal(root.visible, false);
  viewport.setVisible(true);
  assert.equal(root.visible, true);
  viewport.setVisible(false);
  assert.equal(root.visible, false);
  viewport.dispose();
});

test('task visibility hides its workpiece and path without rebuilding trajectories', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  const task = { id: 'task', workpieceIds: ['part'], visible: true };
  const process = {
    tasks: [task],
    workpieces: [{ id: 'part', position: [0, 0, 0], thickness: 0.01, contours: [{ closed: true, points: [[0, 0], [0.1, 0], [0.1, 0.1]] }] }],
    operations: [{ id: 'move', taskId: 'task', workpieceId: 'part', type: 'handling', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50 }],
    trajectories: {},
    station: { state: 'idle', active: [], elapsed: {} },
  };
  viewport.update(process);
  const root = scene.children.find(item => item.userData.processViewportRoot);
  const workpiece = root.children.find(item => item.userData.workpieceId === 'part');
  const path = root.children.find(item => item.isLine);
  assert.ok(path.visible);
  viewport.update({ ...process, tasks: [{ ...task, visible: false }] });
  assert.equal(workpiece.visible, false);
  assert.equal(path.visible, false);
  viewport.update({ ...process, workpieces: [{ ...process.workpieces[0], visible: false }] });
  assert.equal(root.children.find(item => item.userData.workpieceId === 'part').visible, false);
  assert.equal(root.children.find(item => item.isLine).visible, false);
  viewport.dispose();
});

test('playback follows full workpiece paths and independent display settings without replanning', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  const workpieces = ['one', 'two', 'three'].map(id => ({ id, position: [0, 0, 0], thickness: 0.01, contours: [] }));
  const operations = workpieces.flatMap(part => ['a', 'b'].map(step => ({
    id: part.id + step, workpieceId: part.id, type: 'handling', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50,
  })));
  const trajectories = { onea: { initialPosition: [3, 0, 0], segmentTcpPositions: { 6: [[4, 0, 0]] } } };
  const render = (state, active, completed = []) => viewport.update({ workpieces, operations, trajectories, station: { state, active, completed } });
  render('idle', []);
  const root = scene.children.find(item => item.userData.processViewportRoot);
  const paths = root.children.filter(item => item.userData.pathLayer === 'lines');
  const markers = () => root.children.filter(item => item.visible && item.userData.operationId).map(item => item.userData.operationId);
  const vertices = paths[0].geometry.getAttribute('position');
  assert.equal(vertices.getX(0), 3);
  assert.equal(vertices.getX(vertices.count - 1), 4);
  assert.deepEqual(markers(), ['onea', 'oneb']);
  render('running', ['twob']);
  assert.deepEqual(markers(), ['twoa', 'twob']);
  viewport.setDisplay({ pinned: new Set(['one']), preview: 'three', lines: false });
  render('paused', ['twoa']);
  assert.deepEqual(markers(), ['onea', 'oneb', 'twoa', 'twob']);
  assert.ok(paths.every(path => !path.visible));
  viewport.setDisplay({ points: false, lines: true });
  render('running', ['onea', 'threeb']);
  assert.equal(paths.filter(path => path.visible).length, 4);
  assert.ok(root.children.every(item => !item.visible || (!item.isPoints && !item.isLineSegments)));
  viewport.setDisplay({ preview: 'one' });
  render('completed', [], ['threeb', 'twob', 'return-home']);
  assert.deepEqual(markers(), ['twoa', 'twob']);
  render('paused', ['threea']);
  assert.deepEqual(markers(), ['threea', 'threeb']);
  assert.equal(paths[0].parent, root);
  viewport.dispose();
});

test('planned TCP XYZ frames are drawn and reused during playback updates', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  const operation = { id: 'move', type: 'handling', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50, pointSpeedMmS: 100 };
  const process = { workpieces: [], operations: [operation], trajectories: { move: { tcpFrames: Array.from({ length: 6 }, () => [0, 0, 0, 1]) } }, station: { state: 'idle', active: [], elapsed: {} } };
  viewport.update(process);
  const root = scene.children.find(item => item.children.some(child => child.isLineSegments));
  const frames = root.children.find(child => child.isLineSegments);
  const markers = root.children.find(child => child.isPoints && child.userData.operationId === 'move');
  assert.equal(markers.geometry.getAttribute('position').count, 6);
  assert.equal(frames.geometry.getAttribute('position').count, 36);
  assert.equal(frames.geometry.getAttribute('color').count, 36);
  assert.ok(frames.geometry.getAttribute('color').getZ(2) > 0.9);
  assert.ok(frames.geometry.getAttribute('color').getY(4) > 0.8);
  assert.ok(Math.abs(frames.geometry.getAttribute('position').getX(1) - 0.065) < 1e-6);
  assert.deepEqual(viewport.pointPosition('move', 1).toArray(), [0, 0, 0]);
  viewport.setVisible(true);
  scene.updateMatrixWorld(true);
  const picked = viewport.pickPoint(new THREE.Raycaster(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1)));
  assert.equal(picked.operationId, 'move');
  viewport.update({ ...process, station: { state: 'running', active: ['move'], elapsed: { move: 1 } } });
  viewport.setActivePointPosition('move', [0.06, 0.02, 0.03]);
  viewport.update({ ...process, station: { state: 'running', active: ['move'], elapsed: { move: 2 } } });
  assert.deepEqual(root.children.find(child => child.isPoints && !child.userData.operationId).position.toArray(), [0.06, 0.02, 0.03]);
  assert.equal(root.children.find(child => child.isLineSegments), frames);
  assert.equal(root.children.find(child => child.isPoints && child.userData.operationId === 'move'), markers);
  assert.equal(frames.geometry.getAttribute('position').count, 36);
  viewport.dispose();
});

test('planned transit markers and path use the reached TCP positions', () => {
  const scene = new THREE.Scene();
  const viewport = createProcessViewport(scene);
  const operation = { id: 'move', type: 'handling', pickup: [0, 0, 0], place: [0.1, 0, 0], safeHeightMm: 50 };
  const tcpPositions = [[0.02, 0, 0.08], [0, 0, 0], [0, 0, 0.05], [0.12, 0, 0.08], [0.1, 0, 0], [0.12, 0, 0.08]];
  const segmentTcpPositions = [null, null, null, [[0, 0, 0.2], [0.12, 0, 0.2]]];
  const process = { workpieces: [], operations: [operation], trajectories: { move: { tcpPositions, segmentTcpPositions } }, station: { state: 'idle', active: [], elapsed: {} } };
  viewport.update(process);
  const root = scene.children.find(item => item.userData.processViewportRoot);
  const path = root.children.find(child => child.isLine);
  const marker = root.children.find(child => child.isPoints && child.userData.operationId === 'move');
  assert.ok(Math.abs(marker.geometry.getAttribute('position').getX(0) - 0.02) < 1e-6);
  assert.ok(Math.abs(path.geometry.getAttribute('position').getX(0) - 0.02) < 1e-6);
  assert.ok(Array.from({ length: path.geometry.getAttribute('position').count }, (_, index) => path.geometry.getAttribute('position').getZ(index)).some(value => Math.abs(value - 0.2) < 1e-6));
  assert.deepEqual(viewport.pointPosition('move', 3).toArray(), tcpPositions[3]);
  viewport.dispose();
});
