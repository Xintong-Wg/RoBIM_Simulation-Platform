import { relaxedProcessThresholds } from './processThresholds.js';
import { planningCheckpoint, throwIfPlanningAborted } from './planningCancellation.js';
import { cuttingPoints, stitchedContours } from '@robim/cutting-library';
export { parseDxfWorkpiece, stitchedContours } from '@robim/cutting-library';
import * as THREE from 'three';
import { jointEnvelope } from './jointEnvelope.js';
import { solvePoseIK } from './poseIK.js';
import { currentWorkpieceZone, markerCapacities, zoneOccupancy } from '../markerZone.js';
import { motionAxesConflict, usesSingleAxisMotion } from './singleAxisMotion.js';
import { fixtureWorkpiecePose, isFixtureFlip } from './fixtureFlip.js';
import { getProcessStrategy, processStrategies, processStrategyDefaults, registerProcessStrategy } from './processStrategyRegistry.js';
import './processPackages/index.js';
export { getProcessStrategy, hasProcessStrategy, listProcessStrategies, processStrategies, processStrategyDefaults, processStrategyParameterKeys, processStrategyPoseDefaults, registerProcessStrategy } from './processStrategyRegistry.js';

export const defaultCollisionSettings = { inflationMm: 100, sceneInflationMm: 100, toolInflationMm: 100, warningDistanceMm: 100, showCollision: false, showDistance: false };
export const defaultProcessSettings = {
  handling: { safeDistanceMm: 0, safeHeightMm: 100, planningWeight: 1, tcpToleranceDeg: 10, flangeTiltLimitDeg: 20, pointSpeedMmS: 200, travelSpeedMmS: 400 },
  cutting: { includeContourDemo: true, safeHeightMm: 100, cutHeightMm: 10, transitionLengthMm: 20, maxAngularSpeedDegS: 20, tcpToleranceDeg: 20, flangeTiltLimitDeg: 70, pointSpeedMmS: 30, travelSpeedMmS: 150 },
  camera: { pointSpeedMmS: 200, photoMs: 500, computeMs: 1000, tcpToleranceDeg: 45, flangeTiltLimitDeg: 360, tcpReferenceAngleDeg: 0, tcpTiltLimitDeg: 45 },
};
export const emptyProcess = () => ({ tasks: [], workpieces: [], operations: [], plans: [], planner: { algorithm: 'RRTConnect', stepRad: 0.12 }, settings: Object.fromEntries(Object.keys(defaultProcessSettings).map(type => [type, processSettings(null, type)])), collision: { ...defaultCollisionSettings }, station: { state: 'idle', active: [], completed: [], elapsed: {} } });
export const processTrajectoryVersion = 26;

export function processSettings(process, type) {
  const strategy = getProcessStrategy(type);
  const fallback = defaultProcessSettings[type] || (strategy ? {
    safeHeightMm: strategy.defaults.safeHeightMm,
    pointSpeedMmS: strategy.defaults.pointSpeedMmS,
    travelSpeedMmS: strategy.defaults.travelSpeedMmS,
    tcpToleranceDeg: strategy.defaults.tcpToleranceDeg,
    flangeTiltLimitDeg: strategy.defaults.flangeTiltLimitDeg,
    tcpReferenceAngleDeg: strategy.defaults.tcpReferenceAngleDeg,
    tcpTiltLimitDeg: strategy.defaults.tcpTiltLimitDeg,
    flangeReferenceAngleDeg: strategy.defaults.flangeReferenceAngleDeg,
    useExternalAxes: strategy.defaults.useExternalAxes,
  } : {});
  return { ...fallback, ...relaxedProcessThresholds, ...process?.settings?.[type] };
}

export function updateProcessSettings(process, type, patch) {
  const settings = { ...process.settings, [type]: { ...processSettings(process, type), ...patch } };
  return applyProcessUpdate(process, { settings, operations: process.operations.map(operation => operation.type === type ? { ...operation, ...patch, ...(type === 'camera' ? { camera: { ...operation.camera, ...Object.fromEntries(['photoMs', 'computeMs'].filter(key => patch[key] !== undefined).map(key => [key, patch[key]])) } } : {}) } : operation) });
}

export function collisionSettings(process) {
  const setting = process?.collision || {};
  const positive = (value, fallback) => Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : fallback;
  const bounded = (value, fallback, min, max) => THREE.MathUtils.clamp(Number.isFinite(Number(value)) ? Number(value) : fallback, min, max);
  const legacyInflation = bounded(setting.inflationMm, defaultCollisionSettings.inflationMm, 0, 100);
  return { inflationMm: legacyInflation, sceneInflationMm: bounded(setting.sceneInflationMm, legacyInflation, 0, 100), toolInflationMm: bounded(setting.toolInflationMm, legacyInflation, 0, 100), warningDistanceMm: THREE.MathUtils.clamp(positive(setting.warningDistanceMm, defaultCollisionSettings.warningDistanceMm), 0, 2000), showCollision: setting.showCollision === true, showDistance: setting.showDistance === true };
}

export const defaultCameraSettings = { mount: 'inhand', imagingType: 'structured-light', distanceMm: 500, rangeMm: 0, fovDeg: 45, lineWidthDeg: 60, densityPercent: 300, photoMs: 500, computeMs: 1000, roi: [-1, -1, 1, 1] };

export const isFixedCamera = operation => operation.type === 'camera' && operation.camera?.mount === 'tohand';

export function cameraSettings(operation) {
  const setting = { photoMs: operation.photoMs, computeMs: operation.computeMs, ...operation.camera };
  const positive = (value, fallback) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
  const roi = Array.isArray(setting.roi) && setting.roi.length === 4 ? setting.roi.map(value => THREE.MathUtils.clamp(Number(value) || 0, -1, 1)) : defaultCameraSettings.roi;
  return { mount: setting.mount === 'tohand' ? 'tohand' : 'inhand', imagingType: setting.imagingType === 'line-laser' ? 'line-laser' : 'structured-light', distanceMm: positive(setting.distanceMm, 500), rangeMm: positive(setting.rangeMm, 0), fovDeg: THREE.MathUtils.clamp(positive(setting.fovDeg, 45), 1, 120), lineWidthDeg: THREE.MathUtils.clamp(positive(setting.lineWidthDeg, 60), 1, 150), densityPercent: THREE.MathUtils.clamp(positive(setting.densityPercent, defaultCameraSettings.densityPercent), 300, 1200), photoMs: positive(setting.photoMs, 500), computeMs: positive(setting.computeMs, 1000), roi: [Math.min(roi[0], roi[2]), Math.min(roi[1], roi[3]), Math.max(roi[0], roi[2]), Math.max(roi[1], roi[3])] };
}

export const defaultCuttingPoseLimits = { tcpToleranceDeg: defaultProcessSettings.cutting.tcpToleranceDeg, flangeTiltLimitDeg: defaultProcessSettings.cutting.flangeTiltLimitDeg };
export const defaultHandlingFlangeTiltDeg = defaultProcessSettings.handling.flangeTiltLimitDeg;
export const transitPointKinds = new Set(['approach', 'approach-pick', 'lift', 'transfer', 'retreat', 'retract', 'wait', 'descend']);
export const isTransitPoint = point => transitPointKinds.has(point.kind);

export function transitWaypointTargets(position) {
  return [[0, 0, 0], [0, 0, 0.04], [0, 0, 0.08], [0.04, 0, 0.04], [-0.04, 0, 0.04], [0, 0.04, 0.04], [0, -0.04, 0.04]].map(offset => position.map((value, axis) => value + offset[axis]));
}

