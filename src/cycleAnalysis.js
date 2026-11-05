import { isFixedCamera, operationPointSteps, operationPoints, operationZone } from './processSimulation.js';
import { robotSystemForOperation } from './robotSystems.js';

function sharesResource(first, second) {
  if (operationZone(first.operation) === operationZone(second.operation)) return true;
  if (first.operation.robotId && first.operation.robotId === second.operation.robotId && (!first.operation.robotSystemId || !second.operation.robotSystemId || first.operation.robotSystemId === second.operation.robotSystemId)) return true;
  if (first.operation.workpieceId && first.operation.workpieceId === second.operation.workpieceId) return true;
  return first.axes.some(axis => second.axes.some(other => other.instanceId === axis.instanceId && other.jointName === axis.jointName));
}

export function analyzeTaskCycle(process, task, instances = [], assets = []) {
  const operations = process.operations.filter(operation => operation.taskId === task.id || task.id === 'legacy' && !operation.taskId);
  const rows = [];
  const warnings = [];
  for (const operation of operations) {
    try {
      const points = operationPoints(operation, process);
      if (!points.length) throw new Error('没有有效工艺点位');
      const trajectory = process.trajectories?.[operation.id];
      const planned = trajectory?.points?.length === points.length;
      const steps = operationPointSteps(operation, process, planned ? trajectory : null);
      const durationSeconds = steps.reduce((total, count) => total + count, 0) * 0.5;
      const distanceMm = points.slice(1).reduce((total, point, index) => total + Math.hypot(...point.position.map((value, axis) => (value - points[index].position[axis]) * 1000)), planned ? (trajectory.initialDistanceMm || 0) + (trajectory.homeDistanceMm || 0) : 0);
      const robot = instances.find(item => item.id === operation.robotId);
      const system = robotSystemForOperation(operation, instances, assets);
      if (!robot && !isFixedCamera(operation)) warnings.push(`${operation.name}：未指定或未找到执行机器人。`);
      if (!planned && !isFixedCamera(operation)) warnings.push(`${operation.name}：尚无匹配的逆解轨迹，未计入机器人到首点的移动。`);
      rows.push({ operation, name: operation.name, robotName: isFixedCamera(operation) ? 'To-hand 固定相机' : system?.label || robot?.name || '未配置', pointCount: points.length, distanceMm, durationSeconds, axes: planned ? trajectory.axes || [] : [], planned });
    } catch (error) {
      warnings.push(`${operation.name}：${error.message}。`);
    }
  }
  for (const row of rows) {
    const dependencyIds = row.operation.dependsOnIds?.length ? row.operation.dependsOnIds : row.operation.dependsOn ? [row.operation.dependsOn] : [];
    const dependencies = dependencyIds.map(id => rows.find(item => item.operation.id === id));
    if (dependencies.some(item => !item)) warnings.push(`${row.name}：前置工序不在本任务的可计算工序中。`);
    if (dependencies.some(item => item && item.endSeconds === undefined)) warnings.push(`${row.name}：前置工序排在本工序之后，当前估算未计入该等待。`);
    let startSeconds = Math.max(0, ...dependencies.map(item => item?.endSeconds || 0));
    let shifted;
    do {
      shifted = false;
      for (const previous of rows) {
        if (previous === row) break;
        if (sharesResource(row, previous) && startSeconds < previous.endSeconds && startSeconds + row.durationSeconds > previous.startSeconds) {
          startSeconds = previous.endSeconds;
          shifted = true;
        }
      }
    } while (shifted);
    row.startSeconds = startSeconds;
    row.endSeconds = startSeconds + row.durationSeconds;
  }
  return {
    rows,
    warnings,
    totalSeconds: Math.max(0, ...rows.map(row => row.endSeconds)),
    workSeconds: rows.reduce((total, row) => total + row.durationSeconds, 0),
    bottleneck: rows.reduce((longest, row) => !longest || row.durationSeconds > longest.durationSeconds ? row : longest, null),
    operationCount: operations.length,
  };
}
