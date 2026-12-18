import { markerZones, nextLoadingPlacement } from '../markerZone.js';
import { orderOperationsByDependency, processTasks, resetStation } from './processSimulation.js';
import { sequenceWorkflowWorkpieces } from './workflowSequence.js';

const shifted = (point, delta) => point.map((value, axis) => value + delta[axis]);
const sameColumn = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.001;

function copyPlacement(scene, process, source, copy, stack, centerFor) {
  if (stack && markerZones(scene, 'loading').length) return nextLoadingPlacement(scene, process, copy, centerFor);
  if (stack) {
    const top = process.workpieces.filter(part => sameColumn(part.position, source.position))
      .reduce((height, part) => Math.max(height, part.position[2] + (part.thickness || 0)), source.position[2]);
    return { ...copy, position: [source.position[0], source.position[1], top] };
  }
  // Use a rotation-independent envelope so side-by-side parts do not overlap.
  const radius = part => (part.contours || []).reduce((bound, contour) => contour.points.reduce((extent, point) => Math.max(extent, Math.hypot(...point)), bound), Math.max(0.05, Math.hypot(...(part.size || [0, 0])) / 2));
  const edge = process.workpieces.reduce((right, part) => Math.max(right, part.position[0] + radius(part)), source.position[0]);
  return { ...copy, loadingZoneId: undefined, position: [edge + radius(copy) + 0.05, source.position[1], source.position[2]] };
}

export function copyProcessItems(scene, selection, { count = 1, stack = true, initialParts = [], startPositions, centerFor = zone => zone.position, idFor = () => crypto.randomUUID() } = {}) {
  const process = scene.process;
  const tasks = processTasks(process);
  const task = tasks.find(item => selection.type === 'task' ? item.id === selection.id : item.workpieceIds?.includes(selection.id));
  if (!task) throw new Error('原任务或零件已删除');
  const wholeTask = selection.type === 'task';
  if (wholeTask) count = 1;
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new Error('复制数量须为 1 到 100 的整数');
  const sourceIds = wholeTask ? task.workpieceIds || [] : [selection.id];
  const saved = new Map(initialParts.map(part => [part.id, part]));
  const completed = new Set(process.station?.completed);
  const movedParts = new Set(process.operations.filter(op => completed.has(op.id) && ['handling', 'fixture_flip'].includes(op.type)).map(op => op.workpieceId));
  const workpieces = process.workpieces.map(part => {
    if (!movedParts.has(part.id)) return part;
    const initial = saved.get(part.id);
    const position = startPositions?.get(part.id) || initial?.position;
    return position ? { ...part, position, rotation: initial?.rotation || part.rotation } : part;
  });
  const originalParts = new Map(workpieces.map(part => [part.id, part]));
  const sourceOperations = orderOperationsByDependency(process.operations.filter(op => sourceIds.includes(op.workpieceId) && (!op.taskId || op.taskId === task.id) ||
    wholeTask && !op.workpieceId && (op.taskId === task.id || task.id === 'legacy' && !op.taskId)));
  const operations = [...process.operations];
  const workflowsByWorkpiece = { ...process.workflowsByWorkpiece };
  const taskId = wholeTask ? idFor() : task.id;
  const copiedIds = [];
  for (let index = 0; index < count; index++) {
    const parts = new Map();
    for (const sourceId of [...sourceIds].reverse()) {
      const source = originalParts.get(sourceId);
      if (!source) continue;
      const copy = copyPlacement(scene, { ...process, workpieces, station: resetStation() }, source, {
        ...structuredClone(source), id: idFor(), name: `${source.name} 副本${count > 1 ? ` ${index + 1}` : ''}`,
      }, stack, centerFor);
      parts.set(sourceId, { copy, delta: copy.position.map((value, axis) => value - source.position[axis]) });
      if (workflowsByWorkpiece[sourceId]) workflowsByWorkpiece[copy.id] = structuredClone(workflowsByWorkpiece[sourceId]);
      workpieces.push(copy);
    }
    copiedIds.push(...sourceIds.flatMap(id => parts.has(id) ? [parts.get(id).copy.id] : []));
    const ids = new Map(sourceOperations.map(op => [op.id, idFor()]));
    const moved = new Set();
    for (const operation of sourceOperations) {
      const next = structuredClone(operation);
      const part = parts.get(operation.workpieceId);
      const copyDependencies = operation.copySequenceDependencyIds || [];
      const generated = new Set([...(operation.workflowLoopDependencyIds || []), ...copyDependencies.filter(id => !wholeTask || !ids.has(id))]);
      const dependencies = (operation.dependsOnIds?.length ? operation.dependsOnIds : [operation.dependsOn]).filter(id => id && !generated.has(id));
      next.id = ids.get(operation.id);
      next.taskId = taskId;
      if (part) next.workpieceId = part.copy.id;
      next.dependsOnIds = dependencies.map(id => ids.get(id) || id);
      next.dependsOn = next.dependsOnIds[0] || '';
      delete next.workflowLoopDependencyIds;
      delete next.copySequenceDependencyIds;
      if (wholeTask && copyDependencies.length) next.copySequenceDependencyIds = copyDependencies.filter(id => ids.has(id)).map(id => ids.get(id));
      if (part && !moved.has(operation.workpieceId)) {
        if (next.type === 'handling' && next.pickup && next.place) {
          next.pickup = shifted(next.pickup, part.delta);
          next.placeOffsetMm = next.place.map((value, axis) => (value - next.pickup[axis]) * 1000);
          moved.add(operation.workpieceId);
        }
        if (next.type === 'camera' && next.camera?.mount !== 'tohand' && next.camera?.position) next.camera.position = shifted(next.camera.position, part.delta);
      }
      operations.push(next);
    }
  }
  const nextTasks = wholeTask ? [...tasks, { ...structuredClone(task), id: taskId, name: `${task.name} 副本`, enabled: false, workpieceIds: copiedIds }]
    : tasks.map(item => item.id === taskId ? { ...item, workpieceIds: [...(item.workpieceIds || []), ...copiedIds] } : item);
  const next = { ...process, tasks: nextTasks, workpieces, operations, workflowsByWorkpiece, plans: [], trajectories: {}, station: resetStation() };
  if (!wholeTask && sourceOperations.length && !(workflowsByWorkpiece[selection.id] || process.workflow)?.loopWorkpieces) sequenceCopiedParts(next, taskId);
  return {
    process: sequenceWorkflowWorkpieces(scene, next, centerFor),
    selection: wholeTask ? { type: 'task', id: taskId } : { type: 'part', id: copiedIds.at(-1) },
  };
}

