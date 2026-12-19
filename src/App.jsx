import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Box, Check, ChevronRight, Crosshair, Download, FilePlus2, FolderOpen, Grid2X2, LoaderCircle, MapPin, Move, Pencil, Plus, RotateCw, Save, Search, Shield, Trash2, Upload, X } from 'lucide-react';
import { createViewport } from './scene.js';
import { InspectorPanel } from './InspectorPanel.jsx';
import { SceneHierarchy } from './SceneHierarchy.jsx';
import { detachSceneBranch, matrixPose, moveSceneNode } from './sceneHierarchy.js';
import { PartInspectorPanel } from './PartInspectorPanel.jsx';
import { ModelSimplifier } from './ModelSimplifier.jsx';
import { MeasureTools } from './MeasureTools.jsx';
import { ProcessInspector, ProcessTaskTree } from './ProcessPanel.jsx';
import { ProcessDisplaySettings } from './ProcessDisplaySettings.jsx';
import { ProcessConfig } from './ProcessConfig.jsx';
import { dispatchWorkflow } from './workflowLibrary.js';
import { ProcessLog } from './ProcessLog.jsx';
import { PostProcessorDialog } from './PostProcessorDialog.jsx';
import { TcpEditorDialog } from './TcpEditorDialog.jsx';
import { buildProcessReport, operationErrorEntry } from './processReport.js';
import { createProcessReportXlsx, processReportFileName } from './processReportExport.js';
import { collisionSettings, editablePointField, emptyProcess, handlingWorkpiecePositionAtTime, hasStaleActiveTrajectories, isFixedCamera, operationJointSampleAtTime, operationPointSteps, operationPoints, operationSegmentWeights, operationZone, processTrajectoryVersion, resetSelectedProcessTasks, resetStation, selectedOperations, updateProcessSettings, planningWorkpiecePoses } from './processSimulation.js';
import { fixtureFlipTrajectory, fixtureWorkpiecePose, isFixtureFlip } from './fixtureFlip.js';
import ProjectImportDialog from './ProjectImportDialog.jsx';
import { processPointPreview } from './processPointPreview.js';
import { confirmWorkpiecePlacement, workpiecePlacementDraft } from './workpiecePlacement.js';
import { ProcessButton, ProcessDialog } from './ProcessUi.jsx';
import { ProcessPlaybackBar } from './ProcessPlaybackBar.jsx';
import { buildPlaybackTimeline, samplePlaybackTimeline, validateProcessPlayback, playbackLinks } from './processPlayback.js';
import { throwIfPlanningAborted } from './planningCancellation.js';
import { loadInstalledProcessPackages } from './pluginLoader.js';
import { planWorkflowOperations, reusableOperationStartSeeds } from './workflowPlanning.js';
import { waitingPointPosition } from './waitingPoint.js';
import { RAIL_ASSET_ID, railJoints, railParameters, railSnapPoints } from '../parametricRail.js';
import { GANTRY_ASSET_ID, gantryJoints, gantryParameters, gantrySnapPoints } from '../parametricGantry.js';
import { HANDLING_GANTRY_ASSET_ID, handlingGantryJoints, handlingGantryParameters, handlingGantrySnapPoints } from '../parametricHandlingGantry.js';
import { MARKER_ASSET_ID, markerKind, shiftMarkerBindings } from '../markerZone.js';
import { assetGroups, defaultAssetGroup } from '../assetGroups.js';

const emptyScene = () => ({ id: crypto.randomUUID(), name: '未命名场景', description: '', instances: [], updatedAt: null });
const invalidateSceneProcess = process => process ? { ...process, trajectories: {}, station: resetStation() } : process;
const baseInstance = asset => ({ id: crypto.randomUUID().slice(0, 8), assetId: asset.id, name: asset.id === MARKER_ASSET_ID ? markerKind('loading').label : asset.name, parentId: null, position: [0, 0, 0], rotation: [0, 0, 0], parameters: asset.id === RAIL_ASSET_ID ? railParameters() : asset.id === GANTRY_ASSET_ID ? gantryParameters() : undefined, markerType: asset.id === MARKER_ASSET_ID ? 'loading' : undefined, markerSize: asset.id === MARKER_ASSET_ID ? [1.2, 1.2] : undefined, markerCapacity: asset.id === MARKER_ASSET_ID ? 1 : undefined, jointValues: {}, state: 'idle', snapDefaultsVersion: 1, snapPoints: structuredClone(asset.id === RAIL_ASSET_ID ? railSnapPoints() : asset.id === GANTRY_ASSET_ID ? gantrySnapPoints() : asset.metadata?.snapPoints || []) });

function makeInstance(asset) {
  const instance = baseInstance(asset);
  if (asset.id === HANDLING_GANTRY_ASSET_ID) {
    instance.parameters = handlingGantryParameters();
    instance.snapPoints = handlingGantrySnapPoints();
  }
  const defaults = asset.metadata?.instanceDefaults || {};
  for (const key of ['state', 'colorOverrides', 'materialOverrides', 'linkLabels', 'linkColorOverrides', 'linkMaterialOverrides', 'jointValues', 'tcpTools', 'activeTcpId', 'flangeAxisSigns', 'flangeWorldZSigns']) {
    if (Object.hasOwn(defaults, key)) instance[key] = structuredClone(defaults[key]);
  }
  return instance;
}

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