export function operationSpeed(operation, point) {
  const processSpeed = Math.max(0.1, Number(operation.pointSpeedMmS) || processStrategyDefaults(operation.type).pointSpeedMmS);
  const travelSpeed = Math.max(0.1, Number(operation.travelSpeedMmS) || processSpeed);
  return Number(operation.pointSpeeds?.[point.sourceIndex] ?? (isTransitPoint(point) ? travelSpeed : processSpeed));
}

export function setOperationGroupSpeed(operation, group, speed, points) {
  const field = group === 'travel' ? 'travelSpeedMmS' : 'pointSpeedMmS';
  const pointSpeeds = { ...operation.pointSpeeds };
  for (const point of points) if (isTransitPoint(point) === (group === 'travel')) delete pointSpeeds[point.sourceIndex];
  return { [field]: Math.max(0.1, Number(speed) || 0.1), pointSpeeds };
}

export function flangeTargetZSign(operation, instances) {
  const robot = instances.find(instance => instance.id === operation.robotId);
  return robot?.flangeWorldZSigns?.[operation.robotSystemId || 'default'] === 1 ? 1 : -1;
}

export function flangeAxisSign(operation, instances) {
  const robot = instances.find(instance => instance.id === operation.robotId);
  return robot?.flangeAxisSigns?.[operation.robotSystemId || 'default'] === -1 ? -1 : 1;
}

export function handlingFlangeTiltLimit(operation) {
  const configured = Number(operation.flangeTiltLimitDeg);
  return THREE.MathUtils.degToRad(THREE.MathUtils.clamp(Number.isFinite(configured) && operation.flangeTiltLimitDeg !== '' && operation.flangeTiltLimitDeg != null ? configured : defaultHandlingFlangeTiltDeg, 0, 360));
}

export function handlingTcpTiltLimit(operation) {
  const configured = Number(operation.tcpToleranceDeg);
  return THREE.MathUtils.degToRad(THREE.MathUtils.clamp(Number.isFinite(configured) && operation.tcpToleranceDeg !== '' && operation.tcpToleranceDeg != null ? configured : defaultProcessSettings.handling.tcpToleranceDeg, 0, 360));
}

export function cuttingPoseLimits(operation) {
  const angle = (value, fallback, minimum, maximum) => THREE.MathUtils.degToRad(THREE.MathUtils.clamp(Number.isFinite(Number(value)) && value !== '' && value != null ? Number(value) : fallback, minimum, maximum));
  return {
    tcpTolerance: angle(operation.tcpToleranceDeg, defaultCuttingPoseLimits.tcpToleranceDeg, 0, 180),
    flangeTilt: angle(operation.flangeTiltLimitDeg, defaultCuttingPoseLimits.flangeTiltLimitDeg, 0, 360),
  };
}

export function processTasks(process) {
  if (process.tasks?.length) return process.tasks;
  return process.workpieces?.length || process.operations?.length ? [{ id: 'legacy', name: '默认任务', workpieceIds: process.workpieces.map(item => item.id) }] : [];
}

export function selectedOperations(process) {
  const activeByPart = new Map();
  const tasks = processTasks(process).filter(task => task.enabled !== false);
  return process.operations.flatMap(operation => {
    const task = tasks.find(item => operation.taskId ? item.id === operation.taskId : item.id === 'legacy' || item.workpieceIds?.includes(operation.workpieceId));
    if (!task) return [];
    const workflow = process.workflowsByWorkpiece?.[operation.workpieceId] || process.workflow;
    if (operation.workflowNodeId && workflow?.nodes?.length) {
      const partId = operation.workpieceId;
      if (!activeByPart.has(partId)) activeByPart.set(partId, workflowActiveNodes(process, partId));
      if (!activeByPart.get(partId).has(operation.workflowNodeId)) return [];
    }
    const ignoreProcessLimits = task.ignoreProcessLimits === true;
    const ignorePlanningCollisions = task.ignorePlanningCollisions === true;
    if (!ignoreProcessLimits && !ignorePlanningCollisions) return [operation];
    return [{
      ...operation,
      ...(ignoreProcessLimits ? { ignoreProcessLimits: true } : {}),
      ...(ignorePlanningCollisions ? { ignorePlanningCollisions: true } : {}),
    }];
  });
}

export function setTaskProcessLimitsIgnored(process, taskId, ignored) {
  return setTaskPlanningOption(process, taskId, 'ignoreProcessLimits', ignored);
}

export function setTaskPlanningOption(process, taskId, key, checked) {
  return {
    ...process,
    tasks: processTasks(process).map(task => task.id === taskId ? { ...task, [key]: checked } : task),
    trajectories: {},
    station: resetStation(),
  };
}

export function workflowActiveNodes(process, workpieceId) {
  const workflow = process.workflowsByWorkpiece?.[workpieceId] || process.workflow;
  if (!workflow?.nodes?.length) return new Set();
  const byId = new Map(workflow.nodes.map(node => [node.id, node]));
  const active = new Set(workflow.nodes.filter(node => !workflow.edges.some(edge => edge.target === node.id)).map(node => node.id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of workflow.edges) {
      if (!active.has(edge.source)) continue;
      const node = byId.get(edge.source);
      if (node?.data?.type === 'decision') {
        const camera = process.operations.find(operation => operation.workpieceId === workpieceId && operation.workflowNodeId === node.data.sourceId);
        const result = process.trajectories?.[camera?.id]?.cameraResult;
        if (!result) continue;
        const field = node.data.parameters?.field || 'pointCount';
        const actual = Number(result[field] || 0);
        const expected = Number(node.data.parameters?.value || 0);
        const matched = node.data.parameters?.operator === '<' ? actual < expected : node.data.parameters?.operator === '=' ? actual === expected : actual > expected;
        if (edge.branch && edge.branch !== (matched ? 'yes' : 'no')) continue;
      }
      if (!active.has(edge.target)) {
        active.add(edge.target);
        changed = true;
      }
    }
  }
  return active;
}

export function visibleWorkpiece(process, workpieceId) {
  const workpiece = process.workpieces?.find(item => item.id === workpieceId);
  if (!workpiece || workpiece.visible === false) return false;
  return !processTasks(process).some(task => task.workpieceIds?.includes(workpieceId) && task.visible === false);
}

export function visibleOperation(process, operation) {
  const task = processTasks(process).find(item => operation.taskId ? item.id === operation.taskId : item.id === 'legacy' || item.workpieceIds?.includes(operation.workpieceId));
  return task?.visible !== false && (!operation.workpieceId || visibleWorkpiece(process, operation.workpieceId));
}

export function operationZone(operation) {
  if (operation.interferenceZoneId) return `干涉区:${operation.interferenceZoneId}`;
  const zone = operation.zone?.trim();
  return zone && zone !== 'shared' ? zone : processStrategyDefaults(operation.type).zone;
}

export function operationInterferenceZones(operation, process) {
  const ids = process.trajectories?.[operation.id]?.interferenceZoneIds || [];
  return new Set([...(operation.interferenceZoneId ? [operation.interferenceZoneId] : []), ...ids]);
}

export function nextHandlingPickup(process, workpieceId) {
  const workpiece = process.workpieces.find(item => item.id === workpieceId);
  if (!workpiece) return null;
  const lastHandling = process.operations.filter(item => item.type === 'handling' && item.workpieceId === workpieceId && item.pickup && item.place).at(-1);
  if (!lastHandling || process.station?.completed?.includes(lastHandling.id)) return [...workpiece.position];
  return workpiece.position.map((value, axis) => value + lastHandling.place[axis] - lastHandling.pickup[axis]);
}

