import { processPoseLimits } from './processThresholds.js';
import { fixtureWorkpiecePose, isFixtureFlip } from './fixtureFlip.js';
import { planningCheckpoint, throwIfPlanningAborted } from './planningCancellation.js';
import * as THREE from 'three';
import { jointEnvelope } from './jointEnvelope.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBB } from 'three/addons/math/OBB.js';
import { RAIL_ASSET_ID, railJoints, railParameters, railUrdf } from '../parametricRail.js';
import { GANTRY_ASSET_ID, gantryJoints, gantryParameters, gantryUrdf } from '../parametricGantry.js';
import { HANDLING_GANTRY_ASSET_ID, handlingGantryJoints, handlingGantryUrdf } from '../parametricHandlingGantry.js';
import { getProcessStrategy } from './processStrategyRegistry.js';
import { availableTcpTools, collisionSettings, cuttingPoseLimits, defaultCollisionSettings, flangeAxisSign, flangeTargetZSign, isFixedCamera, isTransitPoint, planRrtConnectAsync, processTrajectoryVersion, solvePositionIK, transitWaypointTargets } from './processSimulation.js';
import { defaultToolLink, fixedCameraTcpTools, operationAllowsAxis, preferredTcpTool, robotFlangeLink, robotSystemForOperation } from './robotSystems.js';
import { alignedTcpEuler, flangeFaceDirection, flangeMountDirection } from './toolOrientation.js';
import { coneDirectionFor, flangePlanningOrientation, orientationDeviation, orientationToleranceDeg, tcpPlanningOrientation } from './planningOrientation.js';
import { createSnapOverlay } from './snapOverlay.js';
import { createViewCube } from './viewCube.js';
import { createMeasurement } from './measurement.js';
import { createProcessViewport } from './processViewport.js';
import { waitingAxisTarget } from './waitingPoint.js';
import { capturePointCloud } from './virtualCamera.js';
import { applyMaterialAppearance } from './materialAppearance.js';
import { MARKER_ASSET_ID, markerHeight, markerKind, markerSize } from '../markerZone.js';
import { ikSearchSeeds, jointInterpolation, kinematicJointDistance, planningRandom, traceCartesianSegment, sixthAxisUnwind, worldLiftTargets } from './transitPlanning.js';
import { meshesIntersect } from './collisionGeometry.js';
import { capturePostGeometry } from './postCoordinates.js';
import { cuttingSegmentMode } from '@robim/cutting-library';
import { usesSingleAxisMotion } from './singleAxisMotion.js';

const stlLoader = new STLLoader();
const meshCache = new Map();
const up = new THREE.Vector3(0, 0, 1);
function robotLinkFor(mesh, linkNames) {
  for (let parent = mesh; parent; parent = parent.parent) {
    if (linkNames.has(parent)) return linkNames.get(parent);
  }
  return mesh.userData.meshLink;
}

function exchangeCandidates(initialLinks) {
  return new Map(Object.entries(initialLinks).map(([id, links]) =>
    [id, Object.fromEntries(Object.keys(links).map(name => [name, true]))]));
}

const isVisibleInHierarchy = node => {
  for (let current = node; current; current = current.parent) if (!current.visible) return false;
  return true;
};

function aabbGap(first, second) {
  const x = Math.max(first.min.x - second.max.x, second.min.x - first.max.x, 0);
  const y = Math.max(first.min.y - second.max.y, second.min.y - first.max.y, 0);
  const z = Math.max(first.min.z - second.max.z, second.min.z - first.max.z, 0);
  return Math.hypot(x, y, z);
}

function aabbClosestPoints(first, second) {
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const center = second.getCenter(new THREE.Vector3());
  const firstPoint = new THREE.Vector3(
    clamp(center.x, first.min.x, first.max.x),
    clamp(center.y, first.min.y, first.max.y),
    clamp(center.z, first.min.z, first.max.z),
  );
  const secondPoint = new THREE.Vector3(
    clamp(firstPoint.x, second.min.x, second.max.x),
    clamp(firstPoint.y, second.min.y, second.max.y),
    clamp(firstPoint.z, second.min.z, second.max.z),
  );
  return { firstPoint, secondPoint };
}

export async function loadAssetGroup(asset, parameters) {
  const group = new THREE.Group();
  group.userData.joints = new Map();
  group.userData.linkMounts = new Map();
  if (asset.id === MARKER_ASSET_ID) {
    group.userData.links = new Map([['body', group]]);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.012), new THREE.MeshBasicMaterial({ color: '#47b6e8', transparent: true, opacity: 0.24, depthWrite: false, side: THREE.DoubleSide }));
    mesh.userData.meshLink = 'body';
    mesh.userData.markerZone = true;
    mesh.userData.originPosition = mesh.position.clone();
    mesh.userData.originQuaternion = mesh.quaternion.clone();
    mesh.userData.baseColor = mesh.material.color.clone();
    group.add(mesh);
    const outline = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: '#47b6e8', transparent: true, opacity: 0.95 }));
    outline.userData.markerOutline = true;
    group.add(outline);
    return group;
  }
  if (!asset.urdf && asset.id !== RAIL_ASSET_ID && asset.id !== GANTRY_ASSET_ID && asset.id !== HANDLING_GANTRY_ASSET_ID) {
    group.userData.links = new Map([['body', group]]);
    const file = asset.files.find(name => /\.stl$/i.test(name));
    if (file) {
      const mesh = await loadMesh(asset, file, asset.unit === 'mm' ? 0.001 : 1);
      mesh.userData.meshLink = 'body';
      mesh.userData.originPosition = mesh.position.clone();
      group.add(mesh);
    }
    return group;
  }
  let source = asset.id === HANDLING_GANTRY_ASSET_ID ? handlingGantryUrdf(parameters) : asset.id === GANTRY_ASSET_ID ? gantryUrdf(parameters) : railUrdf(parameters);
  if (asset.id !== RAIL_ASSET_ID && asset.id !== GANTRY_ASSET_ID && asset.id !== HANDLING_GANTRY_ASSET_ID) {
    const response = await fetch(`/api/assets/${asset.id}/files/${encodeURIComponent(asset.urdf)}`);
    if (!response.ok) throw new Error(`无法加载 ${asset.name} 的 URDF`);
    source = (await response.text()).replace(/^\uFEFF/, '');
  }
  const document = new DOMParser().parseFromString(source, 'application/xml');
  const robot = document.documentElement;
  const linkGroups = new Map();
  group.userData.links = linkGroups;
  for (const link of robot.querySelectorAll('link')) {
    const linkGroup = new THREE.Group();
    linkGroups.set(link.getAttribute('name'), linkGroup);
    for (const visual of link.querySelectorAll(':scope > visual')) {
      const mesh = visual.querySelector('geometry > mesh');
      const box = visual.querySelector('geometry > box');
      if (!mesh && !box) continue;
      let meshObject;
      if (box) {
        const size = box.getAttribute('size').trim().split(/\s+/).map(Number);
        meshObject = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshStandardMaterial({ color: '#687781', metalness: 0.5, roughness: 0.48 }));
        meshObject.castShadow = true;
        meshObject.receiveShadow = true;
      } else {
        const uri = mesh.getAttribute('filename') || '';
        const candidate = uri.replace(/^package:\/\/[^/]+\//, '').replace(/^file:\/\//, '').replaceAll('\\', '/');
        const basename = candidate.split('/').pop();
        const file = asset.files.find(name => name === candidate) || asset.files.find(name => name.split('/').pop() === basename);
        if (!file || !/\.stl$/i.test(file)) continue;
        const scale = (mesh.getAttribute('scale') || '1 1 1').split(/\s+/).map(Number);
        meshObject = await loadMesh(asset, file, 1);
        meshObject.scale.set(...scale);
      }
      const rgba = visual.querySelector('material > color')?.getAttribute('rgba');
      if (rgba) {
        const [red, green, blue] = rgba.trim().split(/\s+/).map(Number);
        meshObject.userData.baseColor = new THREE.Color().setRGB(red, green, blue, THREE.SRGBColorSpace);
      }
      if (!meshObject.userData.baseColor) meshObject.userData.baseColor = meshObject.material.color.clone();
      const origin = visual.querySelector(':scope > origin');
      applyOrigin(meshObject, origin);
      meshObject.userData.meshLink = link.getAttribute('name');
      meshObject.userData.originPosition = meshObject.position.clone();
      meshObject.userData.originQuaternion = meshObject.quaternion.clone();
      linkGroup.add(meshObject);
    }
  }
  const children = new Set();
  for (const joint of robot.querySelectorAll('joint')) {
    const parentName = joint.querySelector('parent')?.getAttribute('link');
    const childName = joint.querySelector('child')?.getAttribute('link');
    const parent = linkGroups.get(parentName);
    const child = linkGroups.get(childName);
    if (!parent || !child) continue;
    const mount = new THREE.Group();
    applyOrigin(mount, joint.querySelector(':scope > origin'));
    mount.userData.originPosition = mount.position.clone();
    mount.userData.originQuaternion = mount.quaternion.clone();
    group.userData.linkMounts.set(childName, mount);
    const motion = new THREE.Group();
    motion.add(child);
    mount.add(motion);
    parent.add(mount);
    if (joint.getAttribute('type') === 'fixed' && mount.position.lengthSq() > 1e-10) child.userData.mountDirection = flangeMountDirection(mount.position, mount.quaternion);
    children.add(childName);
    const axisValues = (joint.querySelector('axis')?.getAttribute('xyz') || '1 0 0').trim().split(/\s+/).map(Number);
    group.userData.joints.set(joint.getAttribute('name'), { motion, type: joint.getAttribute('type'), axis: new THREE.Vector3(...axisValues).normalize() });
  }
  for (const [name, link] of linkGroups) if (!children.has(name)) group.add(link);
  return group;
}

function applyOrigin(object, element) {
  if (!element) return;
  const xyz = (element.getAttribute('xyz') || '0 0 0').trim().split(/\s+/).map(Number);
  const rpy = (element.getAttribute('rpy') || '0 0 0').trim().split(/\s+/).map(Number);
  object.position.set(...xyz);
  object.rotation.set(...rpy, 'ZYX');
}

