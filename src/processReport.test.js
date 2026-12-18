import assert from 'node:assert/strict';
import test from 'node:test';
import { buildProcessReport, operationErrorEntry } from './processReport.js';
import { emptyProcess } from './processSimulation.js';

test('report separates scene, reachability, planning and collision coverage', () => {
  const operation = { id: 'cut', name: '切割 1', type: 'cutting', robotId: 'robot', workpieceId: 'plate' };
  const scene = { name: '试验站', instances: [{ id: 'robot', assetId: 'robot-asset' }], process: { ...emptyProcess(), workpieces: [{ id: 'plate', contours: [{ closed: true, points: [[0, 0], [1, 0], [1, 1]] }], position: [0, 0, 0], thickness: 0.01 }], operations: [operation] } };
  const assets = [{ id: 'robot-asset', joints: Array.from({ length: 6 }, (_, index) => ({ name: `j${index}`, type: 'revolute' })) }];
  const entries = buildProcessReport(scene, assets, [{ name: '切割 1', pointCount: 6, axisCount: 6 }], { checkedSamples: 6, candidates: ['切割 1 第 3 点 / 夹具'] });
  assert.ok(entries.some(entry => entry.section === '仿真场景' && entry.message.includes('1 台机器人')));
  assert.ok(entries.some(entry => entry.section === '可达性验证' && entry.level === 'success' && entry.message.includes('2 mm')));
  assert.ok(entries.some(entry => entry.section === '路径规划' && entry.message.includes('6 组关节位姿')));
  assert.ok(entries.some(entry => entry.section === '碰撞与干涉' && entry.level === 'warning' && entry.message.includes('包围盒重叠候选')));
  assert.ok(entries.some(entry => entry.message.includes('三角网格检测非相邻连杆及场景障碍碰撞')));
  assert.ok(entries.some(entry => entry.message.includes('候选不等于已确认碰撞')));
});

test('report marks failed checks as incomplete rather than safe', () => {
  const scene = { name: '空站', instances: [], process: { ...emptyProcess(), operations: [{ id: 'move', name: '搬运 1', type: 'handling', robotId: 'missing' }] } };
  const entries = buildProcessReport(scene, [], [{ name: '搬运 1', error: '机器人尚未加载' }], { checkedSamples: 0, candidates: [] });
  assert.ok(entries.some(entry => entry.section === '可达性验证' && entry.level === 'error'));
  assert.ok(entries.some(entry => entry.section === '碰撞与干涉' && entry.message.includes('未执行')));
  assert.equal(entries.some(entry => entry.section === '碰撞与干涉' && entry.level === 'success'), false);
});

test('fixed To-hand camera reports capture without requiring a robot or inverse kinematics', () => {
  const operation = { id: 'scan', name: '拍照', type: 'camera', workpieceId: 'plate', camera: { mount: 'tohand', fixedInstanceId: 'camera-stand', fixedTcpToolId: 'camera-tcp', position: [0, 0, 1], rotation: [Math.PI, 0, 0] } };
  const scene = { name: '固定相机站', instances: [], process: { ...emptyProcess(), workpieces: [{ id: 'plate', size: [1, 1], thickness: 0.01, position: [0, 0, 0], contours: [] }], operations: [operation] } };
  const entries = buildProcessReport(scene, [], [{ name: '拍照', pointCount: 1, axisCount: 0, fixedCamera: true, cameraResult: { pointCount: 8, width: 40, height: 30 } }], { checkedSamples: 0, candidates: [] });
  assert.ok(entries.some(entry => entry.message.includes('固定相机使用场景位姿')));
  assert.ok(entries.some(entry => entry.section === '虚拟相机' && entry.message.includes('8 个点云点')));
  assert.equal(entries.some(entry => entry.message.includes('未指定机器人') || entry.message.includes('添加机器人') || entry.message.includes('位置逆解')), false);
});

test('planning errors identify task, duplicate workpiece, operation and navigation target', () => {
  const operation = { id: 'cut-2', taskId: 'task-1', workpieceId: 'plate-2', name: '切割', type: 'cutting', robotId: 'robot' };
  const process = {
    ...emptyProcess(),
    tasks: [{ id: 'task-1', name: '任务 1', workpieceIds: ['plate-1', 'plate-2'] }],
    workpieces: [{ id: 'plate-1', name: '板材' }, { id: 'plate-2', name: '板材' }],
    operations: [{ id: 'cut-1', name: '切割' }, operation],
  };
  const entry = operationErrorEntry(process, operation, '切割 返回 HOME 的机械臂本体避障规划失败，请调整 HOME 轴值或工艺点位');
  assert.equal(entry.level, 'error');
  assert.equal(entry.taskId, 'task-1');
  assert.equal(entry.workpieceId, 'plate-2');
  assert.equal(entry.operationId, 'cut-2');
  assert.match(entry.message, /任务「任务 1」 \/ 工件「板材（编号 plate-2）」 \/ 工序「切割（编号 cut-2）」：返回 HOME 的机械臂本体避障规划失败/);
  const scene = { name: '小站', instances: [], process };
  const report = buildProcessReport(scene, [], [{ operationId: 'cut-2', name: '切割', error: '切割 返回 HOME 的机械臂本体避障规划失败' }], { checkedSamples: 0, candidates: [] });
  assert.ok(report.some(item => item.level === 'error' && item.operationId === 'cut-2' && item.workpieceId === 'plate-2'));
});