export function orderOperationsByDependency(operations) {
  const pending = [...operations];
  const remaining = new Set(operations.map(operation => operation.id));
  const ordered = [];
  while (pending.length) {
    const nextIndex = pending.findIndex(operation => (operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : []).every(id => !remaining.has(id)));
    if (nextIndex < 0) throw new Error('前步工序不能形成循环依赖');
    remaining.delete(pending[nextIndex].id);
    ordered.push(...pending.splice(nextIndex, 1));
  }
  return ordered;
}

export function canUseOperationAsPredecessor(operations, operationId, predecessorId) {
  if (!predecessorId || predecessorId === operationId) return false;
  const byId = new Map(operations.map(operation => [operation.id, operation]));
  const visited = new Set();
  let current = byId.get(predecessorId);
  while (current && !visited.has(current.id)) {
    if (current.id === operationId) return false;
    visited.add(current.id);
    current = byId.get(current.dependsOn);
  }
  return true;
}

export function hasStaleActiveTrajectories(process, version = processTrajectoryVersion) {
  return selectedOperations(process).some(operation => process.trajectories?.[operation.id]?.version !== version);
}

export function availableTcpTools(instances, robotId, system = null) {
  const byId = new Map(instances.map(instance => [instance.id, instance]));
  return instances.filter(instance => {
    let current = instance;
    let childOnPath = null;
    const visited = new Set();
    while (current && !visited.has(current.id)) {
      if (current.id === robotId) return instance.id === robotId || !system || !childOnPath?.parentLink || system.linkNames?.includes(childOnPath.parentLink);
      visited.add(current.id);
      childOnPath = current;
      current = byId.get(current.parentId);
    }
    return false;
  }).flatMap(instance => (instance.tcpTools || []).filter(tool => instance.id !== robotId || !system || system.linkNames?.includes(tool.link)).map(tool => ({ ...tool, instanceId: instance.id, active: instance.activeTcpId === tool.id })));
}

export function removeProcessItem(process, selection) {
  const tasks = processTasks(process);
  const removedParts = new Set();
  if (selection.type === 'task') {
    const task = tasks.find(item => item.id === selection.id);
    if (!task) return process;
    const remainingTasks = tasks.filter(item => item.id !== task.id);
    for (const id of task.workpieceIds || []) if (!remainingTasks.some(item => item.workpieceIds?.includes(id))) removedParts.add(id);
  } else if (selection.type === 'part') {
    if (!process.workpieces.some(item => item.id === selection.id)) return process;
    removedParts.add(selection.id);
  } else return process;
  const nextTasks = tasks.filter(item => selection.type !== 'task' || item.id !== selection.id)
    .map(item => ({ ...item, workpieceIds: (item.workpieceIds || []).filter(id => !removedParts.has(id)) }));
  const removedOperations = new Set(process.operations.filter(item => removedParts.has(item.workpieceId) || selection.type === 'task' && (item.taskId === selection.id || selection.id === 'legacy' && !item.taskId)).map(item => item.id));
  return {
    ...process,
    tasks: nextTasks,
    workpieces: process.workpieces.filter(item => !removedParts.has(item.id)),
    operations: process.operations.filter(item => !removedOperations.has(item.id)).map(item => ({ ...item, dependsOn: removedOperations.has(item.dependsOn) ? '' : item.dependsOn, ...(item.dependsOnIds ? { dependsOnIds: item.dependsOnIds.filter(id => !removedOperations.has(id)) } : {}) })),
    trajectories: {},
    station: resetStation(),
  };
}

export function workpieceRotation(workpiece) {
  return new THREE.Euler(...(workpiece.rotation || [0, 0, 0]), 'ZYX');
}

export function workpieceSurfaceCenter(workpiece) {
  const bounds = new THREE.Box2();
  for (const contour of workpiece.contours || []) if (!contour.hole) for (const point of contour.points || []) bounds.expandByPoint(new THREE.Vector2(...point));
  const center = bounds.isEmpty() ? new THREE.Vector2(...(workpiece.cuttingOriginMm ? [0, 0] : (workpiece.size || [0, 0]).map(value => value / 2))) : bounds.getCenter(new THREE.Vector2());
  return [center.x, center.y, Number(workpiece.thickness) || 0];
}

const finite = value => Number.isFinite(Number(value)) ? Number(value) : 0;

registerProcessStrategy({
  type: 'camera',
  label: '虚拟相机',
  defaults: { kind: 'utility', category: '辅助', zone: '拍照区', pointSpeedMmS: 200, tcpToleranceDeg: 45, flangeTiltLimitDeg: 360, tcpTiltLimitDeg: 45 },
  generate(operation, workpiece) {
    if (!workpiece) throw new Error('虚拟相机工序需要选择工件');
    if (isFixedCamera(operation) && (!operation.camera?.fixedInstanceId || !operation.camera?.fixedTcpToolId || !operation.camera?.position || !operation.camera?.rotation)) throw new Error('To-hand 相机需绑定场景搭建中的相机 TCP');
    const settings = cameraSettings(operation);
    const center = workpieceSurfaceCenter(workpiece);
    const workpieceOrientation = new THREE.Quaternion().setFromEuler(workpieceRotation(workpiece));
    const position = operation.camera?.position || new THREE.Vector3(...center).add(new THREE.Vector3(0, 0, settings.distanceMm / 1000)).applyQuaternion(workpieceOrientation).add(new THREE.Vector3(...workpiece.position)).toArray();
    const rotation = operation.camera?.rotation ? new THREE.Quaternion().setFromEuler(new THREE.Euler(...operation.camera.rotation, 'ZYX')).toArray() : workpieceOrientation.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI)).toArray();
    return [{ kind: 'capture', position, tcpQuaternion: rotation, freeRoll: !operation.camera?.rotation }];
  },
});
registerProcessStrategy({
  type: 'cutting',
  label: '切割',
  defaults: { kind: 'process', category: '切割', zone: '切割区', pointSpeedMmS: 30, travelSpeedMmS: 150, tcpToleranceDeg: 20, flangeTiltLimitDeg: 70, allowSkipPoints: true },
  generate: cuttingPoints,
});
registerProcessStrategy({
  type: 'handling',
  label: '搬运',
  defaults: { kind: 'handling', category: '搬运', zone: '搬运区', pointSpeedMmS: 200, travelSpeedMmS: 400, tcpToleranceDeg: 10, flangeTiltLimitDeg: 20, movesWorkpiece: true, enforceFullPose: false },
  generate(operation) {
    const pickup = operation.pickup?.map(finite) || [0, 0, 0];
    const place = operation.place?.map(finite) || [1, 0, 0];
    const safe = Math.max(0.001, finite(operation.safeHeightMm) / 1000);
    const flat = operation.flatPickup && !operation.ignoreProcessLimits;
    const height = Math.max(pickup[2], place[2]) + safe;
    const points = [
      { kind: 'approach-pick', position: [pickup[0], pickup[1], pickup[2] + safe] },
      { kind: 'pick', position: pickup },
      { kind: 'lift', position: [pickup[0], pickup[1], pickup[2] + safe] },
      { kind: 'transfer', position: [place[0], place[1], place[2] + safe] },
      { kind: 'place', position: place },
      { kind: 'retreat', position: [place[0], place[1], place[2] + safe] },
    ];
    if (flat) for (const point of points) {
      point.tcpQuaternion = [1, 0, 0, 0];
      if (point.position !== pickup && point.position !== place) point.position[2] = height;
    }
    return points;
  },
});
registerProcessStrategy({
  type: 'waiting',
  label: '等待点',
  defaults: { kind: 'utility', category: '辅助', zone: '共享区', safeHeightMm: 800, tcpKind: 'handling', enforceFullPose: false },
  generate(operation) {
    const base = operation.waitingPosition || operation.pickup || [0, 0, 0];
    const offset = (operation.tcpOffsetMm || [0, 0, 800]).map(value => finite(value) / 1000);
    return [{ kind: 'wait', position: operation.waitTargetPosition || base.map((value, axis) => value + offset[axis]) }];
  },
});
registerProcessStrategy({
  type: 'fixture_flip',
  label: '夹持翻转',
  defaults: { kind: 'utility', category: '辅助', zone: '双面打磨区' },
  generate(operation, workpiece) {
    return [{ kind: 'flip', position: operation.fixtureOnly ? operation.flip.pivot : fixtureWorkpiecePose(workpiece, operation.flip).position }];
  },
});
registerProcessStrategy({
  type: 'home',
  label: '回 HOME',
  defaults: { kind: 'utility', category: '辅助', zone: '共享区', tcpKind: 'handling', enforceFullPose: false },
  generate(operation) {
    return [{ kind: 'home', position: operation.homePosition || operation.pickup || [0, 0, 0] }];
  },
});

