import { isFixtureFlip } from './fixtureFlip.js';
import { cameraSettings, isFixedCamera, isTransitPoint, operationPointSteps, operationPoints, processTrajectoryVersion, selectedOperations } from './processSimulation.js';
import { buildPlaybackTimeline } from './processPlayback.js';
import { robotSystemForOperation } from './robotSystems.js';

export const cyclePhaseLabels = { travel: '过渡移动', process: '工艺执行', photo: '拍照', compute: '计算等待', home: '回 HOME' };

function operationDetails(operation, points, steps, trajectory) {
  const phases = Object.fromEntries(Object.keys(cyclePhaseLabels).map(key => [key, 0]));
  const segments = points.map((point, index) => ({ name: point.pointLabel || point.kind, kind: point.kind, phase: operation.type === 'home' ? 'home' : isTransitPoint(point) || operation.type === 'camera' ? 'travel' : 'process', durationSeconds: (steps[index] || 0) * 0.5 }));
  if (operation.type === 'camera') segments.push({ name: '拍照', phase: 'photo', durationSeconds: (steps[points.length] || 0) * 0.5 }, { name: '计算等待', phase: 'compute', durationSeconds: (steps[points.length + 1] || 0) * 0.5 });
  if (trajectory?.home) segments.push({ name: '回 HOME', phase: 'home', durationSeconds: (steps.at(-1) || 0) * 0.5 });
  for (const segment of segments) phases[segment.phase] += segment.durationSeconds;
  let distanceMm = 0;
  let previous = trajectory?.initialPosition || null;
  for (let index = 0; index < points.length + (trajectory?.home ? 1 : 0); index++) {
    const samples = trajectory?.segmentTcpPositions?.[index];
    if (samples?.length) {
      if (!previous) distanceMm += index === 0 ? trajectory.initialDistanceMm || 0 : 0;
      for (const sample of samples) {
        if (previous) distanceMm += Math.hypot(...sample.map((value, axis) => (value - previous[axis]) * 1000));
        previous = sample;
      }
    } else if (index === points.length) distanceMm += trajectory.homeDistanceMm || 0;
    else {
      const target = trajectory?.tcpPositions?.[index] || points[index].position;
      distanceMm += previous ? Math.hypot(...target.map((value, axis) => (value - previous[axis]) * 1000)) : trajectory?.initialDistanceMm || 0;
      previous = target;
    }
  }
  return { phases, segments, distanceMm };
}