function movedMarkerProcess(scene, instance, position, viewport) {
  if (instance?.assetId !== MARKER_ASSET_ID || !position) return scene.process;
  const delta = new THREE.Vector3(...position).sub(new THREE.Vector3(...instance.position));
  if (instance.parentId) {
    const parent = viewport?.linkWorldMatrix(instance.parentId, instance.parentLink) || instanceMatrix(scene.instances.find(item => item.id === instance.parentId), scene.instances);
    delta.applyMatrix3(new THREE.Matrix3().setFromMatrix4(parent));
  }
  return shiftMarkerBindings(scene.process, instance.id, delta.toArray());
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
  const [selectedPart, setSelectedPart] = useState(null);
  const [transformMode, setTransformMode] = useState('translate');
  const [moveEnabled, setMoveEnabled] = useState(false);
  const [gridVisible, setGridVisible] = useState(true);
  const [measureMode, setMeasureMode] = useState(null);
  const [measureResult, setMeasureResult] = useState(null);
  const [snapEdit, setSnapEdit] = useState(null);
  const [snapAnchorMode, setSnapAnchorMode] = useState('center');
  const [snapPickTolerancePx, setSnapPickTolerancePx] = useState(18);
  const [query, setQuery] = useState('');
  const [activeTab, setActiveTab] = useState('assets');
  const [activeAssetGroup, setActiveAssetGroup] = useState('arms');
  const [assetContextMenu, setAssetContextMenu] = useState(null);
  const [moveSubmenuOpen, setMoveSubmenuOpen] = useState(false);
  const [workspaceTab, setWorkspaceTab] = useState('scene');
  const [processSelection, setProcessSelection] = useState(null);
  const [pathLayers, setPathLayers] = useState({ points: true, lines: true });
  const [pinnedPaths, setPinnedPaths] = useState(() => new Set());
  const togglePath = id => setPinnedPaths(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const [processSnap, setProcessSnap] = useState(null);
  const [processPoint, setProcessPoint] = useState(null);
  const [pointIK, setPointIK] = useState(null);
  const [processLogs, setProcessLogs] = useState([]);
  const [postDialogOpen, setPostDialogOpen] = useState(false);
  const [exportingProcessReport, setExportingProcessReport] = useState(false);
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
  const [projectImportOpen, setProjectImportOpen] = useState(false);
  const [projectImportFile, setProjectImportFile] = useState(null);
  const [projectImportPreview, setProjectImportPreview] = useState(null);
  const [projectImportConflict, setProjectImportConflict] = useState('rename');
  const [projectImportBusy, setProjectImportBusy] = useState(false);
  const [simulationSpeed, setSimulationSpeed] = useState(1);
  const [playbackTime, setPlaybackTime] = useState(0);
  const planningControllerRef = useRef(null);
  const [collisionDialogOpen, setCollisionDialogOpen] = useState(false);
  const [pendingWorkpieceMove, setPendingWorkpieceMove] = useState(null);
  const pendingWorkpieceMoveRef = useRef(null);
  const workpieceMoveEnabledRef = useRef(false);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState('正在加载场景…');
  const [bootstrapReady, setBootstrapReady] = useState(false);
  const [libraryPath, setLibraryPath] = useState('');
  const [assetPath, setAssetPath] = useState('');
  const [projectPath, setProjectPath] = useState('');
  const viewportElement = useRef(null);
  const viewport = useRef(null);
  const pointPreviewRef = useRef(null);
  const sceneRef = useRef(scene);
  const workspaceTabRef = useRef(workspaceTab);
  const playbackFractionRef = useRef(0);
  const playbackPoseRef = useRef(null);
  const playbackClockRef = useRef({ time: 0, lastTime: null, lastCommit: 0 });
  const simulationSpeedRef = useRef(simulationSpeed);
  const assetsRef = useRef(assets);
  const processStartPositionsRef = useRef(new Map());
  const loaded = useRef(new Map());
  const pendingLoads = useRef(new Map());
  const loadedSceneId = useRef(null);
  const loadingSceneId = useRef(null);
  const lastStationStatus = useRef('');
  sceneRef.current = scene;
  workspaceTabRef.current = workspaceTab;
  assetsRef.current = assets;
  simulationSpeedRef.current = simulationSpeed;
  workpieceMoveEnabledRef.current = !loading && !pendingWorkpieceMove && scene.process?.station?.state !== 'running';
  const chooseProcessPoint = point => {
    setProcessPoint(point);
    const workpieceId = sceneRef.current.process?.operations.find(item => item.id === point?.operationId)?.workpieceId;
    if (workpieceId) setProcessSelection({ type: 'part', id: workpieceId });
  };
  const requestWorkpieceMove = (id, position) => {
    const current = sceneRef.current;
    if (!workpieceMoveEnabledRef.current || pendingWorkpieceMoveRef.current) return;
    const draft = workpiecePlacementDraft(current, id, position);
    if (!draft) return;
    pendingWorkpieceMoveRef.current = draft;
    viewport.current?.setProcessWorkpiecePosition(id, position);
    viewport.current?.setProcessMoveEnabled(false);
    setProcessSnap(null);
    setPendingWorkpieceMove(draft);
  };
  const closeWorkpieceMove = confirm => {
    const draft = pendingWorkpieceMoveRef.current;
    if (!draft) return;
    if (confirm) {
      setScene(current => confirmWorkpiecePlacement(current, draft));
      processStartPositionsRef.current.delete(draft.sceneId);
      pointPreviewRef.current = null;
      setProcessPoint(null);
      setPointIK(null);
      setNotice('零件位置已调整，请重新规划工艺路径');
    } else if (sceneRef.current.id === draft.sceneId) {
      const part = sceneRef.current.process?.workpieces.find(item => item.id === draft.id);
      if (part) viewport.current?.setProcessWorkpiecePosition(draft.id, part.position);
    }
    pendingWorkpieceMoveRef.current = null;
    setPendingWorkpieceMove(null);
  };
  const selected = scene.instances.find(instance => instance.id === selectedId);
  const selectedAsset = assets.find(asset => asset.id === selected?.assetId);
  useEffect(() => {
    if (!assetContextMenu) return;
    const closeOnEscape = event => { if (event.key === 'Escape') setAssetContextMenu(null); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [assetContextMenu]);
  useEffect(() => setSelectedPart(null), [scene.id]);
  const collision = collisionSettings(scene.process);
  const playbackTimeline = useMemo(() => {
    try { return buildPlaybackTimeline(scene.process || emptyProcess(), scene, processStartPositionsRef.current.get(scene.id), assets); }
    catch (error) { return { blocked: true, reason: error.message, duration: 0 }; }
  }, [scene.id, scene.process?.trajectories, scene.process?.operations, scene.process?.tasks, scene.process?.workflow, scene.process?.workflowsByWorkpiece, scene.instances, assets]);
  useEffect(() => {
    playbackClockRef.current = { time: 0, lastTime: null, lastCommit: 0 };
    playbackFractionRef.current = 0;
    setPlaybackTime(0);
  }, [playbackTimeline]);
  useEffect(() => {
    const cancel = event => { if (event.key === 'Escape') planningControllerRef.current?.controller.abort(); };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, []);
  useEffect(() => {
    planningControllerRef.current?.controller.abort();
  }, [scene.id, workspaceTab, scene.process?.operations, scene.process?.tasks, scene.process?.workpieces, scene.instances]);
  useEffect(() => () => planningControllerRef.current?.controller.abort(), []);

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
    Promise.all([
      api('/api/bootstrap').then(response => response.json()),
      loadInstalledProcessPackages().catch(error => ({ loaded: [], skipped: [], errors: [{ id: 'plugin-loader', error: error.message }] })),
    ]).then(([data, plugins]) => {
      setAssets(data.assets);
      const savedScenes = data.scenes.map(item => {
        const saved = withRobotBaseSnaps(item, data.assets);
        const process = saved.process;
        return process && !process.station ? { ...saved, process: { ...emptyProcess(), ...process, station: resetStation() } } : saved;
      });
      setScenes(savedScenes);
      setLibraryPath(data.libraryPath);
      setAssetPath(data.assetPath);
      setProjectPath(data.projectPath);
      setSnapPickTolerancePx(data.snapPickTolerancePx || 18);
      if (savedScenes.length) setScene(savedScenes.sort((first, second) => String(second.updatedAt).localeCompare(String(first.updatedAt)))[0]);
      if (plugins.errors.length) setNotice(`部分工艺包未加载：${plugins.errors.map(item => `${item.id}（${item.error}）`).join('；')}`);
      setBootstrapReady(true);
    }).catch(error => { setNotice(error.message); setLoading(null); });
  }, []);

  useEffect(() => {
    const instance = createViewport(viewportElement.current, {
      planning: () => Boolean(planningControllerRef.current),
      frame: now => playbackPoseRef.current?.(now),
      select: id => { setSelectedId(id); setSelectedPart(null); },
      selectPart: part => { setSelectedId(part.instanceId); setSelectedPart(part); },
      contextMenu: setTcpContextMenu,
      measure: (_distance, result) => setMeasureResult(result),
      move: (id, position) => setScene(current => ({ ...current, instances: current.instances.map(item => item.id === id ? { ...item, position } : item), process: movedMarkerProcess(current, current.instances.find(item => item.id === id), position, viewport.current) })),
      transform: (id, position, rotation) => setScene(current => ({ ...current, instances: current.instances.map(item => item.id === id ? { ...item, position, rotation } : item), process: movedMarkerProcess(current, current.instances.find(item => item.id === id), position, viewport.current) })),
      drop: id => setScene(current => ({ ...current, instances: snapInstance(current.instances, id, viewport.current) })),
      moveSnapPoint: (id, pointId, position) => setScene(current => {
        const marker = current.instances.find(item => item.id === id && item.assetId === MARKER_ASSET_ID);
        if (pointId === 'center' && marker) {
          const parent = marker.parentId && (viewport.current?.linkWorldMatrix(marker.parentId, marker.parentLink) || instanceMatrix(current.instances.find(item => item.id === marker.parentId), current.instances));
          const local = parent ? new THREE.Vector3(...position).applyMatrix4(parent.clone().invert()).toArray() : position;
          const next = local.map(value => Number(value.toFixed(4)));
          return { ...current, instances: current.instances.map(item => item.id === id ? { ...item, position: next } : item), process: movedMarkerProcess(current, marker, next, viewport.current) };
        }
        return { ...current, instances: current.instances.map(item => item.id === id ? { ...item, snapPoints: item.snapPoints.map(point => point.id === pointId ? { ...point, position: position.map(value => Number(value.toFixed(4))) } : point) } : item) };
      }),
      selectWorkpiece: id => setProcessSelection(id ? { type: 'part', id } : null),
      selectProcessPoint: chooseProcessPoint,
      moveWorkpiece: requestWorkpieceMove,
      moveProcessPoint: (operationId, index, position) => setScene(current => ({ ...current, process: { ...current.process, operations: current.process.operations.map(item => {
        const field = item.id === operationId && editablePointField(item, index);
        return field ? { ...item, [field]: position } : item;
      }), trajectories: {}, station: resetStation() } })),
      applyProcessSnap: (snap, position) => {
        if (snap.kind === 'workpiece') { requestWorkpieceMove(snap.id, position); setProcessSnap(null); return; }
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
    if (!bootstrapReady) return;
    const openingScene = loadedSceneId.current !== scene.id;
    if (openingScene) {
      loaded.current.clear();
      pendingLoads.current.clear();
      loadedSceneId.current = scene.id;
    }
    viewport.current?.setInstances(scene.instances);
    syncFixedCameraPoses();
    for (const instance of scene.instances) {
      const signature = instance.assetId === RAIL_ASSET_ID ? JSON.stringify(railParameters(instance.parameters)) : instance.assetId === GANTRY_ASSET_ID ? JSON.stringify(gantryParameters(instance.parameters)) : instance.assetId === HANDLING_GANTRY_ASSET_ID ? JSON.stringify(handlingGantryParameters(instance.parameters)) : instance.assetId;
      if (loaded.current.get(instance.id) === signature) continue;
      const asset = assets.find(item => item.id === instance.assetId);
      if (!asset) continue;
      loaded.current.set(instance.id, signature);
      const task = viewport.current.add(instance, asset).then(syncFixedCameraPoses).catch(error => { loaded.current.delete(instance.id); setNotice(error.message); }).finally(() => { if (pendingLoads.current.get(instance.id) === task) pendingLoads.current.delete(instance.id); });
      pendingLoads.current.set(instance.id, task);
    }
    for (const id of loaded.current.keys()) if (!scene.instances.some(instance => instance.id === id)) loaded.current.delete(id);
    const pending = [...pendingLoads.current.values()];
    if (pending.length) setLoading(current => current || '正在加载场景…');
    const sceneId = scene.id;
    loadingSceneId.current = sceneId;
    Promise.allSettled(pending).then(() => {
      if (loadingSceneId.current !== sceneId || pendingLoads.current.size) return;
      if (openingScene && pending.length) viewport.current?.fit();
      setLoading(current => current === '正在加载场景…' ? null : current);
    });
  }, [scene.id, scene.instances, assets, bootstrapReady]);
  useEffect(() => viewport.current?.select(selectedId, selectedPart?.instanceId === selectedId ? selectedPart.links : null), [selectedId, selectedPart]);
  const preview = processSelection?.type === 'part' ? processSelection.id : null;
  useEffect(() => {
    viewport.current?.setProcess(scene.process, { ...pathLayers, pinned: pinnedPaths, preview });
  }, [scene.process, pathLayers, pinnedPaths, preview]);
  useEffect(() => viewport.current?.setActive(workspaceTab === 'scene' || workspaceTab === 'process'), [workspaceTab]);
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
    viewport.current?.setProcessMoveEnabled(!loading && !pendingWorkpieceMove && scene.process?.station?.state !== 'running');
  }, [loading, pendingWorkpieceMove, scene.process?.station?.state]);
  useEffect(() => {
    if (pendingWorkpieceMove && (pendingWorkpieceMove.sceneId !== scene.id || workspaceTab !== 'process')) closeWorkpieceMove(false);
  }, [scene.id, workspaceTab, pendingWorkpieceMove]);
  useEffect(() => {
    if (!pendingWorkpieceMove) return;
    const cancel = event => { if (event.key === 'Escape') closeWorkpieceMove(false); };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [pendingWorkpieceMove]);
  useEffect(() => {
    const cancel = event => { if (event.key === 'Escape') setProcessSnap(null); };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, []);
  useEffect(() => viewport.current?.selectProcessPoint(processPoint), [processPoint]);
  useEffect(() => {
    let cancelled = false;
    pointPreviewRef.current = null;
    setPointIK(null);
    if (!processPoint || workspaceTab !== 'process' || !viewport.current) return;
    const state = scene.process?.station?.state;
    if (loading || state === 'running') {
      setPointIK({ ...processPoint, error: loading ? '规划或加载中，完成后显示逆解' : '仿真运行中；暂停后可预览点位逆解' });
      return;
    }
    setPointIK({ ...processPoint, loading: true });
    processPointPreview(viewport.current, scene.process, processPoint).then(result => {
      if (cancelled) return;
      pointPreviewRef.current = result;
      viewport.current?.setProcessJointValues(result.updates);
      setPointIK(result);
    }).catch(error => { if (!cancelled) { setPointIK({ ...processPoint, error: error.message }); applyPlaybackPose(sceneRef.current.process, playbackFractionRef.current); } });
    return () => { cancelled = true; };
  }, [processPoint, scene.id, scene.instances, scene.process?.operations, scene.process?.workpieces, scene.process?.trajectories, scene.process?.station?.state, workspaceTab, loading]);
  useEffect(() => viewport.current?.selectWorkpiece(processSelection?.type === 'part' ? processSelection.id : null), [processSelection]);
  useEffect(() => { setProcessSelection(null); setProcessPoint(null); setPinnedPaths(new Set()); }, [scene.id]);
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
    const message = station.state === 'running' ? `状态机运行中：${active.join('、')}。区域锁：${active.length ? scene.process.operations.filter(item => station.active.includes(item.id)).map(operationZone).join('、') : '无'}。` : station.state === 'complete' ? '全部工序执行完成。' : station.state === 'paused' ? '仿真已暂停，关节保持当前位置。' : '状态机等待前置工序或资源释放。';
    setProcessLogs(current => [...current, { id: crypto.randomUUID(), timestamp: Date.now(), section: '状态机', level: station.state === 'blocked' ? 'warning' : 'info', message }].slice(-200));
  }, [scene.process?.station?.state, scene.process?.station?.active, scene.process?.station?.completed, scene.id, workspaceTab]);
  const applyPlaybackPose = (process, fraction = 0) => {
    if (workspaceTab !== 'process') return;
    if (pointPreviewRef.current && process?.station?.state !== 'running') { viewport.current?.setProcessJointValues(pointPreviewRef.current.updates); return; }
    for (const part of process?.workpieces || []) viewport.current?.setProcessWorkpiecePose(part.id, part);
    if (!process?.station || process.station.state === 'idle') { viewport.current?.setInstances(sceneRef.current.instances); return; }
    const updates = new Map();
    for (const trajectory of Object.values(process.trajectories || {})) for (const axis of trajectory.axes || []) {
      if (!updates.has(axis.instanceId)) updates.set(axis.instanceId, {});
      updates.get(axis.instanceId)[axis.jointName] = sceneRef.current.instances.find(instance => instance.id === axis.instanceId)?.jointValues?.[axis.jointName] || 0;
    }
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
      if (isFixtureFlip(operation) && !operation.fixtureOnly && values) {
        const part = process.workpieces.find(item => item.id === operation.workpieceId);
        const angle = operation.flip.receiverJoint && sampleTime >= trajectory.steps[0]
          ? Math.PI + values[1] : values[0] - trajectory.start[0];
        if (part) viewport.current?.setProcessWorkpiecePose(part.id, fixtureWorkpiecePose(part, operation.flip, angle));
      }
      const workpiecePosition = handlingWorkpiecePositionAtTime(operation, process, trajectory, sampleTime);
      if (workpiecePosition) carrying.push({ operation, fallback: workpiecePosition });
      applyValues(trajectory, values);
    }
    if (updates.size) viewport.current?.setProcessJointValues(updates);
    viewport.current?.setPlaybackLinks(playbackLinks(process, sceneRef.current.instances, fraction));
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
      const pickup = process.trajectories?.[operation.id]?.tcpPositions?.[1] || operation.pickup;
      const position = toolPosition && workpiece ? workpiece.position.map((value, index) => value + toolPosition[index] - pickup[index]) : fallback;
      viewport.current?.setProcessWorkpiecePosition(operation.workpieceId, position);
    }
  };
  const commitPlaybackSample = (sample, state) => {
    const station = { ...sample.process.station, state: sample.process.station.state === 'running' ? state : sample.process.station.state };
    setScene(current => ({ ...current, process: { ...current.process, workpieces: sample.process.workpieces, zoneCapacities: sample.process.zoneCapacities, station } }));
  };
  const seekPlayback = (seconds, stop = false) => {
    if (!playbackTimeline || playbackTimeline.blocked || loading) return;
    const sample = samplePlaybackTimeline(playbackTimeline, seconds);
    pointPreviewRef.current = null;
    setProcessPoint(null);
    playbackClockRef.current = { time: sample.time, lastTime: null, lastCommit: 0 };
    playbackFractionRef.current = sample.fraction;
    setPlaybackTime(sample.time);
    if (stop) sample.process = { ...sample.process, station: resetStation() };
    commitPlaybackSample(sample, 'paused');
    applyPlaybackPose(sample.process, sample.fraction);
  };
  const togglePlayback = () => {
    if (loading) return;
    const current = sceneRef.current;
    const process = current.process || emptyProcess();
    if (process.station?.state === 'running') {
      const sample = samplePlaybackTimeline(playbackTimeline, playbackClockRef.current.time);
      commitPlaybackSample(sample, 'paused');
      setPlaybackTime(sample.time);
      playbackClockRef.current.lastTime = null;
      return;
    }
    try {
      validateProcessPlayback(process, current, assetsRef.current);
      if (!playbackTimeline || playbackTimeline.blocked) throw new Error('工序调度受阻，请检查依赖及资源配置');
      pointPreviewRef.current = null;
      setProcessPoint(null);
      const time = process.station?.state === 'paused' ? playbackClockRef.current.time : 0;
      const sample = samplePlaybackTimeline(playbackTimeline, time);
      playbackClockRef.current = { time, lastTime: null, lastCommit: 0 };
      playbackFractionRef.current = sample.fraction;
      commitPlaybackSample(sample, 'running');
      setPlaybackTime(time);
    } catch (error) {
      if (error.operation) appendProcessReport([operationErrorEntry(process, error.operation, error, '工序执行')]);
      setNotice(error.message);
    }
  };
  playbackPoseRef.current = now => {
    const process = sceneRef.current.process;
    const clock = playbackClockRef.current;
    if (!playbackTimeline || playbackTimeline.blocked || process?.station?.state !== 'running' || workspaceTabRef.current !== 'process' || loading) { clock.lastTime = null; return; }
    const delta = clock.lastTime === null ? 0 : Math.min(100, Math.max(0, now - clock.lastTime));
    clock.lastTime = now;
    clock.time = Math.min(playbackTimeline.duration, clock.time + delta / 1000 * simulationSpeedRef.current);
    const sample = samplePlaybackTimeline(playbackTimeline, clock.time);
    playbackFractionRef.current = sample.fraction;
    applyPlaybackPose(sample.process, sample.fraction);
    if (now - clock.lastCommit >= 100 || sample.time >= playbackTimeline.duration) {
      clock.lastCommit = now;
      commitPlaybackSample(sample, 'running');
      setPlaybackTime(sample.time);
    }
  };
  useEffect(() => { if (scene.process?.station?.state !== 'running') applyPlaybackPose(scene.process, playbackFractionRef.current); }, [scene.process, workspaceTab, processPoint]);
  useEffect(() => viewport.current?.setTransformMode(transformMode), [transformMode]);
  useEffect(() => viewport.current?.setMoveEnabled(moveEnabled), [moveEnabled]);
  useEffect(() => viewport.current?.setGridVisible(gridVisible), [gridVisible]);
  const canMeasure = workspaceTab === 'scene' || (workspaceTab === 'process' && !processSnap);
  useEffect(() => viewport.current?.setMeasureMode(canMeasure ? measureMode : null), [canMeasure, measureMode, workspaceTab, scene.id]);
  useEffect(() => viewport.current?.setSnapEdit((inspectorTab === 'snaps' || snapEdit?.pointId === 'center') && snapEdit?.instanceId === selectedId ? snapEdit : null, snapAnchorMode, snapPickTolerancePx), [inspectorTab, snapEdit, selectedId, snapAnchorMode, snapPickTolerancePx]);
  useEffect(() => {
    if (snapEdit && (snapEdit.instanceId !== selectedId || !(snapEdit.pointId === 'center' && selected?.assetId === MARKER_ASSET_ID) && !selected?.snapPoints?.some(point => point.id === snapEdit.pointId))) setSnapEdit(null);
  }, [selectedId, selected?.snapPoints, snapEdit]);

  const updateInstance = (id, patch) => setScene(current => {
    if (patch.parentId && (patch.parentId === id || isDescendant(patch.parentId, id, current.instances))) return current;
    const instance = current.instances.find(item => item.id === id);
    let nextPatch = patch;
    const parentId = Object.hasOwn(patch, 'parentId') ? patch.parentId : instance?.parentId;
    const parentLink = Object.hasOwn(patch, 'parentLink') ? patch.parentLink : instance?.parentLink;
    if (instance && (parentId !== instance.parentId || parentLink !== instance.parentLink)) {
      const world = viewport.current?.linkWorldMatrix(id) || instanceMatrix(instance, current.instances);
      const parent = parentId ? viewport.current?.linkWorldMatrix(parentId, parentLink) || instanceMatrix(current.instances.find(item => item.id === parentId), current.instances) : new THREE.Matrix4();
      const local = parent.clone().invert().multiply(world);
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      local.decompose(position, quaternion, new THREE.Vector3());
      const rotation = new THREE.Euler().setFromQuaternion(quaternion, 'ZYX');
      nextPatch = { ...patch, position: position.toArray(), rotation: [rotation.x, rotation.y, rotation.z] };
    }
    const invalidatesProcess = ['tcpTools', 'activeTcpId', 'flangeAxisSigns', 'flangeWorldZSigns', 'parentId', 'parentLink', 'position', 'rotation', 'jointValues', 'linkOffsets', 'linkRotations'].some(key => Object.hasOwn(patch, key));
    let process = instance?.assetId === MARKER_ASSET_ID && nextPatch.parentId === undefined && nextPatch.position ? movedMarkerProcess(current, instance, nextPatch.position, viewport.current) : current.process;
    if (process && (Object.hasOwn(nextPatch, 'position') || Object.hasOwn(nextPatch, 'rotation')) && process.workpieces?.some(part => part.instanceId === id)) {
      process = {
        ...process,
        workpieces: process.workpieces.map(part => part.instanceId === id ? { ...part, position: [...(nextPatch.position || part.position)], rotation: [...(nextPatch.rotation || part.rotation)] } : part),
        trajectories: {}, station: resetStation(),
      };
    }
    return { ...current, instances: current.instances.map(item => item.id === id ? { ...item, ...nextPatch } : item), process: invalidatesProcess && process ? { ...process, trajectories: {}, station: resetStation() } : process };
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
  const updateHandlingGantryParameters = (id, patch) => setScene(current => ({ ...current, process: invalidateSceneProcess(current.process), instances: current.instances.map(item => {
    if (item.id !== id) return item;
    const parameters = handlingGantryParameters({ ...item.parameters, ...patch });
    const jointValues = Object.fromEntries(handlingGantryJoints(parameters).map(joint => [joint.name, Math.max(joint.lower, Math.min(joint.upper, item.jointValues?.[joint.name] || 0))]));
    return { ...item, parameters, jointValues };
  }) }));
  const addAsset = asset => {
    const instance = makeInstance(asset);
    setScene(current => ({ ...current, instances: [...current.instances, instance] }));
    setSelectedId(instance.id);
    setSelectedPart(null);
  };
  const downloadWorkpieceData = (workpieceId = null) => {
    const query = workpieceId ? `&workpieceId=${encodeURIComponent(workpieceId)}` : '';
    const link = document.createElement('a');
    link.href = `/api/scenes/${encodeURIComponent(sceneRef.current.id)}/test-parts/export?format=zip${query}`;
    link.download = workpieceId ? `robim-workpiece-${workpieceId}.zip` : 'robim-test-parts.zip';
    document.body.append(link);
    link.click();
    link.remove();
    setNotice(workpieceId ? '已导出工件数据包（含 JSON 与 STL 网格）' : '已导出全部工件数据包');
  };
  const save = async () => {
    try {
      const response = await api(`/api/scenes/${scene.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sceneRef.current) });
      const saved = await response.json();
      processStartPositionsRef.current.delete(saved.id);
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
  const refreshAfterProjectImport = async importedSceneId => {
    const [data, plugins] = await Promise.all([
      api('/api/bootstrap').then(response => response.json()),
      loadInstalledProcessPackages().catch(error => ({ loaded: [], skipped: [], errors: [{ id: 'plugin-loader', error: error.message }] })),
    ]);
    setAssets(data.assets);
    const savedScenes = data.scenes.map(item => {
      const saved = withRobotBaseSnaps(item, data.assets);
      const process = saved.process;
      return process && !process.station ? { ...saved, process: { ...emptyProcess(), ...process, station: resetStation() } } : saved;
    });
    setScenes(savedScenes);
    const imported = importedSceneId && savedScenes.find(item => item.id === importedSceneId);
    if (imported) {
      setScene(imported);
      setSelectedId(null);
      setSelectedPart(null);
      processStartPositionsRef.current.delete(imported.id);
    }
    return plugins.errors;
  };

  const previewProjectImport = async file => {
    if (!file) return;
    setProjectImportFile(file);
    setProjectImportPreview(null);
    setProjectImportBusy(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const response = await api('/api/import/preview', { method: 'POST', body: form });
      setProjectImportPreview(await response.json());
    } catch (error) { setNotice(error.message); }
    finally { setProjectImportBusy(false); }
  };

  const executeProjectImport = async event => {
    event.preventDefault();
    if (!projectImportFile || !projectImportPreview) return;
    setProjectImportBusy(true);
    try {
      const form = new FormData();
      form.append('file', projectImportFile);
      form.append('conflict', projectImportConflict);
      if (projectImportPreview.kind === 'station') {
        if (!event.currentTarget.elements.trusted.checked) return;
        form.append('trustedSha256', projectImportPreview.sha256);
      }
      const response = await api('/api/import/execute', { method: 'POST', body: form });
      const result = await response.json();
      const firstSceneId = result.scenes?.find(item => item.action !== 'skipped')?.id;
      const errors = firstSceneId || result.kind !== 'station' ? await refreshAfterProjectImport(firstSceneId) : [];
      const sceneCount = result.scenes?.filter(item => item.action !== 'skipped').length || 0;
      const packageName = result.package?.name ? `，工艺包「${result.package.name}」` : '';
      setProjectImportOpen(false);
      setProjectImportFile(null);
      setProjectImportPreview(null);
      const message = result.kind === 'station'
        ? (firstSceneId ? `已打开整站：${result.scenes[0].tasks} 个任务，${result.scenes[0].workpieces} 件零件，${result.scenes[0].trajectories} 条轨迹` : '已跳过同 ID 整站，原数据未修改')
        : `导入完成：${sceneCount} 个场景${packageName}${result.warnings?.length ? `；${result.warnings.length} 条提醒` : ''}`;
      setNotice(errors.length ? `已导入，但部分工艺包未加载：${errors.map(item => `${item.id}（${item.error}）`).join('；')}` : message);
    } catch (error) { setNotice(error.message); }
    finally { setProjectImportBusy(false); }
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
      setActiveAssetGroup(asset.group || defaultAssetGroup(asset));
      setShowImport(false); setImportFiles([]); setImportName('');
      setNotice(`已导入 ${asset.name}`);
    } catch (error) { setNotice(error.message); }
  };
  const removeInstance = id => {
    setScene(current => ({ ...current, instances: withoutInstance(current.instances, id, viewport.current) }));
    if (selectedId === id) { setSelectedId(null); setSelectedPart(null); }
  };
  const removePart = async selection => {
    const instance = sceneRef.current.instances.find(item => item.id === selection.instanceId);
    const asset = assetsRef.current.find(item => item.id === instance?.assetId);
    if (!asset?.urdf) return;
    try {
      const response = await api(`/api/assets/${encodeURIComponent(asset.id)}/files/${encodeURIComponent(asset.urdf)}`);
      const document = new DOMParser().parseFromString(await response.text(), 'application/xml');
      const children = new Map();
      for (const joint of document.querySelectorAll('joint')) {
        const parent = joint.querySelector('parent')?.getAttribute('link');
        const child = joint.querySelector('child')?.getAttribute('link');
        if (parent && child) children.set(parent, [...(children.get(parent) || []), child]);
      }
      const childLinks = new Set([...children.values()].flat());
      if (!childLinks.has(selection.link)) {
        removeInstance(instance.id);
        setNotice(`已删除整个组件「${instance.name}」`);
        return;
      }
      const removed = new Set(instance.removedLinks || []);
      const visit = link => {
        if (removed.has(link)) return;
        removed.add(link);
        for (const child of children.get(link) || []) visit(child);
      };
      visit(selection.link);
      const mounted = sceneRef.current.instances.find(item => item.parentId === instance.id && removed.has(item.parentLink));
      if (mounted) { setNotice(`请先移除或重新挂载「${mounted.name}」，再删除此层级`); return; }
      setScene(current => ({ ...current, instances: current.instances.map(item => {
        if (item.id !== instance.id) return item;
        const tcpTools = item.tcpTools?.filter(tool => !removed.has(tool.link));
        return { ...item, removedLinks: [...removed], snapPoints: item.snapPoints?.filter(point => !removed.has(point.link)), tcpTools, activeTcpId: tcpTools?.some(tool => tool.id === item.activeTcpId) ? item.activeTcpId : tcpTools?.[0]?.id || null };
      }), process: current.process ? { ...current.process, trajectories: {}, station: resetStation() } : current.process }));
      setSelectedPart(null);
      setNotice(`已删除「${selection.label}」及其子层级`);
    } catch (error) { setNotice(error.message); }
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
    setScene(current => ({ ...current, instances: [...current.instances, ...copies], process: invalidateSceneProcess(current.process) }));
    setSelectedPart(null);
    setSelectedId(ids.get(id));
    setNotice(`已复制「${source.name}」${copies.length > 1 ? `及 ${copies.length - 1} 个子组件` : ''}`);
  };
  const sceneAssetBusy = useRef(false);
  const extractScenePart = async (selection, action, target = null) => {
    if (sceneAssetBusy.current) return;
    const snapshot = sceneRef.current;
    const source = snapshot.instances.find(item => item.id === selection.instanceId);
    if (!source) return;
    const link = selection.link && !viewport.current?.isRootLink(source.id, selection.link) ? selection.link : null;
    if (action === 'copy' && !link) { duplicateInstance(source.id); return; }
    if (action === 'move' && !link) {
      try {
        const instances = moveSceneNode(snapshot.instances, source.id, target, (id, part) => viewport.current?.linkWorldMatrix(id, part));
        setScene({ ...snapshot, instances, process: invalidateSceneProcess(snapshot.process) });
        setSelectedId(source.id); setSelectedPart(null);
        setNotice('已调整场景层级，保持零件当前位置；工艺路径需重新规划');
      } catch (error) { setNotice(error.message); }
      return;
    }
    if (action === 'move') {
      const sibling = snapshot.instances.find(item => item.id === target.instanceId);
      const relative = target.mode === 'before' || target.mode === 'after';
      const parentId = relative ? sibling?.parentId : target.instanceId;
      const parentLink = relative ? sibling?.parentLink : target.link;
      if (viewport.current?.isInsideBranch(source.id, link, parentId, parentLink)) {
        setNotice('不能将零件移到自身或自己的子层级');
        return;
      }
    }
    sceneAssetBusy.current = true;
    setLoading(action === 'library' ? '正在添加至资源库…' : '正在提取零件…');
    try {
      const world = viewport.current?.linkWorldMatrix(source.id, link);
      if (!world) throw new Error('零件模型尚未加载，请稍后重试');
      const response = await api('/api/assets/extract', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instance: source, link, name: link ? source.linkLabels?.[link] || selection.label || link : source.name }) });
      const { asset, links } = await response.json();
      setAssets(current => [...current, asset]);
      if (action === 'library') {
        setActiveTab('assets'); setActiveAssetGroup(asset.group || defaultAssetGroup(asset));
        setNotice(`已将「${asset.name}」单独添加至资源库`);
        return;
      }
      if (sceneRef.current.id !== snapshot.id || sceneRef.current.instances !== snapshot.instances) throw new Error('场景已变更，零件已保存至资源库，请重新操作');
      let instance = { ...makeInstance(asset), ...matrixPose(world) };
      let instances;
      if (action === 'move') {
        if (target.instanceId === source.id && links.includes(target.link)) throw new Error('不能将零件移到自己的子层级；已提取的资源可在资源库中使用');
        const detached = detachSceneBranch(snapshot.instances, source.id, instance, links);
        instances = moveSceneNode(detached, instance.id, target, (id, part) => id === instance.id ? world.clone() : viewport.current?.linkWorldMatrix(id, part));
      } else {
        instance = { ...instance, name: `${instance.name} 副本`, position: [instance.position[0] + .5, ...instance.position.slice(1)] };
        const mounted = snapshot.instances.filter(item => item.parentId === source.id && links.includes(item.parentLink));
        const descendants = snapshot.instances.filter(item => mounted.some(root => item.id === root.id || isDescendant(item.id, root.id, snapshot.instances)));
        const ids = new Map(descendants.map(item => [item.id, crypto.randomUUID().slice(0, 8)]));
        const copies = descendants.map(item => ({ ...structuredClone(item), id: ids.get(item.id), name: `${item.name} 副本`, parentId: ids.get(item.parentId) || instance.id }));
        instances = [...snapshot.instances, instance, ...copies];
      }
      setScene(current => current.id === snapshot.id && current.instances === snapshot.instances ? { ...current, instances, process: invalidateSceneProcess(current.process) } : current);
      setSelectedId(instance.id); setSelectedPart(null);
      setNotice(action === 'move' ? '已调整零件层级并保持当前位置；工艺路径需重新规划' : `已复制「${asset.name}」及其子层级`);
    } catch (error) { setNotice(error.message); }
    finally { sceneAssetBusy.current = false; setLoading(''); }
  };
  useEffect(() => {
    if (!tcpContextMenu) return;
    const close = event => { if (event.key === 'Escape') setTcpContextMenu(null); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [tcpContextMenu]);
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
      if (sceneRef.current.id === item.id) { processStartPositionsRef.current.delete(item.id); setScene(emptyScene()); setSelectedId(null); setSelectedPart(null); }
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
  const visibleAssets = useMemo(() => assets.filter(asset => (asset.group || defaultAssetGroup(asset)) === activeAssetGroup && asset.name.toLowerCase().includes(query.toLowerCase())), [assets, activeAssetGroup, query]);
  const moveAssetToGroup = async (asset, group) => {
    try {
      const response = await api(`/api/assets/${encodeURIComponent(asset.id)}/group`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ group }) });
      const updated = await response.json();
      setAssets(current => current.map(item => item.id === asset.id ? updated : item));
      setAssetContextMenu(null);
      setNotice(`「${asset.name}」已移至${assetGroups.find(item => item.id === group).label}`);
    } catch (error) { setNotice(error.message); }
  };

  const appendProcessReport = entries => setProcessLogs(current => [...current, ...entries.map(entry => ({ ...entry, sceneId: sceneRef.current.id, id: crypto.randomUUID(), timestamp: Date.now() }))].slice(-200));
  const navigateProcessLog = entry => {
    if (entry.sceneId !== sceneRef.current.id || !sceneRef.current.process?.workpieces.some(item => item.id === entry.workpieceId)) return;
    setProcessPoint(null);
    setProcessSelection({ type: 'part', id: entry.workpieceId, tab: 'flow', operationId: entry.operationId, navigationId: crypto.randomUUID() });
  };
  const alignProcessTcp = operation => {
    const alignment = viewport.current?.alignedProcessTcpRotation(operation);
    const instance = sceneRef.current.instances.find(item => item.id === alignment?.instanceId);
    if (!instance) { setNotice('请先选择已加载且配置了 TCP Tool 的机器人'); return; }
    updateInstance(instance.id, { tcpTools: instance.tcpTools.map(tool => tool.id === alignment.tcpToolId ? { ...tool, rotation: alignment.rotation } : tool) });
    setNotice('TCP +Z 已对齐法兰面正方向；请重新启动工序生成轨迹');
  };
  const evaluateProcess = async () => {
    if (planningControllerRef.current) throw new Error('路径规划正在进行，请等待或取消');
    const currentScene = sceneRef.current;
    if (currentScene.process?.station?.state === 'running') throw new Error('请先暂停仿真再规划');
    const controller = new AbortController();
    const { signal } = controller;
    const planning = { controller, sceneId: currentScene.id };
    planningControllerRef.current = planning;
    pointPreviewRef.current = null;
    setProcessPoint(null);
    setLoading('路径规划中…');
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    try {
    throwIfPlanningAborted(signal);
    const process = currentScene.process || emptyProcess();
    const seedValues = {};
    const fixtureAngles = new Map();
    const toolVisibility = playbackLinks({ ...process, station: {} }, currentScene.instances);
    const { trajectories, reachability, operations } = await planWorkflowOperations(process, async (operation, planningProcess) => {
        setLoading(`${process.workpieces.find(item => item.id === operation.workpieceId)?.name || '任务'} · ${operation.name} 路径规划中…`);
        if (isFixtureFlip(operation)) {
          const { instanceId, jointName } = operation.flip;
          const key = JSON.stringify([instanceId, jointName]);
          const previousAngle = fixtureAngles.get(key) ?? currentScene.instances.find(item => item.id === instanceId)?.jointValues?.[jointName] ?? 0;
          const trajectory = fixtureFlipTrajectory(operation, currentScene, assetsRef.current, processTrajectoryVersion, previousAngle);
          const end = trajectory.points.at(-1);
          fixtureAngles.set(key, end[0]);
          const joints = Object.fromEntries(trajectory.axes.map((axis, index) => [axis.jointName, end[index]]));
          viewport.current.setProcessJointValues(new Map([[instanceId, joints]]));
          return { trajectory, reachability: { pointCount: trajectory.points.length, axisCount: trajectory.axes.length } };
        }
        if (!isFixedCamera(operation) && !operation.robotId) throw new Error('未指定执行机器人');
        const fixedPose = isFixedCamera(operation) ? viewport.current.processFixedCameraTcpPose(operation) : null;
        if (isFixedCamera(operation) && !fixedPose) throw new Error(`${operation.name} 绑定的场景相机 TCP 未加载或已失效`);
        const dependencies = operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : [];
        const plannedPredecessors = dependencies.filter(id => planningProcess.trajectories?.[id]);
        if (operation.type === 'waiting' && plannedPredecessors.length !== 1) throw new Error(`${operation.name} 需要唯一已规划的前置工序 retract/retreat 点`);
        const predecessorId = operation.type === 'waiting' ? plannedPredecessors[0] : dependencies.at(-1);
        const predecessor = process.operations.find(item => item.id === predecessorId);
        const predecessorTrajectory = predecessorId ? planningProcess.trajectories?.[predecessorId] : null;
        if (operation.type === 'waiting') {
          if (predecessor?.robotId !== operation.robotId || predecessor?.robotSystemId !== operation.robotSystemId) throw new Error(`${operation.name} 必须与前置工序使用同一机器人系统`);
          if (!predecessorTrajectory?.retractValues || !predecessorTrajectory.retractPosition) throw new Error(`${operation.name} 的前置工序缺少 retract/retreat 点，请重新规划`);
          if (predecessorTrajectory.home) throw new Error(`${operation.name} 的前置工序已返回 HOME，请重新规划轨迹`);
        }
        const waitingSeedValues = operation.type === 'waiting' && predecessorTrajectory?.retractValues
          ? { ...seedValues, ...Object.fromEntries(predecessorTrajectory.axes.map((axis, index) => [`${axis.instanceId}:${axis.jointName}`, predecessorTrajectory.retractValues[index]])) }
          : seedValues;
        const waitingOperation = operation.type === 'waiting' ? { ...operation, retractSourceType: predecessor.type } : operation;
        const waitingActualPosition = operation.type === 'waiting' ? viewport.current.processToolWorldPosition(waitingOperation, waitingSeedValues) : null;
        const waitingPosition = operation.type === 'waiting' ? predecessorTrajectory.retractPosition : null;
        if (operation.type === 'waiting' && !waitingActualPosition) throw new Error(`${operation.name} 的 TCP 尚未加载`);
        if (operation.type === 'waiting' && Math.hypot(...waitingPosition.map((value, axis) => value - waitingActualPosition[axis])) > 0.005) throw new Error(`${operation.name} 的 TCP 与前置工序不一致，请选择相同 TCP Tool`);
        const homePosition = operation.type === 'home' ? viewport.current.processToolWorldPosition(operation, seedValues) : null;
        if (operation.type === 'home' && !homePosition) throw new Error(`${operation.name} 的机器人 TCP 尚未加载`);
        const planningOperation = fixedPose ? { ...operation, camera: { ...operation.camera, position: fixedPose.position, rotation: fixedPose.rotation } } : waitingPosition ? { ...waitingOperation, waitingPosition, waitTargetPosition: waitingPointPosition(waitingPosition, operation.tcpOffsetMm) } : homePosition ? { ...operation, homePosition } : operation;
        const points = operationPoints(planningOperation, planningProcess);
        if (!points.length) throw new Error('没有有效工艺点位');
        const planningWorkpieces = planningWorkpiecePoses(operation, planningProcess);
        for (const workpiece of planningWorkpieces) viewport.current.setProcessWorkpiecePose(workpiece.id, workpiece);
        viewport.current.setPlaybackLinks(toolVisibility);
        const targetSeedValues = reusableOperationStartSeeds(planningOperation, points, planningProcess.trajectories);
        const trajectory = fixedPose ? { version: processTrajectoryVersion, axes: [], start: [], points: [[]], segments: [], tcpFrames: [fixedPose.quaternion], home: null, initialDistanceMm: 0, homeDistanceMm: 0, tcpToolId: fixedPose.tcpToolId, tcpToolName: fixedPose.name, fixedInstanceId: fixedPose.instanceId } : await viewport.current.planProcessOperation(planningOperation, points, operation.type === 'waiting' ? waitingSeedValues : seedValues, { signal, targetSeedValues });
        if (operation.type === 'waiting' && trajectory.tcpToolId !== predecessorTrajectory.tcpToolId) throw new Error(`${operation.name} 的 TCP Tool 与前置工序不一致`);
        for (const event of trajectory.linkEvents || []) {
          for (const [id, links] of Object.entries(event.links)) {
            toolVisibility.set(id, { ...toolVisibility.get(id), ...links });
          }
        }
        if (waitingPosition) trajectory.waitingPosition = waitingPosition;
        if (homePosition) trajectory.homePosition = homePosition;
        if (operation.type === 'camera') trajectory.cameraResult = viewport.current.captureProcessCamera(operation, trajectory, planningWorkpieces);
        trajectory.segmentWeights = operationSegmentWeights(planningOperation, planningProcess, trajectory);
        trajectory.steps = operationPointSteps(planningOperation, planningProcess, trajectory);
        trajectory.axes.forEach((axis, index) => { seedValues[`${axis.instanceId}:${axis.jointName}`] = (trajectory.home || trajectory.points.at(-1))[index]; });
        return { trajectory, reachability: { pointCount: points.length, axisCount: trajectory.axes.length, ignorePlanningCollisions: trajectory.ignorePlanningCollisions, tcpToolName: trajectory.tcpToolName, maxTiltDeg: trajectory.maxTiltDeg, flangeOrientation: trajectory.flangeOrientation, tcpOrientation: trajectory.tcpOrientation, cameraResult: trajectory.cameraResult, fixedCamera: isFixedCamera(operation) } };
    }, { signal });
    throwIfPlanningAborted(signal);
    setLoading('正在检查轨迹干涉…');
    let interference = { checkedSamples: 0, candidates: [] };
    try { interference = await viewport.current.inspectProcessTrajectories({ ...process, operations }, trajectories, { signal }); }
    catch (error) { if (error.name === 'AbortError') throw error; interference.error = error.message; }
    throwIfPlanningAborted(signal);
    if (sceneRef.current.id !== currentScene.id) throw new DOMException('场景已切换，已取消规划', 'AbortError');
    applyPlaybackPose(process);
    const report = buildProcessReport(currentScene, assetsRef.current, reachability, interference);
    appendProcessReport(report);
    return { trajectories, reachability, report, plannedScene: currentScene };
    } finally {
      if (planningControllerRef.current === planning) {
        planningControllerRef.current = null;
        setLoading(null);
        applyPlaybackPose(sceneRef.current.process, playbackFractionRef.current);
      }
    }
  };
  const exportProcessReport = async () => {
    if (exportingProcessReport) return;
    setExportingProcessReport(true);
    try {
      const currentScene = sceneRef.current;
      const generatedAt = Date.now();
      const { report } = await evaluateProcess();
      const bytes = await createProcessReportXlsx(currentScene, report, generatedAt);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = processReportFileName(currentScene.name, generatedAt);
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setNotice('仿真报告已导出为 Excel');
    } catch (error) { setNotice(`导出仿真报告失败：${error.message}`); }
    finally { setExportingProcessReport(false); }
  };

  return <div className="app-shell">
    <header className="topbar">
      <div className="brand"><img className="brand-icon" src="/brand/robim-simulation-logo.png" alt="RoBIM Logo" /><div className="brand-copy"><strong>RoBIM_Simulation Platform</strong></div></div>
      <nav className="workspace-tabs" aria-label="工作区"><button className={workspaceTab === 'scene' ? 'active' : ''} onClick={() => setWorkspaceTab('scene')}>场景搭建</button><button className={workspaceTab === 'process' ? 'active' : ''} onClick={() => setWorkspaceTab('process')}>工艺仿真</button><button className={workspaceTab === 'process-config' ? 'active' : ''} onClick={() => setWorkspaceTab('process-config')}>工艺配置</button><button className={workspaceTab === 'simplify' ? 'active' : ''} onClick={() => setWorkspaceTab('simplify')}>模型简化</button></nav>
      {workspaceTab !== 'simplify' && <><div className="header-divider" />
      <div className="scene-heading"><span>{workspaceTab === 'process' || workspaceTab === 'process-config' ? '当前项目' : '场景文件'}</span>{workspaceTab === 'process' || workspaceTab === 'process-config' ? <strong>{scene.name}</strong> : <input value={scene.name} onChange={event => setScene(current => ({ ...current, name: event.target.value }))} aria-label="场景名称" />}</div>{workspaceTab === 'scene' && <button className="project-heading-edit" title="编辑项目名称与描述" aria-label="编辑项目名称与描述" onClick={() => openProjectEditor(scene)}><Pencil size={15} /></button>}
      <div className="header-actions">{workspaceTab === 'scene' && <button className="ghost-button" onClick={() => { setScene(emptyScene()); setSelectedId(null); setMoveEnabled(false); setSnapEdit(null); }}><FilePlus2 size={16} /> 新建</button>}<button className="ghost-button" onClick={save}><Save size={16} /> 保存</button>{workspaceTab === 'scene' && <button className="accent-button" onClick={exportAll}><Download size={16} /> 导出整场景 URDF</button>}</div></>}
    </header>
    <div className={`workspace ${workspaceTab === 'process' ? 'process-mode' : ''}`} hidden={workspaceTab === 'simplify' || workspaceTab === 'process-config'}>
      {workspaceTab === 'process' && <ProcessTaskTree scene={scene} pinnedPaths={pinnedPaths} onTogglePath={togglePath} initialParts={scenes.find(item => item.id === scene.id)?.process?.workpieces} startPositions={processStartPositionsRef.current.get(scene.id)} assets={assets} selection={processSelection} onSelect={setProcessSelection} onExportWorkpiece={downloadWorkpieceData} onChange={change => setScene(current => ({ ...current, process: typeof change === 'function' ? change(current.process || emptyProcess()) : change }))} onNotice={setNotice} onItemDeleted={() => { setProcessPoint(null); setProcessSnap(null); }} zoneCenter={zone => viewport.current?.linkWorldMatrix(zone.id) ? new THREE.Vector3().setFromMatrixPosition(viewport.current.linkWorldMatrix(zone.id)).toArray() : zone.position} />}
      <aside className={`library-panel ${mobilePanel === 'library' ? 'mobile-open' : ''}`} hidden={workspaceTab === 'process'}>
        <div className="panel-top"><div className="panel-title"><FolderOpen size={17} /> {activeTab === 'assets' ? '设备资源库' : '项目库'}</div>{activeTab === 'assets' ? <button className="icon-button" title="导入设备资源" onClick={() => setShowImport(true)}><Plus size={18} /></button> : <button className="icon-button" title="导入工艺、场景或仿真任务" onClick={() => setProjectImportOpen(true)}><Upload size={17} /></button>}</div>
        <div className="tabs"><button className={activeTab === 'assets' ? 'active' : ''} onClick={() => setActiveTab('assets')}>设备资源库 <b>{assets.length}</b></button><button className={activeTab === 'scenes' ? 'active' : ''} onClick={() => setActiveTab('scenes')}>项目库 <b>{scenes.length}</b></button></div>
        {activeTab === 'assets' ? <>
          <div className="asset-group-tabs" role="tablist" aria-label="资源分类">{assetGroups.map(group => <button key={group.id} type="button" role="tab" aria-selected={activeAssetGroup === group.id} className={activeAssetGroup === group.id ? 'active' : ''} onClick={() => setActiveAssetGroup(group.id)}>{group.label}<span>{assets.filter(asset => (asset.group || defaultAssetGroup(asset)) === group.id).length}</span></button>)}</div>
          <div className="search-field"><Search size={15} /><input placeholder="搜索设备资源" value={query} onChange={event => setQuery(event.target.value)} /></div>
          <div className="library-list">{visibleAssets.map(asset => <div className="asset-card-wrap" key={asset.id} onContextMenu={event => { event.preventDefault(); setAssetContextMenu({ asset, x: event.clientX, y: event.clientY }); setMoveSubmenuOpen(false); }}><button className="asset-card" onClick={() => addAsset(asset)} draggable onDragStart={event => event.dataTransfer.setData('assetId', asset.id)}><span className="asset-icon">{asset.id === MARKER_ASSET_ID ? <MapPin size={23} /> : <Box size={23} />}</span><span className="asset-info"><strong>{asset.name}</strong><small>{asset.id === MARKER_ASSET_ID ? '矩形区域 · 上料 / 放置 / 下料' : asset.kind === 'parametric-rail' ? '参数化 URDF · 1–3 个底座' : asset.id === HANDLING_GANTRY_ASSET_ID ? '参数化 URDF · 双搬运头 XYZR' : `${asset.urdf ? 'URDF 总成' : '网格模型'} · ${asset.files.filter(file => /\.stl$/i.test(file)).length} 个网格`}</small></span><Plus size={16} className="asset-plus" /></button>{asset.id !== MARKER_ASSET_ID && <button className="asset-card-delete" title={`删除资源 ${asset.name}`} aria-label={`删除资源 ${asset.name}`} onClick={() => setAssetToDelete(asset)}><Trash2 size={14} /></button>}</div>)}</div>
        </> : <div className="library-list scenes-list">{scenes.map(item => <div key={item.id} className="scene-card-wrap"><button className="scene-card" onClick={() => { if (sceneRef.current.id !== item.id) setLoading('正在加载场景…'); processStartPositionsRef.current.delete(item.id); setScene(item); setSelectedId(null); setMoveEnabled(false); setSnapEdit(null); }}><Grid2X2 size={19} /><span><strong>{item.name}</strong>{item.description && <small className="scene-card-description" title={item.description}>{item.description}</small>}<small>{item.instances.length} 个组件 · {new Date(item.updatedAt).toLocaleString('zh-CN')}</small></span><ChevronRight size={15} /></button><button className="scene-card-edit" title={`编辑项目 ${item.name}`} aria-label={`编辑项目 ${item.name}`} onClick={() => openProjectEditor(item)}><Pencil size={15} /></button><button className="scene-card-delete" title={`删除项目 ${item.name}`} onClick={() => setProjectToDelete(item)}><Trash2 size={15} /></button></div>)}</div>}
        <div className="library-footer"><small>{activeTab === 'assets' ? '设备资源路径' : '项目文件路径'}</small><span title={activeTab === 'assets' ? assetPath : projectPath}>{(activeTab === 'assets' ? assetPath : projectPath) || libraryPath || '正在连接…'}</span></div>
      </aside>
      <main className="center-column">
        {workspaceTab === 'process' && <div className="process-viewport-toolbar">
          <div className="process-viewport-title"><span className="status-dot" /><strong>工艺仿真视图</strong></div>
          <div className="process-viewport-actions">
            <button onClick={() => setPostDialogOpen(true)}><Download size={14} /> 生成 / 发送程序</button>
            <button className={collision.showCollision ? 'active' : ''} aria-pressed={collision.showCollision} onClick={() => setCollisionDialogOpen(true)} title="打开碰撞检测设置"><Shield size={14} /> 碰撞检测</button>
            <ProcessDisplaySettings grid={gridVisible} onGridChange={setGridVisible} layers={pathLayers} onLayerChange={setPathLayers} />
            <button onClick={() => viewport.current?.fit()}><Crosshair size={15} /> 适应视图</button>
          </div>
        </div>}
        <div className="viewport-toolbar"><div><span className="status-dot" /> 3D 场景视图 <span className="separator">/</span> <strong>{scene.name}</strong></div><div className="viewport-tools">{selected && <div className="transform-modes"><button className={transformMode === 'translate' ? 'active' : ''} onClick={() => setTransformMode('translate')} title="移动控制轴" disabled={!moveEnabled}><Move size={15} /> 移动</button><button className={transformMode === 'rotate' ? 'active' : ''} onClick={() => setTransformMode('rotate')} title="旋转控制轴 · 按住 Shift 每 90° 吸附" disabled={!moveEnabled}><RotateCw size={15} /> 旋转</button></div>}<button className={`move-state-button ${moveEnabled ? 'active' : ''}`} aria-pressed={moveEnabled} onClick={() => setMoveEnabled(current => !current)} title={moveEnabled ? '关闭拖动模式' : '开启拖动模式'}><Move size={16} /> {moveEnabled ? '移动中' : '启用移动'}</button><button className={`grid-toggle ${gridVisible ? 'active' : ''}`} aria-pressed={gridVisible} aria-label="地面网格" onClick={() => setGridVisible(current => !current)} title={gridVisible ? '隐藏地面网格' : '显示地面网格'}><Grid2X2 size={15} /> 地面网格</button><button onClick={() => viewport.current?.fit()} title="适应视图"><Crosshair size={16} /> 适应视图</button><span>{moveEnabled ? transformMode === 'rotate' ? '拖动旋转控制轴 · 按住 Shift 每 90° 吸附' : '左键拖拽组件或控制轴' : '点击选中组件 · 视窗启用移动后可拖拽'} · 右键旋转视角</span></div><div className="mobile-panel-actions">{selected && <><button className={transformMode === 'translate' ? 'active' : ''} onClick={() => setTransformMode('translate')} title="移动控制轴" disabled={!moveEnabled}><Move size={15} /></button><button className={transformMode === 'rotate' ? 'active' : ''} onClick={() => setTransformMode('rotate')} title="旋转控制轴 · 按住 Shift 每 90° 吸附" disabled={!moveEnabled}><RotateCw size={15} /></button></>}<button className={`move-state-button ${moveEnabled ? 'active' : ''}`} aria-pressed={moveEnabled} onClick={() => setMoveEnabled(current => !current)} title={moveEnabled ? '关闭拖动模式' : '开启拖动模式'} aria-label={moveEnabled ? '关闭移动' : '启用移动'}><Move size={15} /></button><button className={`grid-toggle ${gridVisible ? 'active' : ''}`} aria-pressed={gridVisible} aria-label="地面网格" onClick={() => setGridVisible(current => !current)} title={gridVisible ? '隐藏地面网格' : '显示地面网格'}><Grid2X2 size={15} /></button><button onClick={() => setMobilePanel(current => current === 'library' ? null : 'library')}>资源库</button><button onClick={() => setMobilePanel(current => current === 'inspector' ? null : 'inspector')}>属性</button></div></div>
        <div className="viewport-wrap"><div className="viewport" ref={viewportElement} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (workspaceTab !== 'scene') return; const asset = assetsRef.current.find(item => item.id === event.dataTransfer.getData('assetId')); if (asset) addAsset(asset); }} />
          {canMeasure && <MeasureTools mode={measureMode} result={measureResult} onModeChange={setMeasureMode} onClear={() => viewport.current?.setMeasureMode(measureMode)} />}
          {workspaceTab === 'process' && processSnap && <div className="process-viewport-hint" role="status">悬停网格预览吸附点，点击确认。按 Esc 取消。</div>}
          {workspaceTab === 'process' && <div className="process-floating-controls">
            <ProcessPlaybackBar timeline={playbackTimeline} time={playbackTime} state={scene.process?.station?.state || 'idle'} speed={simulationSpeed} disabled={Boolean(loading) || Boolean(pendingWorkpieceMove)} onToggle={togglePlayback} onSeek={seekPlayback} onStop={() => seekPlayback(0, true)} onSpeed={setSimulationSpeed} />
            <ProcessLog entries={processLogs} activeSceneId={scene.id} onNavigate={navigateProcessLog} onReport={() => evaluateProcess().catch(error => setNotice(error.message))} onExport={exportProcessReport} exporting={exportingProcessReport} loading={Boolean(loading)} />
          </div>}
          {loading && <div className="app-loading-backdrop" role="status" aria-live="polite"><LoaderCircle className="app-loading-icon" aria-hidden="true" />{loading}{planningControllerRef.current && <ProcessButton className="process-cancel-planning" onClick={() => planningControllerRef.current?.controller.abort()}>取消规划（Esc）</ProcessButton>}</div>}
        </div>
        <SceneHierarchy instances={scene.instances} assets={assets} selectedId={selectedId} selectedPart={selectedPart} onSelect={id => { setSelectedId(id); setSelectedPart(null); }} onSelectPart={part => { setSelectedId(part.instanceId); setSelectedPart(part); }} onRemove={removeInstance} onRemovePart={removePart} onDuplicate={duplicateInstance} onDuplicatePart={selection => extractScenePart(selection, 'copy')} onMove={(selection, target) => extractScenePart(selection, 'move', target)} busy={Boolean(loading)} onContextMenu={setTcpContextMenu} />
      </main>
      <div className="process-inspector" hidden={workspaceTab === 'process'}>{selectedPart && selected && selectedAsset ? <PartInspectorPanel key={`${selected.id}:${selectedPart.link}`} instance={selected} asset={selectedAsset} selection={selectedPart} onUpdate={patch => updateInstance(selected.id, patch)} onRemove={removePart} mobileOpen={mobilePanel === 'inspector'} /> : <InspectorPanel
        selected={selected}
        asset={selectedAsset}
        instances={scene.instances}
        activeTab={inspectorTab}
        onTab={setInspectorTab}
        onUpdate={patch => updateInstance(selected.id, patch)}
        onRailParameters={patch => selectedAsset?.id === HANDLING_GANTRY_ASSET_ID ? updateHandlingGantryParameters(selected.id, patch) : selectedAsset?.id === GANTRY_ASSET_ID ? updateGantryParameters(selected.id, patch) : updateRailParameters(selected.id, patch)}
        onRemove={() => removeInstance(selected.id)}
        onAddSnap={addSnapPoint}
        onChangeSnap={changeSnapPoint}
        snapEdit={snapEdit?.instanceId === selectedId ? snapEdit : null}
        onSnapEdit={pointId => setSnapEdit(current => current?.instanceId === selectedId && current.pointId === pointId ? null : { instanceId: selectedId, pointId })}
        snapAnchorMode={snapAnchorMode}
        onSnapAnchorMode={setSnapAnchorMode}
        snapPickTolerancePx={snapPickTolerancePx}
        mobileOpen={mobilePanel === 'inspector'}
      />}</div>
      {workspaceTab === 'process' && <ProcessInspector onPlaybackToggle={togglePlayback} scene={scene} assets={assets} onMoveWorkpiece={requestWorkpieceMove} selection={processSelection} selectedPoint={processPoint} onSelectPoint={chooseProcessPoint} pointIK={pointIK} snapTarget={processSnap} zoneCenter={zone => viewport.current?.linkWorldMatrix(zone.id) ? new THREE.Vector3().setFromMatrixPosition(viewport.current.linkWorldMatrix(zone.id)).toArray() : zone.position} collisionDialogOpen={collisionDialogOpen} loading={Boolean(loading)} onCloseCollision={open => setCollisionDialogOpen(Boolean(open))} onChange={change => setScene(current => ({ ...current, process: typeof change === 'function' ? change(current.process || emptyProcess()) : change }))} onReset={() => {
        const saved = scenes.find(item => item.id === sceneRef.current.id);
        setScene(current => ({ ...current, process: resetSelectedProcessTasks(current.process || emptyProcess(), saved?.process, processStartPositionsRef.current.get(current.id)) }));
        setProcessPoint(null);
      }} onFlangeAxisChange={(operation, sign) => updateInstance(operation.robotId, { flangeAxisSigns: { ...(sceneRef.current.instances.find(item => item.id === operation.robotId)?.flangeAxisSigns || {}), [operation.robotSystemId || 'default']: sign } })} onFlangeTargetChange={(operation, sign) => updateInstance(operation.robotId, { flangeWorldZSigns: { ...(sceneRef.current.instances.find(item => item.id === operation.robotId)?.flangeWorldZSigns || {}), [operation.robotSystemId || 'default']: sign } })} onFlangeDirection={operation => viewport.current?.processFlangeWorldDirection(operation)} onCameraTcpPose={operation => viewport.current?.processFixedCameraTcpPose(operation)} onNotice={setNotice} onProcessError={(operation, error) => appendProcessReport([operationErrorEntry(sceneRef.current.process || emptyProcess(), operation, error, '工序执行')])} onChooseSnap={setProcessSnap} onAlignTcp={alignProcessTcp} onPlanOperations={async () => {
        const planningScene = sceneRef.current;
        const startPositions = new Map((planningScene.process?.workpieces || []).map(part => [part.id, [...part.position]]));
        const result = await evaluateProcess();
        const failed = result.reachability.find(item => item.error);
        if (failed) {
          const operation = sceneRef.current.process?.operations.find(item => item.id === failed.operationId);
          throw new Error(operation ? operationErrorEntry(sceneRef.current.process, operation, failed.error).message : `${failed.name}：${failed.error}`);
        }
        processStartPositionsRef.current.set(planningScene.id, startPositions);
        return { trajectories: result.trajectories, plannedScene: result.plannedScene };
      }} />}
    </div>
    {workspaceTab === 'process-config' && <ProcessConfig scene={scene} scenes={scenes} assets={assets} selection={processSelection} planningBusy={Boolean(loading)} onPlanningChange={change => {
      setScene(current => ({ ...current, process: change(current.process || emptyProcess()) }));
      setProcessPoint(null);
    }} onDispatch={async (workflow, target) => {
      const source = target.scene.id === sceneRef.current.id ? sceneRef.current : target.scene;
      const next = dispatchWorkflow(source, assetsRef.current, workflow, target);
      const response = await api(`/api/scenes/${source.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...next, expectedUpdatedAt: source.updatedAt }) });
      const saved = await response.json();
      setScenes(current => [saved, ...current.filter(item => item.id !== saved.id)]);
      if (sceneRef.current.id === saved.id) {
        processStartPositionsRef.current.delete(saved.id);
        setScene(saved); setProcessSelection({ type: 'task', id: target.taskId }); setProcessPoint(null); setProcessSnap(null);
      }
      setNotice(`流程 v${workflow.version} 已下发并保存到「${saved.name}」的 ${target.workpieceIds.length} 个工件；请重新规划`);
    }} />}
    <ModelSimplifier active={workspaceTab === 'simplify'} assets={assets} onAssetsCreated={created => { setAssets(current => [...current, ...created]); setActiveTab('assets'); setActiveAssetGroup(created[0]?.group || defaultAssetGroup(created[0])); setWorkspaceTab('scene'); setNotice(`已将 ${created.length} 个简化零部件加入设备资源库`); }} />
    {workspaceTab === 'scene' && tcpContextMenu && <div className="tcp-context-backdrop" onClick={() => setTcpContextMenu(null)} onContextMenu={event => { event.preventDefault(); setTcpContextMenu(null); }}><div className="tcp-context-menu" role="menu" aria-label="零件操作" style={{ left: Math.max(8, Math.min(tcpContextMenu.x, window.innerWidth - 200)), top: Math.max(8, Math.min(tcpContextMenu.y, window.innerHeight - 140)) }} onClick={event => event.stopPropagation()}>
      {scene.instances.find(item => item.id === tcpContextMenu.instanceId)?.workpieceId && <button role="menuitem" onClick={() => { downloadWorkpieceData(scene.instances.find(item => item.id === tcpContextMenu.instanceId).workpieceId); setTcpContextMenu(null); }}>导出工件</button>}
      <button role="menuitem" autoFocus disabled={Boolean(loading)} onClick={() => { extractScenePart(tcpContextMenu, 'copy'); setTcpContextMenu(null); }}>复制{tcpContextMenu.link ? '零件' : '组件'}</button>
      <button role="menuitem" disabled={Boolean(loading)} onClick={() => { extractScenePart(tcpContextMenu, 'library'); setTcpContextMenu(null); }}>单独添加至资源库</button>
      <button role="menuitem" onClick={() => { setTcpEditor(tcpContextMenu); setTcpContextMenu(null); }}>设置 TCP</button>
    </div></div>}
    {workspaceTab === 'scene' && activeTab === 'assets' && assetContextMenu && <div className="asset-menu-backdrop" onClick={() => setAssetContextMenu(null)} onContextMenu={event => { event.preventDefault(); setAssetContextMenu(null); }}><div className="asset-context-menu" role="menu" aria-label={`${assetContextMenu.asset.name} 资源操作`} style={{ left: Math.max(8, Math.min(assetContextMenu.x, window.innerWidth - 330)), top: Math.max(8, Math.min(assetContextMenu.y, window.innerHeight - 170)) }} onClick={event => event.stopPropagation()} onMouseLeave={() => setMoveSubmenuOpen(false)}><button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={moveSubmenuOpen} onMouseEnter={() => setMoveSubmenuOpen(true)} onClick={() => setMoveSubmenuOpen(true)}>移动至 <ChevronRight size={14} /></button>{moveSubmenuOpen && <div className="asset-context-submenu" role="menu" aria-label="资源分组">{assetGroups.map(group => <button type="button" role="menuitem" key={group.id} onClick={() => moveAssetToGroup(assetContextMenu.asset, group.id)}>{group.label}{(assetContextMenu.asset.group || defaultAssetGroup(assetContextMenu.asset)) === group.id && <Check size={14} />}</button>)}</div>}</div></div>}
    {workspaceTab === 'scene' && tcpEditor && scene.instances.some(item => item.id === tcpEditor.instanceId && assets.some(asset => asset.id === item.assetId)) && <TcpEditorDialog key={tcpEditor.instanceId} instance={scene.instances.find(item => item.id === tcpEditor.instanceId)} asset={assets.find(item => item.id === scene.instances.find(instance => instance.id === tcpEditor.instanceId)?.assetId)} initialLink={tcpEditor.link} onSave={patch => updateInstance(tcpEditor.instanceId, patch)} onClose={() => setTcpEditor(null)} onError={error => setNotice(error.message)} />}
    {pendingWorkpieceMove && <ProcessDialog title="是否确认调整零件位置？" subtitle={`零件「${pendingWorkpieceMove.name}」`} className="workpiece-position-dialog" onClose={() => closeWorkpieceMove(false)} actions={<><ProcessButton size="md" onClick={() => closeWorkpieceMove(false)}>取消</ProcessButton><ProcessButton size="md" variant="primary" onClick={() => closeWorkpieceMove(true)}>确认调整</ProcessButton></>}><div className="workpiece-move-coordinates">{['X', 'Y', 'Z'].map((axis, index) => <div key={axis}><strong>{axis}</strong><span>{(pendingWorkpieceMove.originalPosition[index] * 1000).toFixed(2)} → {(pendingWorkpieceMove.position[index] * 1000).toFixed(2)} mm</span></div>)}</div><p className="bmj-process-dialog-warning">确认后清除已规划轨迹，并复位仿真状态；需要重新规划工艺路径。</p></ProcessDialog>}
    {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice('')}><X size={15} /></button></div>}
    {postDialogOpen && <PostProcessorDialog scene={scene} assets={assets} onCaptureGeometry={(operation, trajectory) => viewport.current?.capturePostOperationGeometry(operation, trajectory)} onReadBase={system => viewport.current?.postProcessBase(system)} onSaveProfile={(key, profile) => setScene(current => ({ ...current, postProcessorProfiles: { ...current.postProcessorProfiles, [key]: profile } }))} onClose={() => setPostDialogOpen(false)} onNotice={setNotice} />}
    {projectToEdit && <div className="modal-backdrop" onClick={() => setProjectToEdit(null)}><form className="import-modal project-edit-modal" role="dialog" aria-modal="true" aria-label="编辑项目信息" onClick={event => event.stopPropagation()} onSubmit={saveProjectDetails}><div className="modal-header"><div><small>PROJECT LIBRARY</small><h2>编辑项目信息</h2></div><button type="button" className="icon-button" onClick={() => setProjectToEdit(null)}><X size={18} /></button></div><label className="field-label">项目名称<input autoFocus required maxLength={100} value={projectDetails.name} onChange={event => setProjectDetails(current => ({ ...current, name: event.target.value }))} /></label><label className="field-label">项目描述<textarea rows={4} maxLength={1000} placeholder="描述项目用途或场景配置（选填）" value={projectDetails.description} onChange={event => setProjectDetails(current => ({ ...current, description: event.target.value }))} /></label><div className="modal-actions"><button type="button" className="ghost-button" onClick={() => setProjectToEdit(null)}>取消</button><button className="accent-button">保存信息</button></div></form></div>}
    {projectToDelete && <div className="modal-backdrop" onClick={() => setProjectToDelete(null)}><div className="delete-modal" role="dialog" aria-modal="true" aria-label="删除项目" onClick={event => event.stopPropagation()}><div className="modal-header"><div><small>SCENE LIBRARY</small><h2>删除项目</h2></div><button className="icon-button" onClick={() => setProjectToDelete(null)}><X size={18} /></button></div><p>确定删除「{projectToDelete.name}」？资源库中的场景文件会被移除。</p><div className="modal-actions"><button className="ghost-button" onClick={() => setProjectToDelete(null)}>取消</button><button className="danger-confirm" onClick={deleteProject}>删除项目</button></div></div></div>}
    {assetToDelete && <div className="modal-backdrop" onClick={() => setAssetToDelete(null)}><div className="delete-modal" role="dialog" aria-modal="true" aria-label="删除设备资源" onClick={event => event.stopPropagation()}><div className="modal-header"><div><small>DEVICE LIBRARY</small><h2>删除设备资源</h2></div><button className="icon-button" onClick={() => setAssetToDelete(null)}><X size={18} /></button></div><p>确定删除「{assetToDelete.name}」及其资源文件？仍被项目使用的资源无法删除。</p><div className="modal-actions"><button className="ghost-button" onClick={() => setAssetToDelete(null)}>取消</button><button className="danger-confirm" onClick={deleteAsset}>删除资源</button></div></div></div>}
    {projectImportOpen && <ProjectImportDialog busy={projectImportBusy} file={projectImportFile} preview={projectImportPreview}
      conflict={projectImportConflict} onConflict={setProjectImportConflict} onFile={previewProjectImport}
      onSubmit={executeProjectImport} onClose={() => setProjectImportOpen(false)} />}
    {showImport && <div className="modal-backdrop" onClick={() => setShowImport(false)}><form className="import-modal" onClick={event => event.stopPropagation()} onSubmit={importAsset}><div className="modal-header"><div><small>DEVICE LIBRARY</small><h2>导入设备资源</h2></div><button type="button" className="icon-button" onClick={() => setShowImport(false)}><X size={18} /></button></div><div className="drop-zone"><Upload size={30} /><strong>选择 URDF、STL / STEP 及状态 JSON</strong><span>可一次选择多个文件；URDF 引用的网格请一起导入</span><input type="file" multiple accept=".urdf,.stl,.step,.stp,.json" onChange={event => setImportFiles([...event.target.files])} />{importFiles.length > 0 && <small>{importFiles.map(file => file.name).join(' · ')}</small>}</div><label className="field-label">资源名称<input value={importName} onChange={event => setImportName(event.target.value)} placeholder="留空则使用文件名" /></label><label className="field-label">网格原始单位<select value={importUnit} onChange={event => setImportUnit(event.target.value)}><option value="mm">毫米 mm</option><option value="m">米 m</option></select></label><div className="modal-actions"><button type="button" className="ghost-button" onClick={() => setShowImport(false)}>取消</button><button className="accent-button" disabled={!importFiles.length}>导入设备资源库</button></div></form></div>}
  </div>;
}