export function editablePointField(operation, index) {
  if (operation.type !== 'handling') return null;
  return index === 1 ? 'pickup' : index === 4 ? 'place' : null;
}

function precedingOperations(operation, process) {
  const ordered = process.operations ? orderOperationsByDependency(selectedOperations(process)) : [];
  const operationIndex = ordered.findIndex(item => item.id === operation.id);
  return operationIndex < 0 ? [] : ordered.slice(0, operationIndex);
}

export function planningWorkpiecePoses(operation, process) {
  const preceding = precedingOperations(operation, process);
  return process.workpieces.map(part => workpieceForOperation({ ...operation, workpieceId: part.id }, process, preceding));
}

export function workpieceForOperation(operation, process, preceding = precedingOperations(operation, process)) {
  const sourceWorkpiece = process.workpieces.find(item => item.id === operation.workpieceId);
  if (!sourceWorkpiece) return sourceWorkpiece;
  return preceding.filter(item => item.workpieceId === operation.workpieceId && !process.station?.completed?.includes(item.id))
    .reduce((workpiece, item) => {
      if (isFixtureFlip(item)) return item.fixtureOnly ? workpiece : fixtureWorkpiecePose(workpiece, item.flip);
      if (!getProcessStrategy(item.type)?.defaults.movesWorkpiece || !item.pickup || !item.place) return workpiece;
      return { ...workpiece, position: workpiece.position.map((value, axis) => value + item.place[axis] - item.pickup[axis]) };
    }, sourceWorkpiece);
}

export function allOperationPoints(operation, process) {
  const strategy = processStrategies[operation.type];
  if (!strategy) throw new Error(`未知工艺：${operation.type}`);
  const workpiece = workpieceForOperation(operation, process);
  const planned = process.trajectories?.[operation.id];
  const resolved = operation.type === 'waiting' && planned?.waitingPosition ? { ...operation, waitingPosition: planned.waitingPosition } : operation.type === 'home' && planned?.homePosition ? { ...operation, homePosition: planned.homePosition } : operation;
  return strategy.generate(resolved, workpiece).map((point, index) => ({
    ...point,
    sourceIndex: index,
    speedMmS: operationSpeed(operation, { ...point, sourceIndex: index }),
  }));
}

export function operationPoints(operation, process) {
  const points = allOperationPoints(operation, process);
  if (operation.type === 'cutting' && operation.disabledPointIndices?.length && points.some(point => point.processSource === 'cutting-library')) throw new Error('工艺库路径不能跳过单点；请清除旧的逐点跳过设置后重新规划');
  return operation.ignoreProcessLimits !== true && getProcessStrategy(operation.type)?.defaults.allowSkipPoints ? points.filter(point => !operation.disabledPointIndices?.includes(point.sourceIndex)) : points;
}

function solveThree(matrix, vector) {
  const rows = matrix.map((row, index) => [...row, vector[index]]);
  for (let pivot = 0; pivot < 3; pivot++) {
    let best = pivot;
    for (let row = pivot + 1; row < 3; row++) if (Math.abs(rows[row][pivot]) > Math.abs(rows[best][pivot])) best = row;
    if (Math.abs(rows[best][pivot]) < 1e-12) return null;
    [rows[pivot], rows[best]] = [rows[best], rows[pivot]];
    const divisor = rows[pivot][pivot];
    for (let column = pivot; column < 4; column++) rows[pivot][column] /= divisor;
    for (let row = 0; row < 3; row++) {
      if (row === pivot) continue;
      const scale = rows[row][pivot];
      for (let column = pivot; column < 4; column++) rows[row][column] -= scale * rows[pivot][column];
    }
  }
  return rows.map(row => row[3]);
}