export function analyzeTaskCycle(process, task, instances = [], assets = []) {
  const operations = process.operations.filter(operation => operation.taskId ? operation.taskId === task.id : task.id === 'legacy' || task.workpieceIds?.includes(operation.workpieceId));
  const taskProcess = { ...process, tasks: [{ ...task, enabled: true }], operations };
  const selected = selectedOperations(taskProcess);
  const rows = [];
  const warnings = [];
  const trajectories = { ...process.trajectories };
  for (const operation of selected) {
    try {
      const points = operationPoints(operation, taskProcess);
      if (!points.length) throw new Error('没有有效工艺点位');
      const saved = process.trajectories?.[operation.id];
      const planned = saved?.points?.length === points.length && (saved.version == null || saved.version === processTrajectoryVersion);
      const trajectory = planned ? saved : null;
      const steps = operationPointSteps(operation, taskProcess, trajectory);
      const durationSeconds = Math.max(0.5, steps.reduce((total, count) => total + count, 0) * 0.5);
      const robot = instances.find(item => item.id === operation.robotId);
      const system = robotSystemForOperation(operation, instances, assets);
      if (!robot && !isFixedCamera(operation) && !isFixtureFlip(operation)) warnings.push(`${operation.name}：未指定或未找到执行机器人。`);
      if (!planned && !isFixedCamera(operation)) warnings.push(`${operation.name}：尚无匹配的逆解轨迹，未计入机器人到首点及回 HOME 的移动。`);
      const row = { operation, name: operation.name, robotName: isFixtureFlip(operation) ? '翻面轴' : isFixedCamera(operation) ? 'To-hand 固定相机' : system?.label || robot?.name || '未配置', pointCount: points.length, durationSeconds, axes: trajectory?.axes || [], planned, ...operationDetails(operation, points, steps, trajectory), startSeconds: null, endSeconds: null, waitSeconds: null, status: 'blocked' };
      rows.push(row);
      trajectories[operation.id] = { ...saved, axes: row.axes, points: trajectory?.points || points.map(() => []), steps };
    } catch (error) {
      warnings.push(`${operation.name}：${error.message}。`);
    }
  }
  const calculatedIds = new Set(rows.map(row => row.operation.id));
  const schedulableIds = new Set(calculatedIds);
  for (const row of rows) {
    const dependencies = row.operation.dependsOnIds?.length ? row.operation.dependsOnIds : row.operation.dependsOn ? [row.operation.dependsOn] : [];
    if (dependencies.some(id => !calculatedIds.has(id))) warnings.push(`${row.name}：前置工序不在本任务的可计算工序中，无法给出完整任务节拍。`);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const row of rows) {
      const dependencies = row.operation.dependsOnIds?.length ? row.operation.dependsOnIds : row.operation.dependsOn ? [row.operation.dependsOn] : [];
      if (schedulableIds.has(row.operation.id) && dependencies.some(id => !schedulableIds.has(id))) {
        schedulableIds.delete(row.operation.id);
        changed = true;
      }
    }
  }
  const timelineProcess = { ...taskProcess, operations: operations.filter(operation => schedulableIds.has(operation.id)), trajectories };
  const timeline = buildPlaybackTimeline(timelineProcess, instances.some(instance => instance.markerType) ? { instances } : null);
  for (const event of timeline?.events || []) for (const row of rows) {
    if (row.startSeconds === null && event.process.station.active.includes(row.operation.id)) row.startSeconds = event.tick * 0.5;
    if (row.endSeconds === null && event.process.station.completed.includes(row.operation.id)) { row.endSeconds = event.tick * 0.5; row.status = 'complete'; }
  }
  const lastEvent = timeline?.events.at(-1);
  if (timeline?.blocked) warnings.push(`工序调度受阻：${rows.filter(row => row.status === 'blocked').map(row => `${row.name}（${lastEvent?.process.station.waitingReasons?.[row.operation.id] || '检查依赖或资源容量'}）`).join('、')}。`);
  const workpieceIds = [...new Set([...(task.workpieceIds || []), ...operations.map(operation => operation.workpieceId).filter(Boolean)])];
  const workpieces = workpieceIds.map(id => {
    const workpiece = process.workpieces.find(item => item.id === id);
    const partRows = rows.filter(row => row.operation.workpieceId === id).sort((first, second) => (first.startSeconds ?? Infinity) - (second.startSeconds ?? Infinity));
    const partOperations = operations.filter(operation => operation.workpieceId === id);
    const starts = partRows.map(row => row.startSeconds).filter(value => value !== null);
    const ends = partRows.map(row => row.endSeconds).filter(value => value !== null);
    const startSeconds = starts.length ? Math.min(...starts) : null;
    const selectedPartCount = partOperations.filter(operation => selected.some(item => item.id === operation.id)).length;
    const endSeconds = ends.length === selectedPartCount && selectedPartCount ? Math.max(...ends) : null;
    let previousEnd = startSeconds;
    for (const row of partRows) {
      row.waitSeconds = row.startSeconds === null ? null : Math.max(0, row.startSeconds - previousEnd);
      if (row.endSeconds !== null) previousEnd = Math.max(previousEnd, row.endSeconds);
    }
    const workSeconds = partRows.reduce((sum, row) => sum + row.durationSeconds, 0);
    const durationSeconds = startSeconds !== null && endSeconds !== null ? endSeconds - startSeconds : null;
    return { id, name: workpiece?.name || id, rows: partRows, operationCount: partOperations.length, analyzedOperationCount: partRows.length, startSeconds, endSeconds, durationSeconds, workSeconds, waitSeconds: durationSeconds === null ? null : Math.max(0, durationSeconds - workSeconds), queueSeconds: startSeconds, distanceMm: partRows.reduce((sum, row) => sum + row.distanceMm, 0), phases: Object.fromEntries(Object.keys(cyclePhaseLabels).map(key => [key, partRows.reduce((sum, row) => sum + row.phases[key], 0)])), complete: partRows.length > 0 && partRows.every(row => row.status === 'complete') && partRows.length === selectedPartCount };
  });
  const workflows = [process.workflow, ...Object.values(process.workflowsByWorkpiece || {})].filter(Boolean);
  const unresolvedDecisions = workflows.some(workflow => workflow.nodes?.some(node => node.data.type === 'decision' && operations.some(operation => operation.workflowNodeId === node.data.sourceId && !process.trajectories?.[operation.id]?.cameraResult)));
  if (unresolvedDecisions) warnings.push('相机分支尚无拍照结果，当前仅统计已确定的工序，最终节拍需在规划后分析。');
  const complete = !timeline?.blocked && rows.length === selected.length && !unresolvedDecisions && !warnings.some(warning => warning.includes('前置工序不在'));
  const completedWorkpieces = workpieces.filter(item => item.complete);
  const totalSeconds = timeline?.duration || 0;
  return {
    rows,
    workpieces,
    warnings,
    complete,
    totalSeconds,
    workSeconds: rows.reduce((total, row) => total + row.durationSeconds, 0),
    bottleneck: rows.reduce((longest, row) => !longest || row.durationSeconds > longest.durationSeconds ? row : longest, null),
    operationCount: operations.length,
    selectedOperationCount: selected.length,
    workpieceCount: workpieces.length,
    completedWorkpieceCount: completedWorkpieces.length,
    averageWorkpieceSeconds: completedWorkpieces.length ? completedWorkpieces.reduce((sum, item) => sum + item.durationSeconds, 0) / completedWorkpieces.length : null,
    outputIntervalSeconds: complete && completedWorkpieces.length ? totalSeconds / completedWorkpieces.length : null,
  };
}

export function createTaskCycleExport(report, task, generatedAt = new Date().toISOString()) {
  const serializeRow = ({ operation, ...row }) => ({ ...row, operationId: operation.id, type: operation.type, workpieceId: operation.workpieceId || null, dependsOnIds: operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : [], ...(operation.type === 'camera' ? { camera: cameraSettings(operation) } : {}) });
  const { rows, workpieces, bottleneck, ...summary } = report;
  return { schemaVersion: 1, generatedAt, task: { id: task.id, name: task.name }, units: { time: 's', distance: 'mm' }, method: { timeStepSeconds: 0.5, scheduling: '与工艺仿真共用调度器，计入前置依赖、逐件循环、机器人、干涉区、共享轴和标记容量', limitations: '未计入机器人加减速、切割启停、抓放动作及设备 I/O；未规划工序按点位速度估算，不含首点及回 HOME 行程' }, summary: { ...summary, bottleneckOperationId: bottleneck?.operation.id || null }, workpieces: workpieces.map(({ rows: partRows, ...part }) => ({ ...part, operations: partRows.map(serializeRow) })), operations: rows.map(serializeRow) };
}
