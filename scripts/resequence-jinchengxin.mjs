import fs from 'node:fs';
import path from 'node:path';
import { sequenceWorkflowWorkpieces } from '../src/workflowSequence.js';
import { operationPoints, resetStation, workpieceForOperation } from '../src/processSimulation.js';

const scenePath = 'resources/scenes/fe2a853c-cd5f-48cf-a340-7babc52a7bc7.json';
const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
if (scene.name !== '金诚信') throw new Error('场景不匹配');
const original = scene.process;
const task = original.tasks.find(item => item.name.replace(/\s/g, '') === '任务1');
if (!task) throw new Error('未找到任务 1');
const sequenced = sequenceWorkflowWorkpieces(scene, original);
const orderedTask = sequenced.tasks.find(item => item.id === task.id);
const report = { sceneId: scene.id, taskId: task.id, before: task.workpieceIds, after: orderedTask.workpieceIds, operations: [] };
for (const operation of sequenced.operations.filter(item => item.taskId === task.id)) {
  const before = original.operations.find(item => item.id === operation.id);
  for (const key of ['camera', 'safeHeightMm', 'includeContourDemo', 'tcpTiltLimitDeg', 'tcpToleranceDeg']) {
    if (JSON.stringify(before[key]) !== JSON.stringify(operation[key])) throw new Error(`意外修改工艺配置 ${operation.id} / ${key}`);
  }
  const points = operationPoints(operation, sequenced);
  if (!points.length) throw new Error(`没有工艺点位：${operation.name} / ${operation.workpieceId}`);
  if (operation.type === 'cutting') {
    const resolved = workpieceForOperation(operation, sequenced);
    const placement = scene.instances.find(item => item.markerType === 'placement');
    if (Math.hypot(...resolved.position.map((value, axis) => value - placement.position[axis])) > 1e-8) throw new Error('切割工件不在放置区');
  }
  report.operations.push({ id: operation.id, workpieceId: operation.workpieceId, name: operation.name, dependsOnIds: operation.dependsOnIds, pointCount: points.length, ...(operation.type === 'handling' ? { pickup: operation.pickup, place: operation.place } : {}) });
}
if (process.argv.includes('--write')) {
  const backupRoot = path.join('resources/backups', `jinchengxin-sequence-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(backupRoot, { recursive: true });
  fs.copyFileSync(scenePath, path.join(backupRoot, path.basename(scenePath)));
  scene.process = { ...sequenced, trajectories: {}, station: resetStation() };
  scene.updatedAt = new Date().toISOString();
  fs.writeFileSync(scenePath, JSON.stringify(scene, null, 2));
  fs.writeFileSync(path.join(backupRoot, 'sequence-report.json'), JSON.stringify(report, null, 2));
  report.backupRoot = backupRoot;
}
console.log(JSON.stringify(report, null, 2));