export function solvePositionIK(axes, tool, target, options = {}) {
  if (options.localStep) axes = axes.map(axis => ({ ...axis, lower: Math.max(axis.lower, axis.value - (axis.type === 'prismatic' ? 0.02 : 0.06)), upper: Math.min(axis.upper, axis.value + (axis.type === 'prismatic' ? 0.02 : 0.06)) }));
  if (options.preferredDirection && options.preferredY) {
    let best = null;
    for (const poseOrientationScale of [0.35, 0.08, 0.02, 0.004]) {
      const pose = solvePoseIK(axes, tool, target, { ...options, poseOrientationScale });
      if (pose && (!best || pose.angularError < best.angularError)) best = pose;
      if (best?.angularError < (options.angularTolerance ?? 0.003)) break;
    }
    if (best) return best;
  }
  const goal = new THREE.Vector3(...target);
  const original = axes.map(axis => axis.value);
  const envelope = jointEnvelope(axes);
  const values = envelope.project(original);
  if (!values) return null;
  const tolerance = options.tolerance ?? 0.002;
  const damping = options.damping ?? 0.08;
  const preferredDirection = options.preferredDirection ? new THREE.Vector3(...options.preferredDirection).normalize() : null;
  const preferredY = options.preferredY ? new THREE.Vector3(...options.preferredY).normalize() : null;
  const orientationFrame = options.orientationFrame || tool;
  let best = null;
  let firstSolutionIteration = null;
  const apply = () => {
    axes.forEach((axis, index) => {
      if (axis.type === 'prismatic') axis.motion.position.copy(axis.axis).multiplyScalar(values[index]);
      else axis.motion.quaternion.setFromAxisAngle(axis.axis, values[index]);
    });
    tool.updateWorldMatrix(true, false);
    if (orientationFrame !== tool) orientationFrame.updateWorldMatrix(true, false);
  };
  try {
    for (let iteration = 0; iteration < (options.maxIterations ?? 160); iteration++) {
      apply();
      const toolPosition = tool.getWorldPosition(new THREE.Vector3());
      const error = goal.clone().sub(toolPosition);
      const toolDirection = preferredDirection ? new THREE.Vector3(0, 0, 1).transformDirection(orientationFrame.matrixWorld) : null;
      const toolY = preferredY ? new THREE.Vector3(0, 1, 0).transformDirection(orientationFrame.matrixWorld) : null;
      const angularError = Math.max(preferredDirection ? Math.acos(THREE.MathUtils.clamp(toolDirection.dot(preferredDirection), -1, 1)) : 0, preferredY ? Math.acos(THREE.MathUtils.clamp(toolY.dot(preferredY), -1, 1)) : 0);
      if (error.length() <= tolerance) {
        if (!best || angularError < best.angularError) best = { values: [...values], error: error.length(), angularError };
        if ((!preferredDirection && !preferredY) || angularError < 0.12) return best;
        if (firstSolutionIteration === null) firstSolutionIteration = iteration;
        if (iteration - firstSolutionIteration >= (options.orientationIterations ?? 24)) break;
      }
      const columns = axes.map(axis => {
        const mount = axis.motion.parent;
        const direction = axis.axis.clone().transformDirection(mount.matrixWorld);
        return axis.type === 'prismatic' ? direction : direction.cross(toolPosition.clone().sub(mount.getWorldPosition(new THREE.Vector3())));
      });
      const normal = Array.from({ length: 3 }, (_, row) => Array.from({ length: 3 }, (_, column) => columns.reduce((sum, axis) => sum + axis.getComponent(row) * axis.getComponent(column), row === column ? damping * damping : 0)));
      const solved = solveThree(normal, error.toArray());
      if (!solved) break;
      const direction = new THREE.Vector3(...solved);
      const orientNow = error.length() <= (options.orientationStartDistance ?? 0.02);
      const orientation = orientNow && preferredDirection ? toolDirection.clone().cross(preferredDirection) : orientNow && preferredY ? new THREE.Vector3() : null;
      if (orientation && preferredY) orientation.add(toolY.clone().cross(preferredY));
      if (orientation && orientation.lengthSq() < 1e-8 && toolDirection.dot(preferredDirection) < 0) {
        const candidates = axes.filter(axis => axis.type !== 'prismatic').map(axis => axis.axis.clone().transformDirection(axis.motion.parent.matrixWorld).projectOnPlane(toolDirection));
        const bestAxis = candidates.sort((first, second) => second.lengthSq() - first.lengthSq())[0];
        if (bestAxis?.lengthSq() > 1e-8) orientation.copy(bestAxis).normalize();
      }
      const gradient = orientation ? axes.map(axis => axis.type === 'prismatic' ? 0 : axis.axis.clone().transformDirection(axis.motion.parent.matrixWorld).dot(orientation) * (options.orientationWeight ?? 0.35)) : null;
      const projected = gradient ? solveThree(normal, columns.reduce((sum, column, index) => sum.addScaledVector(column, gradient[index]), new THREE.Vector3()).toArray()) : null;
      const nextValues = axes.map((axis, index) => {
        const delta = columns[index].dot(direction) + (gradient ? gradient[index] - (projected ? columns[index].dot(new THREE.Vector3(...projected)) : 0) : 0);
        const capped = Math.max(axis.type === 'prismatic' ? -0.05 : -0.15, Math.min(axis.type === 'prismatic' ? 0.05 : 0.15, delta));
        return values[index] + capped;
      });
      const projectedValues = envelope.project(nextValues);
      if (!projectedValues || projectedValues.every((value, index) => Math.abs(value - values[index]) <= 1e-8)) break;
      values.splice(0, values.length, ...projectedValues);
    }
    apply();
    const error = goal.distanceTo(tool.getWorldPosition(new THREE.Vector3()));
    const angularError = Math.max(preferredDirection ? Math.acos(THREE.MathUtils.clamp(new THREE.Vector3(0, 0, 1).transformDirection(orientationFrame.matrixWorld).dot(preferredDirection), -1, 1)) : 0, preferredY ? Math.acos(THREE.MathUtils.clamp(new THREE.Vector3(0, 1, 0).transformDirection(orientationFrame.matrixWorld).dot(preferredY), -1, 1)) : 0);
    return best && (best.angularError <= angularError || error > tolerance) ? best : error <= tolerance ? { values: [...values], error, angularError } : null;
  } finally {
    axes.forEach((axis, index) => { values[index] = original[index]; });
    apply();
  }
}

function jointMoveSeconds(start, goal, axes) {
  return start && goal ? Math.max(0, ...goal.map((value, index) => Math.abs(value - start[index]) / (axes?.[index]?.type === 'prismatic' ? 0.5 : Math.PI / 3))) : 0;
}

export function operationSegmentWeights(operation, process, trajectory) {
  const points = operationPoints(operation, process);
  return [...points, ...(trajectory?.home ? [{ kind: 'retreat', speedMmS: operationSpeed(operation, { kind: 'retreat', sourceIndex: -1 }) }] : [])].map((point, index) => {
    const samples = trajectory?.segments?.[index];
    if (!samples?.length) return null;
    let previousPoint = index ? trajectory.tcpPositions?.[index - 1] || points[index - 1].position : null;
    const finalPoint = index < points.length ? trajectory.tcpPositions?.[index] || point.position : null;
    const fallbackDistanceMm = index === 0 ? trajectory.initialDistanceMm || 0 : index === points.length ? trajectory.homeDistanceMm || 0 : Math.hypot(...finalPoint.map((value, axis) => (value - previousPoint[axis]) * 1000));
    let previous = index ? trajectory.points[index - 1] : trajectory.start;
    return samples.map((sample, sampleIndex) => {
      const targetPoint = trajectory.segmentTcpPositions?.[index]?.[sampleIndex];
      const distanceMm = targetPoint && previousPoint ? Math.hypot(...targetPoint.map((value, axis) => (value - previousPoint[axis]) * 1000)) : fallbackDistanceMm / samples.length;
      const cartesianSeconds = distanceMm / Math.max(0.1, point.speedMmS);
      const seconds = Math.max(0.001, cartesianSeconds, jointMoveSeconds(previous, sample, trajectory.axes), (point.minimumDuration || 0) / samples.length);
      previous = sample;
      if (targetPoint) previousPoint = targetPoint;
      return seconds;
    });
  });
}

export function operationPointSteps(operation, process, trajectory) {
  if (trajectory?.steps?.length) return trajectory.steps;
  const points = operationPoints(operation, process);
  const steps = points.map((point, index) => {
    const previous = index === 0 ? null : trajectory?.tcpPositions?.[index - 1] || points[index - 1].position;
    const target = trajectory?.tcpPositions?.[index] || point.position;
    const distanceMm = previous ? Math.hypot(...target.map((value, axis) => (value - previous[axis]) * 1000)) : trajectory?.initialDistanceMm || 0;
    const segment = trajectory?.segments?.[index];
    const jointTime = segment?.length ? segment.reduce((total, sample, sampleIndex) => total + jointMoveSeconds(sampleIndex ? segment[sampleIndex - 1] : index === 0 ? trajectory.start : trajectory.points[index - 1], sample, trajectory.axes), 0) : jointMoveSeconds(index === 0 ? trajectory?.start : trajectory?.points?.[index - 1], trajectory?.points?.[index], trajectory?.axes);
    const seconds = trajectory?.segmentWeights?.[index]?.reduce((total, weight) => total + weight, 0) ?? Math.max(distanceMm / Math.max(0.1, point.speedMmS), jointTime);
    return isFixedCamera(operation) ? 0 : Math.max(1, Math.ceil(Math.max(seconds, point.minimumDuration || 0) / 0.5));
  });
  if (operation.type === 'camera') {
    const settings = cameraSettings(operation);
    steps.push(Math.max(1, Math.ceil(settings.photoMs / 500)), Math.max(1, Math.ceil(settings.computeMs / 500)));
  }
  if (trajectory?.home) steps.push(Math.max(1, Math.ceil((trajectory?.segmentWeights?.[points.length]?.reduce((total, weight) => total + weight, 0) ?? Math.max((trajectory.homeDistanceMm || 0) / operationSpeed(operation, { kind: 'retreat', sourceIndex: -1 }), jointMoveSeconds(trajectory.points.at(-1), trajectory.home, trajectory.axes))) / 0.5)));
  return steps;
}