async function loadMesh(asset, file, scale) {
  const url = `/api/assets/${asset.id}/files/${encodeURIComponent(file)}`;
  let geometry = meshCache.get(url);
  if (!geometry) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`无法加载网格 ${file}`);
    geometry = stlLoader.parse(await response.arrayBuffer());
    geometry.computeVertexNormals();
    meshCache.set(url, geometry);
  }
  const color = asset.metadata?.defaultColor || '#89939e';
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, metalness: 0.32, roughness: 0.56, side: THREE.DoubleSide }));
  mesh.scale.setScalar(scale);
  mesh.userData.baseColor = new THREE.Color(color);
  mesh.userData.originQuaternion = mesh.quaternion.clone();
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function createViewport(container, callbacks) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#e4e4e4');
  const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100000);
  camera.up.copy(up);
  camera.position.set(31, -31, 25);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  renderer.domElement.style.position = 'absolute';
  renderer.domElement.style.inset = '0';
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = '100%';
  container.appendChild(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(5, 0, 0);
  controls.enableDamping = true;
  controls.update();
  const transformControls = new TransformControls(camera, renderer.domElement);
  transformControls.setMode('translate');
  transformControls.size = 0.85;
  scene.add(transformControls.getHelper());
  scene.add(new THREE.HemisphereLight('#ffffff', '#afbecb', 2.5));
  const sun = new THREE.DirectionalLight('#ffffff', 2.2);
  sun.position.set(5, -12, 24);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  scene.add(sun);
  const grid = new THREE.GridHelper(100, 100, '#b0bec8', '#d0d9df');
  grid.rotation.x = Math.PI / 2;
  grid.position.z = -0.03;
  scene.add(grid);
  const axes = new THREE.AxesHelper(2);
  scene.add(axes);
  const content = new THREE.Group();
  scene.add(content);
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const plane = new THREE.Plane(up, 0);
  const hit = new THREE.Vector3();
  const objects = new Map();
  const snapOverlay = createSnapOverlay(scene, camera, container);
  const viewCube = createViewCube(container, camera, controls);
  const measurement = createMeasurement(scene, camera, container, callbacks.measure);
  const processViewport = createProcessViewport(scene, {
    loadAsset: asset => {
      const existing = [...objects.values()].find(object => object.userData.asset?.id === asset.id);
      return existing ? Promise.resolve(existing) : loadAssetGroup(asset);
    },
  });
  const collisionRoot = new THREE.Group();
  collisionRoot.userData.collisionOverlayRoot = true;
  collisionRoot.visible = false;
  scene.add(collisionRoot);
  const collisionVolumes = new Map();
  const distanceIndicators = new Map();
  let collisionOptions = { ...defaultCollisionSettings };
  let collisionReady = false;
  const flangeMarkers = new Map();
  let processOperations = [];
  let currentProcess = null;
  let collisionEntries = null;
  let measureMode = null;
  const gizmoTarget = new THREE.Group();
  scene.add(gizmoTarget);
  let instances = [];
  let selectedId = null;
  let selectedPartLinks = null;
  let dragging = null;
  let rightPointerStart = null;
  let transformStart = null;
  let moveEnabled = false;
  let processMode = false;
  let selectedWorkpieceId = null;
  let processMoveEnabled = true;
  let processSnap = null;
  let anchorCandidate = null;
  let snapEdit = null;
  let snapAnchorMode = 'center';
  let snapPickTolerancePx = 18;
  let transformMode = 'translate';
  const updateRotationSnap = event => transformControls.setRotationSnap(event.shiftKey ? Math.PI / 2 : null);
  const clearRotationSnap = () => transformControls.setRotationSnap(null);
  window.addEventListener('keydown', updateRotationSnap);
  window.addEventListener('keyup', updateRotationSnap);
  window.addEventListener('blur', clearRotationSnap);

  const syncGizmo = () => {
    if (transformControls.dragging) return;
    transformControls.enabled = !measureMode && (processMode ? processMoveEnabled && !processSnap : moveEnabled || Boolean(snapEdit));
    transformControls.setMode(processMode ? 'translate' : snapEdit ? 'translate' : transformMode);
    transformControls.setSpace(processMode || snapEdit || transformMode !== 'rotate' ? 'world' : 'local');
    if (processMode) {
      const position = processViewport.position(selectedWorkpieceId);
      if (!position || !processMoveEnabled || processSnap) { transformControls.detach(); transformControls.axis = null; return; }
      gizmoTarget.position.copy(position);
      gizmoTarget.quaternion.identity();
      gizmoTarget.updateMatrixWorld(true);
      transformControls.attach(gizmoTarget);
      return;
    }
    if (selectedPartLinks) { transformControls.detach(); return; }
    const object = objects.get(selectedId);
    if (!object) {
      transformControls.detach();
      return;
    }
    object.updateWorldMatrix(true, true);
    if (snapEdit?.instanceId === selectedId && snapEdit.pointId !== 'center') {
      const point = instances.find(item => item.id === selectedId)?.snapPoints?.find(item => item.id === snapEdit.pointId);
      const link = point?.link ? object.userData.links?.get(point.link) : object;
      if (!point || !link) {
        transformControls.detach();
        return;
      }
      link.updateWorldMatrix(true, false);
      gizmoTarget.position.copy(new THREE.Vector3(...point.position).applyMatrix4(link.matrixWorld));
      link.getWorldQuaternion(gizmoTarget.quaternion);
      gizmoTarget.updateMatrixWorld(true);
      transformControls.attach(gizmoTarget);
      return;
    }
    const bounds = new THREE.Box3().setFromObject(object);
    if (bounds.isEmpty()) {
      transformControls.detach();
      return;
    }
    gizmoTarget.position.copy(bounds.getCenter(new THREE.Vector3()));
    object.getWorldQuaternion(gizmoTarget.quaternion);
    gizmoTarget.updateMatrixWorld(true);
    transformControls.attach(gizmoTarget);
  };

  transformControls.addEventListener('dragging-changed', event => {
    controls.enabled = !event.value;
    if (!event.value) syncGizmo();
  });
  transformControls.addEventListener('mouseDown', () => {
    if (processMode) {
      const position = processViewport.position(selectedWorkpieceId);
      transformStart = position && processMoveEnabled ? { workpieceId: selectedWorkpieceId, position } : null;
      return;
    }
    const object = objects.get(selectedId);
    if (!object) return;
    object.updateWorldMatrix(true, false);
    gizmoTarget.updateMatrixWorld(true);
    transformStart = {
      objectWorld: object.matrixWorld.clone(),
      gizmoWorldInverse: gizmoTarget.matrixWorld.clone().invert(),
      parentWorldInverse: object.parent.matrixWorld.clone().invert(),
    };
  });
  transformControls.addEventListener('objectChange', () => {
    renderer.shadowMap.needsUpdate = true;
    if (processMode) {
      if (transformStart?.workpieceId) processViewport.setWorkpiecePosition(transformStart.workpieceId, gizmoTarget.position.toArray());
      return;
    }
    const object = objects.get(selectedId);
    if (!object || !transformStart) return;
    gizmoTarget.updateMatrixWorld(true);
    if (snapEdit?.instanceId === selectedId && snapEdit.pointId !== 'center') {
      const point = instances.find(item => item.id === selectedId)?.snapPoints?.find(item => item.id === snapEdit.pointId);
      const link = point?.link ? object.userData.links?.get(point.link) : object;
      if (link) {
        link.updateWorldMatrix(true, false);
        const position = gizmoTarget.position.clone().applyMatrix4(link.matrixWorld.clone().invert());
        callbacks.moveSnapPoint(selectedId, snapEdit.pointId, position.toArray());
      }
      return;
    }
    const delta = gizmoTarget.matrixWorld.clone().multiply(transformStart.gizmoWorldInverse);
    const local = transformStart.parentWorldInverse.clone().multiply(delta).multiply(transformStart.objectWorld);
    local.decompose(object.position, object.quaternion, object.scale);
    object.rotation.order = 'ZYX';
    callbacks.transform(selectedId, object.position.toArray(), [object.rotation.x, object.rotation.y, object.rotation.z]);
  });
  transformControls.addEventListener('mouseUp', () => {
    if (processMode) {
      if (transformStart?.workpieceId && transformStart.position.distanceTo(gizmoTarget.position) > 1e-8) callbacks.moveWorkpiece?.(transformStart.workpieceId, gizmoTarget.position.toArray());
      transformStart = null;
      return;
    }
    if (!snapEdit && transformControls.mode === 'translate' && selectedId) callbacks.drop(selectedId);
    transformStart = null;
  });

  const setPointer = event => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
  };
  const pickMeshAnchor = (intersection, mode) => {
    const mesh = intersection.object;
    const geometry = mesh.geometry;
    if (!geometry?.isBufferGeometry) return null;
    mesh.updateWorldMatrix(true, false);
    if (mode === 'center') {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      return geometry.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(mesh.matrixWorld);
    }
    if (!intersection.face) return null;
    const positions = geometry.getAttribute('position');
    const face = intersection.face;
    const vertices = [face.a, face.b, face.c].map(index => new THREE.Vector3().fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld));
    const rect = renderer.domElement.getBoundingClientRect();
    const screen = vertex => {
      const projected = vertex.clone().project(camera);
      return new THREE.Vector2(projected.x * rect.width / 2, projected.y * rect.height / 2);
    };
    const cursor = new THREE.Vector2(pointer.x * rect.width / 2, pointer.y * rect.height / 2);
    let nearest = null;
    for (const [startIndex, endIndex] of [[0, 1], [1, 2], [2, 0]]) {
      const start = vertices[startIndex];
      const end = vertices[endIndex];
      const startScreen = screen(start);
      const endScreen = screen(end);
      const direction = endScreen.clone().sub(startScreen);
      const fraction = mode === 'midpoint' ? 0.5 : Math.max(0, Math.min(1, cursor.clone().sub(startScreen).dot(direction) / Math.max(direction.lengthSq(), 0.0001)));
      const candidate = start.clone().lerp(end, fraction);
      const distance = screen(candidate).distanceTo(cursor);
      if (!nearest || distance < nearest.distance) nearest = { position: candidate, distance };
    }
    return nearest?.distance <= snapPickTolerancePx ? nearest.position : null;
  };
  const onDown = event => {
    if (event.button === 2) { rightPointerStart = [event.clientX, event.clientY]; return; }
    if (event.button !== 0) return;
    if (measureMode) {
      setPointer(event);
      const targets = [...objects.values()];
      if (processMode) targets.push(...processViewport.captureMeshes().map(({ mesh }) => mesh));
      const intersection = raycaster.intersectObjects(targets, true).find(item => item.object.isMesh && !item.object.userData.markerZone && isVisibleInHierarchy(item.object));
      if (intersection) measurement.pick(intersection);
      return;
    }
    if (processMode) {
      if (transformControls.axis || transformControls.dragging) return;
      setPointer(event);
      if (processSnap) {
        if (anchorCandidate) callbacks.applyProcessSnap?.(processSnap, anchorCandidate);
        return;
      }
      const processPoint = processViewport.pickPoint(raycaster);
      if (processPoint) {
        processViewport.selectPoint(processPoint);
        callbacks.selectProcessPoint?.(processPoint);
        if (!processPoint.editable) return;
        const position = processViewport.pointPosition(processPoint.operationId, processPoint.index);
        if (!position) return;
        plane.set(up, -position.z);
        if (!raycaster.ray.intersectPlane(plane, hit)) return;
        dragging = { kind: 'process-point', ...processPoint, start: hit.clone(), position, clientX: event.clientX, clientY: event.clientY, moved: false };
        controls.enabled = false;
        renderer.domElement.setPointerCapture(event.pointerId);
        return;
      }
      const workpieceId = processViewport.pick(raycaster);
      processViewport.select(workpieceId);
      selectedWorkpieceId = workpieceId;
      syncGizmo();
      callbacks.selectWorkpiece?.(workpieceId);
      return;
    }
    updateRotationSnap(event);
    if (transformControls.axis || transformControls.dragging) return;
    setPointer(event);
    if (snapEdit?.instanceId === selectedId) {
      if (snapEdit.pointId === 'center') {
        const intersection = raycaster.intersectObjects([...objects.values()].filter(item => !item.userData.markerZone), true).find(item => item.object.isMesh && !item.object.userData.markerZone && isVisibleInHierarchy(item.object));
        if (intersection) callbacks.moveSnapPoint(selectedId, 'center', intersection.point.toArray());
        return;
      }
      const object = objects.get(selectedId);
      const point = instances.find(item => item.id === selectedId)?.snapPoints?.find(item => item.id === snapEdit.pointId);
      const link = point?.link ? object?.userData.links?.get(point.link) : object;
      if (!object || !point || !link) return;
      const intersections = raycaster.intersectObject(object, true);
      const intersection = intersections.find(item => item.object.isMesh && !item.object.userData.markerZone && isVisibleInHierarchy(item.object) && (!point.link || item.object.userData.meshLink === point.link));
      if (!intersection) return;
      const anchor = pickMeshAnchor(intersection, snapAnchorMode);
      if (!anchor) return;
      link.updateWorldMatrix(true, false);
      callbacks.moveSnapPoint(selectedId, point.id, anchor.applyMatrix4(link.matrixWorld.clone().invert()).toArray());
      return;
    }
    const hits = raycaster.intersectObjects([...objects.values()], true).filter(item => item.object.isMesh && isVisibleInHierarchy(item.object));
    const picked = hits.map(item => {
      let node = item.object;
      while (node && !node.userData.instanceId) node = node.parent;
      return node ? { object: node, intersection: item } : null;
    }).find(Boolean);
    const object = picked?.object;
    selectedId = object?.userData.instanceId || null;
    const link = picked?.intersection.object.userData.meshLink;
    const structure = object?.userData.asset?.urdfSystems;
    if (!moveEnabled && link && (structure?.systems?.length > 1 || structure?.fixedAttachments?.length)) callbacks.selectPart?.({ instanceId: selectedId, link, links: [link], label: link });
    else callbacks.select(selectedId);
    if (!object || !moveEnabled) return;
    if (raycaster.ray.intersectPlane(plane, hit)) {
      dragging = { id: selectedId, start: hit.clone(), position: object.getWorldPosition(new THREE.Vector3()), clientX: event.clientX, clientY: event.clientY, moved: false };
      controls.enabled = false;
      renderer.domElement.setPointerCapture(event.pointerId);
    }
  };
  const onMove = event => {
    if (processMode && processSnap) {
      setPointer(event);
      anchorCandidate = processViewport.hoverAnchor(raycaster, [...objects.values()], processSnap.kind === 'workpiece' ? processSnap.id : null, processSnap.anchor);
      return;
    }
    if (!dragging || transformControls.dragging) return;
    if (!dragging.moved && Math.hypot(event.clientX - dragging.clientX, event.clientY - dragging.clientY) < 3) return;
    dragging.moved = true;
    setPointer(event);
    if (!raycaster.ray.intersectPlane(plane, hit)) return;
    const world = event.shiftKey && (dragging.kind === 'workpiece' || dragging.kind === 'process-point')
      ? dragging.position.clone().add(new THREE.Vector3(0, 0, (dragging.clientY - event.clientY) * 0.005))
      : dragging.position.clone().add(hit.clone().sub(dragging.start));
    if (dragging.kind === 'process-point') {
      dragging.snapCandidate = processViewport.nearbyAnchor(world.toArray(), [...objects.values()]);
      callbacks.moveProcessPoint?.(dragging.operationId, dragging.index, world.toArray());
      return;
    }
    const instance = instances.find(item => item.id === dragging.id);
    const parentObject = instance?.parentId ? objects.get(instance.parentId) : null;
    const parent = instance?.parentLink ? parentObject?.userData.links?.get(instance.parentLink) || parentObject : parentObject;
    const local = parent ? parent.worldToLocal(world) : world;
    callbacks.move(dragging.id, local.toArray());
  };
  const onUp = event => {
    const cancelled = event.type === 'pointercancel';
    if (dragging?.kind === 'process-point') {
      if (!cancelled && dragging.moved && dragging.snapCandidate) callbacks.moveProcessPoint?.(dragging.operationId, dragging.index, dragging.snapCandidate);
      processViewport.clearAnchor();
    } else if (!cancelled && dragging?.moved && dragging.kind !== 'workpiece') callbacks.drop(dragging.id);
    dragging = null;
    controls.enabled = true;
    if (renderer.domElement.hasPointerCapture(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId);
  };
  const onContextMenu = event => {
    if (processMode) return;
    event.preventDefault();
    if (rightPointerStart && Math.hypot(event.clientX - rightPointerStart[0], event.clientY - rightPointerStart[1]) > 4) return;
    setPointer(event);
    const intersection = raycaster.intersectObjects([...objects.values()], true).find(item => item.object.isMesh && isVisibleInHierarchy(item.object));
    let node = intersection?.object;
    while (node && !node.userData.instanceId) node = node.parent;
    if (node) {
      selectedId = node.userData.instanceId;
      callbacks.select(selectedId);
      callbacks.contextMenu?.({ instanceId: selectedId, link: intersection.object.userData.meshLink, x: event.clientX, y: event.clientY });
    } else callbacks.contextMenu?.(null);
  };
  renderer.domElement.addEventListener('pointerdown', onDown);
  renderer.domElement.addEventListener('pointermove', onMove);
  renderer.domElement.addEventListener('pointerup', onUp);
  renderer.domElement.addEventListener('pointercancel', onUp);
  renderer.domElement.addEventListener('contextmenu', onContextMenu);

  const resize = () => {
    const { width, height } = container.getBoundingClientRect();
    camera.aspect = width / Math.max(height, 1);
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  let frame;
  let viewportActive = true;
  let lastSnapUpdate = 0;
  let lastCollisionUpdate = -Infinity;
  const animate = now => {
    frame = requestAnimationFrame(animate);
    // The planner moves joints through trial poses behind the progress overlay.
    if (!viewportActive || callbacks.planning?.()) return;
    callbacks.frame?.(now);
    controls.update();
    viewCube.update();
    updateFlangeMarkers();
    if (collisionReady && now - lastCollisionUpdate >= 100) {
      updateCollisionOverlay();
      lastCollisionUpdate = now;
    }
    const moving = Boolean(dragging?.moved || (transformControls.dragging && transformControls.mode === 'translate'));
    const editingSnap = !processMode && Boolean(snapEdit);
    snapOverlay.setVisible(moving || editingSnap || (processMode && Boolean(processSnap)));
    if (!processMode || now - lastSnapUpdate >= 100) {
      const snapInstances = editingSnap ? instances.filter(instance => instance.id === snapEdit.instanceId) : instances;
      snapOverlay.update(snapInstances, processMode || editingSnap ? null : selectedId, objects);
      lastSnapUpdate = now;
    }
    measurement.update();
    renderer.render(scene, camera);
  };
  animate(performance.now());

  const operationSystemCache = new Map();
  const operationSystem = operation => {
    if (!operationSystemCache.has(operation)) operationSystemCache.set(operation, robotSystemForOperation(operation, instances, [...objects.values()].map(object => object.userData.asset).filter(Boolean)));
    return operationSystemCache.get(operation);
  };
  const operationToolCache = new Map();
  const operationTool = operation => {
    const key = `${operation.id}:${operation.robotId}:${operation.robotSystemId || ''}:${operation.tcpToolId || ''}:${operation.type}:${operation.retractSourceType || ''}`;
    if (operationToolCache.has(key)) return operationToolCache.get(key);
    const robot = objects.get(operation.robotId);
    if (!robot) return null;
    const system = operationSystem(operation);
    if (!system) return null;
    const tcpTools = availableTcpTools(instances, operation.robotId, system);
    const tcp = preferredTcpTool(tcpTools, { ...operation, type: operation.type === 'waiting' || operation.type === 'home' ? 'handling' : operation.type });
    if (operation.tcpToolId && !tcp) return null;
    const flangePoint = instances.find(item => item.id === operation.robotId)?.snapPoints?.find(point => point.id === 'flange') || robot.userData.asset?.metadata?.snapPoints?.find(point => point.id === 'flange');
    const fallbackLink = flangePoint?.link && system.linkNames.includes(flangePoint.link) ? flangePoint.link : defaultToolLink(system, operation.retractSourceType || operation.type);
    const anchor = tcp ? objects.get(tcp.instanceId)?.userData.links?.get(tcp.link) : robot.userData.links?.get(fallbackLink);
    const useFlange = !tcp && flangePoint?.link === fallbackLink;
    let result = anchor ? { anchor, position: tcp?.position || (useFlange ? flangePoint.position : [0, 0, 0]), rotation: tcp?.rotation || (useFlange ? flangePoint.rotation || [0, 0, 0] : [0, 0, 0]), name: tcp?.name || fallbackLink, tcpToolId: tcp?.id || null, tcpInstanceId: tcp?.instanceId || null } : null;
    const mount = tcp && instances.find(item => item.id === tcp.instanceId);
    if (result && mount?.parentId === operation.robotId && !mount.parentLink) {
      const flange = robot.userData.links?.get(robotFlangeLink(system));
      if (flange) {
        anchor.updateWorldMatrix(true, false);
        flange.updateWorldMatrix(true, false);
        const world = anchor.matrixWorld.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(...result.position), new THREE.Quaternion().setFromEuler(new THREE.Euler(...result.rotation, 'ZYX')), new THREE.Vector3(1, 1, 1)));
        const localPosition = new THREE.Vector3();
        const localRotation = new THREE.Quaternion();
        flange.matrixWorld.clone().invert().multiply(world).decompose(localPosition, localRotation, new THREE.Vector3());
        const euler = new THREE.Euler().setFromQuaternion(localRotation, 'ZYX');
        result = { ...result, anchor: flange, position: localPosition.toArray(), rotation: [euler.x, euler.y, euler.z] };
      }
    }
    if (result) operationToolCache.set(key, result);
    return result;
  };
  const fixedCameraPose = operation => {
    if (!isFixedCamera(operation)) return null;
    const camera = operation.camera;
    const assets = [...objects.values()].map(object => object.userData.asset).filter(Boolean);
    const tcp = fixedCameraTcpTools(instances, assets).find(tool => tool.instanceId === camera.fixedInstanceId && tool.id === camera.fixedTcpToolId);
    const link = tcp && objects.get(tcp.instanceId)?.userData.links?.get(tcp.link);
    if (!link) return null;
    link.updateWorldMatrix(true, false);
    const matrix = link.matrixWorld.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(...(tcp.position || [0, 0, 0])), new THREE.Quaternion().setFromEuler(new THREE.Euler(...(tcp.rotation || [0, 0, 0]), 'ZYX')), new THREE.Vector3(1, 1, 1)));
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    matrix.decompose(position, quaternion, new THREE.Vector3());
    const euler = new THREE.Euler().setFromQuaternion(quaternion, 'ZYX');
    return { instanceId: tcp.instanceId, tcpToolId: tcp.id, name: tcp.name, position: position.toArray(), rotation: [euler.x, euler.y, euler.z], quaternion: quaternion.toArray() };
  };
  const flangeFrameFor = (robot, system) => {
    const flange = robot.userData.links?.get(robotFlangeLink(system));
    if (!flange) return null;
    flange.updateWorldMatrix(true, false);
    const normal = flangeFaceDirection(flange).multiplyScalar(flangeAxisSign({ robotId: system.instanceId, robotSystemId: system.id }, instances));
    const frame = new THREE.Group();
    frame.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal.normalize());
    flange.add(frame);
    return frame;
  };
  const flangeDirectionFor = operation => {
    const robot = objects.get(operation.robotId);
    const system = operationSystem(operation);
    const flange = system && robot?.userData.links?.get(robotFlangeLink(system));
    if (!flange) return null;
    flange.updateWorldMatrix(true, false);
    return { position: flange.getWorldPosition(new THREE.Vector3()), direction: flangeFaceDirection(flange).multiplyScalar(flangeAxisSign(operation, instances)).transformDirection(flange.matrixWorld) };
  };
  const syncFlangeMarkers = () => {
    const active = new Set();
    for (const operation of [...processOperations].reverse()) {
      const system = operationSystem(operation);
      if (!system || !objects.has(operation.robotId)) continue;
      const key = `${operation.robotId}:${system.id}`;
      active.add(key);
      if (!flangeMarkers.has(key)) {
        const actual = new THREE.ArrowHelper(up, new THREE.Vector3(), 0.28, '#22c55e', 0.08, 0.045);
        const target = new THREE.ArrowHelper(up, new THREE.Vector3(), 0.24, '#f59e0b', 0.07, 0.04);
        for (const arrow of [actual, target]) {
          arrow.line.material.depthTest = false;
          arrow.cone.material.depthTest = false;
          arrow.renderOrder = 8;
          scene.add(arrow);
        }
        flangeMarkers.set(key, { actual, target });
      }
      flangeMarkers.get(key).operation = operation;
    }
    for (const [key, marker] of flangeMarkers) if (!active.has(key)) {
      for (const arrow of [marker.actual, marker.target]) {
        arrow.traverse(node => { node.geometry?.dispose(); node.material?.dispose(); });
        arrow.removeFromParent();
      }
      flangeMarkers.delete(key);
    }
  };
  let collisionSignature = '';
  const disposeCollisionNode = node => {
    node.traverse(child => { child.geometry?.dispose(); if (Array.isArray(child.material)) child.material.forEach(material => material.dispose()); else child.material?.dispose(); });
    node.removeFromParent();
  };
  const clearCollisionVisuals = () => {
    for (const node of [...collisionRoot.children]) disposeCollisionNode(node);
    collisionVolumes.clear();
    distanceIndicators.clear();
    collisionSignature = '';
  };
  const collisionColor = distanceMm => distanceMm <= 0 ? '#ef4444' : distanceMm <= collisionOptions.warningDistanceMm ? '#f97316' : '#22c55e';
  const movingMeshesFor = operation => {
    const moving = new Set();
    const robot = objects.get(operation.robotId);
    const system = operationSystem(operation);
    if (!robot || !system) return moving;
    const movingLinks = new Set(system.linkNames);
    const instanceById = new Map(instances.map(instance => [instance.id, instance]));
    const mountedOnSystem = instanceId => {
      let current = instanceById.get(instanceId);
      const visited = new Set();
      while (current?.parentId && !visited.has(current.id)) {
        visited.add(current.id);
        if (current.parentId === operation.robotId) return movingLinks.has(current.parentLink);
        current = instanceById.get(current.parentId);
      }
      return false;
    };
    robot.traverse(node => {
      if (!node.isMesh || node.userData.markerZone || !isVisibleInHierarchy(node)) return;
      let owner = node.parent;
      while (owner && owner !== robot && !owner.userData.instanceId) owner = owner.parent;
      if (owner === robot ? movingLinks.has(node.userData.meshLink) : mountedOnSystem(owner?.userData.instanceId)) moving.add(node);
    });
    return moving;
  };
  const collectCollisionEntries = () => {
    const movingMeshes = new Set();
    const systems = new Set();
    for (const operation of processOperations) if (!isFixedCamera(operation) && operation.robotId) {
      const key = `${operation.robotId}:${operation.robotSystemId || ''}`;
      if (systems.has(key)) continue;
      systems.add(key);
      for (const mesh of movingMeshesFor(operation)) movingMeshes.add(mesh);
    }
    const toolMeshes = new Set();
    const toolEntries = [];
    for (const operation of processOperations) {
      if (isFixedCamera(operation) || !operation.robotId) continue;
      const tool = operationTool(operation);
      if (!tool?.anchor) continue;
      tool.anchor.updateWorldMatrix(true, false);
      let count = 0;
      tool.anchor.traverse(node => {
        if (!node.isMesh || node.userData.markerZone || !isVisibleInHierarchy(node)) return;
        toolMeshes.add(node);
        toolEntries.push({ key: `tool:${operation.id}:${node.uuid}`, type: 'tool', operationId: operation.id, name: `${operation.name} 工具头`, mesh: node });
        count += 1;
      });
      if (!count) toolEntries.push({ key: `tool:${operation.id}:anchor`, type: 'tool', operationId: operation.id, name: `${operation.name} 工具头`, anchor: tool.anchor });
    }
    const sceneEntries = [];
    scene.traverse(node => {
      if (!node.isMesh || node.userData.markerZone || !isVisibleInHierarchy(node) || movingMeshes.has(node) || toolMeshes.has(node)) return;
      let parent = node.parent;
      while (parent && parent !== scene && !parent.userData.processViewportRoot && !parent.userData.collisionOverlayRoot) parent = parent.parent;
      if (parent?.userData.processViewportRoot || parent?.userData.collisionOverlayRoot || node.userData.collisionHelper) return;
      let owner = node.parent;
      while (owner && !owner.userData.instanceId) owner = owner.parent;
      const ownerName = instances.find(instance => instance.id === owner?.userData.instanceId)?.name || owner?.userData.instanceId || '场景网格';
      sceneEntries.push({ key: `scene:${node.uuid}`, type: 'target', name: ownerName, mesh: node });
    });
    for (const item of processViewport.collisionMeshes()) sceneEntries.push({ key: `workpiece:${item.mesh.uuid}`, type: 'target', name: item.name, mesh: item.mesh });
    return { sceneEntries, toolEntries };
  };
  const createCollisionVolume = entry => {
    const material = new THREE.MeshBasicMaterial({ color: entry.type === 'tool' ? '#ef4444' : '#2563eb', transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide });
    const visual = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
    visual.userData.collisionHelper = true;
    visual.renderOrder = 7;
    collisionRoot.add(visual);
    const volume = { entry, visual, box: new THREE.Box3(), matrix: new THREE.Matrix4(), geometry: null, inflation: null };
    collisionVolumes.set(entry.key, volume);
    return volume;
  };
  const createDistanceIndicator = operationId => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Array(6).fill(0), 3));
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: '#22c55e', depthTest: false }));
    line.renderOrder = 20;
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 64;
    const texture = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
    sprite.scale.set(0.42, 0.085, 1);
    sprite.renderOrder = 21;
    collisionRoot.add(line);
    collisionRoot.add(sprite);
    const indicator = { line, sprite, canvas, texture, lastText: '' };
    distanceIndicators.set(operationId, indicator);
    return indicator;
  };
  const updateDistanceLabel = (indicator, text, color) => {
    if (indicator.lastText === `${text}:${color}`) return;
    const context = indicator.canvas.getContext('2d');
    context.clearRect(0, 0, indicator.canvas.width, indicator.canvas.height);
    context.fillStyle = `${color}e8`;
    context.roundRect(2, 2, indicator.canvas.width - 4, indicator.canvas.height - 4, 12);
    context.fill();
    context.fillStyle = '#ffffff';
    context.font = 'bold 27px Arial';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(text, indicator.canvas.width / 2, indicator.canvas.height / 2);
    indicator.texture.needsUpdate = true;
    indicator.lastText = `${text}:${color}`;
  };
  function updateCollisionOverlay() {
    if (!processMode || (!collisionOptions.showCollision && !collisionOptions.showDistance)) {
      collisionRoot.visible = false;
      return;
    }
    collisionRoot.visible = true;
    scene.updateMatrixWorld();
    const { sceneEntries, toolEntries } = collisionEntries ||= collectCollisionEntries();
    const entries = [...sceneEntries, ...toolEntries];
    const operationSignature = processOperations.filter(operation => !isFixedCamera(operation) && operation.robotId).map(operation => operation.id).sort().join('|');
    const signature = `${entries.map(entry => entry.key).sort().join('|')}::${operationSignature}`;
    if (signature !== collisionSignature) {
      clearCollisionVisuals();
      for (const entry of entries) createCollisionVolume(entry);
      for (const operation of processOperations) if (!isFixedCamera(operation) && operation.robotId) createDistanceIndicator(operation.id);
      collisionSignature = signature;
    }
    const targetVolumes = [];
    const toolVolumesByOperation = new Map();
    for (const entry of entries) {
      const volume = collisionVolumes.get(entry.key);
      if (!volume) continue;
      const inflation = (entry.type === 'tool' ? collisionOptions.toolInflationMm : collisionOptions.sceneInflationMm) / 1000;
      const box = volume.box;
      if (!entry.mesh) box.setFromCenterAndSize(entry.anchor.getWorldPosition(new THREE.Vector3()), new THREE.Vector3(0.12, 0.12, 0.12)).expandByScalar(inflation);
      else if (volume.geometry !== entry.mesh.geometry || volume.inflation !== inflation || !volume.matrix.equals(entry.mesh.matrixWorld)) {
        if (!entry.mesh.geometry.boundingBox) entry.mesh.geometry.computeBoundingBox();
        box.copy(entry.mesh.geometry.boundingBox).applyMatrix4(entry.mesh.matrixWorld).expandByScalar(inflation);
        volume.geometry = entry.mesh.geometry;
        volume.inflation = inflation;
        volume.matrix.copy(entry.mesh.matrixWorld);
      }
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      volume.visual.position.copy(center);
      volume.visual.scale.copy(size);
      volume.visual.visible = collisionOptions.showCollision;
      if (entry.type === 'target') targetVolumes.push(volume);
      else {
        if (!toolVolumesByOperation.has(entry.operationId)) toolVolumesByOperation.set(entry.operationId, []);
        toolVolumesByOperation.get(entry.operationId).push(volume);
      }
    }
    const targetRisk = new Map(targetVolumes.map(volume => [volume.entry.key, Infinity]));
    for (const operation of processOperations) {
      if (isFixedCamera(operation) || !operation.robotId) continue;
      const tools = toolVolumesByOperation.get(operation.id) || [];
      let nearest = null;
      for (const tool of tools) for (const target of targetVolumes) {
        const distance = aabbGap(tool.box, target.box);
        if (distance < (targetRisk.get(target.entry.key) ?? Infinity)) targetRisk.set(target.entry.key, distance);
        if (!nearest || distance < nearest.distance) nearest = { tool, target, distance };
      }
      const indicator = distanceIndicators.get(operation.id);
      if (!indicator) continue;
      indicator.line.visible = indicator.sprite.visible = Boolean(collisionOptions.showDistance && nearest);
      if (!nearest) continue;
      const points = aabbClosestPoints(nearest.tool.box, nearest.target.box);
      const position = indicator.line.geometry.getAttribute('position');
      position.setXYZ(0, ...points.firstPoint.toArray());
      position.setXYZ(1, ...points.secondPoint.toArray());
      position.needsUpdate = true;
      indicator.line.geometry.computeBoundingSphere();
      indicator.line.material.color.set(collisionColor(nearest.distance * 1000));
      indicator.sprite.position.copy(points.firstPoint).lerp(points.secondPoint, 0.5);
      const distanceMm = nearest.distance * 1000;
      const color = collisionColor(distanceMm);
      updateDistanceLabel(indicator, `${operation.name} ${distanceMm.toFixed(1)} mm`, color);
      for (const tool of tools) tool.visual.material.color.set('#ef4444');
    }
    for (const target of targetVolumes) {
      const distanceMm = (targetRisk.get(target.entry.key) ?? Infinity) * 1000;
      target.visual.material.color.set(distanceMm <= collisionOptions.warningDistanceMm ? collisionColor(distanceMm) : '#2563eb');
    }
  }
  collisionReady = true;
  function updateFlangeMarkers() {
    for (const marker of flangeMarkers.values()) {
      const pose = processMode && flangeDirectionFor(marker.operation);
      marker.actual.visible = marker.target.visible = Boolean(pose);
      if (!pose) continue;
      marker.actual.position.copy(pose.position);
      marker.actual.setDirection(pose.direction);
      marker.target.position.copy(pose.position).add(new THREE.Vector3(0.12, 0, 0));
      marker.target.setDirection(coneDirectionFor(pose.direction, flangePlanningOrientation(marker.operation, instances).angleDeg));
    }
  }

  return {
    setGridVisible(visible) { grid.visible = visible; },
    setActive(active) { viewportActive = active; if (active) resize(); },
    setProcess(process, display) {
      if (display) processViewport.setDisplay(display);
      const changed = currentProcess?.operations !== process?.operations;
      if (changed || currentProcess?.workpieces !== process?.workpieces || currentProcess?.tasks !== process?.tasks) collisionEntries = null;
      currentProcess = process;
      processOperations = process?.operations || [];
      collisionOptions = collisionSettings(process);
      if (changed) { operationSystemCache.clear(); operationToolCache.clear(); }
      if (processMode) {
        const assets = [...objects.values()].map(object => object.userData.asset).filter(Boolean);
        processViewport.update(process, assets);
        if (changed) syncFlangeMarkers();
        if (processMoveEnabled) syncGizmo();
      }
    },
    setCollisionSettings(settings) { collisionOptions = collisionSettings({ collision: settings }); collisionRoot.visible = processMode && (collisionOptions.showCollision || collisionOptions.showDistance); },
    processFlangeWorldDirection(operation) { return flangeDirectionFor(operation)?.direction.toArray() || null; },
    processFixedCameraTcpPose(operation) { return fixedCameraPose(operation); },
    setProcessWorkpiecePosition(id, position) { processViewport.setWorkpiecePosition(id, position); if (processMoveEnabled && selectedWorkpieceId === id) syncGizmo(); },
    setProcessWorkpiecePose(id, part) { processViewport.setWorkpiecePose(id, part); },
    setProcessActivePointPosition(id, position) { processViewport.setActivePointPosition(id, position); },
    processToolWorldPosition(operation, seedValues = null) {
      const tool = operationTool(operation);
      if (!tool) return null;
      const restored = [];
      if (seedValues) for (const [instanceId, object] of objects) for (const [name, joint] of object.userData.joints || []) {
        const value = seedValues[`${instanceId}:${name}`];
        if (value === undefined) continue;
        restored.push({ joint, position: joint.motion.position.clone(), quaternion: joint.motion.quaternion.clone() });
        if (joint.type === 'prismatic') joint.motion.position.copy(joint.axis).multiplyScalar(value);
        else if (joint.type !== 'fixed') joint.motion.quaternion.setFromAxisAngle(joint.axis, value);
      }
      try {
        tool.anchor.updateWorldMatrix(true, false);
        return new THREE.Vector3(...tool.position).applyMatrix4(tool.anchor.matrixWorld).toArray();
      } finally {
        for (const { joint, position, quaternion } of restored) { joint.motion.position.copy(position); joint.motion.quaternion.copy(quaternion); }
        if (restored.length) tool.anchor.updateWorldMatrix(true, false);
      }
    },
    captureProcessCamera(operation, trajectory, workpiecePositions = []) {
      if (operation.type !== 'camera' || !trajectory?.points?.length) return null;
      if (!processMode) processViewport.update(currentProcess);
      try {
        trajectory.axes.forEach((axis, index) => {
          const joint = objects.get(axis.instanceId)?.userData.joints?.get(axis.jointName);
          if (!joint) return;
          const value = trajectory.points[0][index];
          if (joint.type === 'prismatic') joint.motion.position.copy(joint.axis).multiplyScalar(value);
          else joint.motion.quaternion.setFromAxisAngle(joint.axis, value);
        });
        for (const workpiece of workpiecePositions) processViewport.setWorkpiecePosition(workpiece.id, workpiece.position);
        const position = new THREE.Vector3();
        const quaternion = new THREE.Quaternion();
        if (isFixedCamera(operation)) {
          const pose = fixedCameraPose(operation);
          if (!pose) throw new Error(`${operation.name} 绑定的固定相机 TCP 未加载或已失效`);
          position.set(...pose.position);
          quaternion.fromArray(pose.quaternion);
        } else {
          const configuredTool = operationTool(operation);
          if (!configuredTool) return null;
          configuredTool.anchor.updateWorldMatrix(true, false);
          const toolMatrix = configuredTool.anchor.matrixWorld.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(...configuredTool.position), new THREE.Quaternion().setFromEuler(new THREE.Euler(...configuredTool.rotation, 'ZYX')), new THREE.Vector3(1, 1, 1)));
          toolMatrix.decompose(position, quaternion, new THREE.Vector3());
        }
        const selectedTool = isFixedCamera(operation) ? null : operationTool(operation);
        const cameraInstanceId = isFixedCamera(operation) ? operation.camera.fixedInstanceId : selectedTool?.tcpInstanceId;
        const cameraToolId = isFixedCamera(operation) ? operation.camera.fixedTcpToolId : selectedTool?.tcpToolId;
        const cameraLink = instances.find(item => item.id === cameraInstanceId)?.tcpTools?.find(tool => tool.id === cameraToolId)?.link || null;
        const meshes = [];
        const seenMeshes = new Set();
        scene.traverse(node => {
          if (!node.isMesh || node.userData.markerZone || !isVisibleInHierarchy(node) || seenMeshes.has(node)) return;
          let processVisual = node.parent;
          while (processVisual && processVisual !== scene && !processVisual.userData.processViewportRoot) processVisual = processVisual.parent;
          if (processVisual?.userData.processViewportRoot) return;
          seenMeshes.add(node);
          let owner = node.parent;
          while (owner && !owner.userData.instanceId) owner = owner.parent;
          const ownerId = owner?.userData.instanceId || null;
          if (ownerId === cameraInstanceId && (!cameraLink || node.userData.meshLink === cameraLink)) return;
          const ownerName = instances.find(item => item.id === ownerId)?.name || ownerId || '场景网格';
          meshes.push({ mesh: node, name: `${ownerName} / ${node.userData.meshLink || node.name || '网格'}` });
        });
        meshes.push(...processViewport.captureMeshes());
        scene.updateMatrixWorld(true);
        return capturePointCloud(operation, { position: position.toArray(), quaternion: quaternion.toArray() }, meshes);
      } finally {
        this.setInstances(instances);
        for (const workpiece of workpiecePositions) processViewport.setWorkpiecePosition(workpiece.id, workpiece.position);
      }
    },
    alignedProcessTcpRotation(operation) {
      const robot = objects.get(operation.robotId);
      const system = operationSystem(operation);
      const configuredTool = operationTool(operation);
      if (!robot || !system || !configuredTool?.tcpToolId) return null;
      const flangeFrame = flangeFrameFor(robot, system);
      if (!flangeFrame) return null;
      try {
        flangeFrame.updateWorldMatrix(true, false);
        configuredTool.anchor.updateWorldMatrix(true, false);
        const normal = new THREE.Vector3(0, 0, 1).transformDirection(flangeFrame.matrixWorld).transformDirection(configuredTool.anchor.matrixWorld.clone().invert());
        return { tcpToolId: configuredTool.tcpToolId, instanceId: configuredTool.tcpInstanceId, rotation: alignedTcpEuler(normal, configuredTool.rotation) };
      } finally {
        flangeFrame.removeFromParent();
      }
    },
    setProcessSnap(snap) { processSnap = snap; syncGizmo(); anchorCandidate = null; processViewport.clearAnchor(); renderer.domElement.style.cursor = snap ? 'crosshair' : processMode ? 'grab' : 'default'; },
    selectProcessPoint(point) { processViewport.selectPoint(point); },
    selectWorkpiece(id) { selectedWorkpieceId = id; processViewport.select(id); syncGizmo(); },
    setProcessMoveEnabled(enabled) { processMoveEnabled = enabled; syncGizmo(); },
    setProcessMode(enabled) { processMode = enabled; if (enabled) { processViewport.update(currentProcess); syncFlangeMarkers(); collisionEntries = null; lastCollisionUpdate = -Infinity; } processViewport.setVisible(enabled); collisionRoot.visible = enabled && (collisionOptions.showCollision || collisionOptions.showDistance); renderer.shadowMap.enabled = !enabled; renderer.shadowMap.needsUpdate = true; renderer.setPixelRatio(Math.min(devicePixelRatio, enabled ? 1 : 2)); if (!enabled) plane.set(up, 0); syncGizmo(); renderer.domElement.style.cursor = processSnap ? 'crosshair' : enabled ? 'grab' : 'default'; },
    snapWorkpieceBottom(id) { return processViewport.snapHeight(id, [...objects.values()]); },
    setMeasureMode(mode) { measureMode = mode; syncGizmo(); measurement.setMode(mode); },
    setInstances(nextInstances) {
      renderer.shadowMap.needsUpdate = true;
      instances = nextInstances;
      operationSystemCache.clear();
      operationToolCache.clear();
      collisionEntries = null;
      for (const instance of nextInstances) {
        const object = objects.get(instance.id);
        if (!object) continue;
        const parentObject = instance.parentId ? objects.get(instance.parentId) : null;
        const parent = parentObject ? (instance.parentLink ? parentObject.userData.links?.get(instance.parentLink) || parentObject : parentObject) : content;
        if (parent && object.parent !== parent) parent.add(object);
        object.position.set(...instance.position);
        object.rotation.set(...instance.rotation, 'ZYX');
        if (instance.assetId === MARKER_ASSET_ID) {
          const size = markerSize(instance.markerSize);
          const height = markerHeight(instance);
          const color = markerKind(instance.markerType).color;
          object.userData.markerZone = true;
          for (const child of object.children) {
            if (!child.userData.markerZone && !child.userData.markerOutline) continue;
            child.scale.set(size[0], size[1], height / 0.012);
            child.position.z = instance.markerType === 'interference' ? height / 2 : 0;
            child.material.color.set(child.userData.markerOutline && instance.id === selectedId ? '#ffffff' : color);
          }
        }
        for (const [linkName, mount] of object.userData.linkMounts || []) {
          mount.position.copy(mount.userData.originPosition).add(new THREE.Vector3(...(instance.linkOffsets?.[linkName] || [0, 0, 0])));
          mount.quaternion.copy(mount.userData.originQuaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...(instance.linkRotations?.[linkName] || [0, 0, 0]), 'ZYX')));
        }
        for (const [name, joint] of object.userData.joints || []) {
          const value = Number(instance.jointValues?.[name] || 0);
          if (joint.type === 'prismatic') joint.motion.position.copy(joint.axis).multiplyScalar(value);
          if (joint.type === 'revolute' || joint.type === 'continuous') joint.motion.quaternion.setFromAxisAngle(joint.axis, value);
        }
        const removedLinks = new Set(instance.removedLinks || []);
        for (const [name, link] of object.userData.links || []) link.visible = !removedLinks.has(name) && instance.exchangeLinks?.[name] !== false;
        object.traverse(node => {
          if (!node.isMesh) return;
          let parent = node.parent;
          while (parent && parent !== object) {
            if (parent.userData.instanceId) return;
            parent = parent.parent;
          }
          if (node.userData.meshLink) {
            const offset = instance.meshOffsets?.[node.userData.meshLink] || [0, 0, 0];
            node.position.copy(node.userData.originPosition).add(new THREE.Vector3(...offset));
            const rotation = instance.meshRotations?.[node.userData.meshLink] || [0, 0, 0];
            node.quaternion.copy(node.userData.originQuaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation, 'ZYX')));
          }
          const state = instance.state || 'idle';
          const stateColor = node.userData.markerZone ? markerKind(instance.markerType).color : instance.linkColorOverrides?.[node.userData.meshLink]?.[state] || instance.colorOverrides?.[state] || (state === 'idle' ? null : object.userData.states?.[state]);
          node.material.color.copy(stateColor ? new THREE.Color(stateColor) : node.userData.baseColor);
          node.userData.originalMaterial ||= { metalness: node.material.metalness, roughness: node.material.roughness };
          if (!node.userData.markerZone) applyMaterialAppearance(node.material, instance.linkMaterialOverrides?.[node.userData.meshLink]?.[state] || instance.materialOverrides?.[state], node.userData.originalMaterial);
          if (node.material?.emissive) node.material.emissive.set(instance.id === selectedId ? selectedPartLinks ? selectedPartLinks.has(node.userData.meshLink) ? '#824414' : '#000000' : '#304957' : '#000000');
        });
      }
      for (const [id, object] of objects) if (!nextInstances.some(instance => instance.id === id)) { object.removeFromParent(); objects.delete(id); }
      if (processMode) syncFlangeMarkers();
      syncGizmo();
    },
    setPlaybackLinks(visibility) {
      for (const [id, values] of visibility) {
        const instance = instances.find(item => item.id === id);
        for (const [name, visible] of Object.entries(values)) {
          const link = objects.get(id)?.userData.links?.get(name);
          if (link) link.visible = visible && !instance?.removedLinks?.includes(name);
        }
      }
    },
    setProcessJointValues(updates) {
      for (const [instanceId, values] of updates) {
        const object = objects.get(instanceId);
        for (const [name, value] of Object.entries(values)) {
          const joint = object?.userData.joints?.get(name);
          if (!joint) continue;
          if (joint.type === 'prismatic') joint.motion.position.copy(joint.axis).multiplyScalar(value);
          else joint.motion.quaternion.setFromAxisAngle(joint.axis, value);
        }
      }
    },
    async add(instance, asset) {
      const object = await loadAssetGroup(asset, instance.parameters);
      if (!instances.some(item => item.id === instance.id && item.assetId === asset.id)) {
        object.traverse(node => { if (Array.isArray(node.material)) node.material.forEach(material => material.dispose()); else node.material?.dispose(); });
        return;
      }
      const previous = objects.get(instance.id);
      object.userData.instanceId = instance.id;
      object.userData.defaultColor = asset.metadata?.defaultColor || '#89939e';
      object.userData.states = asset.metadata?.states || {};
      object.userData.asset = asset;
      object.userData.parameters = instance.parameters;
      objects.set(instance.id, object);
      content.add(object);
      if (previous) {
        for (const child of instances.filter(item => item.parentId === instance.id)) {
          const childObject = objects.get(child.id);
          const destination = child.parentLink ? object.userData.links?.get(child.parentLink) || object : object;
          if (childObject) destination.add(childObject);
        }
        previous.removeFromParent();
      }
      this.setInstances(instances);
      if (instances.length === 1 && !previous) this.fit();
    },
    select(id, links = null) { selectedId = id; selectedPartLinks = links?.length ? new Set(links) : null; this.setInstances(instances); },
    setMoveEnabled(enabled) {
      moveEnabled = enabled;
      syncGizmo();
      if (!transformControls.enabled) transformControls.axis = null;
      renderer.domElement.style.cursor = snapEdit ? 'crosshair' : enabled ? 'move' : 'default';
    },
    setSnapEdit(edit, mode, tolerancePx) {
      snapEdit = edit;
      snapAnchorMode = mode;
      snapPickTolerancePx = tolerancePx;
      syncGizmo();
      if (!transformControls.enabled) transformControls.axis = null;
      renderer.domElement.style.cursor = edit ? 'crosshair' : moveEnabled ? 'move' : 'default';
    },
    isRootLink(id, link) {
      const data = objects.get(id)?.userData;
      return Boolean(data?.links?.has(link) && !data.linkMounts?.has(link));
    },
    isInsideBranch(id, link, targetId, targetLink) {
      const branch = objects.get(id)?.userData.links?.get(link);
      const object = objects.get(targetId);
      let node = targetLink ? object?.userData.links?.get(targetLink) : object;
      while (node) { if (node === branch) return true; node = node.parent; }
      return false;
    },
    linkWorldMatrix(id, link) {
      const object = objects.get(id);
      const target = link ? object?.userData.links?.get(link) : object;
      if (!target) return null;
      target.updateWorldMatrix(true, false);
      return target.matrixWorld.clone();
    },
    postProcessBase(system) {
      const robot = objects.get(system.instanceId);
      const baseLink = system.baseLink || robot?.userData.asset?.joints?.find(joint => joint.name === system.jointNames[0])?.parent;
      const base = robot?.userData.links?.get(baseLink);
      if (!base) throw new Error('所选机器人缺少可识别的本体基座 link');
      base.updateWorldMatrix(true, false);
      return { baseLink, matrix: base.matrixWorld.toArray() };
    },
    capturePostOperationGeometry(operation, trajectory) {
      const system = operationSystem(operation);
      const robot = objects.get(operation.robotId);
      if (!system || !robot) throw new Error(`${operation.name} 的机器人尚未加载`);
      const { baseLink } = this.postProcessBase(system);
      const base = robot.userData.links.get(baseLink);
      const flange = robot.userData.links.get(robotFlangeLink(system));
      const configuredTool = operationTool(operation);
      if (!flange || !configuredTool) throw new Error(`${operation.name} 缺少有效的法兰或 TCP`);
      const axes = trajectory.axes.map(axis => objects.get(axis.instanceId)?.userData.joints?.get(axis.jointName));
      if (axes.some(axis => !axis)) throw new Error(`${operation.name} 的轨迹关节已失效`);
      const tool = new THREE.Group();
      tool.position.set(...configuredTool.position);
      tool.rotation.set(...configuredTool.rotation, 'ZYX');
      configuredTool.anchor.add(tool);
      let flangeFrame = null;
      try {
        if (!configuredTool.tcpToolId) {
          flangeFrame = flangeFrameFor(robot, system);
          if (!flangeFrame) throw new Error(`${operation.name} 缺少法兰坐标系`);
          flangeFrame.updateWorldMatrix(true, false);
          configuredTool.anchor.updateWorldMatrix(true, false);
          const normal = new THREE.Vector3(0, 0, 1).transformDirection(flangeFrame.matrixWorld).transformDirection(configuredTool.anchor.matrixWorld.clone().invert());
          tool.rotation.set(...alignedTcpEuler(normal, configuredTool.rotation), 'ZYX');
        }
        return { baseLink, flangeDirection: flangeFaceDirection(flange).multiplyScalar(flangeAxisSign(operation, instances)).normalize().toArray(), ...capturePostGeometry({ base, flange, tool, axes, trajectory }) };
      } finally {
        tool.removeFromParent();
        flangeFrame?.removeFromParent();
      }
    },
    async planProcessOperation(operation, points, seedValues = {}, { pointPreview = false, signal, targetSeedValues = [] } = {}) {
      const checkpoint = planningCheckpoint(signal);
      throwIfPlanningAborted(signal);
      if (!processMode) processViewport.update(currentProcess);
      if (operation.type === 'cutting' && operation.includeContourDemo === false && !points.length) throw new Error('轮廓演示已关闭，图纸没有可执行的坡口刀路；请检查坡口标注或开启轮廓演示');
      if (operation.type === 'camera' && !isFixedCamera(operation)) {
        const system = operationSystem(operation);
        const selectedTool = system && preferredTcpTool(availableTcpTools(instances, operation.robotId, system), operation);
        if (selectedTool?.kind !== 'camera') throw new Error(`${operation.name} 的 In-hand 相机需绑定机器人末端的相机 TCP Tool`);
      }
      const robot = objects.get(operation.robotId);
      if (!robot) throw new Error(`${operation.name} 的机器人尚未加载`);
      const system = operationSystem(operation);
      if (!system) throw new Error(`${operation.name} 尚未选择有效的独立机器人系统`);
      const configuredTool = operationTool(operation);
      if (!configuredTool) throw new Error(`${operation.name} 的 TCP Tool 不属于所选机器人系统，或绑定部件不存在`);
      const flangeFrame = flangeFrameFor(robot, system);
      if (!flangeFrame) throw new Error(`${operation.name} 找不到所选机器人的法兰坐标系`);
      const tool = new THREE.Group();
      tool.position.set(...configuredTool.position);
      tool.rotation.set(...configuredTool.rotation, 'ZYX');
      configuredTool.anchor.add(tool);
      if (!configuredTool.tcpToolId) {
        flangeFrame.updateWorldMatrix(true, false);
        configuredTool.anchor.updateWorldMatrix(true, false);
        const normal = new THREE.Vector3(0, 0, 1).transformDirection(flangeFrame.matrixWorld).transformDirection(configuredTool.anchor.matrixWorld.clone().invert());
        tool.rotation.set(...alignedTcpEuler(normal, configuredTool.rotation), 'ZYX');
      }
      const axes = [];
      for (const [instanceId, object] of objects) {
        const asset = object.userData.asset;
        const definitions = asset?.id === RAIL_ASSET_ID ? railJoints(railParameters(object.userData.parameters)) : asset?.id === GANTRY_ASSET_ID ? gantryJoints(gantryParameters(object.userData.parameters)) : asset?.id === HANDLING_GANTRY_ASSET_ID ? handlingGantryJoints(object.userData.parameters) : asset?.joints || [];
        for (const definition of definitions) {
          if (!operationAllowsAxis(operation, system, instanceId, definition.name, instances)) continue;
          const joint = object.userData.joints?.get(definition.name);
          if (!joint || joint.type === 'fixed') continue;
          let node = tool.parent;
          while (node && node !== joint.motion) node = node.parent;
          if (!node) continue;
          axes.push({ instanceId, name: definition.name, ...joint, assetId: asset.id, motionPolicy: asset?.metadata?.motionPolicy, lower: Number.isFinite(definition.lower) ? definition.lower : -Math.PI * 2, upper: Number.isFinite(definition.upper) ? definition.upper : Math.PI * 2, value: Number(seedValues[`${instanceId}:${definition.name}`] ?? instances.find(item => item.id === instanceId)?.jointValues?.[definition.name] ?? 0) });
        }
      }
      if (axes.length < 3) { tool.removeFromParent(); flangeFrame.removeFromParent(); throw new Error(`${operation.name} 的机器人有效关节不足`); }
      const trajectory = [];
      const tcpFrames = [];
      const tcpPositions = [];
      const segments = [];
      let maxTiltRadians = 0;
      const start = axes.map(axis => axis.value);
      const waitLocks = operation.type === 'waiting' ? axes.flatMap((axis, index) => {
        const external = axis.instanceId !== operation.robotId || system.externalJointNames?.includes(axis.name);
        if (!external) return [];
        const offset = operation.externalAxisOffsets?.[`${axis.instanceId}:${axis.name}`] ?? operation.externalAxisOffsets?.[axis.name] ?? 0;
        if (!operation.useExternalAxes && Number(offset) !== 0) throw new Error(`${operation.name} 已关闭外部轴，无法设置 ${axis.name} 偏移`);
        return [{ index, target: waitingAxisTarget(start[index], offset, axis.type, axis.lower, axis.upper), lower: axis.lower, upper: axis.upper }];
      }) : [];
      const targetZSign = flangeTargetZSign(operation, instances);
      const motionStrategy = getProcessStrategy(operation.type);
      const strategyDefaults = motionStrategy?.defaults || {};
      const motionType = operation.type === 'waiting' || operation.type === 'home' ? 'handling' : operation.type;
      const libraryCutting = motionType === 'cutting' && points.every(point => point.processSource === 'cutting-library');
      const flatPickup = operation.type === 'handling' && operation.flatPickup && !operation.ignoreProcessLimits;
      const solvingAxes = position => {
        if (!flatPickup || !operation.railFollow) return axes;
        const { joint, offsetMm } = operation.railFollow;
        return axes.map(axis => {
          if (axis.type !== 'prismatic' || axis.name !== joint) return axis;
          const value = THREE.MathUtils.clamp(position[0] + offsetMm / 1000, axis.lower, axis.upper);
          return { ...axis, value, lower: value, upper: value };
        });
      };
      const cuttingLimits = cuttingPoseLimits(operation);
      const flangeOrientation = flangePlanningOrientation(operation, instances, strategyDefaults.flangeTiltLimitDeg ?? 20);
      const tcpOrientation = tcpPlanningOrientation(operation, strategyDefaults.tcpToleranceDeg ?? 10);
      const defaultTcpTolerance = motionType === 'cutting' ? cuttingLimits.tcpTolerance : motionType === 'handling' ? THREE.MathUtils.degToRad(flangeOrientation.toleranceDeg) : THREE.MathUtils.degToRad(orientationToleranceDeg(operation.tcpToleranceDeg, strategyDefaults.tcpToleranceDeg ?? 10, 180));
      const poseLimits = processPoseLimits(operation, operation.type === 'waiting' ? { tcpTolerance: Math.PI, flangeTilt: Math.PI, tcpTilt: Math.PI } : { tcpTolerance: defaultTcpTolerance, flangeTilt: THREE.MathUtils.degToRad(flangeOrientation.toleranceDeg), tcpTilt: THREE.MathUtils.degToRad(tcpOrientation.toleranceDeg) });
      // Library poses include slope, tangent and roll. A world-down cone would
      // override drawing angles; enforce the full per-point target instead.
      if (flatPickup) poseLimits.tcpTolerance = THREE.MathUtils.degToRad(operation.tcpToleranceDeg ?? 0.5);
      if (libraryCutting) poseLimits.tcpTilt = Math.PI;
      const constrainedAxes = [poseLimits.flangeTilt < Math.PI && '法兰', poseLimits.tcpTilt < Math.PI && 'TCP'].filter(Boolean);
      const routeFailure = constrainedAxes.length ? `避障或${constrainedAxes.join('、')}目标夹角` : '避障';
      const searchConstraint = poseLimits.flangeTilt < Math.PI ? { frame: flangeFrame, angleDeg: flangeOrientation.angleDeg } : poseLimits.tcpTilt < Math.PI ? { frame: tool, angleDeg: tcpOrientation.angleDeg } : null;
      const preferredDirectionForCurrent = (offset = 0) => {
        if (!searchConstraint) return null;
        axes.forEach(axis => {
          if (axis.type === 'prismatic') axis.motion.position.copy(axis.axis).multiplyScalar(axis.value);
          else axis.motion.quaternion.setFromAxisAngle(axis.axis, axis.value);
        });
        searchConstraint.frame.updateWorldMatrix(true, false);
        const direction = new THREE.Vector3(0, 0, 1).transformDirection(searchConstraint.frame.matrixWorld);
        return coneDirectionFor(direction, searchConstraint.angleDeg, offset).toArray();
      };
      const searchOptions = (offset, options) => searchConstraint ? { ...options, preferredDirection: preferredDirectionForCurrent(offset), orientationFrame: searchConstraint.frame, orientationWeight: 0.9, orientationIterations: 70 } : options;
      const safeDistanceMm = motionType === 'handling' ? Math.max(0, Number(operation.safeDistanceMm) || 0) : 0;
      const planningWeight = motionType === 'handling' ? Math.max(0, Math.min(10, Number(operation.planningWeight ?? 1) || 0)) : 1;
      try {
        const pointLimit = libraryCutting ? 100000 : 1000;
        if (points.length > pointLimit) throw new Error(`${operation.name} 超过 ${pointLimit} 个点位，请简化轮廓`);
        for (const [instanceId, object] of objects) for (const [name, joint] of object.userData.joints || []) {
          const value = seedValues[`${instanceId}:${name}`];
          if (!Number.isFinite(value)) continue;
          if (joint.type === 'prismatic') joint.motion.position.copy(joint.axis).multiplyScalar(value);
          else if (joint.type !== 'fixed') joint.motion.quaternion.setFromAxisAngle(joint.axis, value);
        }
        axes.forEach(axis => {
          if (axis.type === 'prismatic') axis.motion.position.copy(axis.axis).multiplyScalar(axis.value);
          else axis.motion.quaternion.setFromAxisAngle(axis.axis, axis.value);
        });
        tool.updateWorldMatrix(true, false);
        flangeFrame.updateWorldMatrix(true, false);
        const initialPosition = tool.getWorldPosition(new THREE.Vector3());
        const envelope = jointEnvelope(axes);
        envelope.check(start);
        const prescribed = !pointPreview && motionStrategy?.planJointPath?.(operation, points, instances, start);
        if (prescribed?.initialLinks) {
          this.setPlaybackLinks(exchangeCandidates(prescribed.initialLinks));
        }
        const movingMeshes = movingMeshesFor(operation);
        const linkNames = new Map(robot.userData.links ? [...robot.userData.links].map(([name, link]) => [link, name]) : []);
        const motionTypes = new Map(robot.userData.joints ? [...robot.userData.joints.values()].map(joint => [joint.motion, joint.type]) : []);
        const linkParents = new Map();
        for (const [link, name] of linkNames) {
          let ancestor = link.parent;
          let moving = false;
          while (ancestor && !linkNames.has(ancestor)) {
            const type = motionTypes.get(ancestor);
            if (type && type !== 'fixed') moving = true;
            ancestor = ancestor.parent;
          }
          if (ancestor) linkParents.set(name, { name: linkNames.get(ancestor), moving });
        }
        const volume = mesh => {
          if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
          const local = mesh.geometry.boundingBox;
          return { mesh, link: robotLinkFor(mesh, linkNames), box: local.clone().applyMatrix4(mesh.matrixWorld), obb: new OBB().fromBox3(local).applyMatrix4(mesh.matrixWorld) };
        };
        const belongsToRobot = mesh => {
          for (let parent = mesh; parent; parent = parent.parent) if (parent === robot) return true;
          return false;
        };
        scene.updateMatrixWorld(true);
        const robotMeshes = new Set(movingMeshes);
        robot.traverse(mesh => {
          if (!mesh.isMesh || mesh.userData.markerZone) return;
          let owner = mesh.parent;
          while (owner && owner !== robot && !owner.userData.instanceId) owner = owner.parent;
          if (owner === robot) robotMeshes.add(mesh);
        });
        const moving = [...robotMeshes].map(mesh => ({ mesh, link: robotLinkFor(mesh, linkNames) }));
        const obstacles = [];
        const activePart = currentProcess?.workpieces?.find(part => part.id === operation.workpieceId);
        const excludedWorkpieceInstances = new Set([operation.workpieceId, activePart?.instanceId, ...instances.filter(item => item.workpieceId && item.workpieceId === operation.workpieceId).map(item => item.id)].filter(Boolean));
        for (const [instanceId, object] of objects) {
          if (excludedWorkpieceInstances.has(instanceId)) continue;
          object.traverse(node => {
            if (node.isMesh && !node.userData.markerZone && isVisibleInHierarchy(node) && !robotMeshes.has(node)) obstacles.push({ ...volume(node), name: `${instances.find(instance => instance.id === instanceId)?.name || instanceId} / ${node.userData.meshLink || node.name || '网格'}`, sameRobot: belongsToRobot(node) });
          });
        }
        for (const item of processViewport.collisionMeshes(operation.workpieceId)) obstacles.push({ ...volume(item.mesh), name: item.name });
        const collisionPairs = new Set();
        const collisionDetail = () => collisionPairs.size ? `（网格确认：${[...collisionPairs].join('；')}）` : '';
        const selfPairs = [];
        for (let first = 0; first < moving.length; first++) for (let second = first + 1; second < moving.length; second++) {
          if (kinematicJointDistance(moving[first].link, moving[second].link, linkParents) > 1) selfPairs.push([first, second]);
        }
        const skipCollisionChecks = operation.ignorePlanningCollisions === true && !pointPreview;
        const clearanceAtCurrentPose = () => {
          // Refresh the robot, including mounted tools and its external-axis ancestors.
          // The static obstacle volumes were captured once at the start of this operation.
          robot.updateWorldMatrix(true, true);
          const current = moving.map(item => volume(item.mesh));
          let clearance = Infinity;
          let collision = false;
          const compare = (first, second) => {
            if (prescribed && (!isVisibleInHierarchy(first.mesh) || !isVisibleInHierarchy(second.mesh))) return;
            const distance = aabbGap(first.box, second.box);
            clearance = Math.min(clearance, distance);
            if (distance === 0 && first.obb.intersectsOBB(second.obb) && meshesIntersect(first.mesh, second.mesh)) {
              collision = true;
              if (collisionPairs.size < 3) collisionPairs.add(`${first.link || '工具网格'} ↔ ${second.name || second.link || '机器人网格'}`);
            }
          };
          for (const item of current) {
            if (!movingMeshes.has(item.mesh)) continue;
            for (const obstacle of obstacles) {
              if (skipCollisionChecks && !obstacle.sameRobot) continue;
              if (obstacle.sameRobot && kinematicJointDistance(item.link, obstacle.link, linkParents) <= 1) continue;
              compare(item, obstacle);
            }
          }
          for (const [first, second] of selfPairs) compare(current[first], current[second]);
          return { collision, clearance: Number.isFinite(clearance) ? clearance : 0.1 };
        };
        if (prescribed?.initialLinks) this.setPlaybackLinks(new Map(Object.entries(prescribed.initialLinks)));
        if (clearanceAtCurrentPose().collision) throw new Error(operation.name + ' 起始姿态干涉' + collisionDetail());
        if (prescribed) {
          if (initialPosition.distanceTo(new THREE.Vector3(...prescribed.initialPosition)) > 1e-5) throw new Error('起点 TCP 与工艺包标定不一致');
          for (const [index, segment] of prescribed.segments.entries()) {
            for (const values of segment) {
              await checkpoint();
              envelope.check(values);
              for (const [axisIndex, axis] of axes.entries()) {
                const value = values[axisIndex];
                if (!Number.isFinite(value) || value < axis.lower || value > axis.upper) throw new Error(operation.name + ' 轴超限 ' + axis.name);
                if (axis.type === 'prismatic') axis.motion.position.copy(axis.axis).multiplyScalar(value);
                else axis.motion.quaternion.setFromAxisAngle(axis.axis, value);
              }
              if (clearanceAtCurrentPose().collision) throw new Error(operation.name + ' 第 ' + (index + 1) + ' 段干涉' + collisionDetail());
            }
            const expected = points[index]?.position || prescribed.initialPosition;
            if (tool.getWorldPosition(new THREE.Vector3()).distanceTo(new THREE.Vector3(...expected)) > 1e-5) throw new Error('工艺包 TCP 与场景标定不一致');
            for (const event of prescribed.linkEvents || []) {
              if (event.index === index) this.setPlaybackLinks(new Map(Object.entries(event.links)));
            }
          }
          return { ...prescribed, version: processTrajectoryVersion,
            axes: axes.map(axis => ({ instanceId: axis.instanceId, jointName: axis.name, type: axis.type })),
            flangeAxisSign: flangeAxisSign(operation, instances), flangeTargetZSign: targetZSign, flangeOrientation, tcpOrientation,
            ignorePlanningCollisions: skipCollisionChecks, ignoreProcessLimits: operation.ignoreProcessLimits === true,
            tcpToleranceDeg: operation.tcpToleranceDeg ?? strategyDefaults.tcpToleranceDeg,
            tcpToolId: configuredTool.tcpToolId, tcpToolName: configuredTool.name };
        }
        const assess = candidate => {
          if (!candidate || !envelope.allows(candidate.values)) return null;
          axes.forEach((axis, axisIndex) => {
            if (axis.type === 'prismatic') axis.motion.position.copy(axis.axis).multiplyScalar(candidate.values[axisIndex]);
            else axis.motion.quaternion.setFromAxisAngle(axis.axis, candidate.values[axisIndex]);
          });
          flangeFrame.updateWorldMatrix(true, false);
          const direction = new THREE.Vector3(0, 0, 1).transformDirection(flangeFrame.matrixWorld);
          tool.updateWorldMatrix(true, false);
          const flangeTilt = orientationDeviation(direction, flangeOrientation.angleDeg);
          const tcpTilt = orientationDeviation(new THREE.Vector3(0, 0, 1).transformDirection(tool.matrixWorld), tcpOrientation.angleDeg);
          return { ...candidate, angularError: motionType === 'handling' && !flatPickup ? poseLimits.flangeTilt < Math.PI ? flangeTilt : 0 : candidate.angularError, flangeTilt, tcpTilt };
        };
        for (let index = 0; index < (operation.type === 'home' && !pointPreview ? 0 : points.length); index++) {
          await checkpoint();
          collisionPairs.clear();
          const pointNumber = (points[index].sourceIndex ?? index) + 1;
          const transit = !flatPickup && !libraryCutting && operation.type !== 'camera' && operation.type !== 'waiting' && isTransitPoint(points[index]);
          const previousValues = index ? axes.map(axis => axis.value) : start;
          // Solve material points from the actual traced predecessor, not from
          // independently selected endpoint branches in this preliminary pass.
          if (!pointPreview && index > 0 && (flatPickup || libraryCutting && cuttingSegmentMode(points[index - 1], points[index]) === 'process')) {
            trajectory.push([...previousValues]);
            tcpPositions.push([...points[index].position]);
            tcpFrames.push([...points[index].tcpQuaternion]);
            continue;
          }
          if (operation.type === 'waiting') for (const lock of waitLocks) {
            axes[lock.index].value = lock.target;
            axes[lock.index].lower = lock.target;
            axes[lock.index].upper = lock.target;
          }
          const targetOrientation = !operation.ignoreProcessLimits && points[index].tcpQuaternion ? new THREE.Quaternion().fromArray(points[index].tcpQuaternion) : null;
          const options = operation.type === 'waiting' ? {} : targetOrientation ? { tolerance: libraryCutting ? 0.0005 : 0.002, preferredDirection: new THREE.Vector3(0, 0, 1).applyQuaternion(targetOrientation).toArray(), ...(!points[index].freeRoll ? { preferredY: new THREE.Vector3(0, 1, 0).applyQuaternion(targetOrientation).toArray() } : {}), orientationFrame: tool, orientationWeight: 0.8, orientationIterations: 90 } : searchConstraint ? { orientationFrame: searchConstraint.frame, orientationWeight: 0.8, orientationIterations: index === 0 ? 60 : 40 } : {};
          if (motionType === 'camera' && robot.userData.asset?.id === HANDLING_GANTRY_ASSET_ID && options.preferredDirection) {
            const baseDirection = new THREE.Vector3(0, 0, 1).transformDirection(robot.matrixWorld);
            const currentDirection = new THREE.Vector3(0, 0, 1).transformDirection(tool.matrixWorld);
            const minimumError = Math.abs(Math.acos(THREE.MathUtils.clamp(currentDirection.dot(baseDirection), -1, 1)) - Math.acos(THREE.MathUtils.clamp(new THREE.Vector3(...options.preferredDirection).dot(baseDirection), -1, 1)));
            if (minimumError > poseLimits.tcpTolerance) throw new Error(`${operation.name} 的相机 TCP 安装朝向无法由 XYZ＋绕 Z 桁架实现，成像方向最小误差 ${(minimumError * 180 / Math.PI).toFixed(1)}°；请在场景搭建中修正相机 TCP 朝向`);
          }
          const acceptable = candidate => candidate && candidate.angularError <= poseLimits.tcpTolerance && candidate.flangeTilt <= poseLimits.flangeTilt && candidate.tcpTilt <= poseLimits.tcpTilt;
          const continuousValues = values => values.map((value, axisIndex) => {
            const axis = axes[axisIndex];
            if (axis.type === 'prismatic') return value;
            return [-1, 0, 1].map(turns => value + turns * Math.PI * 2).filter(equivalent => equivalent >= axis.lower && equivalent <= axis.upper).sort((first, second) => Math.abs(first - previousValues[axisIndex]) - Math.abs(second - previousValues[axisIndex]))[0] ?? value;
          });
          const jointCost = values => {
            const continuous = continuousValues(values);
            const travel = Math.hypot(...continuous.map((value, axisIndex) => (value - previousValues[axisIndex]) / Math.max(axes[axisIndex].upper - axes[axisIndex].lower, 0.001)));
            const limitPenalty = continuous.reduce((total, value, axisIndex) => {
              const axis = axes[axisIndex];
              const margin = Math.min(value - axis.lower, axis.upper - value) / Math.max(axis.upper - axis.lower, 0.001);
              return total + Math.max(0, 0.05 - margin);
            }, 0);
            return travel + limitPenalty;
          };
          const setSeed = values => axes.forEach((axis, axisIndex) => { axis.value = values[axisIndex]; });
          let result = null;
          if (transit) {
            let bestScore = -Infinity;
            let solvedPosition = false;
            let acceptedTilt = false;
            let rejectedOrientation = null;
            let blockedByCollision = false;
            let blockedByClearance = false;
            const targets = transitWaypointTargets(points[index].position);
            const seeds = ikSearchSeeds(axes, previousValues, 18);
            for (let pass = 0; pass < 2 && !result; pass++) {
              for (const target of targets) for (const seed of pass ? seeds.slice(4) : seeds.slice(0, 4)) {
                await checkpoint();
                setSeed(seed);
                const candidate = assess(solvePositionIK(axes, tool, target, searchOptions(0, { tolerance: 0.03 })));
                if (!candidate) continue;
                solvedPosition = true;
                if (candidate.flangeTilt > poseLimits.flangeTilt) { rejectedOrientation ||= `法兰目标夹角偏差 ${(candidate.flangeTilt * 180 / Math.PI).toFixed(1)}°，限值 ${flangeOrientation.toleranceDeg}°`; continue; }
                if (candidate.tcpTilt > poseLimits.tcpTilt) { rejectedOrientation ||= `TCP 目标夹角偏差 ${(candidate.tcpTilt * 180 / Math.PI).toFixed(1)}°，限值 ${tcpOrientation.toleranceDeg}°`; continue; }
                acceptedTilt = true;
                tool.updateWorldMatrix(true, false);
                const actualPosition = tool.getWorldPosition(new THREE.Vector3());
                const { collision, clearance } = clearanceAtCurrentPose();
                if (collision) { blockedByCollision = true; continue; }
                if (!skipCollisionChecks && clearance * 1000 < safeDistanceMm) { blockedByClearance = true; continue; }
                const deviation = actualPosition.distanceTo(new THREE.Vector3(...points[index].position));
                const cappedClearance = Math.min(clearance, 0.1);
                const scoreValue = cappedClearance * planningWeight - deviation * 2 - (poseLimits.flangeTilt < Math.PI ? candidate.flangeTilt * 0.2 : 0) - jointCost(candidate.values) * 0.1;
                if (scoreValue > bestScore) {
                  result = candidate;
                  bestScore = scoreValue;
                }
              }
            }
            if (!result && solvedPosition) {
              if (!acceptedTilt) throw new Error(`${operation.name} 第 ${pointNumber} 个过渡点位${rejectedOrientation || '朝向'}超限`);
              if (blockedByCollision) throw new Error(`${operation.name} 第 ${pointNumber} 个过渡点位的机器人本体或工具头与场景干涉，候选姿态均被碰撞检测排除${collisionDetail()}`);
              if (blockedByClearance) throw new Error(`${operation.name} 第 ${pointNumber} 个过渡点位的最近距离不足 ${safeDistanceMm} mm`);
            }
          } else {
            let bestScore = Infinity;
            let rejected = null;
            let blockedByCollision = false;
            const priorGoals = index === 0 ? targetSeedValues.map(values => axes.map(axis => values[`${axis.instanceId}:${axis.name}`])).filter(envelope.allows) : [];
            const seeds = [...priorGoals, ...ikSearchSeeds(axes, previousValues, motionType === 'handling' ? 22 : 18)];
            for (let attempt = 0; attempt < seeds.length; attempt++) {
              await checkpoint();
              setSeed(seeds[attempt]);
              const attemptOptions = targetOrientation || operation.type === 'waiting' ? options : searchOptions(attempt % 4 * Math.PI / 2, options);
              let candidate = assess(solvePositionIK(solvingAxes(points[index].position), tool, points[index].position, attempt ? { ...attemptOptions, orientationIterations: 70, maxIterations: 220 } : attemptOptions));
              if (!candidate && motionType === 'handling' && !flatPickup) candidate = assess(solvePositionIK(axes, tool, points[index].position, { maxIterations: 240 }));
              if (!candidate) continue;
              if (!acceptable(candidate)) {
                if (!rejected || candidate.angularError + candidate.flangeTilt < rejected.angularError + rejected.flangeTilt) rejected = candidate;
                continue;
              }
              const { collision, clearance } = clearanceAtCurrentPose();
              if (collision && !pointPreview) { blockedByCollision = true; continue; }
              const scoreValue = jointCost(candidate.values) + candidate.angularError * 0.3 + (poseLimits.flangeTilt < Math.PI ? candidate.flangeTilt * 0.15 : 0) - Math.min(clearance, 0.1) * planningWeight;
              if (scoreValue < bestScore) { result = { ...candidate, preserveTurns: attempt < priorGoals.length }; bestScore = scoreValue; }
              if (attempt < priorGoals.length && result) break;
              if (attempt >= 3 && result) break;
            }
            if (!result && rejected) result = rejected;
            if (!result && blockedByCollision) throw new Error(`${operation.name} 第 ${pointNumber} 个点位的机器人本体或工具头与场景干涉，候选姿态均被碰撞检测排除${collisionDetail()}`);
          }
          if (!result) throw new Error(`${operation.name} 第 ${pointNumber} 个${transit ? '过渡' : '工艺'}点位无法逆解（位置误差须小于 ${transit ? '30' : '2'} mm）`);
          if (!transit && (flatPickup || (strategyDefaults.enforceFullPose ?? (operation.type === 'cutting' || operation.type === 'camera'))) && result.angularError > poseLimits.tcpTolerance) throw new Error(`${operation.name} 第 ${pointNumber} 个点位 TCP 姿态误差 ${(result.angularError * 180 / Math.PI).toFixed(1)}°，超过设置的 ${(poseLimits.tcpTolerance * 180 / Math.PI).toFixed(0)}°`);
          if (result.flangeTilt > poseLimits.flangeTilt) throw new Error(`${operation.name} 第 ${pointNumber} 个点位法兰与世界 −Z 的夹角偏离目标 ${(result.flangeTilt * 180 / Math.PI).toFixed(1)}°，超过设置的 ${(poseLimits.flangeTilt * 180 / Math.PI).toFixed(0)}°`);
          if (result.tcpTilt > poseLimits.tcpTilt) throw new Error(`${operation.name} 第 ${pointNumber} 个点位 TCP 与世界 −Z 的夹角偏离目标 ${(result.tcpTilt * 180 / Math.PI).toFixed(1)}°，超过设置的 ${(poseLimits.tcpTilt * 180 / Math.PI).toFixed(0)}°`);
          maxTiltRadians = Math.max(maxTiltRadians, result.flangeTilt);
          axes.forEach((axis, axisIndex) => {
            const value = result.values[axisIndex];
            const equivalents = axis.type === 'prismatic' || result.preserveTurns ? [value] : [-1, 0, 1].map(turns => value + turns * Math.PI * 2).filter(candidate => candidate >= axis.lower && candidate <= axis.upper);
            axis.value = equivalents.sort((first, second) => Math.abs(first - previousValues[axisIndex]) - Math.abs(second - previousValues[axisIndex]))[0] ?? value;
            if (axis.type === 'prismatic') axis.motion.position.copy(axis.axis).multiplyScalar(axis.value);
            else axis.motion.quaternion.setFromAxisAngle(axis.axis, axis.value);
          });
          tool.updateWorldMatrix(true, false);
          envelope.check(axes.map(axis => axis.value));
          if (libraryCutting && targetOrientation && tool.getWorldQuaternion(new THREE.Quaternion()).angleTo(targetOrientation) > poseLimits.tcpTolerance) throw new Error(`${operation.name} 第 ${pointNumber} 个点位的完整 TCP 姿态超出工艺目标误差`);
          if (!pointPreview && clearanceAtCurrentPose().collision) throw new Error(`${operation.name} 第 ${pointNumber} 个点位的机器人本体或工具头与场景干涉，请调整点位或姿态${collisionDetail()}`);
          tcpFrames.push(tool.getWorldQuaternion(new THREE.Quaternion()).toArray());
          tcpPositions.push(tool.getWorldPosition(new THREE.Vector3()).toArray());
          trajectory.push(axes.map(axis => axis.value));
          for (const lock of waitLocks) { axes[lock.index].lower = lock.lower; axes[lock.index].upper = lock.upper; }
        }
        if (pointPreview) return { axes: axes.map(axis => ({ instanceId: axis.instanceId, jointName: axis.name, type: axis.type })), points: trajectory, tcpPositions, tcpFrames, collision: clearanceAtCurrentPose().collision };
        const applyPose = values => {
          axes.forEach((axis, axisIndex) => {
            axis.value = values[axisIndex];
            if (axis.type === 'prismatic') axis.motion.position.copy(axis.axis).multiplyScalar(axis.value);
            else axis.motion.quaternion.setFromAxisAngle(axis.axis, axis.value);
          });
          tool.updateWorldMatrix(true, false);
          flangeFrame.updateWorldMatrix(true, false);
        };
        const inspectPose = (values, enforceOrientation = true) => {
          if (!envelope.allows(values)) return null;
          applyPose(values);
          const tilt = orientationDeviation(new THREE.Vector3(0, 0, 1).transformDirection(flangeFrame.matrixWorld), flangeOrientation.angleDeg);
          const tcpTilt = orientationDeviation(new THREE.Vector3(0, 0, 1).transformDirection(tool.matrixWorld), tcpOrientation.angleDeg);
          if (enforceOrientation && (tilt > poseLimits.flangeTilt || tcpTilt > poseLimits.tcpTilt) || clearanceAtCurrentPose().collision) return null;
          if (enforceOrientation) maxTiltRadians = Math.max(maxTiltRadians, tilt);
          return tool.getWorldPosition(new THREE.Vector3()).toArray();
        };
        const sampleLeg = async (from, to, enforceOrientation) => {
          const samples = jointInterpolation(from, to, axes);
          const positions = [];
          for (const values of samples) {
            await checkpoint();
            const position = inspectPose(values, enforceOrientation);
            if (!position) return null;
            positions.push(position);
          }
          return { samples, positions };
        };
        const safeLeg = async (from, to, enforceOrientation) => {
          const direct = await sampleLeg(from, to, enforceOrientation);
          if (direct) return direct;
          const ranges = envelope.limits;
          try {
            const route = await planRrtConnectAsync(from, to, ranges, values => Boolean(inspectPose(values, enforceOrientation)), { signal, checkpoint, maxIterations: 3000, step: 0.05, project: envelope.project, random: planningRandom([...from, ...to]) });
            const samples = [];
            const positions = [];
            for (let step = 1; step < route.length; step++) {
              const leg = await sampleLeg(route[step - 1], route[step], enforceOrientation);
              if (!leg) return null;
              samples.push(...leg.samples);
              positions.push(...leg.positions);
            }
            return { samples, positions };
          } catch (error) { if (error.name === 'AbortError') throw error; return null; }
        };
        const solveLift = async (seed, target, enforceOrientation) => {
          const seeds = ikSearchSeeds(axes, seed, 18);
          for (const values of seeds) {
            await checkpoint();
            axes.forEach((axis, axisIndex) => { axis.value = values[axisIndex]; });
            const result = assess(solvePositionIK(axes, tool, target, searchOptions(0, { tolerance: 0.025 })));
            if (result && (!enforceOrientation || result.flangeTilt <= poseLimits.flangeTilt && result.tcpTilt <= poseLimits.tcpTilt) && !clearanceAtCurrentPose().collision) return result.values;
          }
          return null;
        };
        const alignSixthAxis = (goal, current) => {
          const alternative = sixthAxisUnwind(goal, axes);
          return alternative && Math.hypot(...alternative.map((value, axisIndex) => value - current[axisIndex])) < Math.hypot(...goal.map((value, axisIndex) => value - current[axisIndex])) ? alternative : goal;
        };
        const segmentTcpPositions = [];
        const planTransit = async (fromValues, targetValues, fromPosition, targetPosition, enforceOrientation, allowLift, preserveGoal = false) => {
          if (enforceOrientation && !inspectPose(fromValues, true)) return null;
          const directGoal = preserveGoal ? targetValues : alignSixthAxis(targetValues, fromValues);
          const direct = await sampleLeg(fromValues, directGoal, enforceOrientation);
          const wristJump = axes.some((axis, axisIndex) => /(?:joint[_-]?[456]|axis[_-]?[456]|j[456])$/i.test(axis.name) && Math.abs(directGoal[axisIndex] - fromValues[axisIndex]) > Math.PI * 0.8);
          if (direct && !wristJump) return { ...direct, goal: directGoal };
          if (allowLift) for (const lift of [0.15, 0.3, 0.5, 0.75]) {
            const via = worldLiftTargets(fromPosition, targetPosition, lift);
            let current = fromValues;
            const samples = [];
            const positions = [];
            let valid = true;
            for (let waypoint = 0; waypoint < via.length; waypoint++) {
              const values = await solveLift(current, via[waypoint], enforceOrientation);
              const leg = values && await safeLeg(current, values, enforceOrientation);
              if (!leg) { valid = false; break; }
              samples.push(...leg.samples);
              positions.push(...leg.positions);
              current = values;
              if (waypoint === 0) {
                const unwound = sixthAxisUnwind(current, axes);
                const release = unwound && await sampleLeg(current, unwound, enforceOrientation);
                if (release) {
                  samples.push(...release.samples);
                  positions.push(...release.positions);
                  current = unwound;
                }
              }
            }
            if (!valid) continue;
            const goal = preserveGoal ? targetValues : alignSixthAxis(targetValues, current);
            const finalLeg = await safeLeg(current, goal, enforceOrientation);
            if (!finalLeg) continue;
            samples.push(...finalLeg.samples);
            positions.push(...finalLeg.positions);
            return { samples, positions, goal };
          }
          if (direct && !wristJump) return { ...direct, goal: directGoal };
          const fallback = await safeLeg(fromValues, directGoal, enforceOrientation);
          return fallback && !wristJump ? { ...fallback, goal: directGoal } : null;
        };
        if (operation.type === 'home') {
          const homeGoal = axes.map(axis => Number(instances.find(item => item.id === axis.instanceId)?.jointValues?.[axis.name] || 0));
          envelope.check(homeGoal);
          const homePosition = (() => { applyPose(homeGoal); return tool.getWorldPosition(new THREE.Vector3()).toArray(); })();
          applyPose(start);
          const route = await planTransit(start, homeGoal, initialPosition.toArray(), homePosition, true, true, true);
          if (!route) throw new Error(`${operation.name} 返回 HOME 的${routeFailure}规划失败，请检查 HOME 轴值、夹角设置及障碍物`);
          trajectory.push(route.goal);
          segments[0] = route.samples;
          segmentTcpPositions[0] = route.positions;
          applyPose(route.goal);
          tcpPositions.push(tool.getWorldPosition(new THREE.Vector3()).toArray());
          tcpFrames.push(tool.getWorldQuaternion(new THREE.Quaternion()).toArray());
        }
        for (let index = operation.type === 'home' ? points.length : 0; index < points.length; index++) {
          await checkpoint();
          const fromValues = index ? trajectory[index - 1] : start;
          const fromPosition = index ? tcpPositions[index - 1] : initialPosition.toArray();
          const librarySegment = libraryCutting ? cuttingSegmentMode(points[index - 1], points[index]) : null;
          if (librarySegment === 'process' || flatPickup && index > 0) {
            let traced;
            try {
              traced = await traceCartesianSegment(points[index - 1], points[index], fromValues, axes, {
                angularTolerance: poseLimits.tcpTolerance,
                yieldControl: checkpoint,
                solve: (target, seed) => {
                  axes.forEach((axis, axisIndex) => { axis.value = seed[axisIndex]; });
                  const quaternion = new THREE.Quaternion().fromArray(target.quaternion);
                  return assess(solvePositionIK(solvingAxes(target.position), tool, target.position, {
                    tolerance: 0.0005, maxIterations: 240, localStep: true, orientationFrame: tool,
                    preferredDirection: new THREE.Vector3(0, 0, 1).applyQuaternion(quaternion).toArray(),
                    preferredY: new THREE.Vector3(0, 1, 0).applyQuaternion(quaternion).toArray(),
                  }));
                },
                inspect: values => {
                  const position = inspectPose(values, true);
                  return position && { position, quaternion: tool.getWorldQuaternion(new THREE.Quaternion()).toArray() };
                },
              });
            } catch (error) {
              if (error.name === 'AbortError') throw error;
              throw new Error(`${operation.name} 第 ${(points[index - 1].sourceIndex ?? index - 1) + 1}→${(points[index].sourceIndex ?? index) + 1} 工艺路径：${error.message}`);
            }
            segments[index] = traced.samples;
            segmentTcpPositions[index] = traced.positions;
            trajectory[index] = traced.goal;
            applyPose(traced.goal);
            tcpPositions[index] = tool.getWorldPosition(new THREE.Vector3()).toArray();
            tcpFrames[index] = tool.getWorldQuaternion(new THREE.Quaternion()).toArray();
            continue;
          }
          if (motionType === 'cutting' && index > 0 && !isTransitPoint(points[index]) && !isTransitPoint(points[index - 1])) {
            const cuttingLeg = await sampleLeg(fromValues, trajectory[index], true);
            if (!cuttingLeg) throw new Error(`${operation.name} 第 ${index}→${index + 1} 切割点之间的${routeFailure}检查失败`);
            segments[index] = cuttingLeg.samples;
            segmentTcpPositions[index] = cuttingLeg.positions;
            continue;
          }
          const transit = usesSingleAxisMotion(axes) || librarySegment === 'rrt' || motionType === 'handling' || isTransitPoint(points[index]) || index > 0 && isTransitPoint(points[index - 1]);
          if (!transit) continue;
          const route = await planTransit(fromValues, trajectory[index], fromPosition, tcpPositions[index], index > 0, true, libraryCutting);
          if (!route) throw new Error(`${operation.name} 第 ${index || 'HOME'}→${index + 1} 点的机械臂${index ? routeFailure : '避障'}规划失败，请调整安全高度、工艺点或场景障碍物`);
          segments[index] = route.samples;
          segmentTcpPositions[index] = route.positions;
          trajectory[index] = route.goal;
          applyPose(route.goal);
          tcpPositions[index] = tool.getWorldPosition(new THREE.Vector3()).toArray();
          tcpFrames[index] = tool.getWorldQuaternion(new THREE.Quaternion()).toArray();
        }
        const retractValues = trajectory.at(-1) ? [...trajectory.at(-1)] : [...start];
        const retractPosition = tcpPositions.at(-1) ? [...tcpPositions.at(-1)] : initialPosition.toArray();
        const shouldReturnHome = operation.type !== 'waiting' && operation.type !== 'home' && operation.returnHome !== false;
        const home = shouldReturnHome ? axes.map(axis => Number(instances.find(item => item.id === axis.instanceId)?.jointValues?.[axis.name] || 0)) : null;
        let homeDistanceMm = 0;
        if (home) {
          envelope.check(home);
          applyPose(home);
          const homePosition = tool.getWorldPosition(new THREE.Vector3()).toArray();
          const homeRoute = await planTransit(trajectory.at(-1), home, tcpPositions.at(-1), homePosition, false, true, true);
          if (!homeRoute) throw new Error(`${operation.name} 返回 HOME 的避障规划失败，请检查 HOME 轴值、障碍物及工艺点位`);
          segments[points.length] = homeRoute.samples;
          segmentTcpPositions[points.length] = homeRoute.positions;
          homeDistanceMm = homeRoute.positions.reduce((total, position, index) => total + new THREE.Vector3(...position).distanceTo(new THREE.Vector3(...(index ? homeRoute.positions[index - 1] : tcpPositions.at(-1)))) * 1000, 0);
        }
        return { version: processTrajectoryVersion, axes: axes.map(axis => ({ instanceId: axis.instanceId, jointName: axis.name, type: axis.type, ...(axis.motionPolicy ? { motionPolicy: axis.motionPolicy } : {}) })), start, home, retractValues, retractPosition, homeDistanceMm, maxTiltDeg: maxTiltRadians * 180 / Math.PI, flangeAxisSign: flangeAxisSign(operation, instances), flangeTargetZSign: targetZSign, flangeOrientation, tcpOrientation, ignorePlanningCollisions: skipCollisionChecks, ignoreProcessLimits: operation.ignoreProcessLimits === true, tcpToleranceDeg: operation.tcpToleranceDeg ?? strategyDefaults.tcpToleranceDeg, initialPosition: initialPosition.toArray(), initialDistanceMm: initialPosition.distanceTo(new THREE.Vector3(...tcpPositions[0])) * 1000, points: trajectory, segments, segmentTcpPositions, tcpFrames, tcpPositions, tcpToolId: configuredTool.tcpToolId, tcpToolName: configuredTool.name };
      } finally {
        tool.removeFromParent();
        flangeFrame.removeFromParent();
        this.setInstances(instances);
      }
    },
    async inspectProcessTrajectories(process, trajectories, { signal } = {}) {
      const checkpoint = planningCheckpoint(signal);
      throwIfPlanningAborted(signal);
      if (!processMode) processViewport.update(process);
      const results = { checkedSamples: 0, fixtureSweepSamples: 0, candidates: [] };
      const collision = collisionSettings(process);
      const sceneInflation = collision.sceneInflationMm / 1000;
      const toolInflation = collision.toolInflationMm / 1000;
      const seen = new Set();
      const virtualParts = new Map(process.workpieces.map(item => [item.id, item]));
      const completedFlips = new Map();
      const toolLinks = new Map();
      const bounds = mesh => {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        return mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
      };
      const orientedBounds = (mesh, expansion = 0) => {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const box = new OBB().fromBox3(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
        box.halfSize.addScalar(expansion);
        return box;
      };
      try {
        for (const operation of process.operations) {
          await checkpoint();
          const trajectory = trajectories[operation.id];
          if (isFixtureFlip(operation) && trajectory?.fixtureFlip) {
            const flip = trajectory.fixtureFlip;
            const fixture = objects.get(flip.instanceId);
            const joint = fixture?.userData.joints?.get(flip.jointName);
            const part = virtualParts.get(operation.workpieceId);
            if (!joint || (!part && !operation.fixtureOnly)) throw new Error('翻面扫掠检查缺少关节或工件');
            this.setInstances(instances);
            const moving = [];
            const receiver = flip.receiverJoint && fixture.userData.joints.get(flip.receiverJoint);
            if (flip.receiverJoint && !receiver) throw new Error('翻面扫掠检查缺少接收面板');
            for (const axis of [joint, receiver].filter(Boolean)) {
              axis.motion.traverse(node => { if (node.isMesh && isVisibleInHierarchy(node)) moving.push(node); });
            }
            if (!operation.fixtureOnly) moving.push(...processViewport.collisionMeshes().filter(item => item.name === `零件 ${part.id}`).map(item => item.mesh));
            const targets = new Map();
            for (const [id, object] of objects) {
              if (id === flip.instanceId) continue;
              object.traverse(node => {
                if (node.isMesh && isVisibleInHierarchy(node) && !node.userData.markerZone && !targets.has(node))
                  targets.set(node, instances.find(item => item.id === id)?.name || id);
              });
            }
            for (const item of processViewport.collisionMeshes(operation.fixtureOnly ? undefined : part.id)) targets.set(item.mesh, item.name);
            const count = Math.max(1, Math.ceil(Math.abs(flip.angle - trajectory.start[0]) / THREE.MathUtils.degToRad(3)));
            for (let sample = 0; sample <= count; sample++) {
              await checkpoint();
              const angle = THREE.MathUtils.lerp(trajectory.start[0], flip.angle, sample / count);
              const fold = receiver ? Math.min(angle, Math.PI - angle) : angle;
              joint.motion.quaternion.setFromAxisAngle(joint.axis, fold);
              if (receiver) receiver.motion.quaternion.setFromAxisAngle(receiver.axis, -fold);
              if (!operation.fixtureOnly) processViewport.setWorkpiecePose(part.id, fixtureWorkpiecePose(part, flip, angle - trajectory.start[0]));
              scene.updateMatrixWorld(true);
              results.checkedSamples++;
              results.fixtureSweepSamples++;
              for (const movingMesh of moving) for (const [targetMesh, name] of targets) {
                if (!bounds(movingMesh).intersectsBox(bounds(targetMesh))
                  || !orientedBounds(movingMesh).intersectsOBB(orientedBounds(targetMesh))
                  || !meshesIntersect(movingMesh, targetMesh)) continue;
                const label = `${operation.name} ${THREE.MathUtils.radToDeg(angle).toFixed(0)}° / ${name}`;
                if (!seen.has(label) && results.candidates.length < 20) { seen.add(label); results.candidates.push(label); }
              }
            }
            if (!operation.fixtureOnly) virtualParts.set(part.id, fixtureWorkpiecePose(part, flip, flip.angle - trajectory.start[0]));
            completedFlips.set(flip.instanceId, Object.fromEntries(trajectory.axes.map((axis, i) => [axis.jointName, trajectory.points.at(-1)[i]])));
            continue;
          }
          const robot = objects.get(operation.robotId);
          if (!trajectory?.points?.length || !robot) continue;
          const system = operationSystem(operation);
          if (!system) continue;
          this.setInstances(instances);
          this.setProcessJointValues(completedFlips);
          this.setPlaybackLinks(toolLinks);
          if (trajectory.initialLinks) this.setPlaybackLinks(exchangeCandidates(trajectory.initialLinks));
          for (const [id, part] of virtualParts) processViewport.setWorkpiecePose(id, part);
          const moving = [];
          const movingLinks = new Set(system.linkNames);
          const instanceById = new Map(instances.map(instance => [instance.id, instance]));
          const mountedOnSystem = instanceId => {
            let current = instanceById.get(instanceId);
            const visited = new Set();
            while (current?.parentId && !visited.has(current.id)) {
              visited.add(current.id);
              if (current.parentId === operation.robotId) return movingLinks.has(current.parentLink);
              current = instanceById.get(current.parentId);
            }
            return false;
          };
          robot.traverse(node => {
            if (!node.isMesh || node.userData.markerZone || !isVisibleInHierarchy(node)) return;
            let owner = node.parent;
            while (owner && owner !== robot && !owner.userData.instanceId) owner = owner.parent;
            if (owner === robot ? movingLinks.has(node.userData.meshLink) : mountedOnSystem(owner?.userData.instanceId)) moving.push(node);
          });
          const linkNames = new Map(robot.userData.links ? [...robot.userData.links].map(([name, link]) => [link, name]) : []);
          const motionTypes = new Map(robot.userData.joints ? [...robot.userData.joints.values()].map(joint => [joint.motion, joint.type]) : []);
          const linkParents = new Map();
          for (const [link, name] of linkNames) {
            let ancestor = link.parent;
            let movingJoint = false;
            while (ancestor && !linkNames.has(ancestor)) {
              const type = motionTypes.get(ancestor);
              if (type && type !== 'fixed') movingJoint = true;
              ancestor = ancestor.parent;
            }
            if (ancestor) linkParents.set(name, { name: linkNames.get(ancestor), moving: movingJoint });
          }
          const selfPairs = [];
          for (let first = 0; first < moving.length; first++) for (let second = first + 1; second < moving.length; second++) {
            if (kinematicJointDistance(robotLinkFor(moving[first], linkNames), robotLinkFor(moving[second], linkNames), linkParents) > 1) selfPairs.push([moving[first], moving[second]]);
          }
          const targets = [];
          const targetMeshes = new Set();
          const activePart = process.workpieces?.find(part => part.id === operation.workpieceId);
          const excludedWorkpieceInstances = new Set([operation.workpieceId, activePart?.instanceId, ...instances.filter(item => item.workpieceId && item.workpieceId === operation.workpieceId).map(item => item.id)].filter(Boolean));
          for (const [id, object] of objects) {
            if (excludedWorkpieceInstances.has(id)) continue;
            object.traverse(node => {
              if (!node.isMesh || node.userData.markerZone || !isVisibleInHierarchy(node) || moving.includes(node) || targetMeshes.has(node)) return;
              targetMeshes.add(node);
              targets.push({ name: instances.find(item => item.id === id)?.name || id, mesh: node, sameRobot: id === operation.robotId });
            });
          }
          targets.push(...processViewport.collisionMeshes(operation.workpieceId));
          const interferenceZones = instances.filter(instance => instance.assetId === MARKER_ASSET_ID && instance.markerType === 'interference').map(instance => ({ id: instance.id, object: objects.get(instance.id), box: objects.get(instance.id) ? new THREE.Box3().setFromObject(objects.get(instance.id)) : null })).filter(zone => zone.box && !zone.box.isEmpty());
          const occupiedInterferenceZones = new Set();
          const path = trajectory.points.flatMap((values, index) => (trajectory.segments?.[index]?.length ? trajectory.segments[index] : [values]).map((sample, sampleIndex) => ({ values: sample, segment: index, label: trajectory.segments?.[index]?.length ? `第 ${index + 1} 点过渡 ${sampleIndex + 1}/${trajectory.segments[index].length}` : `第 ${index + 1} 点` })));
          const stride = trajectory.linkEvents?.length ? 1 : Math.max(1, Math.ceil(path.length / 48));
          const samples = new Set(Array.from({ length: Math.ceil(path.length / stride) }, (_, index) => index * stride));
          samples.add(path.length - 1);
          const poses = [...samples].sort((first, second) => first - second).map(sampleIndex => path[sampleIndex]);
          if (trajectory.home) {
            const homeSamples = trajectory.segments?.[trajectory.points.length];
            if (homeSamples?.length) homeSamples.forEach((values, index) => poses.push({ values, label: `回 HOME ${index + 1}/${homeSamples.length}` }));
            else for (let step = 1; step <= 8; step++) poses.push({ values: trajectory.points.at(-1).map((value, index) => value + (trajectory.home[index] - value) * step / 8), label: `回 HOME ${step}/8` });
          }
          const pendingChanges = [...(trajectory.linkEvents || [])];
          for (const [id, links] of Object.entries(trajectory.initialLinks || {})) toolLinks.set(id, { ...links });
          this.setPlaybackLinks(toolLinks);
          for (const pose of poses) {
            await checkpoint();
            while (pendingChanges.length && pendingChanges[0].index < (pose.segment ?? trajectory.points.length)) {
              for (const [id, links] of Object.entries(pendingChanges.shift().links)) {
                toolLinks.set(id, { ...toolLinks.get(id), ...links });
              }
              this.setPlaybackLinks(toolLinks);
            }
            trajectory.axes.forEach((axis, index) => {
              const joint = objects.get(axis.instanceId)?.userData.joints?.get(axis.jointName);
              if (!joint) return;
              if (joint.type === 'prismatic') joint.motion.position.copy(joint.axis).multiplyScalar(pose.values[index]);
              else joint.motion.quaternion.setFromAxisAngle(joint.axis, pose.values[index]);
            });
            scene.updateMatrixWorld(true);
            results.checkedSamples++;
            const targetBounds = targets.map(target => ({ ...target, box: bounds(target.mesh).expandByScalar(sceneInflation), oriented: orientedBounds(target.mesh, sceneInflation) }));
            for (const movingMesh of moving) {
              if (!isVisibleInHierarchy(movingMesh)) continue;
              const movingBox = bounds(movingMesh).expandByScalar(toolInflation);
              const movingOriented = orientedBounds(movingMesh, toolInflation);
              for (const target of targetBounds) {
                if (!isVisibleInHierarchy(target.mesh)) continue;
                if (target.sameRobot && kinematicJointDistance(robotLinkFor(movingMesh, linkNames), robotLinkFor(target.mesh, linkNames), linkParents) <= 1) continue;
                if (!movingBox.intersectsBox(target.box) || !movingOriented.intersectsOBB(target.oriented)) continue;
                const label = `${operation.name} ${pose.label} / ${target.name}`;
                if (!seen.has(label) && results.candidates.length < 20) { seen.add(label); results.candidates.push(label); }
              }
              for (const zone of interferenceZones) if (movingBox.intersectsBox(zone.box)) occupiedInterferenceZones.add(zone.id);
            }
            for (const [first, second] of selfPairs) {
              if (!isVisibleInHierarchy(first) || !isVisibleInHierarchy(second)) continue;
              if (!bounds(first).intersectsBox(bounds(second)) || !orientedBounds(first).intersectsOBB(orientedBounds(second)) || !meshesIntersect(first, second)) continue;
              const label = `${operation.name} ${pose.label} / 机械臂本体 ${first.userData.meshLink} ↔ ${second.userData.meshLink}`;
              if (!seen.has(label) && results.candidates.length < 20) { seen.add(label); results.candidates.push(label); }
            }
          }
          trajectory.interferenceZoneIds = [...occupiedInterferenceZones];
          if (operation.type === 'handling' && virtualParts.has(operation.workpieceId)) {
            const part = virtualParts.get(operation.workpieceId);
            const pickup = trajectory.tcpPositions?.[1] || operation.pickup;
            const place = trajectory.tcpPositions?.[4] || operation.place;
            virtualParts.set(part.id, { ...part, position: part.position.map((value, axis) => value + (place?.[axis] || 0) - (pickup?.[axis] || 0)) });
          }
        }
        return results;
      } finally {
        this.setInstances(instances);
        for (const workpiece of process.workpieces) processViewport.setWorkpiecePose(workpiece.id, workpiece);
      }
    },
    setTransformMode(mode) {
      transformMode = mode;
      if (!snapEdit && !processMode) {
        transformControls.setMode(mode);
        transformControls.setSpace(mode === 'rotate' ? 'local' : 'world');
      }
    },
    fit() {
      const box = new THREE.Box3().setFromObject(content);
      if (processMode) box.union(processViewport.bounds());
      if (box.isEmpty()) return;
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3()).length();
      controls.target.copy(center);
      camera.position.copy(center.clone().add(new THREE.Vector3(size * 0.8, -size * 0.8, size * 0.65)));
      camera.near = Math.max(0.01, size / 10000);
      camera.far = Math.max(1000, size * 100);
      camera.updateProjectionMatrix();
      controls.update();
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('keydown', updateRotationSnap);
      window.removeEventListener('keyup', updateRotationSnap);
      window.removeEventListener('blur', clearRotationSnap);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerup', onUp);
      renderer.domElement.removeEventListener('pointercancel', onUp);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      transformControls.dispose(); controls.dispose(); renderer.dispose(); container.removeChild(renderer.domElement);
      snapOverlay.dispose();
      measurement.dispose();
      viewCube.dispose();
      processViewport.dispose();
      clearCollisionVisuals();
      collisionRoot.removeFromParent();
      for (const marker of flangeMarkers.values()) for (const arrow of [marker.actual, marker.target]) {
        arrow.traverse(node => { node.geometry?.dispose(); node.material?.dispose(); });
        arrow.removeFromParent();
      }
      flangeMarkers.clear();
    },
  };
}
