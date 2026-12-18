import { markerCapacities } from '../markerZone.js';
import { flangePlanningOrientation, tcpPlanningOrientation } from './planningOrientation.js';
import { operationInterferenceZones, operationZone, orderOperationsByDependency, processTasks, selectedOperations } from './processSimulation.js';

export function buildPostControl(scene, system) {
  const process = scene.process;
  const tasks = processTasks(process).filter(task => task.enabled !== false);
  const workflows = [process.workflow, ...Object.values(process.workflowsByWorkpiece || {})].filter(Boolean);
  if (workflows.some(workflow => workflow.nodes?.some(node => node.data?.type === 'decision'))) throw new Error('当前流程含相机条件分支，尚无控制器分支信号映射，不能按仿真结果固化导出');
  const operations = selectedOperations(process);
  const ids = new Set(operations.map(operation => operation.id));
  const capacities = { ...process.zoneCapacities, ...markerCapacities(scene) };
  const graph = operations.map(operation => {
    const workflow = process.workflowsByWorkpiece?.[operation.workpieceId] || process.workflow;
    const dependencies = (operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : []).filter(id => ids.has(id));
    const task = tasks.find(item => item.workpieceIds?.includes(operation.workpieceId));
    if (workflow?.loopWorkpieces && task) {
      const prior = new Set(task.workpieceIds.slice(0, task.workpieceIds.indexOf(operation.workpieceId)));
      dependencies.push(...operations.filter(item => prior.has(item.workpieceId)).map(item => item.id));
    }
    const resources = [`zone:${operationZone(operation)}`, ...[...operationInterferenceZones(operation, process)].map(id => `interference:${id}`)];
    if (operation.robotId) resources.push(`robot:${operation.robotId}:${operation.robotSystemId || 'default'}`);
    if (operation.workpieceId) resources.push(`workpiece:${operation.workpieceId}`);
    resources.push(...(process.trajectories?.[operation.id]?.axes || []).map(axis => `axis:${axis.instanceId}:${axis.jointName}`));
    const cutting = operation.type === 'cutting';
    return {
      id: operation.id, name: operation.name, type: operation.type,
      robotId: operation.robotId, robotSystemId: operation.robotSystemId,
      workpieceId: operation.workpieceId,
      dependsOnIds: [...new Set(dependencies)], resources: [...new Set(resources)].sort(),
      destination: operation.type === 'handling' && capacities[operation.destinationZoneId] ? { id: operation.destinationZoneId, ...capacities[operation.destinationZoneId] } : null,
      sourceZoneId: operation.sourceZoneId || null,
      orientation: {
        tcp: cutting && process.workpieces?.find(part => part.id === operation.workpieceId)?.contours ? { angleDeg: 0, toleranceDeg: 180 } : tcpPlanningOrientation(operation, cutting ? 20 : 10),
        flange: flangePlanningOrientation(operation, scene.instances, cutting ? 70 : 20),
        enabled: operation.type !== 'waiting' && operation.type !== 'camera',
      },
      toolKey: process.trajectories?.[operation.id]?.tcpToolId || 'default',
    };
  });
  const ordered = orderOperationsByDependency(graph);
  const local = ordered.filter(operation => operation.robotId === system.instanceId && (operation.robotSystemId || system.id) === system.id);
  const localIds = new Set(local.map(operation => operation.id));
  const signals = [
    { key: 'cycle:reset', direction: 'DI', label: '人工复位许可（确认机器人及资源状态）' },
    { key: 'cycle:start', direction: 'DI', label: '本周期启动 / 运行许可' },
    { key: 'cycle:ready', direction: 'DO', label: '周期就绪' },
    { key: 'cycle:done', direction: 'DO', label: '周期完成' },
    { key: 'cycle:fault', direction: 'DO', label: '程序故障' },
  ];
  const add = (key, direction, label) => { if (!signals.some(signal => signal.key === key)) signals.push({ key, direction, label }); };
  for (const operation of local) {
    add(`op:${operation.id}:request`, 'DO', `${operation.name} · 原子申请全部资源 / 目标空位`);
    add(`op:${operation.id}:grant`, 'DI', `${operation.name} · 全部资源已获准`);
    add(`op:${operation.id}:done`, 'DO', `${operation.name} · 工序完成（含退让 / HOME）`);
    for (const id of operation.dependsOnIds.filter(id => !localIds.has(id))) add(`op:${id}:done`, 'DI', `等待上步：${ordered.find(item => item.id === id)?.name || id}（${id}）`);
    const tool = `tool:${operation.toolKey}`;
    if (operation.type === 'handling') {
      add(`${tool}:grip`, 'DO', '夹具闭合命令（OFF = 松开）');
      add(`${tool}:closed`, 'DI', '夹具闭合 / 抓取到位');
      add(`${tool}:open`, 'DI', '夹具松开到位');
    }
    if (operation.type === 'cutting') {
      add(`${tool}:cut`, 'DO', '切割启停');
      add(`${tool}:cutReady`, 'DI', '切割已启动 / 工艺就绪');
    }
    if (operation.type === 'camera') {
      add(`${tool}:trigger`, 'DO', '相机触发');
      add(`${tool}:cameraDone`, 'DI', '相机采集与计算完成');
    }
  }
  return { version: 1, graph: ordered, operations: local, signals, workpieces: process.workpieces || [], capacities };
}