export function operationPlaybackStage(operation, process, trajectory, elapsedTicks) {
  const steps = operationPointSteps(operation, process, trajectory);
  let remaining = elapsedTicks;
  for (let index = 0; index < steps.length; index++) {
    if (remaining < steps[index]) return { index, fraction: (remaining + 1) / steps[index], totalTicks: steps.reduce((total, count) => total + count, 0) };
    remaining -= steps[index];
  }
  return { index: steps.length - 1, fraction: 1, totalTicks: steps.reduce((total, count) => total + count, 0) };
}

export function handlingWorkpiecePosition(operation, process, trajectory, elapsedTicks) {
  if (operation.type !== 'handling') return null;
  const stage = operationPlaybackStage(operation, process, trajectory, elapsedTicks);
  if (stage.index < 2 || stage.index > 4) return null;
  const workpiece = process.workpieces.find(item => item.id === operation.workpieceId);
  const points = operationPoints(operation, process);
  if (!workpiece || !operation.pickup || !operation.place) return null;
  const previous = trajectory?.tcpPositions?.[stage.index - 1] || points[stage.index - 1].position;
  const goal = trajectory?.tcpPositions?.[stage.index] || points[stage.index].position;
  const pickup = trajectory?.tcpPositions?.[1] || operation.pickup;
  return workpiece.position.map((value, axis) => value + previous[axis] + (goal[axis] - previous[axis]) * stage.fraction - pickup[axis]);
}

export function operationPointIndex(operation, process, elapsedTicks, trajectory) {
  const steps = operationPointSteps(operation, process, trajectory);
  let total = 0;
  for (let index = 0; index < steps.length; index++) {
    total += steps[index];
    if (elapsedTicks < total) return index;
  }
  return Math.max(0, steps.length - 1);
}

export function operationJointSample(operation, process, trajectory, elapsedTicks) {
  if (usesSingleAxisMotion(trajectory?.axes)) return operationJointSampleAtTime(operation, process, trajectory, elapsedTicks + 1);
  const steps = operationPointSteps(operation, process, trajectory);
  let elapsed = elapsedTicks;
  for (let index = 0; index < steps.length; index++) {
    if (elapsed < steps[index]) {
      const goal = index < trajectory.points.length ? trajectory.points[index] : index === steps.length - 1 && trajectory.home ? trajectory.home : trajectory.points.at(-1);
      if (!goal) return null;
      const start = index === 0 ? trajectory.start || goal : index >= trajectory.points.length ? index === steps.length - 1 && trajectory.home ? trajectory.points.at(-1) : goal : trajectory.points[index - 1];
      const fraction = (elapsed + 1) / steps[index];
      return start.map((value, axis) => value + (goal[axis] - value) * fraction);
    }
    elapsed -= steps[index];
  }
  return trajectory.home || trajectory.points.at(-1) || null;
}

const playbackTimingCache = new WeakMap();

function playbackTiming(durations) {
  let cumulative = playbackTimingCache.get(durations);
  if (!cumulative || cumulative.length !== durations.length) {
    let total = 0;
    cumulative = Float64Array.from(durations, duration => total += duration);
    playbackTimingCache.set(durations, cumulative);
  }
  return cumulative;
}

function playbackInterval(cumulative, time) {
  let first = 0;
  let last = cumulative.length - 1;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (cumulative[middle] < time) first = middle + 1;
    else last = middle;
  }
  return first;
}

export function operationJointSampleAtTime(operation, process, trajectory, elapsedTicks) {
  const steps = operationPointSteps(operation, process, trajectory);
  if (steps.length) {
    const cumulative = playbackTiming(steps);
    const index = playbackInterval(cumulative, Math.max(0, elapsedTicks));
    const remaining = Math.max(0, elapsedTicks) - (index ? cumulative[index - 1] : 0);
    const goal = index < trajectory.points.length ? trajectory.points[index] : index === steps.length - 1 && trajectory.home ? trajectory.home : trajectory.points.at(-1);
    if (!goal) return null;
    const start = index === 0 ? trajectory.start || goal : index >= trajectory.points.length ? index === steps.length - 1 && trajectory.home ? trajectory.points.at(-1) : goal : trajectory.points[index - 1];
    const fraction = steps[index] > 0 ? Math.min(1, remaining / steps[index]) : 1;
    const segmentIndex = index < trajectory.points.length ? index : index === steps.length - 1 && trajectory.home ? trajectory.points.length : -1;
    const samples = trajectory.segments?.[segmentIndex];
    if (samples?.length) {
      const weights = trajectory.segmentWeights?.[segmentIndex];
      const sampleTiming = weights ? playbackTiming(weights) : null;
      const progress = fraction * (sampleTiming ? sampleTiming.at(-1) : samples.length);
      const sampleIndex = sampleTiming ? playbackInterval(sampleTiming, progress) : Math.max(0, Math.min(samples.length - 1, Math.ceil(progress) - 1));
      const sampleElapsed = progress - (sampleTiming ? sampleIndex ? sampleTiming[sampleIndex - 1] : 0 : sampleIndex);
      const sampleStart = sampleIndex ? samples[sampleIndex - 1] : start;
      const sampleGoal = samples[sampleIndex];
      const sampleFraction = Math.min(1, sampleElapsed / (weights?.[sampleIndex] ?? 1));
      return sampleStart.map((value, axis) => value + (sampleGoal[axis] - value) * sampleFraction);
    }
    return start.map((value, axis) => value + (goal[axis] - value) * fraction);
  }
  return trajectory.home || trajectory.points.at(-1) || null;
}

export function handlingWorkpiecePositionAtTime(operation, process, trajectory, elapsedTicks) {
  if (operation.type !== 'handling') return null;
  const steps = operationPointSteps(operation, process, trajectory);
  const placeTicks = steps.slice(0, 5).reduce((total, count) => total + count, 0);
  if (elapsedTicks >= placeTicks) {
    if ((process.station?.elapsed?.[operation.id] || 0) >= placeTicks) return null;
    const workpiece = process.workpieces.find(item => item.id === operation.workpieceId);
    const pickup = trajectory?.tcpPositions?.[1] || operation.pickup;
    const place = trajectory?.tcpPositions?.[4] || operation.place;
    return workpiece && pickup && place ? workpiece.position.map((value, axis) => value + place[axis] - pickup[axis]) : null;
  }
  let remaining = Math.max(0, elapsedTicks);
  for (let index = 0; index < Math.min(5, steps.length); index++) {
    if (remaining <= steps[index]) {
      if (index < 2) return null;
      const workpiece = process.workpieces.find(item => item.id === operation.workpieceId);
      if (!workpiece || !operation.pickup || !operation.place) return null;
      const points = operationPoints(operation, process);
      const previous = trajectory?.tcpPositions?.[index - 1] || points[index - 1].position;
      const goal = trajectory?.tcpPositions?.[index] || points[index].position;
      const pickup = trajectory?.tcpPositions?.[1] || operation.pickup;
      const fraction = remaining / steps[index];
      return workpiece.position.map((value, axis) => value + previous[axis] + (goal[axis] - previous[axis]) * fraction - pickup[axis]);
    }
    remaining -= steps[index];
  }
  return null;
}

