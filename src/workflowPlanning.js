import { throwIfPlanningAborted } from './planningCancellation.js';
import { orderOperationsByDependency, processTasks, processTrajectoryVersion, selectedOperations } from './processSimulation.js';

export function reusableOperationStartSeeds(operation, points, trajectories = {}) {
  if (operation.type !== 'cutting' || !points[0]?.tcpQuaternion) return [];
  const target = points[0];
  return Object.values(trajectories).filter(trajectory => {
    if (trajectory.version !== processTrajectoryVersion || trajectory.tcpToolId !== operation.tcpToolId || !trajectory.tcpPositions?.[0] || !trajectory.tcpFrames?.[0] || !trajectory.points?.[0] || !trajectory.axes?.length) return false;
    if (Math.hypot(...trajectory.tcpPositions[0].map((value, axis) => value - target.position[axis])) > 0.002) return false;
    const dot = Math.abs(trajectory.tcpFrames[0].reduce((sum, value, axis) => sum + value * target.tcpQuaternion[axis], 0));
    return 2 * Math.acos(Math.min(1, dot)) < 0.01;
  }).map(trajectory => Object.fromEntries(trajectory.axes.map((axis, index) => [`${axis.instanceId}:${axis.jointName}`, trajectory.points[0][index]])));
}

export async function planWorkflowOperations(process, planOperation, { signal } = {}) {
  const enabledTasks = processTasks(process).filter(task => task.enabled !== false);
  const plannedIds = new Set(process.operations.filter(operation => enabledTasks.some(task => operation.taskId ? task.id === operation.taskId : task.id === 'legacy' || task.workpieceIds?.includes(operation.workpieceId))).map(operation => operation.id));
  const trajectories = Object.fromEntries(Object.entries(process.trajectories || {}).filter(([id]) => !plannedIds.has(id)));
  const attempted = new Set();
  const reachability = [];
  const operations = [];
  while (true) {
    throwIfPlanningAborted(signal);
    const current = { ...process, trajectories };
    const pending = orderOperationsByDependency(selectedOperations(current)).filter(operation => !attempted.has(operation.id));
    if (!pending.length) break;
    const selectedIds = new Set(selectedOperations(current).map(operation => operation.id));
    for (const operation of pending) {
      if (typeof requestAnimationFrame === 'function') await new Promise(resolve => requestAnimationFrame(resolve));
      throwIfPlanningAborted(signal);
      attempted.add(operation.id);
      operations.push(operation);
      try {
        const dependencies = operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : [];
        const failed = dependencies.find(id => selectedIds.has(id) && !trajectories[id]);
        if (failed) throw new Error(`前置工序「${process.operations.find(item => item.id === failed)?.name || failed}」尚未规划成功，无法验证后续位置`);
        const selectedOperationsNow = selectedOperations(current);
        const nextRetractStep = selectedOperationsNow.some(candidate => (candidate.type === 'waiting' || candidate.type === 'home')
          && candidate.workpieceId === operation.workpieceId
          && candidate.robotId === operation.robotId
          && candidate.robotSystemId === operation.robotSystemId
          && (candidate.dependsOnIds?.length ? candidate.dependsOnIds : candidate.dependsOn ? [candidate.dependsOn] : []).includes(operation.id));
        const planningOperation = nextRetractStep ? { ...operation, returnHome: false } : operation;
        const result = await planOperation(planningOperation, { ...process, trajectories });
        throwIfPlanningAborted(signal);
        trajectories[operation.id] = result.trajectory;
        reachability.push({ operationId: operation.id, name: operation.name, ...result.reachability });
      } catch (error) {
        throwIfPlanningAborted(signal);
        if (error.name === 'AbortError') throw error;
        reachability.push({ operationId: operation.id, name: operation.name, error: error.message });
      }
    }
  }
  return { trajectories, reachability, operations };
}
