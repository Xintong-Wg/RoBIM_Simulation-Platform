import { isFixedCamera, operationPoints, processTasks } from './processSimulation.js';
import { sceneRobotSystems } from './robotSystems.js';

export function buildProcessReport(scene, assets, reachability, interference) {
  const process = scene.process || { workpieces: [], operations: [], plans: [] };
  const tasks = processTasks(process);
  const robots = sceneRobotSystems(scene.instances, assets);
  const entries = [
    { section: '仿真场景', level: 'info', message: `${scene.name}：${scene.instances.length} 个设备组件、${robots.length} 台机器人、${tasks.length} 个任务、${process.workpieces.length} 个零件、${process.operations.length} 道工序。` },
  ];
  if (!scene.instances.length && process.operations.some(operation => !isFixedCamera(operation))) entries.push({ section: '仿真场景', level: 'warning', message: '场景没有设备组件；请先在场景搭建工作区添加机器人。' });
  if (!process.workpieces.length) entries.push({ section: '仿真场景', level: 'warning', message: '尚未导入测试零件；切割工序没有轮廓可用。' });
  for (const operation of process.operations) {
    let pointCount = 0;
    try { pointCount = operationPoints(operation, process).length; } catch { /* incomplete operation */ }
    if ((!operation.robotId && !isFixedCamera(operation)) || !pointCount) entries.push({ section: '仿真场景', level: 'warning', message: `${operation.name}：${!operation.robotId && !isFixedCamera(operation) ? '未指定机器人' : '没有有效工艺点位'}。` });
  }
  if (!process.operations.length) entries.push({ section: '路径规划', level: 'warning', message: '没有工序可规划；选择零件后添加工序。' });
  for (const result of reachability) {
    entries.push({ section: '可达性验证', level: result.error ? 'error' : 'success', message: result.error ? `${result.name}：${result.error}` : result.fixedCamera ? `${result.name}：To-hand 固定相机使用场景位姿，无机器人逆解。` : `${result.name}：${result.pointCount} 个点位通过 TCP「${result.tcpToolName || '法兰'}」位置逆解，误差阈值 2 mm；包含 ${result.axisCount} 个运动轴${Number.isFinite(result.maxTiltDeg) ? `，法兰面正方向相对世界 ${result.flangeTargetZSign === 1 ? '+Z' : '-Z'} 的最大偏差 ${result.maxTiltDeg.toFixed(1)}°` : ''}。` });
    if (!result.error && !result.fixedCamera) entries.push({ section: '路径规划', level: 'success', message: `${result.name}：生成 ${result.pointCount} 组关节位姿，按逐点速度插值回放。` });
    if (result.cameraResult) entries.push({ section: '虚拟相机', level: result.cameraResult.pointCount ? 'success' : 'warning', message: `${result.name}：视锥与 ROI 内 ${result.cameraResult.sources?.length || 0} 个可见网格表面采样 ${result.cameraResult.pointCount} 个点云点（${result.cameraResult.width} × ${result.cameraResult.height} 条射线）。` });
  }
  if (!reachability.length && process.operations.length) entries.push({ section: '可达性验证', level: 'warning', message: '没有完成逆解验证；请检查工序机器人和点位配置。' });
  if (process.operations.length && !reachability.some(result => !result.error)) entries.push({ section: '路径规划', level: 'warning', message: '工艺关节轨迹未生成；先解决可达性或工序配置错误。' });
  if (process.plans?.length) entries.push({ section: '路径规划', level: 'info', message: `另有 ${process.plans.length} 条手动 RRTConnect 关节规划结果；该规划目前只检查轴限位。` });
  if (interference.error) entries.push({ section: '碰撞与干涉', level: 'error', message: `包围盒干涉检查未完成：${interference.error}。` });
  else if (!interference.checkedSamples) entries.push({ section: '碰撞与干涉', level: 'warning', message: '没有可采样的关节轨迹，包围盒干涉检查未执行。' });
  else if (interference.candidates.length) entries.push({ section: '碰撞与干涉', level: 'warning', message: `在 ${interference.checkedSamples} 个轨迹采样姿态发现${interference.candidates.length >= 20 ? '至少' : ''} ${interference.candidates.length} 组包围盒重叠候选：${interference.candidates.slice(0, 3).join('；')}${interference.candidates.length > 3 ? '；…' : ''}。需进一步做精确网格检测。` });
  else entries.push({ section: '碰撞与干涉', level: 'success', message: `${interference.checkedSamples} 个采样姿态未发现机器人与其他设备或非目标零件的包围盒交叠。` });
  entries.push({ section: '碰撞与干涉', level: 'info', message: '自碰撞、目标工件的预期接触、连续运动段及精确三角网格碰撞尚未检测；不能据此判定真实设备安全。' });
  return entries;
}