export function stationSignals(process, operation) {
  const state = process.station?.state || 'idle';
  const active = state === 'running' || state === 'paused' ? process.operations.filter(item => process.station.active?.includes(item.id)) : [];
  const zones = active.map(operationZone);
  const axes = process.trajectories?.[operation?.id]?.axes || [];
  return {
    start: state === 'running',
    cutting: active.some(item => item.type === 'cutting'),
    handling: active.some(item => item.type === 'handling'),
    lock: zones.length > 0,
    blocked: Boolean(operation && !active.some(item => item.id === operation.id) && (zones.includes(operationZone(operation)) || active.some(item => item.robotId && item.robotId === operation.robotId && (!item.robotSystemId || !operation.robotSystemId || item.robotSystemId === operation.robotSystemId) || item.workpieceId && item.workpieceId === operation.workpieceId || motionAxesConflict(axes, process.trajectories?.[item.id]?.axes)))),
    zones,
    queue: (process.station?.waiting || []).map(id => process.operations.find(item => item.id === id)).filter(Boolean),
  };
}

export function resetStation() {
  return { state: 'idle', active: [], completed: [], skipped: [], waiting: [], waitingReasons: {}, elapsed: {} };
}

export function resetProcessWorkpieces(process, savedProcess, startPositions = new Map()) {
  const poses = new Map([...startPositions].map(([id, position]) => [id, { position }]));
  for (const part of savedProcess?.workpieces || []) poses.set(part.id, { position: part.position, rotation: part.rotation });
  return { ...process, workpieces: process.workpieces.map(part => poses.has(part.id) ? { ...part, ...poses.get(part.id) } : part), trajectories: {}, station: resetStation() };
}

export function resetSelectedProcessTasks(process, savedProcess, startPositions = new Map()) {
  const selectedTasks = processTasks(process).filter(task => task.enabled !== false);
  const selectedParts = new Set(selectedTasks.flatMap(task => task.workpieceIds || []));
  const selectedIds = new Set(selectedOperations(process).map(operation => operation.id));
  const restored = resetProcessWorkpieces(process, savedProcess, startPositions);
  const parts = new Map(restored.workpieces.map(part => [part.id, part]));
  return {
    ...process,
    workpieces: process.workpieces.map(part => selectedParts.has(part.id) ? parts.get(part.id) : part),
    trajectories: Object.fromEntries(Object.entries(process.trajectories || {}).filter(([id]) => !selectedIds.has(id))),
    station: { ...resetStation(), completed: (process.station?.completed || []).filter(id => !selectedIds.has(id)) },
  };
}

export function elapsedTickAdvance(previous, current) {
  return Math.max(0, ...Object.entries(current).map(([id, value]) => Math.max(0, value - (previous[id] || 0))));
}

export function advancePlaybackClock(clock, elapsed, deltaMs, speed) {
  const progressed = elapsedTickAdvance(clock.committed, elapsed);
  const remainder = clock.remainder + Math.min(100, Math.max(0, deltaMs)) * speed;
  const due = Math.floor(remainder / 500);
  const pending = Math.max(0, clock.pending - progressed) + due;
  const next = { remainder: remainder - due * 500, pending, committed: { ...elapsed } };
  return { clock: next, due, fraction: pending + next.remainder / 500 };
}

export function applyProcessUpdate(current, patch) {
  let operations = patch.operations || current.operations;
  if (patch.workpieces && !patch.operations) {
    for (const workpiece of patch.workpieces) {
      const previous = current.workpieces.find(item => item.id === workpiece.id);
      if (!previous) continue;
      const delta = workpiece.position.map((value, axis) => value - previous.position[axis]);
      if (delta.every(value => Math.abs(value) < 1e-9)) continue;
      const ordered = orderOperationsByDependency(operations.filter(item => item.workpieceId === workpiece.id));
      const firstHandlingIndex = ordered.findIndex(item => item.type === 'handling');
      const firstHandling = ordered[firstHandlingIndex];
      const beforeHandling = new Set((firstHandlingIndex < 0 ? ordered : ordered.slice(0, firstHandlingIndex)).map(item => item.id));
      operations = operations.map(operation => {
        if (operation.id === firstHandling?.id && operation.pickup) return { ...operation, pickup: operation.pickup.map((value, axis) => value + delta[axis]) };
        if (beforeHandling.has(operation.id) && operation.type === 'camera' && !isFixedCamera(operation) && operation.camera?.position) return { ...operation, camera: { ...operation.camera, position: operation.camera.position.map((value, axis) => value + delta[axis]) } };
        return operation;
      });
    }
  }
  return {
    ...current,
    ...patch,
    operations,
    trajectories: patch.operations || patch.workpieces ? {} : patch.trajectories ?? current.trajectories,
    station: patch.operations || patch.workpieces || patch.tasks ? resetStation() : patch.station || current.station,
  };
}

export function scheduleStation(process, scene = null) {
  const zoneCapacities = scene ? markerCapacities(scene) : process.zoneCapacities || {};
  const station = process.station || resetStation();
  const operations = selectedOperations(process);
  const selectedIds = new Set(operations.map(operation => operation.id));
  if (!operations.length) return { ...process, station: resetStation() };
  const completed = new Set(station.completed || []);
  const unfinishedParts = new Set(operations.filter(item => !completed.has(item.id)).map(item => item.workpieceId));
  const queuedParts = new Set();
  for (const task of processTasks(process)) {
    const pending = task.workpieceIds?.filter(id => unfinishedParts.has(id)) || [];
    for (const id of pending.slice(1)) queuedParts.add(id);
  }
  const skipped = new Set();
  for (const operation of process.operations) if (operation.workflowNodeId && !selectedIds.has(operation.id)) skipped.add(operation.id);
  const active = [...(station.active || [])];
  const elapsed = { ...station.elapsed };
  const waiting = [];
  const waitingReasons = {};
  for (const operation of operations) {
    if (completed.has(operation.id) || active.includes(operation.id)) continue;
    const workflow = process.workflowsByWorkpiece?.[operation.workpieceId] || process.workflow;
    if (workflow?.loopWorkpieces === true && queuedParts.has(operation.workpieceId)) {
      waiting.push(operation.id);
      waitingReasons[operation.id] = '等待上一工件完成';
      continue;
    }
    const dependencies = operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : [];
    if (dependencies.some(id => selectedIds.has(id) && !completed.has(id))) continue;
    if (operation.workflowNodeId && workflow?.edges?.some(edge => edge.target === operation.workflowNodeId && workflow.nodes?.some(node => node.id === edge.source && node.data?.type === 'decision'))) {
      const decisionIds = new Set(workflow.edges.filter(edge => edge.target === operation.workflowNodeId).map(edge => edge.source));
      const cameras = workflow.nodes.filter(node => decisionIds.has(node.id)).map(node => process.operations.find(item => item.workpieceId === operation.workpieceId && item.workflowNodeId === node.data.sourceId));
      if (cameras.some(camera => camera && !completed.has(camera.id))) continue;
    }
    const running = operations.filter(item => active.includes(item.id));
    const destination = operation.type === 'handling' && operation.destinationZoneId ? zoneCapacities[operation.destinationZoneId] : null;
    if (destination) {
      const occupied = zoneOccupancy({ ...process, station: { ...station, completed: [...completed] } }, operation.destinationZoneId);
      const reservations = running.filter(item => item.type === 'handling' && item.destinationZoneId === operation.destinationZoneId && currentWorkpieceZone({ ...process, station: { ...station, completed: [...completed] } }, item.workpieceId) !== operation.destinationZoneId).length;
      const ownSlot = currentWorkpieceZone({ ...process, station: { ...station, completed: [...completed] } }, operation.workpieceId) === operation.destinationZoneId ? 1 : 0;
      if (occupied + reservations - ownSlot >= destination.capacity) {
        waiting.push(operation.id);
        waitingReasons[operation.id] = `${destination.name} 已满（${occupied + reservations}/${destination.capacity}），等待空位`;
        continue;
      }
    }
    const axes = process.trajectories?.[operation.id]?.axes || [];
    const operationZones = operationInterferenceZones(operation, process);
    if (running.some(item => [...operationZones].some(zoneId => operationInterferenceZones(item, process).has(zoneId)) || operationZone(item) === operationZone(operation) || (item.robotId && item.robotId === operation.robotId && (!item.robotSystemId || !operation.robotSystemId || item.robotSystemId === operation.robotSystemId)) || (item.workpieceId && item.workpieceId === operation.workpieceId) || motionAxesConflict(axes, process.trajectories?.[item.id]?.axes))) {
      waiting.push(operation.id);
      waitingReasons[operation.id] = '等待机器人或资源锁';
      continue;
    }
    active.push(operation.id);
    elapsed[operation.id] = 0;
  }
  const state = active.length ? 'running' : operations.every(operation => completed.has(operation.id)) ? 'complete' : 'blocked';
  return { ...process, zoneCapacities, station: { state, active, completed: [...completed], skipped: [...skipped], waiting, waitingReasons, elapsed } };
}

