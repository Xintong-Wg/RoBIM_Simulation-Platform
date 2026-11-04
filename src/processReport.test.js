import assert from 'node:assert/strict';
import test from 'node:test';
import { buildProcessReport } from './processReport.js';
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
  assert.ok(entries.some(entry => entry.message.includes('精确三角网格碰撞尚未检测')));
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