export function validatePostSignals(control, settings) {
  for (const [key, minimum, maximum, label, fallback] of [
    ['timeoutMs', 100, 3600000, '等待超时', 30000],
    ['registerStart', 1, 9999 - control.operations.length - 12, '保留 R 起始编号', 1],
    ['positionRegister', 1, 9999, '保留 PR 编号', 1],
  ]) {
    const value = settings[key] ?? fallback;
    if (!Number.isInteger(value) || value < minimum || value > maximum) throw new Error(`${label}须为 ${minimum}–${maximum} 的整数`);
  }
  const used = new Set();
  for (const signal of control.signals) {
    const value = settings.signals?.[signal.key];
    if (!Number.isInteger(value) || value < 1 || value > 4096) throw new Error(`请配置 ${signal.label} 的 ${signal.direction} 编号（1–4096）`);
    const address = `${signal.direction}:${value}`;
    if (used.has(address)) throw new Error(`${signal.direction}[${value}] 被多个不同信号占用，请调整 I/O 映射`);
    used.add(address);
  }
}

export function parsePostSignalCsv(text, control) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const source = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') { field += '"'; index++; }
      else quoted = !quoted;
    } else if (character === ',' && !quoted) { row.push(field); field = ''; }
    else if ((character === '\r' || character === '\n') && !quoted) {
      if (character === '\r' && source[index + 1] === '\n') index++;
      row.push(field);
      if (row.some(value => value.trim())) rows.push(row);
      row = []; field = '';
    } else field += character;
  }
  if (quoted) throw new Error('CSV 引号未闭合');
  row.push(field);
  if (row.some(value => value.trim())) rows.push(row);
  const headers = rows.shift()?.map(value => value.trim().toLowerCase()) || [];
  const columns = ['signal', 'direction', 'number'].map(header => headers.indexOf(header));
  if (columns.some(index => index < 0)) throw new Error('请使用导出的 I/O 点表模板（signal / direction / number）');
  const signals = {};
  for (const values of rows) {
    const [key, direction, value] = columns.map(index => values[index]?.trim() || '');
    const definition = control.signals.find(signal => signal.key === key);
    if (!definition || definition.direction !== direction.toUpperCase()) throw new Error(`点表信号不属于当前机器人或方向错误：${key}`);
    if (Object.hasOwn(signals, key)) throw new Error(`点表包含重复信号：${key}`);
    signals[key] = value === '' ? null : Number(value);
  }
  validatePostSignals(control, { signals });
  return signals;
}
