import * as THREE from 'three';
import { orderOperationsByDependency } from './processSimulation.js';

export const isFixtureFlip = operation => operation.type === 'fixture_flip';

export function prepareCopiedFixtureOperations(process, instances) {
  const parts = new Map(process.workpieces.map(part => [part.id, part]));
  const operations = orderOperationsByDependency(process.operations);
  const resets = new Map();
  const unloadHeights = new Map();
  const updated = operations.map(operation => {
    const next = { ...operation };
    if (operation.type === 'handling') {
      const flip = operations.find(item => item.workpieceId === operation.workpieceId && isFixtureFlip(item) && !item.fixtureOnly);
      if (flip && operation.dependsOnIds?.some(id => operations.find(item => item.id === id)?.type === 'free_edge_grinding') && operation.place) {
        const base = operation.fixtureUnloadBase || operation.place;
        const key = JSON.stringify(base);
        const height = unloadHeights.get(key) || 0;
        const task = process.tasks.find(item => item.id === operation.taskId);
        if (task?.enabled !== false) unloadHeights.set(key, height + (parts.get(operation.workpieceId)?.thickness || 0));
        next.fixtureUnloadBase = base;
        next.place = [base[0], base[1], base[2] + height];
        if (!flip.flip.receiverJoint && !operations.some(item => item.fixtureOnly && item.dependsOn === operation.id)) {
          const resetAngle = instances.find(item => item.id === flip.flip.instanceId)?.jointValues?.[flip.flip.jointName] ?? 0;
          resets.set(operation.id, {
            id: crypto.randomUUID(), name: '下料后翻面夹具复位', type: 'fixture_flip', fixtureOnly: true,
            taskId: operation.taskId, workpieceId: operation.workpieceId, dependsOn: operation.id, dependsOnIds: [operation.id],
            flip: { ...flip.flip, angle: resetAngle },
          });
        }
      }
    }
    return next;
  });
  const replaceReset = id => resets.get(id)?.id || id;
  const sequenced = updated.map(operation => {
    if (operation.fixtureOnly) return operation;
    return {
      ...operation,
      dependsOn: replaceReset(operation.dependsOn),
      dependsOnIds: operation.dependsOnIds?.map(replaceReset),
      copySequenceDependencyIds: operation.copySequenceDependencyIds?.map(replaceReset),
    };
  });
  return { ...process, operations: orderOperationsByDependency([...sequenced, ...resets.values()]) };
}

export function fixtureWorkpiecePose(workpiece, flip, angle = flip.angle) {
  const axis = new THREE.Vector3(...flip.axis).normalize();
  const turn = new THREE.Quaternion().setFromAxisAngle(axis, angle);
  const pivot = new THREE.Vector3(...flip.pivot);
  const position = new THREE.Vector3(...workpiece.position).sub(pivot).applyQuaternion(turn).add(pivot);
  const quaternion = turn.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(...workpiece.rotation, 'ZYX')));
  const rotation = new THREE.Euler().setFromQuaternion(quaternion, 'ZYX');
  return { ...workpiece, position: position.toArray(), rotation: [rotation.x, rotation.y, rotation.z] };
}

export function fixtureFlipTrajectory(operation, scene, assets, version, previousAngle = 0) {
  const flip = operation.flip;
  const instance = scene.instances.find(item => item.id === flip?.instanceId);
  const joint = assets.find(item => item.id === instance?.assetId)?.joints?.find(item => item.name === flip.jointName);
  if (!joint || joint.type !== 'revolute' || !Array.isArray(flip.axis) || !Array.isArray(flip.pivot)
    || flip.axis.length !== 3 || flip.pivot.length !== 3
    || ![...flip.axis, ...flip.pivot, flip.angle, flip.seconds, previousAngle].every(Number.isFinite)
    || Math.abs(Math.hypot(...flip.axis) - 1) > 1e-8 || flip.seconds <= 0
    || previousAngle < joint.lower || previousAngle > joint.upper
    || (!flip.receiverJoint && (flip.angle < joint.lower || flip.angle > joint.upper))) {
    throw new Error('翻转机构、旋转轴、时间或行程参数无效');
  }
  if (flip.receiverJoint) {
    const receiver = assets.find(item => item.id === instance.assetId).joints.find(item => item.name === flip.receiverJoint);
    const half = Math.PI / 2;
    if (receiver?.type !== 'revolute' || receiver.lower > -half || receiver.upper < 0 || joint.upper < half
      || joint.lower > 0 || previousAngle !== 0 || Math.abs(flip.angle - Math.PI) > 1e-8) {
      throw new Error('对折台需要 A/B 两块面板从水平位置各转 90°，工件翻转角必须为 180°');
    }
    const ticks = Math.max(2, Math.round(flip.seconds * 2));
    const close = Math.floor(ticks / 2);
    return { version, fixtureFlip: { ...flip }, axes: [joint, receiver].map(axis => ({ instanceId: instance.id, jointName: axis.name })),
      start: [0, 0], points: [[half, -half], [0, 0]], steps: [close, ticks - close] };
  }
  return { version, fixtureFlip: { ...flip }, axes: [{ instanceId: instance.id, jointName: joint.name }],
    start: [previousAngle], points: [[flip.angle]], steps: [Math.max(1, Math.ceil(flip.seconds * 2))] };
}
