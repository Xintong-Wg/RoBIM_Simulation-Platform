import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Box, ChevronRight, Crosshair, Download, FilePlus2, FolderOpen, Grid2X2, Move, Pencil, Plus, RotateCw, Save, Search, Shield, Trash2, Upload, X } from 'lucide-react';
import { createViewport } from './scene.js';
import { InspectorPanel } from './InspectorPanel.jsx';
import { SceneHierarchy } from './SceneHierarchy.jsx';
import { ModelSimplifier } from './ModelSimplifier.jsx';
import { ProcessInspector, ProcessTaskTree } from './ProcessPanel.jsx';
import { ProcessLog } from './ProcessLog.jsx';
import { TcpEditorDialog } from './TcpEditorDialog.jsx';
import { buildProcessReport } from './processReport.js';
import { advancePlaybackClock, collisionSettings, editablePointField, emptyProcess, handlingWorkpiecePositionAtTime, hasStaleActiveTrajectories, isFixedCamera, operationJointSampleAtTime, operationPointSteps, operationPoints, operationSegmentWeights, processTrajectoryVersion, resetStation, selectedOperations, tickStation } from './processSimulation.js';
import { RAIL_ASSET_ID, railJoints, railParameters, railSnapPoints } from '../parametricRail.js';
import { GANTRY_ASSET_ID, gantryJoints, gantryParameters, gantrySnapPoints } from '../parametricGantry.js';

const emptyScene = () => ({ id: crypto.randomUUID(), name: '未命名场景', description: '', instances: [], updatedAt: null });
const makeInstance = asset => ({ id: crypto.randomUUID().slice(0, 8), assetId: asset.id, name: asset.name, parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], parameters: asset.id === RAIL_ASSET_ID ? railParameters() : asset.id === GANTRY_ASSET_ID ? gantryParameters() : undefined, jointValues: {}, state: 'idle', snapDefaultsVersion: 1, snapPoints: structuredClone(asset.id === RAIL_ASSET_ID ? railSnapPoints() : asset.id === GANTRY_ASSET_ID ? gantrySnapPoints() : asset.metadata?.snapPoints || []) });

function withRobotBaseSnaps(scene, assets) {
  return { ...scene, instances: scene.instances.map(instance => {
    const asset = assets.find(item => item.id === instance.assetId);
    const snapPoints = instance.snapPoints || [];
    const flange = snapPoints.find(point => point.id === 'flange');
    const originalFlange = asset?.id === 'abb-irb4600-40-255' ? [1.58, 0, 1.765] : asset?.id === 'abb-irb6740-310-280' ? [1.7825, 0, 2.205] : null;
    const needsFlangeLink = flange && !flange.link && originalFlange && flange.position?.every((value, index) => Math.abs(value - originalFlange[index]) < 0.0001);
    const basePoint = asset?.metadata?.snapPoints?.find(point => point.id === 'base-mount');
    const needsBase = !instance.snapDefaultsVersion && basePoint && !snapPoints.some(point => point.id === basePoint.id);
    if (!needsFlangeLink && !needsBase) return instance;
    const updatedPoints = snapPoints.map(point => point === flange && needsFlangeLink ? { ...point, link: 'flange', position: [0, 0, 0] } : point);
    return { ...instance, snapDefaultsVersion: 1, snapPoints: needsBase ? [structuredClone(basePoint), ...updatedPoints] : updatedPoints };
  }) };
}

async function api(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `请求失败：${response.status}`);
  }
  return response;
}

function instanceMatrix(instance, instances, seen = new Set()) {
  if (!instance || seen.has(instance.id)) return new THREE.Matrix4();
  seen.add(instance.id);
  const position = new THREE.Vector3(...instance.position);
  const rotation = new THREE.Euler(...instance.rotation, 'ZYX');
  const local = new THREE.Matrix4().compose(position, new THREE.Quaternion().setFromEuler(rotation), new THREE.Vector3(1, 1, 1));
  const parent = instances.find(item => item.id === instance.parentId);
  return parent ? instanceMatrix(parent, instances, seen).multiply(local) : local;
}

function isDescendant(candidateId, parentId, instances) {
  let current = instances.find(item => item.id === candidateId);
  const visited = new Set();
  while (current?.parentId && !visited.has(current.id)) {
    if (current.parentId === parentId) return true;
    visited.add(current.id);
    current = instances.find(item => item.id === current.parentId);
  }
  return false;
}

function snapInstance(instances, id, viewport, threshold = 1.2) {
  const moving = instances.find(item => item.id === id);
  if (!moving?.snapPoints?.length) return instances;
  let match = null;
  for (const target of instances) {
    if (target.id === id || isDescendant(target.id, id, instances)) continue;
    for (const targetPoint of target.snapPoints || []) {
      const targetMatrix = viewport?.linkWorldMatrix(target.id, targetPoint.link) || instanceMatrix(target, instances);
      const targetWorld = new THREE.Vector3(...targetPoint.position).applyMatrix4(targetMatrix);
      for (const movingPoint of moving.snapPoints) {
        const movingMatrix = viewport?.linkWorldMatrix(moving.id, movingPoint.link) || instanceMatrix(moving, instances);
        const movingWorld = new THREE.Vector3(...movingPoint.position).applyMatrix4(movingMatrix);
        const distance = targetWorld.distanceTo(movingWorld);
        if (distance < threshold && (!match || distance < match.distance)) match = { target, targetPoint, targetMatrix, movingWorld, distance };
      }
    }
  }
  if (!match) return instances;
  const movingRoot = viewport?.linkWorldMatrix(moving.id) || instanceMatrix(moving, instances);
  const movingOffset = match.movingWorld.applyMatrix4(movingRoot.clone().invert());
  const parentPosition = new THREE.Vector3();
  const parentRotation = new THREE.Quaternion();
  match.targetMatrix.decompose(parentPosition, parentRotation, new THREE.Vector3());
  const worldRotation = new THREE.Quaternion();
  movingRoot.decompose(new THREE.Vector3(), worldRotation, new THREE.Vector3());
  const localRotation = parentRotation.invert().multiply(worldRotation);
  const localEuler = new THREE.Euler().setFromQuaternion(localRotation, 'ZYX');
  const position = new THREE.Vector3(...match.targetPoint.position).sub(movingOffset.applyQuaternion(localRotation)).toArray();
  return instances.map(item => item.id === id ? { ...item, parentId: match.target.id, parentLink: match.targetPoint.link || null, position, rotation: [localEuler.x, localEuler.y, localEuler.z] } : item);
}

function withoutInstance(instances, id, viewport) {
  return instances.filter(item => item.id !== id).map(item => {
    if (item.parentId !== id) return item;
    const world = viewport?.linkWorldMatrix(item.id) || instanceMatrix(item, instances);
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    world.decompose(position, quaternion, new THREE.Vector3());
    const rotation = new THREE.Euler().setFromQuaternion(quaternion, 'ZYX');
    return { ...item, parentId: null, parentLink: null, position: position.toArray(), rotation: [rotation.x, rotation.y, rotation.z] };
  });
}

