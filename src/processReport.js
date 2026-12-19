import { isFixtureFlip } from './fixtureFlip.js';
import { isFixedCamera, operationPoints, processTasks } from './processSimulation.js';
import { sceneRobotSystems } from './robotSystems.js';

export function operationLogContext(process, operation) {
  const tasks = processTasks(process);
  const task = tasks.find(item => operation.taskId ? item.id === operation.taskId : item.workpieceIds?.includes(operation.workpieceId) || item.id === 'legacy');
  const duplicateTasks = task && tasks.filter(item => item.name === task.name).length > 1;
  const taskName = task ? `${task.name || '未命名任务'}${duplicateTasks ? `（编号 ${task.id}）` : ''}` : '未关联任务';
  const workpiece = process.workpieces?.find(item => item.id === operation.workpieceId);
  const duplicateParts = workpiece && process.workpieces.filter(item => item.name === workpiece.name).length > 1;
  const partName = workpiece ? `${workpiece.name || '未命名工件'}${duplicateParts ? `（编号 ${workpiece.id}）` : ''}` : '未关联工件';
  const duplicateOperations = process.operations.filter(item => item.name === operation.name).length > 1;
  const operationName = `${operation.name || '未命名工序'}${duplicateOperations ? `（编号 ${operation.id}）` : ''}`;
  return {
    operationId: operation.id,
    workpieceId: workpiece?.id,
    taskId: task?.id,
    label: `任务「${taskName}」 / 工件「${partName}」 / 工序「${operationName}」`,
  };
}

export function operationErrorEntry(process, operation, error, section = '路径规划') {
  const context = operationLogContext(process, operation);
  const message = String(error?.message || error);
  const reason = message.startsWith(operation.name) ? message.slice(operation.name.length).replace(/^[:：\s]+/, '') : message;
  return { section, level: 'error', ...context, message: `${context.label}：${reason}` };
}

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
    if ((!operation.robotId && !isFixedCamera(operation) && !isFixtureFlip(operation)) || !pointCount) {
      const context = operationLogContext(process, operation);
      entries.push({ section: '仿真场景', level: 'warning', ...context, message: `${context.label}：${!operation.robotId && !isFixedCamera(operation) ? '未指定机器人' : '没有有效工艺点位'}。` });
    }
  }
  if (!process.operations.length) entries.push({ section: '路径规划', level: 'warning', message: '没有工序可规划；选择零件后添加工序。' });
  for (const result of reachability) {
    const operation = process.operations.find(item => item.id === result.operationId) || process.operations.find(item => item.name === result.name);
    const context = operation ? operationLogContext(process, operation) : null;
    const label = context?.label || result.name;
    if (result.error) {
      const section = /规划|路径|HOME/.test(result.error) ? '路径规划' : '可达性验证';
      entries.push(operation ? operationErrorEntry(process, operation, result.error, section) : { section, level: 'error', message: `${label}：${result.error}` });
    }
    else if (operation && isFixtureFlip(operation)) {
      entries.push({ section: '路径规划', level: 'success', ...context, message: `${label}：夹具单轴行程检查通过；已生成翻转轨迹。` });
    }
    else entries.push({ section: '可达性验证', level: 'success', ...context, message: result.fixedCamera ? `${label}：To-hand 固定相机使用场景位姿，无机器人逆解。` : `${label}：${result.pointCount} 个点位通过 TCP「${result.tcpToolName || '法兰'}」逆解；工艺点误差阈值 2 mm，过渡点 30 mm；包含 ${result.axisCount} 个运动轴${Number.isFinite(result.maxTiltDeg) ? `，法兰与世界 −Z 目标夹角 ${result.flangeOrientation?.angleDeg ?? 0}°，最大偏差 ${result.maxTiltDeg.toFixed(1)}°（限值 ${result.flangeOrientation?.toleranceDeg ?? 180}°）；TCP 目标夹角 ${result.tcpOrientation?.angleDeg ?? 0}°（限值 ${result.tcpOrientation?.toleranceDeg ?? 180}°）` : ''}。` });
    if (!result.error && !result.fixedCamera) entries.push({ section: '路径规划', level: result.ignorePlanningCollisions ? 'warning' : 'success', ...context, message: result.ignorePlanningCollisions
      ? `${label}：已生成 ${result.pointCount} 组仅供仿真的关节位姿，规划时屏蔽了干涉和最小避障距离。`
      : `${label}：生成 ${result.pointCount} 组关节位姿，过渡段与回 HOME 已采样检查本体碰撞、法兰和 TCP 基准朝向。` });
    if (result.cameraResult) entries.push({ section: '虚拟相机', level: result.cameraResult.pointCount ? 'success' : 'warning', ...context, message: `${label}：视锥与 ROI 内 ${result.cameraResult.sources?.length || 0} 个可见网格表面采样 ${result.cameraResult.pointCount} 个点云点（${result.cameraResult.width} × ${result.cameraResult.height} 条射线）。` });
  }
  if (!reachability.length && process.operations.length) entries.push({ section: '可达性验证', level: 'warning', message: '没有完成逆解验证；请检查工序机器人和点位配置。' });
  if (process.operations.length && !reachability.some(result => !result.error)) entries.push({ section: '路径规划', level: 'warning', message: '工艺关节轨迹未生成；先解决可达性或工序配置错误。' });
  if (process.plans?.length) entries.push({ section: '路径规划', level: 'info', message: `另有 ${process.plans.length} 条手动 RRTConnect 关节规划结果；该规划目前只检查轴限位。` });
  if (interference.error) entries.push({ section: '碰撞与干涉', level: 'error', message: `定向包围盒干涉检查未完成：${interference.error}。` });
  else if (!interference.checkedSamples) entries.push({ section: '碰撞与干涉', level: 'warning', message: '没有可采样的关节轨迹，干涉检查未执行。' });
  else if (interference.candidates.length) entries.push({ section: '碰撞与干涉', level: 'warning', message: `在 ${interference.checkedSamples} 个轨迹采样姿态发现${interference.candidates.length >= 20 ? '至少' : ''} ${interference.candidates.length} 组定向包围盒重叠候选：${interference.candidates.slice(0, 3).join('；')}${interference.candidates.length > 3 ? '；…' : ''}。需进一步做精确网格检测。` });
  else entries.push({ section: '碰撞与干涉', level: 'success', message: `${interference.checkedSamples} 个采样姿态未发现机器人本体与场景的定向包围盒交叠。` });
  if (interference.fixtureSweepSamples) entries.push({ section: '碰撞与干涉', level: 'info', message: `翻面夹具与工件对外部设备执行了 ${interference.fixtureSweepSamples} 个姿态的扫掠采样。` });
  entries.push({ section: '碰撞与干涉', level: 'info', message: '关闭干涉屏蔽时，规划器在采样姿态用三角网格检测非相邻连杆及场景障碍碰撞；本报告另列包围盒重叠候选，候选不等于已确认碰撞。目标工件的预期接触及采样间隔内的连续运动尚未检测。' });
  return entries;
}
