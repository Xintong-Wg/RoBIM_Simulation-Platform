import { orderOperationsByDependency, processTasks, selectedOperations } from './processSimulation.js';

export function planWorkflowOperations(process, planOperation) {
  const enabledTasks = processTasks(process).filter(task => task.enabled !== false);
  const plannedIds = new Set(process.operations.filter(operation => enabledTasks.some(task => operation.taskId ? task.id === operation.taskId : task.id === 'legacy' || task.workpieceIds?.includes(operation.workpieceId))).map(operation => operation.id));
  const trajectories = Object.fromEntries(Object.entries(process.trajectories || {}).filter(([id]) => !plannedIds.has(id)));
  const attempted = new Set();
  const reachability = [];
  const operations = [];
  while (true) {
    const current = { ...process, trajectories };
    const pending = orderOperationsByDependency(selectedOperations(current)).filter(operation => !attempted.has(operation.id));
    if (!pending.length) break;
    const selectedIds = new Set(selectedOperations(current).map(operation => operation.id));
    for (const operation of pending) {
      attempted.add(operation.id);
      operations.push(operation);
      try {
        const dependencies = operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : [];
        const failed = dependencies.find(id => selectedIds.has(id) && !trajectories[id]);
        if (failed) throw new Error(`前置工序「${process.operations.find(item => item.id === failed)?.name || failed}」尚未规划成功，无法验证后续位置`);
        const selectedOperationsNow = selectedOperations(current);
        const nextWaiting = selectedOperationsNow.some(candidate => candidate.type === 'waiting'
          && candidate.workpieceId === operation.workpieceId
          && candidate.robotId === operation.robotId
          && candidate.robotSystemId === operation.robotSystemId
          && (candidate.dependsOnIds?.length ? candidate.dependsOnIds : candidate.dependsOn ? [candidate.dependsOn] : []).includes(operation.id));
        const planningOperation = nextWaiting ? { ...operation, returnHome: false } : operation;
        const result = planOperation(planningOperation, { ...process, trajectories });
        trajectories[operation.id] = result.trajectory;
        reachability.push({ operationId: operation.id, name: operation.name, ...result.reachability });
      } catch (error) {
        reachability.push({ operationId: operation.id, name: operation.name, error: error.message });
      }
    }
  }
  return { trajectories, reachability, operations };
}
