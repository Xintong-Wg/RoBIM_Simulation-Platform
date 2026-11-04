import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createViewCube } from './viewCube.js';
import { createMeasurement } from './measurement.js';
import { triangleIntersectsRectangle } from './selectionGeometry.js';
import { CONTAINED, acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';

export function createSimplifyViewport(container, callbacks) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#e4e4e4');
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100000);
  camera.up.set(0, 0, 1);
  camera.position.set(6, -7, 5);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.className = 'simplify-render-canvas';
  container.appendChild(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  controls.update();
  const viewCube = createViewCube(container, camera, controls);
  const measurement = createMeasurement(scene, camera, container, callbacks.measure);
  let measureMode = null;
  let selectionMode = 'part';
  let dragStart = null;
  let rightStart = null;
  const selectionBox = document.createElement('div');
  selectionBox.className = 'simplify-selection-box';
  selectionBox.hidden = true;
  container.appendChild(selectionBox);
  scene.add(new THREE.HemisphereLight('#ffffff', '#a5a5a5', 2.5));
  const light = new THREE.DirectionalLight('#ffffff', 2.1);
  light.position.set(5, -8, 12);
  scene.add(light);
  const grid = new THREE.GridHelper(100, 100, '#a1a1aa', '#d4d4d8');
  grid.rotation.x = Math.PI / 2;
  scene.add(grid);
  const content = new THREE.Group();
  scene.add(content);
  const highlights = new THREE.Group();
  scene.add(highlights);
  let displayedParts = [];
  const raycaster = new THREE.Raycaster();
  raycaster.firstHitOnly = true;
  const pointer = new THREE.Vector2();
  let selectedId = null;

  const fit = () => {
    const box = new THREE.Box3().setFromObject(content);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = Math.max(box.getSize(new THREE.Vector3()).length(), 0.2);
    controls.target.copy(center);
    camera.position.copy(center).add(new THREE.Vector3(size * 0.85, -size * 0.85, size * 0.65));
    camera.near = Math.max(0.001, size / 10000);
    camera.far = Math.max(1000, size * 100);
    camera.updateProjectionMatrix();
    controls.update();
  };

  const selectAt = event => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const intersection = raycaster.intersectObjects(content.children)[0];
    if (measureMode) { if (intersection) measurement.pick(intersection); return; }
    if (!intersection) return;
    if (selectionMode === 'face') callbacks.selectFace(intersection.object.userData.partId, intersection.faceIndex, event.shiftKey || event.ctrlKey);
    else callbacks.selectPart(intersection.object.userData.partId, event.shiftKey || event.ctrlKey);
  };
  const onPointerDown = event => {
    if (event.button === 2) {
      rightStart = { x: event.clientX, y: event.clientY };
      return;
    }
    if (event.button !== 0) return;
    callbacks.closeMenu();
    dragStart = { x: event.clientX, y: event.clientY, additive: event.shiftKey || event.ctrlKey };
    renderer.domElement.setPointerCapture(event.pointerId);
  };
  const onPointerMove = event => {
    if (!dragStart) return;
    const rect = renderer.domElement.getBoundingClientRect();
    const left = Math.min(dragStart.x, event.clientX) - rect.left;
    const top = Math.min(dragStart.y, event.clientY) - rect.top;
    selectionBox.style.left = `${left}px`;
    selectionBox.style.top = `${top}px`;
    selectionBox.style.width = `${Math.abs(dragStart.x - event.clientX)}px`;
    selectionBox.style.height = `${Math.abs(dragStart.y - event.clientY)}px`;
    selectionBox.hidden = measureMode || Math.hypot(event.clientX - dragStart.x, event.clientY - dragStart.y) < 4;
  };
  const selectBox = (start, event) => {
    camera.updateMatrixWorld();
    const rect = renderer.domElement.getBoundingClientRect();
    const bounds = { left: Math.min(start.x, event.clientX) - rect.left, right: Math.max(start.x, event.clientX) - rect.left, top: Math.min(start.y, event.clientY) - rect.top, bottom: Math.max(start.y, event.clientY) - rect.top };
    const selectedParts = [];
    const selectedFaces = [];
    for (const mesh of content.children) {
      mesh.updateWorldMatrix(true, false);
      const modelView = new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      const vertex = new THREE.Vector3();
      const first = new THREE.Vector3();
      const second = new THREE.Vector3();
      const third = new THREE.Vector3();
      const points = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
      const projectVertex = (vertex, point) => {
        vertex.applyMatrix4(camera.projectionMatrix);
        point.x = (vertex.x + 1) * rect.width / 2;
        point.y = (1 - vertex.y) * rect.height / 2;
      };
      const intersectsBounds = box => {
        let minimumX = Infinity;
        let maximumX = -Infinity;
        let minimumY = Infinity;
        let maximumY = -Infinity;
        let behind = 0;
        for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
          vertex.set(x, y, z).applyMatrix4(modelView);
          if (vertex.z >= -camera.near) { behind++; continue; }
          vertex.applyMatrix4(camera.projectionMatrix);
          const screenX = (vertex.x + 1) * rect.width / 2;
          const screenY = (1 - vertex.y) * rect.height / 2;
          minimumX = Math.min(minimumX, screenX);
          maximumX = Math.max(maximumX, screenX);
          minimumY = Math.min(minimumY, screenY);
          maximumY = Math.max(maximumY, screenY);
        }
        if (behind === 8) return false;
        if (behind) return true;
        if (minimumX >= bounds.left && maximumX <= bounds.right && minimumY >= bounds.top && maximumY <= bounds.bottom) return CONTAINED;
        return maximumX >= bounds.left && minimumX <= bounds.right && maximumY >= bounds.top && minimumY <= bounds.bottom;
      };
      const faces = [];
      const matched = mesh.geometry.boundsTree.shapecast({
        intersectsBounds,
        intersectsTriangle: (triangle, face, contained) => {
          if (contained) {
            if (selectionMode === 'face') faces.push(face);
            return selectionMode === 'part';
          }
          first.copy(triangle.a).applyMatrix4(modelView);
          second.copy(triangle.b).applyMatrix4(modelView);
          third.copy(triangle.c).applyMatrix4(modelView);
          if (first.z >= -camera.near && second.z >= -camera.near && third.z >= -camera.near) return false;
          if (first.z >= -camera.near || second.z >= -camera.near || third.z >= -camera.near) {
            if (selectionMode === 'face') faces.push(face);
            return selectionMode === 'part';
          }
          projectVertex(first, points[0]);
          projectVertex(second, points[1]);
          projectVertex(third, points[2]);
          if (!triangleIntersectsRectangle(points, bounds)) return false;
          if (selectionMode === 'face') faces.push(face);
          return selectionMode === 'part';
        },
      });
      if (selectionMode === 'part' && matched) selectedParts.push(mesh.userData.partId);
      if (faces.length) selectedFaces.push({ partId: mesh.userData.partId, faces });
    }
    callbacks.boxSelect(selectionMode, selectionMode === 'part' ? selectedParts : selectedFaces, start.additive);
  };
  const onPointerUp = event => {
    if (event.button === 2) {
      if (rightStart && Math.hypot(event.clientX - rightStart.x, event.clientY - rightStart.y) < 4) callbacks.openMenu(event.clientX, event.clientY);
      rightStart = null;
      return;
    }
    if (!dragStart || event.button !== 0) return;
    const start = dragStart;
    dragStart = null;
    selectionBox.hidden = true;
    if (renderer.domElement.hasPointerCapture(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId);
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4) selectAt(event);
    else if (!measureMode) selectBox(start, event);
  };
  const onPointerCancel = () => { dragStart = null; rightStart = null; selectionBox.hidden = true; };
  const onContextMenu = event => event.preventDefault();
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('pointercancel', onPointerCancel);
  renderer.domElement.addEventListener('contextmenu', onContextMenu);
  const resize = () => {
    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  let frame;
  const animate = () => {
    frame = requestAnimationFrame(animate);
    controls.update();
    viewCube.update();
    measurement.update();
    renderer.render(scene, camera);
  };
  animate();

  return {
    setSelectionMode(mode) { selectionMode = mode; },
    setMeasureMode(mode) { measureMode = mode; measurement.setMode(mode); },
    setModel(parts, includedIds, activeIds = [], compareOriginal, selectedFaces = {}) {
      const hadModel = content.children.length > 0;
      displayedParts = parts;
      for (const mesh of [...content.children]) {
        mesh.geometry.disposeBoundsTree?.();
        mesh.geometry.dispose();
        mesh.material.dispose();
        content.remove(mesh);
      }
      for (const mesh of [...highlights.children]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
        highlights.remove(mesh);
      }
      for (const part of parts) {
        if (!includedIds?.includes(part.id)) continue;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
        const indices = compareOriginal ? part.indices : part.simplifiedIndices || part.indices;
        geometry.setIndex(new THREE.BufferAttribute(indices, 1));
        geometry.computeVertexNormals();
        geometry.computeBoundsTree = computeBoundsTree;
        geometry.disposeBoundsTree = disposeBoundsTree;
        geometry.computeBoundsTree({ indirect: true });
        const material = new THREE.MeshStandardMaterial({ color: activeIds?.includes(part.id) ? '#ffad76' : '#89939e', metalness: 0.28, roughness: 0.58, side: THREE.DoubleSide });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.raycast = acceleratedRaycast;
        mesh.userData.partId = part.id;
        content.add(mesh);
      }
      this.setSelection(activeIds, selectedFaces);
      if (!hadModel && content.children.length) fit();
    },
    setSelection(activeIds = [], selectedFaces = {}) {
      for (const mesh of [...highlights.children]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
        highlights.remove(mesh);
      }
      for (const mesh of content.children) {
        mesh.material.color.set(activeIds.includes(mesh.userData.partId) ? '#ffad76' : '#89939e');
        const faces = selectedFaces[mesh.userData.partId];
        if (!faces?.size) continue;
        const part = displayedParts.find(item => item.id === mesh.userData.partId);
        const indices = mesh.geometry.getIndex().array;
        const selectedIndices = new Uint32Array(faces.size * 3);
        let offset = 0;
        for (const face of faces) {
          if (face * 3 + 2 >= indices.length) continue;
          selectedIndices.set(indices.subarray(face * 3, face * 3 + 3), offset);
          offset += 3;
        }
        const overlayGeometry = new THREE.BufferGeometry();
        overlayGeometry.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
        overlayGeometry.setIndex(new THREE.BufferAttribute(selectedIndices.subarray(0, offset), 1));
        const overlay = new THREE.Mesh(overlayGeometry, new THREE.MeshBasicMaterial({ color: '#ec4899', side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.72 }));
        overlay.renderOrder = 10;
        highlights.add(overlay);
      }
    },
    fit,
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onPointerCancel);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      selectionBox.remove();
      measurement.dispose();
      for (const mesh of content.children) { mesh.geometry.disposeBoundsTree?.(); mesh.geometry.dispose(); mesh.material.dispose(); }
      for (const mesh of highlights.children) { mesh.geometry.dispose(); mesh.material.dispose(); }
      viewCube.dispose();
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
