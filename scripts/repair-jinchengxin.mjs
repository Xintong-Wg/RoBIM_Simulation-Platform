import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { defaultProcessSettings, operationPoints, orderOperationsByDependency, resetStation, workpieceForOperation, workpieceRotation, workpieceSurfaceCenter } from '../src/processSimulation.js';

const scenePath = 'resources/scenes/fe2a853c-cd5f-48cf-a340-7babc52a7bc7.json';
const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
if (scene.name !== '金诚信') throw new Error('场景不匹配');
const task = scene.process.tasks.find(item => item.name.replace(/\s/g, '') === '任务1');
if (!task) throw new Error('未找到任务 1');
const processData = scene.process;
task.workpieceIds.sort((first, second) => processData.workpieces.find(item => item.id === second).position[2] - processData.workpieces.find(item => item.id === first).position[2]);
let previousTail = null;
for (const workpieceId of task.workpieceIds) {
  const operations = orderOperationsByDependency(processData.operations.filter(item => item.workpieceId === workpieceId && item.taskId === task.id));
  const ownIds = new Set(operations.map(item => item.id));
  for (const operation of operations) {
    const incoming = (operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : []).filter(id => ownIds.has(id));
    if (!incoming.length && previousTail) incoming.push(previousTail);
    operation.dependsOnIds = incoming;
    operation.dependsOn = incoming[0] || '';
  }
  previousTail = operations.at(-1)?.id;
}
processData.operations = orderOperationsByDependency(processData.operations);
const changed = [];
const handlingNodes = new Set();
const cuttingNodes = new Set();
for (const operation of processData.operations.filter(item => item.taskId === task.id && item.type === 'cutting')) {
  operation.useExternalAxes = true;
  cuttingNodes.add(operation.workflowNodeId);
}
const unloadingHeights = new Map();
for (const workpieceId of task.workpieceIds) {
  const workpiece = processData.workpieces.find(item => item.id === workpieceId);
  let position = [...workpiece.position];
  const offset = new THREE.Vector3(...workpieceSurfaceCenter(workpiece)).applyEuler(workpieceRotation(workpiece)).toArray();
  for (const operation of orderOperationsByDependency(processData.operations.filter(item => item.workpieceId === workpieceId))) {
    if (operation.type !== 'handling') continue;
    const marker = scene.instances.find(item => item.id === operation.destinationZoneId);
    if (!marker || marker.parentId) throw new Error(`目标标记缺失或有父级，请人工检查 ${operation.name}`);
    const before = { pickup: operation.pickup, place: operation.place };
    operation.pickupAnchor = 'surface-center';
    operation.pickupOffsetMm = [0, 0, 0];
    const destination = [...marker.position];
    if (marker.markerType === 'unloading') {
      destination[2] += unloadingHeights.get(marker.id) || 0;
      unloadingHeights.set(marker.id, (unloadingHeights.get(marker.id) || 0) + workpiece.thickness);
    }
    operation.pickup = position.map((value, axis) => value + offset[axis]);
    operation.place = destination.map((value, axis) => value + offset[axis]);
    operation.placeOffsetMm = operation.place.map((value, axis) => (value - operation.pickup[axis]) * 1000);
    handlingNodes.add(operation.workflowNodeId);
    position = destination;
    changed.push({ workpieceId, operationId: operation.id, name: operation.name, before, after: { pickup: operation.pickup, place: operation.place } });
  }
}
const cameraBindings = processData.operations.filter(item => item.taskId === task.id && item.type === 'camera');
for (const operation of cameraBindings) {
  const instance = scene.instances.find(item => item.id === operation.robotId);
  const tool = instance?.tcpTools?.find(item => item.id === operation.tcpToolId);
  if (instance?.assetId !== 'parametric-handling-gantry' || tool?.kind !== 'camera') throw new Error('相机绑定与预期不一致');
  tool.rotation = [0, 0, 0];
  tool.calibrationAnglesDeg = [0, 0, 0];
  tool.calibrationRotation = [0, 0, 0];
  Object.assign(operation, defaultProcessSettings.camera);
  operation.camera = { ...operation.camera, photoMs: operation.camera?.photoMs ?? 500, computeMs: operation.camera?.computeMs ?? 1000 };
}
const repairWorkflow = workflow => {
  if (!workflow) return;
  workflow.loopWorkpieces = true;
  for (const node of workflow.nodes || []) {
    if (handlingNodes.has(node.id)) node.data.parameters = { ...node.data.parameters, pickupAnchor: 'surface-center', pickupOffsetMm: [0, 0, 0] };
    if (cuttingNodes.has(node.id)) node.data.parameters = { ...node.data.parameters, useExternalAxes: true };
    if (node.data.type === 'camera') node.data.parameters = { ...defaultProcessSettings.camera, ...node.data.parameters };
  }
};
repairWorkflow(processData.workflow);
for (const workpieceId of task.workpieceIds) repairWorkflow(processData.workflowsByWorkpiece?.[workpieceId]);
const templatePath = `resources/workflows/${processData.workflow.id}.json`;
const template = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
repairWorkflow(template);
processData.settings.camera = { ...defaultProcessSettings.camera, ...processData.settings.camera };
processData.trajectories = {};
processData.station = resetStation();
for (const operation of processData.operations.filter(item => item.taskId === task.id && item.type === 'cutting')) {
  const resolved = workpieceForOperation(operation, processData);
  const marker = scene.instances.find(item => item.markerType === 'placement');
  if (new THREE.Vector3(...resolved.position).distanceTo(new THREE.Vector3(...marker.position)) > 1e-8) throw new Error('切割工件未处于放置区');
}
const report = { sceneId: scene.id, taskId: task.id, workpieces: task.workpieceIds.length, repairedHandling: changed, cameraTargets: cameraBindings.map(operation => ({ operationId: operation.id, ...operationPoints(operation, processData)[0] })) };
if (process.argv.includes('--write')) {
  const backupRoot = path.join('resources/backups', `jinchengxin-repair-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(backupRoot, { recursive: true });
  for (const file of [scenePath, templatePath]) fs.copyFileSync(file, path.join(backupRoot, path.basename(file)));
  scene.updatedAt = new Date().toISOString();
  fs.writeFileSync(scenePath, JSON.stringify(scene, null, 2));
  fs.writeFileSync(templatePath, JSON.stringify(template, null, 2));
  fs.writeFileSync(path.join(backupRoot, 'repair-report.json'), JSON.stringify(report, null, 2));
  report.backupRoot = backupRoot;
}
console.log(JSON.stringify(report, null, 2));