export default function App() {
  const [assets, setAssets] = useState([]);
  const [scenes, setScenes] = useState([]);
  const [scene, setScene] = useState(emptyScene);
  const [selectedId, setSelectedId] = useState(null);
  const [transformMode, setTransformMode] = useState('translate');
  const [moveEnabled, setMoveEnabled] = useState(false);
  const [measureMode, setMeasureMode] = useState(null);
  const [measureDistance, setMeasureDistance] = useState(null);
  const [snapEdit, setSnapEdit] = useState(null);
  const [snapAnchorMode, setSnapAnchorMode] = useState('center');
  const [snapPickTolerancePx, setSnapPickTolerancePx] = useState(18);
  const [query, setQuery] = useState('');
  const [activeTab, setActiveTab] = useState('assets');
  const [workspaceTab, setWorkspaceTab] = useState('scene');
  const [processSelection, setProcessSelection] = useState(null);
  const [processSnap, setProcessSnap] = useState(null);
  const [processPoint, setProcessPoint] = useState(null);
  const [processLogs, setProcessLogs] = useState([]);
  const [tcpContextMenu, setTcpContextMenu] = useState(null);
  const [tcpEditor, setTcpEditor] = useState(null);
  const [mobilePanel, setMobilePanel] = useState(null);
  const [inspectorTab, setInspectorTab] = useState('properties');
  const [showImport, setShowImport] = useState(false);
  const [projectToDelete, setProjectToDelete] = useState(null);
  const [projectToEdit, setProjectToEdit] = useState(null);
  const [projectDetails, setProjectDetails] = useState({ name: '', description: '' });
  const [assetToDelete, setAssetToDelete] = useState(null);
  const [importFiles, setImportFiles] = useState([]);
  const [importName, setImportName] = useState('');
  const [importUnit, setImportUnit] = useState('mm');
  const [simulationSpeed, setSimulationSpeed] = useState(1);
  const [collisionDialogOpen, setCollisionDialogOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [libraryPath, setLibraryPath] = useState('');
  const [assetPath, setAssetPath] = useState('');
  const [projectPath, setProjectPath] = useState('');
  const viewportElement = useRef(null);
  const viewport = useRef(null);
  const sceneRef = useRef(scene);
  const workspaceTabRef = useRef(workspaceTab);
  const playbackFractionRef = useRef(0);
  const playbackPoseRef = useRef(null);
  const playbackClockRef = useRef({ remainder: 0, pending: 0, committed: {}, lastTime: null, state: 'idle', sceneId: null });
  const simulationSpeedRef = useRef(simulationSpeed);
  const assetsRef = useRef(assets);
  const loaded = useRef(new Map());
  const lastStationStatus = useRef('');
  sceneRef.current = scene;
  workspaceTabRef.current = workspaceTab;
  assetsRef.current = assets;
  simulationSpeedRef.current = simulationSpeed;
  const selected = scene.instances.find(instance => instance.id === selectedId);
  const selectedAsset = assets.find(asset => asset.id === selected?.assetId);
  const collision = collisionSettings(scene.process);
  const updateCollision = patch => setScene(current => ({ ...current, process: { ...(current.process || emptyProcess()), collision: { ...collisionSettings(current.process), ...patch } } }));
  const syncFixedCameraPoses = () => {
    if (!sceneRef.current.process?.operations?.some(isFixedCamera)) return;
    setScene(current => {
      if (!current.process?.operations?.some(isFixedCamera)) return current;
      let changed = false;
      const operations = current.process.operations.map(operation => {
        if (!isFixedCamera(operation)) return operation;
        const pose = viewport.current?.processFixedCameraTcpPose(operation);
        if (!pose) return operation;
        const samePosition = operation.camera.position?.every((value, index) => Math.abs(value - pose.position[index]) < 1e-7);
        const sameRotation = operation.camera.rotation?.every((value, index) => Math.abs(value - pose.rotation[index]) < 1e-7);
        if (samePosition && sameRotation) return operation;
        changed = true;
        return { ...operation, camera: { ...operation.camera, position: pose.position, rotation: pose.rotation } };
      });
      return changed ? { ...current, process: { ...current.process, operations, trajectories: {}, station: resetStation() } } : current;
    });
  };

  useEffect(() => {
    api('/api/bootstrap').then(response => response.json()).then(data => {
      setAssets(data.assets);
      const savedScenes = data.scenes.map(item => withRobotBaseSnaps(item, data.assets));
      setScenes(savedScenes);
      setLibraryPath(data.libraryPath);
      setAssetPath(data.assetPath);
      setProjectPath(data.projectPath);
      setSnapPickTolerancePx(data.snapPickTolerancePx || 18);
      if (savedScenes.length) setScene(savedScenes.sort((first, second) => String(second.updatedAt).localeCompare(String(first.updatedAt)))[0]);
    }).catch(error => setNotice(error.message));
  }, []);

  useEffect(() => {
    const instance = createViewport(viewportElement.current, {
      frame: now => playbackPoseRef.current?.(now),
      select: setSelectedId,
      contextMenu: setTcpContextMenu,
      measure: setMeasureDistance,
      move: (id, position) => setScene(current => ({ ...current, instances: current.instances.map(item => item.id === id ? { ...item, position } : item) })),
      transform: (id, position, rotation) => setScene(current => ({ ...current, instances: current.instances.map(item => item.id === id ? { ...item, position, rotation } : item) })),
      drop: id => setScene(current => ({ ...current, instances: snapInstance(current.instances, id, viewport.current) })),
      moveSnapPoint: (id, pointId, position) => setScene(current => ({ ...current, instances: current.instances.map(item => item.id === id ? { ...item, snapPoints: item.snapPoints.map(point => point.id === pointId ? { ...point, position: position.map(value => Number(value.toFixed(4))) } : point) } : item) })),
      selectWorkpiece: id => setProcessSelection(id ? { type: 'part', id } : null),
      selectProcessPoint: point => { setProcessPoint(point); const workpieceId = sceneRef.current.process?.operations.find(item => item.id === point.operationId)?.workpieceId; if (workpieceId) setProcessSelection({ type: 'part', id: workpieceId }); },
      moveWorkpiece: (id, position) => setScene(current => ({ ...current, process: { ...(current.process || emptyProcess()), workpieces: (current.process?.workpieces || []).map(item => item.id === id ? { ...item, position } : item), trajectories: {}, station: resetStation() } })),
      moveProcessPoint: (operationId, index, position) => setScene(current => ({ ...current, process: { ...current.process, operations: current.process.operations.map(item => {
        const field = item.id === operationId && editablePointField(item, index);
        return field ? { ...item, [field]: position } : item;
      }), trajectories: {}, station: resetStation() } })),
      applyProcessSnap: (snap, position) => {
        setScene(current => ({ ...current, process: { ...current.process, workpieces: snap.kind === 'workpiece' ? current.process.workpieces.map(item => item.id === snap.id ? { ...item, position } : item) : current.process.workpieces, operations: snap.kind === 'point' ? current.process.operations.map(item => {
          const field = item.id === snap.operationId && editablePointField(item, snap.index);
          return field ? { ...item, [field]: position } : item;
        }) : current.process.operations, trajectories: {}, station: resetStation() } }));
        setProcessSnap(null);
      },
    });
    viewport.current = instance;
    return () => instance.dispose();
  }, []);

  useEffect(() => {
    viewport.current?.setInstances(scene.instances);
    syncFixedCameraPoses();
    for (const instance of scene.instances) {
      const signature = instance.assetId === RAIL_ASSET_ID ? JSON.stringify(railParameters(instance.parameters)) : instance.assetId === GANTRY_ASSET_ID ? JSON.stringify(gantryParameters(instance.parameters)) : instance.assetId;
      if (loaded.current.get(instance.id) === signature) continue;
      const asset = assets.find(item => item.id === instance.assetId);
      if (!asset) continue;
      loaded.current.set(instance.id, signature);
      viewport.current?.add(instance, asset).then(syncFixedCameraPoses).catch(error => { loaded.current.delete(instance.id); setNotice(error.message); });
    }
    for (const id of loaded.current.keys()) if (!scene.instances.some(instance => instance.id === id)) loaded.current.delete(id);
  }, [scene.instances, assets]);
  useEffect(() => viewport.current?.select(selectedId), [selectedId]);
  useEffect(() => viewport.current?.setProcess(scene.process), [scene.process]);
  useEffect(() => {
    if (!['running', 'paused'].includes(scene.process?.station?.state)) return;
    if (!hasStaleActiveTrajectories(scene.process)) return;
    setScene(current => ({ ...current, process: { ...current.process, trajectories: {}, station: resetStation() } }));
    setNotice('当前运行轨迹版本已失效，请重新启动工序规划');
  }, [scene.process]);
  useEffect(() => {
    viewport.current?.setProcessMode(workspaceTab === 'process');
    if (workspaceTab !== 'process') viewport.current?.setInstances(sceneRef.current.instances);
  }, [workspaceTab]);
  useEffect(() => viewport.current?.setProcessSnap(workspaceTab === 'process' ? processSnap : null), [workspaceTab, processSnap]);
  useEffect(() => {
    const cancel = event => { if (event.key === 'Escape') setProcessSnap(null); };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, []);
  useEffect(() => viewport.current?.selectProcessPoint(processPoint), [processPoint]);
  useEffect(() => viewport.current?.selectWorkpiece(processSelection?.type === 'part' ? processSelection.id : null), [processSelection]);
  useEffect(() => setProcessSelection(null), [scene.id]);
  useEffect(() => {
    if (workspaceTab !== 'process') return;
    setProcessLogs(current => [...current, { id: crypto.randomUUID(), timestamp: Date.now(), section: '仿真场景', level: 'info', message: `已进入项目「${scene.name}」的工艺仿真场景。展开日志并生成报告以检查当前配置。` }].slice(-200));
  }, [workspaceTab, scene.id]);
  useEffect(() => {
    if (workspaceTab !== 'process') return;
    const station = scene.process?.station;
    const signature = `${scene.id}:${station?.state || 'idle'}:${(station?.active || []).join(',')}:${(station?.completed || []).join(',')}`;
    if (signature === lastStationStatus.current) return;
    lastStationStatus.current = signature;
    if (!station || station.state === 'idle') return;
    const active = scene.process.operations.filter(item => station.active?.includes(item.id)).map(item => item.name);
    const message = station.state === 'running' ? `状态机运行中：${active.join('、')}。区域锁：${active.length ? scene.process.operations.filter(item => station.active.includes(item.id)).map(item => item.zone || 'shared').join('、') : '无'}。` : station.state === 'complete' ? '全部工序执行完成。' : station.state === 'paused' ? '仿真已暂停，关节保持当前位置。' : '状态机等待前置工序或资源释放。';
    setProcessLogs(current => [...current, { id: crypto.randomUUID(), timestamp: Date.now(), section: '状态机', level: station.state === 'blocked' ? 'warning' : 'info', message }].slice(-200));
  }, [scene.process?.station?.state, scene.process?.station?.active, scene.process?.station?.completed, scene.id, workspaceTab]);
  const applyPlaybackPose = (process, fraction = 0) => {
    if (workspaceTab !== 'process') return;
    if (!process?.station || process.station.state === 'idle') { viewport.current?.setInstances(sceneRef.current.instances); return; }
    const updates = new Map();
    const carrying = [];
    const applyValues = (trajectory, values) => {
      if (!values) return;
      trajectory.axes.forEach((axis, index) => {
        if (!updates.has(axis.instanceId)) updates.set(axis.instanceId, {});
        updates.get(axis.instanceId)[axis.jointName] = values[index];
      });
    };
    for (const id of process.station.completed || []) {
      const trajectory = process.trajectories?.[id];
      if (trajectory) applyValues(trajectory, trajectory.home || trajectory.points.at(-1));
    }
    for (const operation of process.operations) {
      if (!process.station.active?.includes(operation.id)) continue;
      const trajectory = process.trajectories?.[operation.id];
      if (!trajectory) continue;
      const sampleTime = (process.station.elapsed?.[operation.id] || 0) + fraction;
      const values = operationJointSampleAtTime(operation, process, trajectory, sampleTime);
      const workpiecePosition = handlingWorkpiecePositionAtTime(operation, process, trajectory, sampleTime);
      if (workpiecePosition) carrying.push({ operation, fallback: workpiecePosition });
      applyValues(trajectory, values);
    }
    if (updates.size) viewport.current?.setProcessJointValues(updates);
    const toolPositions = new Map();
    for (const operation of process.operations) {
      if (!process.station.active?.includes(operation.id)) continue;
      const toolPosition = viewport.current?.processToolWorldPosition(operation);
      if (toolPosition) {
        toolPositions.set(operation.id, toolPosition);
        viewport.current?.setProcessActivePointPosition(operation.id, toolPosition);
      }
    }
    for (const { operation, fallback } of carrying) {
      const toolPosition = toolPositions.get(operation.id);
      const workpiece = process.workpieces.find(item => item.id === operation.workpieceId);
      const position = toolPosition && workpiece ? workpiece.position.map((value, index) => value + toolPosition[index] - operation.pickup[index]) : fallback;
      viewport.current?.setProcessWorkpiecePosition(operation.workpieceId, position);
    }
  };
  playbackPoseRef.current = now => {
    const currentScene = sceneRef.current;
    const process = currentScene.process;
    const state = process?.station?.state || 'idle';
    let clock = playbackClockRef.current;
    if (clock.sceneId !== currentScene.id || state === 'idle') {
      playbackClockRef.current = { remainder: 0, pending: 0, committed: { ...process?.station?.elapsed }, lastTime: now, state, sceneId: currentScene.id };
      playbackFractionRef.current = 0;
      return;
    }
    if (state !== 'running' || workspaceTabRef.current !== 'process') {
      clock.lastTime = now;
      clock.state = state;
      return;
    }
    const delta = clock.state === 'running' ? now - clock.lastTime : 0;
    const advanced = advancePlaybackClock(clock, process.station.elapsed || {}, delta, simulationSpeedRef.current);
    playbackClockRef.current = { ...advanced.clock, lastTime: now, state, sceneId: currentScene.id };
    playbackFractionRef.current = advanced.fraction;
    if (advanced.due) setScene(current => {
      let next = current.process;
      for (let index = 0; index < advanced.due && next?.station?.state === 'running'; index++) next = tickStation(next);
      return next === current.process ? current : { ...current, process: next };
    });
    applyPlaybackPose(process, advanced.fraction);
  };
  useEffect(() => { if (scene.process?.station?.state !== 'running') applyPlaybackPose(scene.process, playbackFractionRef.current); }, [scene.process, workspaceTab]);
  useEffect(() => viewport.current?.setTransformMode(transformMode), [transformMode]);
  useEffect(() => viewport.current?.setMoveEnabled(moveEnabled), [moveEnabled]);
  useEffect(() => viewport.current?.setMeasureMode(measureMode), [measureMode]);
  useEffect(() => viewport.current?.setSnapEdit(inspectorTab === 'snaps' && snapEdit?.instanceId === selectedId ? snapEdit : null, snapAnchorMode, snapPickTolerancePx), [inspectorTab, snapEdit, selectedId, snapAnchorMode, snapPickTolerancePx]);
  useEffect(() => {
    if (snapEdit && (snapEdit.instanceId !== selectedId || !selected?.snapPoints?.some(point => point.id === snapEdit.pointId))) setSnapEdit(null);
  }, [selectedId, selected?.snapPoints, snapEdit]);

  const updateInstance = (id, patch) => setScene(current => {
    if (patch.parentId && isDescendant(patch.parentId, id, current.instances)) return current;
    const instance = current.instances.find(item => item.id === id);
    let nextPatch = patch;
    if (instance && patch.parentId !== undefined && patch.parentId !== instance.parentId) {
      const world = viewport.current?.linkWorldMatrix(id) || instanceMatrix(instance, current.instances);
      const parent = patch.parentId ? viewport.current?.linkWorldMatrix(patch.parentId, patch.parentLink) || instanceMatrix(current.instances.find(item => item.id === patch.parentId), current.instances) : new THREE.Matrix4();
      const local = parent.clone().invert().multiply(world);
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      local.decompose(position, quaternion, new THREE.Vector3());
      const rotation = new THREE.Euler().setFromQuaternion(quaternion, 'ZYX');
      nextPatch = { ...patch, position: position.toArray(), rotation: [rotation.x, rotation.y, rotation.z] };
    }
    const invalidatesProcess = ['tcpTools', 'activeTcpId', 'flangeAxisSigns', 'flangeWorldZSigns', 'parentId', 'parentLink', 'position', 'rotation', 'jointValues'].some(key => Object.hasOwn(patch, key));
    return { ...current, instances: current.instances.map(item => item.id === id ? { ...item, ...nextPatch } : item), process: invalidatesProcess && current.process ? { ...current.process, trajectories: {}, station: resetStation() } : current.process };
  });
  const updateRailParameters = (id, patch) => setScene(current => {
    const rail = current.instances.find(item => item.id === id);
    if (!rail) return current;
    const parameters = railParameters({ ...rail.parameters, ...patch });
    const joints = railJoints(parameters);
    const oldCount = railParameters(rail.parameters).baseCount;
    const existingPoints = rail.snapPoints || railSnapPoints(rail.parameters);
    const snapPoints = [
      ...existingPoints.filter(point => !point.link || !/^base_[1-3]$/.test(point.link) || Number(point.link.split('_')[1]) <= parameters.baseCount),
      ...railSnapPoints(parameters).filter(point => Number(point.link.split('_')[1]) > oldCount),
    ];
    const jointValues = Object.fromEntries(joints.map((joint, index) => [joint.name, Math.max(joint.lower, Math.min(0, rail.jointValues?.[joint.name] ?? -parameters.lengthMm / 1000 * index / parameters.baseCount))]));
    return { ...current, instances: current.instances.map(item => {
      if (item.id === id) return { ...item, parameters, snapPoints, jointValues };
      if (item.parentId !== id || !item.parentLink || Number(item.parentLink.split('_')[1]) <= parameters.baseCount) return item;
      const world = viewport.current?.linkWorldMatrix(item.id) || instanceMatrix(item, current.instances);
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      world.decompose(position, quaternion, new THREE.Vector3());
      const rotation = new THREE.Euler().setFromQuaternion(quaternion, 'ZYX');
      return { ...item, parentId: null, parentLink: null, position: position.toArray(), rotation: [rotation.x, rotation.y, rotation.z] };
    }) };
  });
  const updateGantryParameters = (id, patch) => setScene(current => ({ ...current, instances: current.instances.map(item => {
    if (item.id !== id) return item;
    const parameters = gantryParameters({ ...item.parameters, ...patch });
    const jointValues = Object.fromEntries(gantryJoints(parameters).map(joint => [joint.name, Math.max(joint.lower, Math.min(joint.upper, item.jointValues?.[joint.name] || 0))]));
    return { ...item, parameters, jointValues };
  }) }));
  const addAsset = asset => {
    const instance = makeInstance(asset);
    setScene(current => ({ ...current, instances: [...current.instances, instance] }));
    setSelectedId(instance.id);
  };
  const save = async () => {
    try {
      const response = await api(`/api/scenes/${scene.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sceneRef.current) });
      const saved = await response.json();
      setScene(saved);
      setScenes(current => [saved, ...current.filter(item => item.id !== saved.id)]);
      setNotice('场景已保存到资源库');
    } catch (error) { setNotice(error.message); }
  };
  const exportAll = async () => {
    try {
      const response = await api(`/api/scenes/${scene.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sceneRef.current) });
      const saved = await response.json();
      setScenes(current => [saved, ...current.filter(item => item.id !== saved.id)]);
      const result = await api(`/api/export/${scene.id}`, { method: 'POST' });
      const { downloadUrl } = await result.json();
      const anchor = document.createElement('a');
      anchor.href = downloadUrl;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setNotice('整场景 URDF 已导出');
    } catch (error) { setNotice(error.message); }
  };
  const importAsset = async event => {
    event.preventDefault();
    if (!importFiles.length) return;
    const form = new FormData();
    for (const file of importFiles) form.append('files', file);
    form.append('name', importName);
    form.append('unit', importUnit);
    try {
      const response = await api('/api/assets', { method: 'POST', body: form });
      const asset = await response.json();
      setAssets(current => [...current, asset]);
      setShowImport(false); setImportFiles([]); setImportName('');
      setNotice(`已导入 ${asset.name}`);
    } catch (error) { setNotice(error.message); }
  };
  const removeInstance = id => {
    setScene(current => ({ ...current, instances: withoutInstance(current.instances, id, viewport.current) }));
    if (selectedId === id) setSelectedId(null);
  };
  const duplicateInstance = id => {
    const originals = sceneRef.current.instances;
    const source = originals.find(item => item.id === id);
    if (!source) return;
    const descendants = originals.filter(item => item.id === id || isDescendant(item.id, id, originals));
    const ids = new Map(descendants.map(item => [item.id, crypto.randomUUID().slice(0, 8)]));
    const world = viewport.current?.linkWorldMatrix(id) || instanceMatrix(source, originals);
    const worldPosition = new THREE.Vector3();
    const worldQuaternion = new THREE.Quaternion();
    world.decompose(worldPosition, worldQuaternion, new THREE.Vector3());
    const worldRotation = new THREE.Euler().setFromQuaternion(worldQuaternion, 'ZYX');
    const copies = descendants.map(item => {
      const copy = structuredClone(item);
      copy.id = ids.get(item.id);
      copy.name = `${item.name} 副本`;
      copy.parentId = ids.get(item.parentId) || item.parentId;
      if (item.id === id) {
        copy.parentId = null;
        copy.parentLink = null;
        copy.position = [worldPosition.x + 0.5, worldPosition.y, worldPosition.z];
        copy.rotation = [worldRotation.x, worldRotation.y, worldRotation.z];
      }
      return copy;
    });
    setScene(current => ({ ...current, instances: [...current.instances, ...copies] }));
    setSelectedId(ids.get(id));
    setNotice(`已复制「${source.name}」${copies.length > 1 ? `及 ${copies.length - 1} 个子组件` : ''}`);
  };
  const deleteAsset = async () => {
    const item = assetToDelete;
    if (!item) return;
    if (sceneRef.current.instances.some(instance => instance.assetId === item.id)) {
      setNotice('此资源仍在当前场景中，请先移除相关组件');
      setAssetToDelete(null);
      return;
    }
    try {
      await api(`/api/assets/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      setAssets(current => current.filter(asset => asset.id !== item.id));
      setAssetToDelete(null);
      setNotice(`设备资源「${item.name}」已删除`);
    } catch (error) { setNotice(error.message); setAssetToDelete(null); }
  };
  const deleteProject = async () => {
    const item = projectToDelete;
    if (!item) return;
    try {
      await api(`/api/scenes/${item.id}`, { method: 'DELETE' });
      setScenes(current => current.filter(saved => saved.id !== item.id));
      if (sceneRef.current.id === item.id) { setScene(emptyScene()); setSelectedId(null); }
      setProjectToDelete(null);
      setNotice(`项目「${item.name}」已删除`);
    } catch (error) { setNotice(error.message); }
  };
  const openProjectEditor = item => {
    setProjectToEdit(item);
    setProjectDetails({ name: item.name || '', description: item.description || '' });
  };
  const saveProjectDetails = async event => {
    event.preventDefault();
    const name = projectDetails.name.trim();
    const description = projectDetails.description.trim();
    if (!name) { setNotice('请输入项目名称'); return; }
    const stored = scenes.find(item => item.id === projectToEdit.id);
    try {
      if (stored) {
        const response = await api(`/api/scenes/${stored.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...stored, name, description }) });
        const updated = await response.json();
        setScenes(current => [updated, ...current.filter(item => item.id !== updated.id)]);
        if (sceneRef.current.id === updated.id) setScene(current => ({ ...current, name: updated.name, description: updated.description, updatedAt: updated.updatedAt }));
      } else if (sceneRef.current.id === projectToEdit.id) {
        setScene(current => ({ ...current, name, description }));
      }
      setProjectToEdit(null);
      setNotice(stored ? '项目信息已更新' : '项目信息已修改，保存后加入项目库');
    } catch (error) { setNotice(error.message); }
  };
  const addSnapPoint = link => {
    if (!selected) return;
    const id = crypto.randomUUID().slice(0, 8);
    updateInstance(selected.id, { snapPoints: [...(selected.snapPoints || []), { id, name: `吸附点 ${(selected.snapPoints || []).length + 1}`, link, position: [0, 0, 0], rotation: [0, 0, 0] }] });
    setSnapEdit({ instanceId: selected.id, pointId: id });
  };
  const changeSnapPoint = (pointId, patch) => {
    const point = selected?.snapPoints?.find(item => item.id === pointId);
    if (!point) return;
    if (patch.link !== undefined && patch.link !== point.link) {
      const source = viewport.current?.linkWorldMatrix(selected.id, point.link);
      const destination = viewport.current?.linkWorldMatrix(selected.id, patch.link);
      if (source && destination) patch.position = new THREE.Vector3(...point.position).applyMatrix4(source).applyMatrix4(destination.invert()).toArray();
    }
    updateInstance(selected.id, { snapPoints: selected.snapPoints.map(item => item.id === pointId ? { ...item, ...patch } : item) });
  };
  const visibleAssets = useMemo(() => assets.filter(asset => asset.name.toLowerCase().includes(query.toLowerCase())), [assets, query]);

  const appendProcessReport = entries => setProcessLogs(current => [...current, ...entries.map(entry => ({ ...entry, id: crypto.randomUUID(), timestamp: Date.now() }))].slice(-200));
  const alignProcessTcp = operation => {
    const alignment = viewport.current?.alignedProcessTcpRotation(operation);
    const instance = sceneRef.current.instances.find(item => item.id === alignment?.instanceId);
    if (!instance) { setNotice('请先选择已加载且配置了 TCP Tool 的机器人'); return; }
    updateInstance(instance.id, { tcpTools: instance.tcpTools.map(tool => tool.id === alignment.tcpToolId ? { ...tool, rotation: alignment.rotation } : tool) });
    setNotice('TCP +Z 已对齐法兰面正方向；请重新启动工序生成轨迹');
  };
  const evaluateProcess = operationIds => {
    const currentScene = sceneRef.current;
    const process = currentScene.process || emptyProcess();
    let planningProcess = process;
    const trajectories = {};
    const reachability = [];
    const seedValues = {};
    const enabled = selectedOperations(process).filter(operation => !operationIds || operationIds.includes(operation.id));
    for (const operation of enabled) {
      try {
        if (!isFixedCamera(operation) && !operation.robotId) throw new Error('未指定执行机器人');
        const fixedPose = isFixedCamera(operation) ? viewport.current.processFixedCameraTcpPose(operation) : null;
        if (isFixedCamera(operation) && !fixedPose) throw new Error(`${operation.name} 绑定的场景相机 TCP 未加载或已失效`);
        const planningOperation = fixedPose ? { ...operation, camera: { ...operation.camera, position: fixedPose.position, rotation: fixedPose.rotation } } : operation;
        const points = operationPoints(planningOperation, planningProcess);
        if (!points.length) throw new Error('没有有效工艺点位');
        const trajectory = fixedPose ? { version: processTrajectoryVersion, axes: [], start: [], points: [[]], segments: [], tcpFrames: [fixedPose.quaternion], home: null, initialDistanceMm: 0, homeDistanceMm: 0, tcpToolId: fixedPose.tcpToolId, tcpToolName: fixedPose.name, fixedInstanceId: fixedPose.instanceId } : viewport.current.planProcessOperation(operation, points, seedValues);
        if (operation.type === 'camera') trajectory.cameraResult = viewport.current.captureProcessCamera(operation, trajectory, planningProcess.workpieces);
        trajectory.segmentWeights = operationSegmentWeights(planningOperation, planningProcess, trajectory);
        trajectory.steps = operationPointSteps(planningOperation, planningProcess, trajectory);
        trajectories[operation.id] = trajectory;
        trajectory.axes.forEach((axis, index) => { seedValues[`${axis.instanceId}:${axis.jointName}`] = (trajectory.home || trajectory.points.at(-1))[index]; });
        if (operation.type === 'handling') planningProcess = { ...planningProcess, workpieces: planningProcess.workpieces.map(item => item.id === operation.workpieceId ? { ...item, position: item.position.map((value, axis) => value + (operation.place?.[axis] || 0) - (operation.pickup?.[axis] || 0)) } : item) };
        reachability.push({ name: operation.name, pointCount: points.length, axisCount: trajectory.axes.length, tcpToolName: trajectory.tcpToolName, maxTiltDeg: trajectory.maxTiltDeg, flangeTargetZSign: trajectory.flangeTargetZSign, cameraResult: trajectory.cameraResult, fixedCamera: isFixedCamera(operation) });
      } catch (error) { reachability.push({ name: operation.name, error: error.message }); }
    }
    let interference = { checkedSamples: 0, candidates: [] };
    try { interference = viewport.current.inspectProcessTrajectories({ ...process, operations: enabled }, trajectories); }
    catch (error) { interference.error = error.message; }
    applyPlaybackPose(process);
    appendProcessReport(buildProcessReport(currentScene, assetsRef.current, reachability, interference));
    return { trajectories, reachability };
  };

  return <div className="app-shell">
    <header className="topbar">
      <div className="brand"><img className="brand-icon" src="/brand/robim-simulation-logo.png" alt="RoBIM Logo" /><div className="brand-copy"><strong>RoBIM_Simulation Platform</strong></div></div>
      <nav className="workspace-tabs" aria-label="工作区"><button className={workspaceTab === 'scene' ? 'active' : ''} onClick={() => setWorkspaceTab('scene')}>场景搭建</button><button className={workspaceTab === 'simplify' ? 'active' : ''} onClick={() => setWorkspaceTab('simplify')}>模型简化</button><button className={workspaceTab === 'process' ? 'active' : ''} onClick={() => setWorkspaceTab('process')}>工艺仿真</button></nav>
      {workspaceTab !== 'simplify' && <><div className="header-divider" />
      <div className="scene-heading"><span>{workspaceTab === 'process' ? '当前项目' : '场景文件'}</span>{workspaceTab === 'process' ? <strong>{scene.name}</strong> : <input value={scene.name} onChange={event => setScene(current => ({ ...current, name: event.target.value }))} aria-label="场景名称" />}</div>{workspaceTab === 'scene' && <button className="project-heading-edit" title="编辑项目名称与描述" aria-label="编辑项目名称与描述" onClick={() => openProjectEditor(scene)}><Pencil size={15} /></button>}
      <div className="header-actions">{workspaceTab === 'scene' && <button className="ghost-button" onClick={() => { setScene(emptyScene()); setSelectedId(null); setMoveEnabled(false); setSnapEdit(null); }}><FilePlus2 size={16} /> 新建</button>}<button className="ghost-button" onClick={save}><Save size={16} /> 保存</button>{workspaceTab === 'scene' && <button className="accent-button" onClick={exportAll}><Download size={16} /> 导出整场景 URDF</button>}</div></>}
    </header>
    <div className={`workspace ${workspaceTab === 'process' ? 'process-mode' : ''}`} hidden={workspaceTab === 'simplify'}>
      {workspaceTab === 'process' && <ProcessTaskTree scene={scene} selection={processSelection} onSelect={setProcessSelection} onChange={change => setScene(current => ({ ...current, process: typeof change === 'function' ? change(current.process || emptyProcess()) : change }))} onNotice={setNotice} onItemDeleted={() => { setProcessPoint(null); setProcessSnap(null); }} />}
      <aside className={`library-panel ${mobilePanel === 'library' ? 'mobile-open' : ''}`} hidden={workspaceTab === 'process'}>
        <div className="panel-top"><div className="panel-title"><FolderOpen size={17} /> {activeTab === 'assets' ? '设备资源库' : '项目库'}</div>{activeTab === 'assets' && <button className="icon-button" title="导入设备资源" onClick={() => setShowImport(true)}><Plus size={18} /></button>}</div>
        <div className="tabs"><button className={activeTab === 'assets' ? 'active' : ''} onClick={() => setActiveTab('assets')}>设备资源库 <b>{assets.length}</b></button><button className={activeTab === 'scenes' ? 'active' : ''} onClick={() => setActiveTab('scenes')}>项目库 <b>{scenes.length}</b></button></div>
        {activeTab === 'assets' ? <><div className="search-field"><Search size={15} /><input placeholder="搜索设备资源" value={query} onChange={event => setQuery(event.target.value)} /></div><div className="library-list">{visibleAssets.map(asset => <div className="asset-card-wrap" key={asset.id}><button className="asset-card" onClick={() => addAsset(asset)} draggable onDragStart={event => event.dataTransfer.setData('assetId', asset.id)}><span className="asset-icon"><Box size={23} /></span><span className="asset-info"><strong>{asset.name}</strong><small>{asset.kind === 'parametric-rail' ? '参数化 URDF · 1–3 个底座' : `${asset.urdf ? 'URDF 总成' : '网格模型'} · ${asset.files.filter(file => /\.stl$/i.test(file)).length} 个网格`}</small></span><Plus size={16} className="asset-plus" /></button><button className="asset-card-delete" title={`删除资源 ${asset.name}`} aria-label={`删除资源 ${asset.name}`} onClick={() => setAssetToDelete(asset)}><Trash2 size={14} /></button></div>)}</div></> : <div className="library-list scenes-list">{scenes.map(item => <div key={item.id} className="scene-card-wrap"><button className="scene-card" onClick={() => { setScene(item); setSelectedId(null); setMoveEnabled(false); setSnapEdit(null); }}><Grid2X2 size={19} /><span><strong>{item.name}</strong>{item.description && <small className="scene-card-description" title={item.description}>{item.description}</small>}<small>{item.instances.length} 个组件 · {new Date(item.updatedAt).toLocaleString('zh-CN')}</small></span><ChevronRight size={15} /></button><button className="scene-card-edit" title={`编辑项目 ${item.name}`} aria-label={`编辑项目 ${item.name}`} onClick={() => openProjectEditor(item)}><Pencil size={15} /></button><button className="scene-card-delete" title={`删除项目 ${item.name}`} onClick={() => setProjectToDelete(item)}><Trash2 size={15} /></button></div>)}</div>}
        <div className="library-footer"><small>{activeTab === 'assets' ? '设备资源路径' : '项目文件路径'}</small><span title={activeTab === 'assets' ? assetPath : projectPath}>{(activeTab === 'assets' ? assetPath : projectPath) || libraryPath || '正在连接…'}</span></div>
      </aside>
      <main className="center-column">
        {workspaceTab === 'process' && <div className="process-viewport-toolbar"><div><span className="status-dot" /><strong>工艺仿真视图</strong><span>{processSnap ? '悬停网格预览吸附点，点击确认；按 Esc 取消' : '路径点 TCP 轴：X 红 / Y 蓝 / Z 绿'}</span></div><div className="process-flange-legend"><span><i className="actual" />法兰 +Z</span><span><i className="target" />目标 ±Z</span></div><button className={collision.showCollision ? 'active' : ''} aria-pressed={collision.showCollision} onClick={() => setCollisionDialogOpen(true)} title="打开碰撞检测设置"><Shield size={14} /> 碰撞检测</button><label className="process-speed-control">速度<select aria-label="仿真速度" value={simulationSpeed} onChange={event => setSimulationSpeed(Number(event.target.value))}><option value={0.25}>0.25×</option><option value={0.5}>0.5×</option><option value={1}>1×</option><option value={2}>2×</option><option value={4}>4×</option></select></label><button onClick={() => viewport.current?.fit()}><Crosshair size={15} /> 适应视图</button></div>}
        <div className="viewport-toolbar"><div><span className="status-dot" /> 3D 场景视图 <span className="separator">/</span> <strong>{scene.name}</strong></div><div className="viewport-tools">{selected && <div className="transform-modes"><button className={transformMode === 'translate' ? 'active' : ''} onClick={() => setTransformMode('translate')} title="移动控制轴" disabled={!moveEnabled}><Move size={15} /> 移动</button><button className={transformMode === 'rotate' ? 'active' : ''} onClick={() => setTransformMode('rotate')} title="旋转控制轴 · 按住 Shift 每 90° 吸附" disabled={!moveEnabled}><RotateCw size={15} /> 旋转</button></div>}<button className={`move-state-button ${moveEnabled ? 'active' : ''}`} aria-pressed={moveEnabled} onClick={() => setMoveEnabled(current => !current)} title={moveEnabled ? '关闭拖动模式' : '开启拖动模式'}><Move size={16} /> {moveEnabled ? '移动中' : '启用移动'}</button><button onClick={() => viewport.current?.fit()} title="适应视图"><Crosshair size={16} /> 适应视图</button><span>{moveEnabled ? transformMode === 'rotate' ? '拖动旋转控制轴 · 按住 Shift 每 90° 吸附' : '左键拖拽组件或控制轴' : '点击选中组件 · 视窗启用移动后可拖拽'} · 右键旋转视角</span></div><div className="mobile-panel-actions">{selected && <><button className={transformMode === 'translate' ? 'active' : ''} onClick={() => setTransformMode('translate')} title="移动控制轴" disabled={!moveEnabled}><Move size={15} /></button><button className={transformMode === 'rotate' ? 'active' : ''} onClick={() => setTransformMode('rotate')} title="旋转控制轴 · 按住 Shift 每 90° 吸附" disabled={!moveEnabled}><RotateCw size={15} /></button></>}<button className={`move-state-button ${moveEnabled ? 'active' : ''}`} aria-pressed={moveEnabled} onClick={() => setMoveEnabled(current => !current)} title={moveEnabled ? '关闭拖动模式' : '开启拖动模式'} aria-label={moveEnabled ? '关闭移动' : '启用移动'}><Move size={15} /></button><button onClick={() => setMobilePanel(current => current === 'library' ? null : 'library')}>资源库</button><button onClick={() => setMobilePanel(current => current === 'inspector' ? null : 'inspector')}>属性</button></div></div>
        <div className="measure-floating measure-tools"><button className={measureMode === 'point' ? 'active' : ''} onClick={() => setMeasureMode(mode => mode === 'point' ? null : 'point')}>点距</button><button className={measureMode === 'face' ? 'active' : ''} onClick={() => setMeasureMode(mode => mode === 'face' ? null : 'face')}>面距</button>{measureDistance !== null && <span className="measure-result">{(measureDistance * 1000).toFixed(2)} mm</span>}</div>
        <div className="viewport" ref={viewportElement} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (workspaceTab !== 'scene') return; const asset = assetsRef.current.find(item => item.id === event.dataTransfer.getData('assetId')); if (asset) addAsset(asset); }} />
        {workspaceTab === 'process' && <ProcessLog entries={processLogs} onReport={() => evaluateProcess()} />}
        <SceneHierarchy instances={scene.instances} assets={assets} selectedId={selectedId} onSelect={setSelectedId} onRemove={removeInstance} onDuplicate={duplicateInstance} onContextMenu={setTcpContextMenu} />
      </main>
      <div className="process-inspector" hidden={workspaceTab === 'process'}><InspectorPanel
        selected={selected}
        asset={selectedAsset}
        instances={scene.instances}
        activeTab={inspectorTab}
        onTab={setInspectorTab}
        onUpdate={patch => updateInstance(selected.id, patch)}
        onRailParameters={patch => selectedAsset?.id === GANTRY_ASSET_ID ? updateGantryParameters(selected.id, patch) : updateRailParameters(selected.id, patch)}
        onRemove={() => removeInstance(selected.id)}
        onAddSnap={addSnapPoint}
        onChangeSnap={changeSnapPoint}
        snapEdit={snapEdit?.instanceId === selectedId ? snapEdit : null}
        onSnapEdit={pointId => setSnapEdit(current => current?.instanceId === selectedId && current.pointId === pointId ? null : { instanceId: selectedId, pointId })}
        snapAnchorMode={snapAnchorMode}
        onSnapAnchorMode={setSnapAnchorMode}
        snapPickTolerancePx={snapPickTolerancePx}
        mobileOpen={mobilePanel === 'inspector'}
      /></div>
      {workspaceTab === 'process' && <ProcessInspector scene={scene} assets={assets} selection={processSelection} selectedPoint={processPoint} snapTarget={processSnap} collisionDialogOpen={collisionDialogOpen} onCloseCollision={open => setCollisionDialogOpen(Boolean(open))} onChange={change => setScene(current => ({ ...current, process: typeof change === 'function' ? change(current.process || emptyProcess()) : change }))} onFlangeAxisChange={(operation, sign) => updateInstance(operation.robotId, { flangeAxisSigns: { ...(sceneRef.current.instances.find(item => item.id === operation.robotId)?.flangeAxisSigns || {}), [operation.robotSystemId || 'default']: sign } })} onFlangeTargetChange={(operation, sign) => updateInstance(operation.robotId, { flangeWorldZSigns: { ...(sceneRef.current.instances.find(item => item.id === operation.robotId)?.flangeWorldZSigns || {}), [operation.robotSystemId || 'default']: sign } })} onFlangeDirection={operation => viewport.current?.processFlangeWorldDirection(operation)} onCameraTcpPose={operation => viewport.current?.processFixedCameraTcpPose(operation)} onNotice={setNotice} onChooseSnap={setProcessSnap} onAlignTcp={alignProcessTcp} onPlanOperations={operationIds => {
        const result = evaluateProcess(operationIds);
        const failed = result.reachability.find(item => item.error);
        if (failed) throw new Error(`${failed.name}：${failed.error}`);
        return result.trajectories;
      }} />}
    </div>
    <ModelSimplifier active={workspaceTab === 'simplify'} assets={assets} onAssetsCreated={created => { setAssets(current => [...current, ...created]); setActiveTab('assets'); setWorkspaceTab('scene'); setNotice(`已将 ${created.length} 个简化零部件加入设备资源库`); }} />
    {workspaceTab === 'scene' && tcpContextMenu && <div className="tcp-context-backdrop" onClick={() => setTcpContextMenu(null)}><div className="tcp-context-menu" style={{ left: Math.min(tcpContextMenu.x, window.innerWidth - 150), top: Math.min(tcpContextMenu.y, window.innerHeight - 50) }} onClick={event => event.stopPropagation()}><button onClick={() => { setTcpEditor(tcpContextMenu); setTcpContextMenu(null); }}>设置 TCP</button></div></div>}
    {workspaceTab === 'scene' && tcpEditor && scene.instances.some(item => item.id === tcpEditor.instanceId && assets.some(asset => asset.id === item.assetId)) && <TcpEditorDialog key={tcpEditor.instanceId} instance={scene.instances.find(item => item.id === tcpEditor.instanceId)} asset={assets.find(item => item.id === scene.instances.find(instance => instance.id === tcpEditor.instanceId)?.assetId)} initialLink={tcpEditor.link} onSave={patch => updateInstance(tcpEditor.instanceId, patch)} onClose={() => setTcpEditor(null)} onError={error => setNotice(error.message)} />}
    {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice('')}><X size={15} /></button></div>}
    {projectToEdit && <div className="modal-backdrop" onClick={() => setProjectToEdit(null)}><form className="import-modal project-edit-modal" role="dialog" aria-modal="true" aria-label="编辑项目信息" onClick={event => event.stopPropagation()} onSubmit={saveProjectDetails}><div className="modal-header"><div><small>PROJECT LIBRARY</small><h2>编辑项目信息</h2></div><button type="button" className="icon-button" onClick={() => setProjectToEdit(null)}><X size={18} /></button></div><label className="field-label">项目名称<input autoFocus required maxLength={100} value={projectDetails.name} onChange={event => setProjectDetails(current => ({ ...current, name: event.target.value }))} /></label><label className="field-label">项目描述<textarea rows={4} maxLength={1000} placeholder="描述项目用途或场景配置（选填）" value={projectDetails.description} onChange={event => setProjectDetails(current => ({ ...current, description: event.target.value }))} /></label><div className="modal-actions"><button type="button" className="ghost-button" onClick={() => setProjectToEdit(null)}>取消</button><button className="accent-button">保存信息</button></div></form></div>}
    {projectToDelete && <div className="modal-backdrop" onClick={() => setProjectToDelete(null)}><div className="delete-modal" role="dialog" aria-modal="true" aria-label="删除项目" onClick={event => event.stopPropagation()}><div className="modal-header"><div><small>SCENE LIBRARY</small><h2>删除项目</h2></div><button className="icon-button" onClick={() => setProjectToDelete(null)}><X size={18} /></button></div><p>确定删除「{projectToDelete.name}」？资源库中的场景文件会被移除。</p><div className="modal-actions"><button className="ghost-button" onClick={() => setProjectToDelete(null)}>取消</button><button className="danger-confirm" onClick={deleteProject}>删除项目</button></div></div></div>}
    {assetToDelete && <div className="modal-backdrop" onClick={() => setAssetToDelete(null)}><div className="delete-modal" role="dialog" aria-modal="true" aria-label="删除设备资源" onClick={event => event.stopPropagation()}><div className="modal-header"><div><small>DEVICE LIBRARY</small><h2>删除设备资源</h2></div><button className="icon-button" onClick={() => setAssetToDelete(null)}><X size={18} /></button></div><p>确定删除「{assetToDelete.name}」及其资源文件？仍被项目使用的资源无法删除。</p><div className="modal-actions"><button className="ghost-button" onClick={() => setAssetToDelete(null)}>取消</button><button className="danger-confirm" onClick={deleteAsset}>删除资源</button></div></div></div>}
    {showImport && <div className="modal-backdrop" onClick={() => setShowImport(false)}><form className="import-modal" onClick={event => event.stopPropagation()} onSubmit={importAsset}><div className="modal-header"><div><small>DEVICE LIBRARY</small><h2>导入设备资源</h2></div><button type="button" className="icon-button" onClick={() => setShowImport(false)}><X size={18} /></button></div><div className="drop-zone"><Upload size={30} /><strong>选择 URDF、STL / STEP 及状态 JSON</strong><span>可一次选择多个文件；URDF 引用的网格请一起导入</span><input type="file" multiple accept=".urdf,.stl,.step,.stp,.json" onChange={event => setImportFiles([...event.target.files])} />{importFiles.length > 0 && <small>{importFiles.map(file => file.name).join(' · ')}</small>}</div><label className="field-label">资源名称<input value={importName} onChange={event => setImportName(event.target.value)} placeholder="留空则使用文件名" /></label><label className="field-label">网格原始单位<select value={importUnit} onChange={event => setImportUnit(event.target.value)}><option value="mm">毫米 mm</option><option value="m">米 m</option></select></label><div className="modal-actions"><button type="button" className="ghost-button" onClick={() => setShowImport(false)}>取消</button><button className="accent-button" disabled={!importFiles.length}>导入设备资源库</button></div></form></div>}
  </div>;
}