export function tickStation(process) {
  if (process.station?.state !== 'running') return process;
  const station = process.station;
  const completed = [...station.completed];
  const elapsed = { ...station.elapsed };
  const placed = [];
  const active = station.active.filter(id => {
    const operation = process.operations.find(item => item.id === id);
    if (!operation) return false;
    elapsed[id] = (elapsed[id] || 0) + 1;
    if (operation.type === 'handling') {
      const placeTicks = operationPointSteps(operation, process, process.trajectories?.[operation.id]).slice(0, 5).reduce((total, count) => total + count, 0);
      if (elapsed[id] === placeTicks) placed.push(operation);
    }
    let duration = 1;
    try { duration = Math.max(1, operationPointSteps(operation, process, process.trajectories?.[operation.id]).reduce((total, steps) => total + steps, 0)); } catch { /* incomplete operation */ }
    if (elapsed[id] < duration) return true;
    if (isFixtureFlip(operation) && !operation.fixtureOnly) placed.push(operation);
    completed.push(id);
    return false;
  });
  const workpieces = placed.length ? process.workpieces.map(workpiece => {
    const operation = placed.find(item => item.workpieceId === workpiece.id);
    if (!operation) return workpiece;
    if (isFixtureFlip(operation)) return fixtureWorkpiecePose(workpiece, operation.flip);
    const trajectory = process.trajectories?.[operation.id];
    const pickup = trajectory?.tcpPositions?.[1] || operation.pickup;
    const place = trajectory?.tcpPositions?.[4] || operation.place;
    return { ...workpiece, position: workpiece.position.map((value, axis) => value + (place?.[axis] || 0) - (pickup?.[axis] || 0)) };
  }) : process.workpieces;
  return scheduleStation({ ...process, workpieces, station: { ...station, active, completed, elapsed } });
}

export function jointDistance(first, second, ranges) {
  return Math.sqrt(first.reduce((sum, value, index) => sum + ((value - second[index]) / (ranges[index][1] - ranges[index][0] || 1)) ** 2, 0));
}

function* rrtConnectSteps(start, goal, ranges, isValid, options = {}) {
  throwIfPlanningAborted(options.signal);
  if (start.length !== goal.length || start.length !== ranges.length || !start.length) throw new Error('规划轴配置无效');
  const valid = point => point.every((value, index) => Number.isFinite(value) && value >= ranges[index][0] && value <= ranges[index][1]) && isValid(point);
  if (!valid(start) || !valid(goal)) throw new Error('起点或终点超出轴限位或发生碰撞');
  const step = options.step || 0.08;
  const random = options.random || Math.random;
  const interpolate = function* (from, to) {
    const count = Math.max(1, Math.ceil(jointDistance(from, to, ranges) / step));
    const points = Array.from({ length: count }, (_, index) => from.map((value, axis) => value + (to[axis] - value) * (index + 1) / count));
    for (const point of points) {
      yield;
      if (!valid(point)) return null;
    }
    return points;
  };
  const direct = yield* interpolate(start, goal);
  if (direct) return [start, ...direct];
  let first = [{ point: start, parent: -1 }];
  let second = [{ point: goal, parent: -1 }];
  let swapped = false;
  const trace = (tree, index) => { const result = []; while (index >= 0) { result.push(tree[index].point); index = tree[index].parent; } return result.reverse(); };
  for (let iteration = 0; iteration < (options.maxIterations || 3000); iteration++) {
    yield;
    const target = iteration % 5 === 0 ? second[0].point : ranges.map(([lower, upper]) => lower + random() * (upper - lower));
    const sample = options.project ? options.project(target) : target;
    if (!sample) continue;
    const nearest = tree => tree.reduce((best, node, index) => jointDistance(node.point, sample, ranges) < jointDistance(tree[best].point, sample, ranges) ? index : best, 0);
    const nearIndex = nearest(first);
    const near = first[nearIndex].point;
    const span = jointDistance(near, sample, ranges);
    if (span < 1e-9) continue;
    const next = near.map((value, axis) => value + (sample[axis] - value) * Math.min(1, step / span));
    if (!(yield* interpolate(near, next))) continue;
    first.push({ point: next, parent: nearIndex });
    let closest = second.reduce((best, node, index) => jointDistance(node.point, next, ranges) < jointDistance(second[best].point, next, ranges) ? index : best, 0);
    while (jointDistance(second[closest].point, next, ranges) > 1e-8) {
      const source = second[closest].point;
      const remaining = jointDistance(source, next, ranges);
      const advance = source.map((value, axis) => value + (next[axis] - value) * Math.min(1, step / remaining));
      if (!(yield* interpolate(source, advance))) break;
      second.push({ point: advance, parent: closest });
      closest = second.length - 1;
      if (jointDistance(advance, next, ranges) < 1e-8) {
        const left = trace(first, first.length - 1);
        const right = trace(second, closest).reverse();
        return swapped ? [...trace(second, closest), ...trace(first, first.length - 1).reverse()] : [...left, ...right];
      }
    }
    [first, second] = [second, first];
    swapped = !swapped;
  }
  throw new Error('RRTConnect 未在迭代上限内找到路径');
}

export function planRrtConnect(start, goal, ranges, isValid, options = {}) {
  const steps = rrtConnectSteps(start, goal, ranges, isValid, options);
  while (true) {
    throwIfPlanningAborted(options.signal);
    const next = steps.next();
    if (next.done) return next.value;
  }
}

export async function planRrtConnectAsync(start, goal, ranges, isValid, options = {}) {
  const checkpoint = options.checkpoint || planningCheckpoint(options.signal);
  const steps = rrtConnectSteps(start, goal, ranges, isValid, options);
  while (true) {
    await checkpoint();
    throwIfPlanningAborted(options.signal);
    const next = steps.next();
    if (next.done) return next.value;
  }
}