function sequenceCopiedParts(process, taskId) {
  const task = process.tasks.find(item => item.id === taskId);
  const parts = new Map(process.workpieces.map(part => [part.id, part]));
  const columns = [];
  for (const id of task.workpieceIds) {
    const part = parts.get(id);
    if (!part) continue;
    const column = columns.find(group => sameColumn(group[0].position, part.position));
    if (column) column.push(part);
    else columns.push([part]);
  }
  const ordered = columns.flatMap(group => group.sort((a, b) => b.position[2] - a.position[2]).map(part => part.id));
  process.tasks = process.tasks.map(item => item.id === taskId ? { ...item, workpieceIds: ordered } : item);
  const operationsByPart = new Map();
  for (const operation of process.operations) {
    if ((operation.taskId && operation.taskId !== taskId) || !parts.has(operation.workpieceId)) continue;
    if (!operationsByPart.has(operation.workpieceId)) operationsByPart.set(operation.workpieceId, []);
    operationsByPart.get(operation.workpieceId).push(operation);
  }
  const updates = new Map();
  let tails = [];
  for (const id of ordered) {
    const operations = operationsByPart.get(id) || [];
    const own = new Set(operations.map(operation => operation.id));
    const predecessors = new Set();
    for (const operation of operations) {
      const prior = new Set(operation.copySequenceDependencyIds);
      const dependencies = (operation.dependsOnIds?.length ? operation.dependsOnIds : [operation.dependsOn]).filter(key => key && !prior.has(key));
      const local = dependencies.filter(key => own.has(key));
      local.forEach(key => predecessors.add(key));
      const added = local.length ? [] : tails.filter(key => !dependencies.includes(key));
      const dependsOnIds = [...dependencies, ...added];
      updates.set(operation.id, { ...operation, dependsOnIds, dependsOn: dependsOnIds[0] || '', copySequenceDependencyIds: added });
    }
    if (operations.length) tails = operations.filter(operation => !predecessors.has(operation.id)).map(operation => operation.id);
  }
  process.operations = orderOperationsByDependency(process.operations.map(operation => updates.get(operation.id) || operation));
}
