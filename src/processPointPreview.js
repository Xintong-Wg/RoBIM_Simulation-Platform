import * as THREE from 'three';
import { isFixedCamera, operationPoints, processTrajectoryVersion } from './processSimulation.js';

export function jointValueUpdates(axes, values) {
  const updates = new Map();
  axes.forEach((axis, i) => {
    if (!updates.has(axis.instanceId)) updates.set(axis.instanceId, {});
    updates.get(axis.instanceId)[axis.jointName] = values[i];
  });
  return updates;
}

export async function processPointPreview(viewport, process, selection) {
  const operation = process.operations.find(item => item.id === selection.operationId);
  if (!operation) throw new Error('工序已删除');
  if (isFixedCamera(operation)) throw new Error('固定相机点位不驱动机器人');
  const point = operationPoints(operation, process)[selection.index];
  if (!point) throw new Error('工艺点已失效，请重新选择');
  const planned = process.trajectories?.[operation.id];
  const cached = planned?.version === processTrajectoryVersion && planned.points?.[selection.index];
  const solved = cached ? planned : await viewport.planProcessOperation(operation, [point], {}, { pointPreview: true });
  const index = cached ? selection.index : 0;
  const values = solved.points[index], actualPosition = solved.tcpPositions[index];
  return {
    operationId: operation.id, index: selection.index, axes: solved.axes, values,
    updates: jointValueUpdates(solved.axes, values),
    source: cached ? '已规划轨迹' : '单点逆解预览',
    collision: Boolean(solved.collision),
    positionErrorMm: new THREE.Vector3(...point.position).distanceTo(new THREE.Vector3(...actualPosition)) * 1000,
    angularErrorDeg: point.tcpQuaternion ? THREE.MathUtils.radToDeg(new THREE.Quaternion().fromArray(point.tcpQuaternion).angleTo(new THREE.Quaternion().fromArray(solved.tcpFrames[index]))) : null,
  };
}
