import { availableTcpTools, defaultCameraSettings, defaultCuttingPoseLimits, defaultHandlingFlangeTiltDeg, emptyProcess, processSettings, resetStation } from './processSimulation.js';
import { preferredTcpTool, sceneRobotSystems } from './robotSystems.js';
import { destinationForZone, markerZones, nextDestination } from '../markerZone.js';

export function workflowFromProcess(process, workpieceId = null) {
  const operations = process?.operations || [];
  const firstPartId = workpieceId || operations.find(operation => operation.workpieceId)?.workpieceId;
  const ordered = operations.filter(operation => !firstPartId || operation.workpieceId === firstPartId);
  const byOperation = new Map(ordered.map(operation => [operation.id, operation]));
  const workpiece = process?.workpieces?.find(item => item.id === firstPartId);
  const nodeId = operation => operation.workflowNodeId || `operation-${operation.id}`;
  const dataFor = operation => {
    const parameterKeys = ['safeHeightMm', 'bevelAngleDeg', 'tcpToleranceDeg', 'flangeTiltLimitDeg', 'pointSpeedMmS', 'travelSpeedMmS', 'useExternalAxes', 'tcpOffsetMm', 'externalAxisOffsets', 'handlingType', 'destinationMode', 'destinationZoneId'];
    const parameters = Object.fromEntries(parameterKeys.filter(key => operation[key] !== undefined).map(key => [key, structuredClone(operation[key])]));
    if (operation.type === 'handling' && workpiece && operation.pickup && operation.place) {
      parameters.pickupOffsetMm = operation.pickup.map((value, axis) => (value - workpiece.position[axis]) * 1000);
      parameters.placeOffsetMm = operation.place.map((value, axis) => (value - operation.pickup[axis]) * 1000);
      parameters.handlingType = operation.handlingType || (operation.destinationType === 'unloading' ? 'unloading' : 'loading');
      parameters.destinationMode = operation.destinationMode || (operation.destinationZoneId ? 'specified' : 'auto');
      if (operation.destinationZoneId) parameters.destinationZoneId = operation.destinationZoneId;
    }
    return { type: operation.type, runtimeType: operation.type, label: operation.name, name: operation.name,
      zone: operation.zone || '', interferenceZoneId: operation.interferenceZoneId || '',
      robotKey: operation.robotId && operation.robotSystemId ? `${operation.robotId}:${operation.robotSystemId}` : '',
      tcpToolId: operation.tcpToolId || '', parameters,
      ...(operation.type === 'camera' ? { camera: operation.camera } : {}) };
  };
  const existingWorkflow = process?.workflowsByWorkpiece?.[firstPartId] || process?.workflow;
  const existing = existingWorkflow?.nodes?.length ? existingWorkflow : null;
  const nodes = existing ? existing.nodes.map(node => {
    const operation = ordered.find(item => item.workflowNodeId === node.id);
    return operation ? { ...node, data: { ...node.data, ...dataFor(operation) } } : node;
  }) : ordered.map((operation, index) => ({ id: nodeId(operation), type: 'workflow',
    position: { x: 80 + (index % 3) * 250, y: 90 + Math.floor(index / 3) * 150 }, data: dataFor(operation) }));
  const nodeIds = new Set(nodes.map(node => node.id));
  const edges = existing ? existing.edges.map(edge => ({ ...edge })) : [];
  if (!existing) for (const operation of ordered) {
    const dependencies = operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : [];
    for (const dependency of dependencies) {
      const sourceOperation = byOperation.get(dependency);
      const source = sourceOperation && nodeId(sourceOperation);
      const target = nodeId(operation);
      if (source && nodeIds.has(source)) edges.push({ id: `edge-${source}-${target}`, source, target });
    }
  }
  return { id: existingWorkflow?.id || '', version: existingWorkflow?.version || 1, name: existingWorkflow?.name || '仿真工艺流程', loopWorkpieces: existingWorkflow?.loopWorkpieces === true, nodes, edges };
}

