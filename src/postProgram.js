import { operationPoints, orderOperationsByDependency, processTrajectoryVersion, selectedOperations } from './processSimulation.js';
import { sceneRobotSystems } from './robotSystems.js';
import { buildPostControl, validatePostSignals } from './postControl.js';

export function postRobotSystems(scene, assets) {
  return sceneRobotSystems(scene.instances || [], assets).filter(system => selectedOperations(scene.process || { operations: [], workpieces: [] }).some(operation => operation.robotId === system.instanceId && (operation.robotSystemId || system.id) === system.id));
}

export function postRobotTools(scene, system) {
  if (!system) return [];
  const tools = new Map();
  for (const operation of selectedOperations(scene.process)) {
    if (operation.robotId !== system.instanceId || (operation.robotSystemId || system.id) !== system.id) continue;
    const trajectory = scene.process.trajectories?.[operation.id];
    const key = trajectory?.tcpToolId || 'default';
    tools.set(key, { key, name: trajectory?.tcpToolName || '默认 TCP' });
  }
  return [...tools.values()];
}

export function buildFanucPostPayload(scene, assets, system, settings, captureGeometry) {
  if (!system || system.jointNames?.length !== 6) throw new Error('Fanuc R30iA 当前仅支持六轴机器人系统');
  const process = scene.process;
  const ordered = orderOperationsByDependency(selectedOperations(process));
  const operations = ordered.filter(operation => operation.robotId === system.instanceId && (operation.robotSystemId || system.id) === system.id);
  if (!operations.length) throw new Error('所选机器人没有已启用的工序');
  const control = buildPostControl(scene, system);
  if (operations.some((operation, index) => operation.id !== control.operations[index]?.id)) throw new Error('工件循环约束与已规划工序顺序不一致，请调整依赖并重新规划');
  const payload = {
    ...settings,
    operations: operations.map(operation => {
      const trajectory = process.trajectories?.[operation.id];
      if (!trajectory || trajectory.version !== processTrajectoryVersion) throw new Error(`${operation.name} 的轨迹尚未规划或已失效，请先规划`);
      if (trajectory.ignorePlanningCollisions || operation.ignorePlanningCollisions) throw new Error(`请在工艺配置中禁用屏蔽干涉并重新规划「${operation.name}」后生成设备程序`);
      const indices = system.jointNames.map(jointName => trajectory.axes?.findIndex(axis => axis.instanceId === system.instanceId && axis.jointName === jointName));
      if (trajectory.axes?.length !== 6 || indices.some(index => index < 0) || trajectory.axes.some(axis => axis.type === 'prismatic')) throw new Error(`${operation.name} 含外部轴或轴顺序不完整，当前无法生成 Fanuc 程序`);
      const reorder = sample => sample && indices.map(index => sample[index]);
      const points = operationPoints(operation, process);
      if (!points.length || trajectory.points?.length !== points.length) throw new Error(`${operation.name} 的轨迹点位不一致，请重新规划`);
      if (typeof captureGeometry !== 'function') throw new Error('缺少仿真基座和 TCP 几何，不能导出未映射的关节程序');
      const geometry = captureGeometry(operation, trajectory);
      if (!geometry?.baseWorld || !geometry.start || geometry.points?.length !== points.length) throw new Error(`${operation.name} 的基座或路径坐标不完整`);
      return {
        id: operation.id,
        name: operation.name,
        userTool: Number(settings.toolNumbers?.[trajectory.tcpToolId || 'default'] ?? settings.userTool),
        geometry,
        points: points.map(point => ({ kind: point.kind, speedMmS: point.speedMmS, contourIndex: point.contourIndex, processSource: point.processSource, routingBoundary: point.routingBoundary, minimumDuration: point.minimumDuration })),
        trajectory: {
          axes: indices.map(index => trajectory.axes[index]),
          start: reorder(trajectory.start),
          points: trajectory.points.map(reorder),
          segments: (trajectory.segments || []).map(segment => segment?.map(reorder)),
          home: reorder(trajectory.home),
        },
      };
    }),
    control: { ...control, settings: settings.control || {} },
  };
  validatePostSignals(control, settings.control || {});
  return payload;
}
