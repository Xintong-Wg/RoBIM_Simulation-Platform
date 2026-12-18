import { orderOperationsByDependency } from './processSimulation.js';
import { markerZones } from '../markerZone.js';

const dependenciesOf = operation => operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : [];

export function topDownWorkpieceIds(workpieces, workpieceIds) {
  const byId = new Map(workpieces.map(workpiece => [workpiece.id, workpiece]));
  const stacks = [];
  for (const [index, id] of workpieceIds.entries()) {
    const workpiece = byId.get(id);
    if (!workpiece?.loadingZoneId || workpiece.rotation?.slice(0, 2).some(angle => Math.abs(angle) > 1e-6)) continue;
    let stack = stacks.find(group => group.zoneId === workpiece.loadingZoneId && Math.hypot(group.position[0] - workpiece.position[0], group.position[1] - workpiece.position[1]) < 0.001);
    if (!stack) {
      stack = { zoneId: workpiece.loadingZoneId, position: workpiece.position, entries: [] };
      stacks.push(stack);
    }
    stack.entries.push({ index, workpiece });
  }
  const ordered = [...workpieceIds];
  for (const stack of stacks) {
    const sorted = [...stack.entries].sort((first, second) => second.workpiece.position[2] - first.workpiece.position[2]);
    stack.entries.forEach((entry, index) => { ordered[entry.index] = sorted[index].workpiece.id; });
  }
  return ordered;
}

export function sequenceWorkflowWorkpieces(scene, process, centerFor = zone => zone.position) {
  const byId = new Map(process.operations.map(operation => [operation.id, operation]));
  const updated = new Map();
  const destinations = new Map(markerZones(scene, 'unloading').map(zone => [zone.id, zone]));
  const finalPositions = new Map();
  const workpieces = new Map(process.workpieces.map(workpiece => [workpiece.id, workpiece]));
  const orderedOperations = [];
  const tasks = (process.tasks || []).map(task => {
    const loop = (task.workpieceIds || []).some(id => (process.workflowsByWorkpiece?.[id] || process.workflow)?.loopWorkpieces === true);
    if (!loop) return task;
    const workpieceIds = topDownWorkpieceIds(process.workpieces, task.workpieceIds || []);
    const taskParts = new Set(workpieceIds);
    let previousTails = [];
    for (const workpieceId of workpieceIds) {
      const workpiece = workpieces.get(workpieceId);
      const operations = orderOperationsByDependency(process.operations.filter(operation => operation.workpieceId === workpieceId && (!operation.taskId || operation.taskId === task.id)));
      const ownIds = new Set(operations.map(operation => operation.id));
      const internalDependencies = new Set(operations.flatMap(operation => dependenciesOf(operation).filter(id => ownIds.has(id))));
      let oldPosition = workpiece?.position;
      let position = oldPosition;
      for (const operation of operations) {
        const incoming = dependenciesOf(operation);
        const root = !incoming.some(id => ownIds.has(id));
        const generated = new Set(operation.workflowLoopDependencyIds || []);
        if (root && operation.workflowNodeId) for (const id of incoming) {
          const predecessor = byId.get(id);
          if (predecessor && predecessor.workpieceId !== workpieceId && taskParts.has(predecessor.workpieceId) && predecessor.workflowNodeId
            && predecessor.workflowTemplateId === operation.workflowTemplateId) generated.add(id);
        }
        const loopDependencies = root ? previousTails : [];
        const dependsOnIds = [...new Set([...incoming.filter(id => !generated.has(id)), ...loopDependencies])];
        let next = { ...operation, dependsOnIds, dependsOn: dependsOnIds[0] || '', workflowLoopDependencyIds: loopDependencies };
        if (operation.type === 'handling' && oldPosition && operation.pickup && operation.place) {
          const contactOffset = operation.pickup.map((value, axis) => value - oldPosition[axis]);
          const pickup = operation.pickup.map((value, axis) => value + (position[axis] - oldPosition[axis]));
          const zone = destinations.get(operation.destinationZoneId);
          let place = operation.place;
          if (zone) {
            const stackHeight = [...finalPositions].filter(([id, location]) => id !== workpieceId && location.zoneId === zone.id).reduce((height, [id]) => height + (workpieces.get(id)?.thickness || 0), 0);
            const destination = centerFor(zone).map((value, axis) => value + contactOffset[axis] + (axis === 2 ? stackHeight : 0));
            if (destination.some((value, axis) => Math.abs(value - place[axis]) > 1e-10)) place = destination;
          }
          next = { ...next, pickup, place, placeOffsetMm: place.map((value, axis) => (value - pickup[axis]) * 1000) };
          oldPosition = oldPosition.map((value, axis) => value + operation.place[axis] - operation.pickup[axis]);
          position = position.map((value, axis) => value + place[axis] - pickup[axis]);
          finalPositions.set(workpieceId, { zoneId: operation.destinationZoneId });
        }
        updated.set(operation.id, next);
        orderedOperations.push(next);
      }
      if (operations.length) previousTails = operations.filter(operation => !internalDependencies.has(operation.id)).map(operation => operation.id);
    }
    return { ...task, workpieceIds };
  });
  const operations = orderOperationsByDependency([...orderedOperations, ...process.operations.filter(operation => !updated.has(operation.id))]);
  return { ...process, tasks, operations };
}
