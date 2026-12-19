import { availableTcpTools, defaultCameraSettings, defaultCuttingPoseLimits, defaultHandlingFlangeTiltDeg, emptyProcess, getProcessStrategy, orderOperationsByDependency, processSettings, processStrategyParameterKeys, resetStation, workpieceRotation, workpieceSurfaceCenter } from './processSimulation.js';
import { preferredTcpTool, sceneRobotSystems } from './robotSystems.js';
import { destinationForZone, markerZones, nextDestination } from '../markerZone.js';
import { sequenceWorkflowWorkpieces, topDownWorkpieceIds } from './workflowSequence.js';
import * as THREE from 'three';
import { fixtureFlipTrajectory, fixtureWorkpiecePose, prepareCopiedFixtureOperations } from './fixtureFlip.js';

export function workflowNodeBinding(scene, workflow, data) {
  if (!data.bindingRole) return data;
  const binding = scene.workflowBindings?.[data.bindingWorkflowId || workflow.id]?.[data.bindingRole];
  if (!binding) throw new Error(`目标场景未绑定流程角色：${data.bindingRole}`);
  return { ...binding, ...data, ...(binding.camera ? { camera: { ...binding.camera, ...data.camera } } : {}) };
}

export function workflowFromProcess(process, workpieceId = null) {
  const operations = process?.operations || [];
  const firstPartId = workpieceId || operations.find(operation => operation.workpieceId)?.workpieceId;
  const ordered = orderOperationsByDependency(operations.filter(operation => !firstPartId || operation.workpieceId === firstPartId));
  const byOperation = new Map(ordered.map(operation => [operation.id, operation]));
  const workpiece = process?.workpieces?.find(item => item.id === firstPartId);
  const nodeId = operation => operation.workflowNodeId || `operation-${operation.id}`;
  const pickupBases = new Map();
  let previousPlace = workpiece?.position;
  for (const operation of ordered) {
    pickupBases.set(operation.id, previousPlace);
    if (operation.type === 'handling' && operation.pickup && operation.place && previousPlace) previousPlace = previousPlace.map((value, axis) => value + operation.place[axis] - operation.pickup[axis]);
  }
  const dataFor = operation => {
    const parameterKeys = [...new Set(['ignoreProcessLimits', 'includeContourDemo', 'safeHeightMm', 'cutHeightMm', 'transitionLengthMm', 'maxAxisStepDeg', 'maxAngularSpeedDegS', 'flameDiameterMm', 'kerfWidthMm', 'arcExitExtensionMm', 'tcpToleranceDeg', 'flangeReferenceAngleDeg', 'flangeTiltLimitDeg', 'tcpReferenceAngleDeg', 'tcpTiltLimitDeg', 'pointSpeedMmS', 'travelSpeedMmS', 'useExternalAxes', 'tcpOffsetMm', 'externalAxisOffsets', 'handlingType', 'flatPickup', 'sortField', 'sortRoutes', 'destinationMode', 'destinationZoneId', 'pickupAnchor', ...processStrategyParameterKeys(operation.type)])];
    const parameters = Object.fromEntries(parameterKeys.filter(key => operation[key] !== undefined).map(key => [key, structuredClone(operation[key])]));
    if (operation.type === 'camera') for (const key of ['photoMs', 'computeMs']) parameters[key] = operation.camera?.[key] ?? operation[key] ?? defaultCameraSettings[key];
    if (operation.type === 'handling' && pickupBases.get(operation.id) && operation.pickup && operation.place) {
      const anchorOffset = operation.pickupAnchor === 'surface-center' && workpiece ? new THREE.Vector3(...workpieceSurfaceCenter(workpiece)).applyEuler(workpieceRotation(workpiece)).toArray() : [0, 0, 0];
      parameters.pickupOffsetMm = operation.pickup.map((value, axis) => (value - pickupBases.get(operation.id)[axis] - anchorOffset[axis]) * 1000);
      parameters.placeOffsetMm = operation.place.map((value, axis) => (value - operation.pickup[axis]) * 1000);
      parameters.handlingType = operation.handlingType || (operation.destinationType === 'unloading' ? 'unloading' : 'loading');
      parameters.destinationMode = operation.destinationMode || (operation.destinationZoneId ? 'specified' : 'auto');
      if (operation.destinationZoneId) parameters.destinationZoneId = operation.destinationZoneId;
    }
    return { type: operation.type, runtimeType: operation.type, label: operation.name, name: operation.name,
      zone: operation.zone || '', interferenceZoneId: operation.interferenceZoneId || '',
      robotKey: operation.robotId && operation.robotSystemId ? `${operation.robotId}:${operation.robotSystemId}` : '',
      tcpToolId: operation.tcpToolId || '', parameters,
      ...(operation.type === 'camera' ? { camera: operation.camera } : {}),
      ...(operation.type === 'fixture_flip' && operation.flip ? {
        flip: operation.flip,
        parameters: { ...parameters, flipAngleDeg: THREE.MathUtils.radToDeg(operation.flip.angle), flipSeconds: operation.flip.seconds },
      } : {}) };
  };
  const existingWorkflow = process?.workflowsByWorkpiece?.[firstPartId] || process?.workflow;
  const existing = existingWorkflow?.nodes?.length ? existingWorkflow : null;
  const nodes = existing ? existing.nodes.map(node => {
    const operation = ordered.find(item => item.workflowNodeId === node.id);
    if (!operation) return node;
    const data = dataFor(operation);
    if (!node.data.bindingRole) return { ...node, data: { ...node.data, ...data } };
    const parameters = Object.fromEntries(Object.keys(node.data.parameters || {}).map(key => [key, data.parameters[key] ?? node.data.parameters[key]]));
    return { ...node, data: { ...node.data, name: data.name, parameters } };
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
  const tasks = (process.tasks?.length ? process.tasks : [{ id: 'legacy', name: '默认任务', workpieceIds: process.workpieces.map(part => part.id), enabled: true }]).map(task => workflow.loopWorkpieces === true ? { ...task, workpieceIds: topDownWorkpieceIds(process.workpieces, task.workpieceIds || []) } : task);
  const robots = sceneRobotSystems(scene.instances, assets);
  const created = [];
  const bindings = {};
  const selectedParts = new Set(workpieceIds || process.workpieces.map(part => part.id));
  const retainedOperations = process.operations.filter(operation => !selectedParts.has(operation.workpieceId));
  for (const task of tasks) for (const workpieceId of task.workpieceIds || []) {
    if (workpieceIds && !workpieceIds.includes(workpieceId)) continue;
    const workpiece = process.workpieces.find(part => part.id === workpieceId);
    if (!workpiece) continue;
    const ids = new Map(order.map(id => [id, `op-${crypto.randomUUID().slice(0, 8)}`]));
    const operations = [];
    for (const nodeId of order) {
      const templateNode = nodes.get(nodeId);
      if (templateNode.data.type === 'decision') continue;
      const node = { ...templateNode, data: workflowNodeBinding(scene, workflow, templateNode.data) };
      const runtimeType = node.data.runtimeType || node.data.type;
      const strategy = getProcessStrategy(runtimeType);
      if (!strategy) throw new Error(`工艺「${node.data.type}」尚未接入三维规划器，请先注册工艺策略包`);
      const matchingType = strategy.defaults.tcpKind || runtimeType;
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
      const pickupBase = operations.filter(item => item.type === 'handling').reduce((position, item) => position.map((value, axis) => value + item.place[axis] - item.pickup[axis]), [...workpiece.position]);
      const anchorOffset = parameters.pickupAnchor === 'surface-center' ? new THREE.Vector3(...workpieceSurfaceCenter(workpiece)).applyEuler(workpieceRotation(workpiece)).toArray() : [0, 0, 0];
      const boundHandling = node.data.handling;
      const previousFlip = operations.findLast(item => item.type === 'fixture_flip')?.flip;
      const fixedPickup = boundHandling?.pickup;
      const rotatedPickup = fixedPickup && previousFlip && boundHandling.referenceAngle != null
        ? fixtureWorkpiecePose({ position: fixedPickup, rotation: [0, 0, 0] }, previousFlip, previousFlip.angle - boundHandling.referenceAngle).position
        : fixedPickup;
      const pickup = rotatedPickup || pickupBase.map((value, axis) => value + anchorOffset[axis]
        + (boundHandling?.pickupOffset?.[axis] || 0) + Number(parameters.pickupOffsetMm?.[axis] || 0) / 1000);
      const flip = runtimeType === 'fixture_flip' ? {
        ...node.data.flip,
        angle: parameters.flipAngleDeg == null ? node.data.flip?.angle : THREE.MathUtils.degToRad(parameters.flipAngleDeg),
        seconds: parameters.flipSeconds ?? node.data.flip?.seconds,
      } : null;
      if (flip) {
        const initialAngle = scene.instances.find(item => item.id === flip.instanceId)?.jointValues?.[flip.jointName] ?? 0;
        fixtureFlipTrajectory({ flip }, scene, assets, 1, initialAngle);
      }
      const handlingType = parameters.handlingType === 'unloading' ? 'unloading' : 'loading';
      const destinationType = handlingType === 'unloading' ? 'unloading' : 'placement';
      const destinationMode = parameters.destinationMode === 'specified' ? 'specified' : 'auto';
      const destinationProcess = { ...process, operations: [...retainedOperations, ...created, ...operations] };
      const chosenZone = destinationMode === 'specified' ? markerZones(scene, destinationType).find(zone => zone.id === parameters.destinationZoneId) : null;
      if (runtimeType === 'handling' && destinationMode === 'specified' && !chosenZone) throw new Error(`${node.data.name || node.data.label} 指定的${handlingType === 'unloading' ? '下料点' : '放置点'}不存在，请重新选择`);
      const destination = runtimeType === 'handling' && !boundHandling ? chosenZone ? destinationForZone(destinationProcess, workpiece, destinationType, chosenZone, zone => zone.position) : nextDestination(scene, destinationProcess, workpiece, destinationType, zone => zone.position) : null;
      const route = parameters.sortRoutes?.[workpiece[parameters.sortField]];
      const bin = boundHandling?.bins?.[route];
      if (parameters.sortField && !bin) throw new Error(`工件「${workpiece.name}」字符码 ${workpiece[parameters.sortField] || '缺失'} 没有对应分拣框`);
      const place = bin || boundHandling?.place || (destination ? destination.position.map((value, axis) => value + pickup[axis] - pickupBase[axis]) : (Array.isArray(parameters.placeOffsetMm) ? pickup.map((value, axis) => value + Number(parameters.placeOffsetMm[axis] || 0) / 1000) : [pickup[0] + 1, pickup[1], pickup[2]]));
      operations.push({ id: ids.get(nodeId), taskId: task.id, workpieceId, type: runtimeType,
        name: bin ? `${node.data.name} → ${route}` : node.data.name || node.data.label, workflowNodeId: nodeId, workflowTemplateId: workflow.id || null,
        workflowVersion: workflow.version || 1, robotId: flip || node.data.camera?.mount === 'tohand' ? '' : robot?.instanceId || '', robotSystemId: flip || node.data.camera?.mount === 'tohand' ? '' : robot?.id || '', tcpToolId: flip || node.data.camera?.mount === 'tohand' ? '' : tcpTool?.id || '',
        zone: node.data.zone || '', interferenceZoneId: node.data.interferenceZoneId || '', dependsOn: predecessors.length ? ids.get(predecessors[0]) : '', dependsOnIds: predecessors.map(id => ids.get(id)),
        safeHeightMm: strategy.defaults.safeHeightMm, ...(runtimeType === 'cutting' ? defaultCuttingPoseLimits : runtimeType === 'handling' ? { flangeTiltLimitDeg: defaultHandlingFlangeTiltDeg } : {}),
        pointSpeedMmS: strategy.defaults.pointSpeedMmS, travelSpeedMmS: strategy.defaults.travelSpeedMmS,
        ...processSettings(process, runtimeType === 'waiting' || runtimeType === 'home' ? 'handling' : runtimeType),
        ...(runtimeType === 'waiting' ? { safeHeightMm: 800, tcpOffsetMm: [0, 0, 800], externalAxisOffsets: {}, useExternalAxes: true } : {}),
        ...(runtimeType === 'home' ? { useExternalAxes: false } : {}),
        ...parameters, ...(boundHandling?.railFollow ? { railFollow: boundHandling.railFollow } : {}), pointSpeeds: {}, pickup: [...pickup], place, ...(flip ? { flip } : {}),
        ...(runtimeType === 'handling' ? { handlingType, destinationType, destinationMode, destinationZoneId: destination?.zoneId || null } : {}),
        ...(runtimeType === 'camera' ? { camera: { ...defaultCameraSettings, ...node.data.camera, ...Object.fromEntries(['photoMs', 'computeMs'].map(key => [key, parameters[key] ?? node.data.camera?.[key] ?? processSettings(process, 'camera')[key]])) } } : {}) });
    }
    created.push(...operations);
    bindings[workpieceId] = Object.fromEntries(ids);
  }
  const targetParts = new Set(Object.keys(bindings));
  const retained = process.operations.filter(operation => !targetParts.has(operation.workpieceId));
  const workflowsByWorkpiece = { ...process.workflowsByWorkpiece };
  for (const workpieceId of targetParts) workflowsByWorkpiece[workpieceId] = workflow;
  const replacedIds = new Map(process.operations.filter(operation => targetParts.has(operation.workpieceId)).map(operation => [operation.id, bindings[operation.workpieceId]?.[operation.workflowNodeId]]).filter(([, id]) => id));
  for (const operation of process.operations) {
    const newPredecessor = replacedIds.get(operation.dependsOn);
    if (operation.fixtureOnly && newPredecessor) replacedIds.set(operation.id, newPredecessor);
  }
  const operations = [...retained, ...created].map(operation => {
    const dependsOnIds = (operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : []).map(id => replacedIds.get(id) || id);
    return { ...operation, dependsOnIds, dependsOn: dependsOnIds[0] || '', workflowLoopDependencyIds: operation.workflowLoopDependencyIds?.map(id => replacedIds.get(id) || id) };
  });
  const sequenced = sequenceWorkflowWorkpieces(scene, { ...process, tasks, operations,
    workflow: targetParts.size === process.workpieces.length ? workflow : process.workflow,
    workflowsByWorkpiece, plans: [], trajectories: {}, station: resetStation() });
  return sequenced.operations.filter(operation => operation.type === 'fixture_flip' && !operation.fixtureOnly).length > 1
    ? prepareCopiedFixtureOperations(sequenced, scene.instances)
    : sequenced;
}