export function validateWorkflowGraph(workflow) {
  const byId = new Map(workflow.nodes.map(node => [node.id, node]));
  if (byId.size !== workflow.nodes.length) throw new Error('流程节点 ID 重复');
  const predecessors = new Map(workflow.nodes.map(node => [node.id, []]));
  const outgoing = new Map(workflow.nodes.map(node => [node.id, []]));
  for (const edge of workflow.edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target) || edge.source === edge.target) throw new Error('流程连线指向无效节点');
    predecessors.get(edge.target).push(edge.source);
    outgoing.get(edge.source).push(edge.target);
  }
  const remaining = new Map([...predecessors].map(([id, incoming]) => [id, incoming.length]));
  const ready = [...remaining].filter(([, count]) => !count).map(([id]) => id);
  const order = [];
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    for (const target of outgoing.get(id)) {
      remaining.set(target, remaining.get(target) - 1);
      if (!remaining.get(target)) ready.push(target);
    }
  }
  if (order.length !== workflow.nodes.length) throw new Error('流程不能形成循环');
  return order;
}

export function applyWorkflowToProcess(scene, assets, workflow, workpieceIds = null) {
  const process = scene.process || emptyProcess();
  if (workpieceIds && !workpieceIds.length) throw new Error('请至少选择一个工件');
  const order = validateWorkflowGraph(workflow);
  const nodes = new Map(workflow.nodes.map(node => [node.id, node]));
  const tasks = process.tasks?.length ? process.tasks : [{ id: 'legacy', name: '默认任务', workpieceIds: process.workpieces.map(part => part.id), enabled: true }];
  const robots = sceneRobotSystems(scene.instances, assets);
  const created = [];
  const bindings = {};
  const loopTailByTask = new Map();
  const selectedParts = new Set(workpieceIds || process.workpieces.map(part => part.id));
  const retainedOperations = process.operations.filter(operation => !selectedParts.has(operation.workpieceId));
  for (const task of tasks) for (const workpieceId of task.workpieceIds || []) {
    if (workpieceIds && !workpieceIds.includes(workpieceId)) continue;
    const workpiece = process.workpieces.find(part => part.id === workpieceId);
    if (!workpiece) continue;
    const ids = new Map(order.map(id => [id, `op-${crypto.randomUUID().slice(0, 8)}`]));
    const operations = [];
    for (const nodeId of order) {
      const node = nodes.get(nodeId);
      if (node.data.type === 'decision') continue;
      const runtimeType = node.data.runtimeType || node.data.type;
      if (!['handling', 'cutting', 'camera', 'waiting', 'home'].includes(runtimeType)) throw new Error(`工艺「${node.data.type}」尚未接入三维规划器`);
      const matchingType = runtimeType === 'waiting' || runtimeType === 'home' ? 'handling' : runtimeType;
      const predecessors = workflow.edges.filter(edge => edge.target === nodeId).map(edge => edge.source).flatMap(id => {
        if (nodes.get(id).data.type !== 'decision') return [id];
        return workflow.edges.filter(edge => edge.target === id).map(edge => edge.source);
      }).filter(id => nodes.get(id).data.type !== 'decision');
      const predecessorOperation = predecessors.map(id => operations.find(item => item.workflowNodeId === id)).find(Boolean);
      const inheritedRobot = runtimeType === 'waiting' && predecessorOperation && !node.data.robotKey ? predecessorOperation : null;
      const matching = robots.map(system => ({ system, tool: preferredTcpTool(availableTcpTools(scene.instances, system.instanceId, system), { type: matchingType }) })).find(item => item.tool?.kind === matchingType);
      const robot = robots.find(item => `${item.instanceId}:${item.id}` === node.data.robotKey)
        || (inheritedRobot && robots.find(item => `${item.instanceId}:${item.id}` === `${inheritedRobot.robotId}:${inheritedRobot.robotSystemId}`))
        || matching?.system || (robots.length === 1 ? robots[0] : null);
      const tcpTools = availableTcpTools(scene.instances, robot?.instanceId, robot);
      const inheritedTcp = runtimeType === 'waiting' && predecessorOperation
        && robot?.instanceId === predecessorOperation.robotId && robot?.id === predecessorOperation.robotSystemId
        ? tcpTools.find(tool => tool.id === predecessorOperation.tcpToolId) || preferredTcpTool(tcpTools, predecessorOperation)
        : null;
      const tcpTool = tcpTools.find(tool => tool.id === node.data.tcpToolId)
        || inheritedTcp
        || preferredTcpTool(tcpTools, { type: matchingType });
      const parameters = node.data.parameters || {};
      const priorHandling = operations.filter(item => item.type === 'handling').at(-1);
      const pickupBase = priorHandling?.place || workpiece.position;
      const pickup = Array.isArray(parameters.pickupOffsetMm) ? workpiece.position.map((value, axis) => value + Number(parameters.pickupOffsetMm[axis] || 0) / 1000) : pickupBase;
      const handlingType = parameters.handlingType === 'unloading' ? 'unloading' : 'loading';
      const destinationType = handlingType === 'unloading' ? 'unloading' : 'placement';
      const destinationMode = parameters.destinationMode === 'specified' ? 'specified' : 'auto';
      const destinationProcess = { ...process, operations: [...retainedOperations, ...created, ...operations] };
      const chosenZone = destinationMode === 'specified' ? markerZones(scene, destinationType).find(zone => zone.id === parameters.destinationZoneId) : null;
      if (runtimeType === 'handling' && destinationMode === 'specified' && !chosenZone) throw new Error(`${node.data.name || node.data.label} 指定的${handlingType === 'unloading' ? '下料点' : '放置点'}不存在，请重新选择`);
      const destination = runtimeType === 'handling' ? chosenZone ? destinationForZone(destinationProcess, workpiece, destinationType, chosenZone, zone => zone.position) : nextDestination(scene, destinationProcess, workpiece, destinationType, zone => zone.position) : null;
      const place = destination?.position || (Array.isArray(parameters.placeOffsetMm) ? pickup.map((value, axis) => value + Number(parameters.placeOffsetMm[axis] || 0) / 1000) : [pickup[0] + 1, pickup[1], pickup[2]]);
      operations.push({ id: ids.get(nodeId), taskId: task.id, workpieceId, type: runtimeType,
        name: node.data.name || node.data.label, workflowNodeId: nodeId, workflowTemplateId: workflow.id || null,
        workflowVersion: workflow.version || 1, robotId: robot?.instanceId || '', robotSystemId: robot?.id || '', tcpToolId: tcpTool?.id || '',
        zone: node.data.zone || '', interferenceZoneId: node.data.interferenceZoneId || '', dependsOn: predecessors.length ? ids.get(predecessors[0]) : '', dependsOnIds: predecessors.map(id => ids.get(id)),
        safeHeightMm: 100, bevelAngleDeg: 45, ...(runtimeType === 'cutting' ? defaultCuttingPoseLimits : runtimeType === 'handling' ? { flangeTiltLimitDeg: defaultHandlingFlangeTiltDeg } : {}),
        pointSpeedMmS: runtimeType === 'cutting' ? 30 : 200, travelSpeedMmS: runtimeType === 'cutting' ? 150 : 400,
        ...processSettings(process, runtimeType === 'waiting' || runtimeType === 'home' ? 'handling' : runtimeType),
        ...(runtimeType === 'waiting' ? { safeHeightMm: 800, tcpOffsetMm: [0, 0, 800], externalAxisOffsets: {}, useExternalAxes: true } : {}),
        ...(runtimeType === 'home' ? { useExternalAxes: false } : {}),
        ...parameters, pointSpeeds: {}, pickup: [...pickup], place,
        ...(runtimeType === 'handling' ? { handlingType, destinationType, destinationMode, destinationZoneId: destination?.zoneId || null } : {}),
        ...(runtimeType === 'camera' ? { camera: { ...defaultCameraSettings, ...node.data.camera } } : {}) });
    }
    if (workflow.loopWorkpieces === true && operations.length) {
      const tail = loopTailByTask.get(task.id);
      if (tail) {
        operations[0] = { ...operations[0], dependsOn: operations[0].dependsOn || tail, dependsOnIds: [...new Set([...(operations[0].dependsOnIds || []), tail])] };
      }
      loopTailByTask.set(task.id, operations.at(-1).id);
    }
    created.push(...operations);
    bindings[workpieceId] = Object.fromEntries(ids);
  }
  const targetParts = new Set(Object.keys(bindings));
  const retained = process.operations.filter(operation => !targetParts.has(operation.workpieceId));
  const workflowsByWorkpiece = { ...process.workflowsByWorkpiece };
  for (const workpieceId of targetParts) workflowsByWorkpiece[workpieceId] = workflow;
  return { ...process, tasks, operations: [...retained, ...created], workflow: targetParts.size === process.workpieces.length ? workflow : process.workflow, workflowsByWorkpiece, trajectories: {}, station: resetStation() };
}

