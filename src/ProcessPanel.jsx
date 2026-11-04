import { useEffect, useState } from 'react';
import * as THREE from 'three';
import { Box, ChevronDown, ChevronRight, CircleDot, CirclePlay, Clock3, Diamond, Magnet, Pause, Plus, ScanLine, Settings2, Trash2, Upload, X } from 'lucide-react';
import { CycleAnalysisDialog } from './CycleAnalysisDialog.jsx';
import { PointCloudDialog } from './PointCloudDialog.jsx';
import { allOperationPoints, applyProcessUpdate, availableTcpTools, cameraSettings, collisionSettings, defaultCameraSettings, defaultCuttingPoseLimits, defaultHandlingFlangeTiltDeg, editablePointField, emptyProcess, flangeAxisSign, flangeTargetZSign, isFixedCamera, operationPoints, operationZone, parseDxfWorkpiece, processStrategies, processTasks, processTrajectoryVersion, removeProcessItem, resetStation, scheduleStation, selectedOperations, stationSignals } from './processSimulation.js';
import { ProcessMonitor } from './ProcessMonitor.jsx';
import { fixedCameraTcpTools, operationAllowsAxis, preferredTcpTool, robotSystemForOperation, sceneRobotSystems } from './robotSystems.js';

const updateItem = (items, id, patch) => items.map(item => item.id === id ? { ...item, ...patch } : item);
const stateOf = (operation, station) => station.completed?.includes(operation.id) ? '已完成' : station.active?.includes(operation.id) ? station.state === 'paused' ? '已暂停' : '执行中' : '待执行';
const operationsFor = (process, task, part) => process.operations.filter(operation => part ? operation.workpieceId === part.id : operation.taskId === task.id || task.id === 'legacy' && !operation.taskId);
const taskStatus = (process, task) => {
  if (task.enabled === false) return '未勾选';
  const operations = operationsFor(process, task);
  if (!operations.length) return '未配置';
  if (operations.every(operation => process.station.completed?.includes(operation.id))) return '已完成';
  if (operations.some(operation => process.station.active?.includes(operation.id))) return process.station.state === 'paused' ? '已暂停' : '执行中';
  return '待执行';
};

function VectorInput({ label, value, onChange, axes = ['X', 'Y', 'Z'], unit = 'mm', factor = 1000, step = 1, precision = 0 }) {
  return <div className="process-vector"><span>{label} / {unit}</span><div>{axes.map((axis, index) => <label key={axis}>{axis}<input type="number" step={step} aria-label={`${label} ${axis}`} value={Number(((value?.[index] || 0) * factor).toFixed(precision))} onChange={event => onChange((value || [0, 0, 0]).map((entry, at) => at === index ? Number(event.target.value) / factor : entry))} /></label>)}</div></div>;
}

export function ProcessTaskTree({ scene, selection, onSelect, onChange, onNotice, onItemDeleted }) {
  const process = scene.process || emptyProcess();
  const tasks = processTasks(process);
  const [collapsed, setCollapsed] = useState(new Set());
  const [pendingDelete, setPendingDelete] = useState(null);
  const selectedTask = tasks.find(task => task.id === selection?.id && selection.type === 'task') || tasks.find(task => task.workpieceIds?.includes(selection?.id)) || tasks[0];

  const addTask = () => {
    const task = { id: crypto.randomUUID().slice(0, 8), name: `任务 ${tasks.length + 1}`, enabled: true, workpieceIds: [] };
    onChange(current => ({ ...current, tasks: [...processTasks(current), task], station: resetStation() }));
    onSelect({ type: 'task', id: task.id });
  };

  const confirmDelete = () => {
    if (!pendingDelete) return;
    const item = pendingDelete;
    onChange(current => removeProcessItem(current, item));
    if (item.type === 'task') {
      const removedTask = tasks.find(task => task.id === item.id);
      if (selection?.id === item.id || removedTask?.workpieceIds?.includes(selection?.id)) {
        const nextTask = tasks.find(task => task.id !== item.id);
        onSelect(nextTask ? { type: 'task', id: nextTask.id } : null);
      }
    } else if (selection?.type === 'part' && selection.id === item.id) {
      const parent = tasks.find(task => task.workpieceIds?.includes(item.id));
      onSelect(parent ? { type: 'task', id: parent.id } : null);
    }
    onItemDeleted?.();
    setPendingDelete(null);
  };

  const importDxf = async event => {
    const files = [...event.target.files];
    const taskId = selectedTask?.id || crypto.randomUUID().slice(0, 8);
    for (const file of files) {
      try {
        if (file.size > 20 * 1024 * 1024) throw new Error('DXF 超过 20 MB');
        const rawThickness = window.prompt(`${file.name} 的板厚 / mm`, '10');
        if (rawThickness === null) continue;
        const workpiece = parseDxfWorkpiece(await file.text(), file.name, Number(rawThickness));
        onChange(current => {
          const existing = processTasks(current);
          const nextTasks = existing.length ? existing.map(task => task.id === taskId ? { ...task, workpieceIds: [...(task.workpieceIds || []), workpiece.id] } : task) : [{ id: taskId, name: '任务 1', workpieceIds: [workpiece.id] }];
          return { ...current, tasks: nextTasks, workpieces: [...current.workpieces, workpiece], station: resetStation() };
        });
        onSelect({ type: 'part', id: workpiece.id });
      } catch (error) { onNotice(error.message); }
    }
    event.target.value = '';
  };

  return <><aside className="process-tree-panel">
    <div className="process-panel-heading"><div><strong>任务层级</strong><small>TASK HIERARCHY</small></div><button className="process-icon-button" onClick={addTask} title="新建任务" aria-label="新建任务"><Plus size={17} /></button></div>
    <div className="process-tree-tools"><button onClick={addTask}><Plus size={14} /> 新建任务</button><label><Upload size={14} /> 导入零件<input type="file" accept=".dxf" multiple onChange={importDxf} /></label></div>
    <div className="process-tree" role="tree" aria-label="工艺任务与零件">
      {tasks.length === 0 && <div className="process-tree-empty">先新建任务，或导入 DXF 零件开始。</div>}
      {tasks.map(task => {
        const parts = (task.workpieceIds || []).map(id => process.workpieces.find(item => item.id === id)).filter(Boolean);
        const open = !collapsed.has(task.id);
        return <div className="process-tree-group" key={task.id}>
          <div className={`process-tree-row task ${selection?.type === 'task' && selection.id === task.id ? 'selected' : ''}`}>
            <button className="process-tree-caret" onClick={() => setCollapsed(current => { const next = new Set(current); if (next.has(task.id)) next.delete(task.id); else next.add(task.id); return next; })} aria-label={open ? '收起任务' : '展开任务'}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
            <input className="process-tree-check" type="checkbox" aria-label={`执行任务 ${task.name}`} checked={task.enabled !== false} onChange={event => onChange(current => ({ ...current, tasks: processTasks(current).map(item => item.id === task.id ? { ...item, enabled: event.target.checked } : item), trajectories: {}, station: resetStation() }))} />
            <button className="process-tree-label" role="treeitem" aria-selected={selection?.type === 'task' && selection.id === task.id} onClick={() => onSelect({ type: 'task', id: task.id })}><strong>{task.name}</strong><span className="process-state">{taskStatus(process, task)}</span><span className="process-tree-count">{parts.length}</span></button>
            <button className="process-tree-delete" title={`删除任务 ${task.name}`} aria-label={`删除任务 ${task.name}`} onClick={() => setPendingDelete({ type: 'task', id: task.id, name: task.name })}><Trash2 size={13} /></button>
          </div>
          {open && <div role="group">{parts.map(part => <div className={`process-tree-row part ${selection?.type === 'part' && selection.id === part.id ? 'selected' : ''}`} key={part.id}><button className="process-tree-part-label" role="treeitem" aria-selected={selection?.type === 'part' && selection.id === part.id} onClick={() => onSelect({ type: 'part', id: part.id })}><span className="process-tree-branch" /><Box size={14} /><span className="process-tree-name">{part.name}</span><span className={`process-state ${operationsFor(process, task, part).some(operation => process.station.active?.includes(operation.id)) ? 'running' : ''}`}>{operationsFor(process, task, part).length ? operationsFor(process, task, part).every(operation => process.station.completed?.includes(operation.id)) ? '已完成' : operationsFor(process, task, part).some(operation => process.station.active?.includes(operation.id)) ? '执行中' : '待执行' : '未配置'}</span></button><button className="process-tree-delete" title={`删除零件 ${part.name}`} aria-label={`删除零件 ${part.name}`} onClick={() => setPendingDelete({ type: 'part', id: part.id, name: part.name })}><Trash2 size={13} /></button></div>)}{parts.length === 0 && <div className="process-tree-placeholder">此任务还没有零件</div>}</div>}
        </div>;
      })}
    </div>
    <div className="process-tree-footer"><span>{tasks.length} 个任务</span><span>{process.workpieces.length} 个零件</span></div>
  </aside>{pendingDelete && <div className="modal-backdrop" onClick={() => setPendingDelete(null)}><div className="delete-modal" role="dialog" aria-modal="true" aria-label={`删除${pendingDelete.type === 'task' ? '任务' : '零件'}`} onClick={event => event.stopPropagation()}><div className="modal-header"><div><small>PROCESS SIMULATION</small><h2>删除{pendingDelete.type === 'task' ? '任务' : '零件'}</h2></div><button className="icon-button" aria-label="取消删除" onClick={() => setPendingDelete(null)}><X size={18} /></button></div><p>确定删除「{pendingDelete.name}」？{pendingDelete.type === 'task' ? '任务中的零件和关联工序将一并删除。' : '关联工序和已规划轨迹将一并清理。'}</p><div className="modal-actions"><button className="ghost-button" onClick={() => setPendingDelete(null)}>取消</button><button className="danger-confirm" onClick={confirmDelete}>删除</button></div></div></div>}</>;
}

function OperationEditor({ operation, process, scene, assets, onChange, onChooseSnap, onAlignTcp, onFlangeAxisChange, onFlangeTargetChange, onFlangeDirection, onCameraTcpPose, onNotice, onViewPointCloud, selectedPoint, snapTarget }) {
  const [open, setOpen] = useState(true);
  const [poseSettingsOpen, setPoseSettingsOpen] = useState(false);
  const [flangeDirection, setFlangeDirection] = useState(null);
  const camera = cameraSettings(operation);
  const cameraResult = process.trajectories?.[operation.id]?.cameraResult?.pose ? process.trajectories[operation.id].cameraResult : null;
  useEffect(() => {
    if (!open || !operation.robotId) return;
    const refresh = () => {
      const direction = onFlangeDirection(operation);
      setFlangeDirection(previous => direction && previous && direction.every((value, index) => Math.abs(value - previous[index]) < 0.005) ? previous : direction);
    };
    refresh();
    const timer = window.setInterval(refresh, 250);
    return () => window.clearInterval(timer);
  }, [open, operation.robotId, operation.robotSystemId, onFlangeDirection]);
  const robots = sceneRobotSystems(scene.instances, assets);
  const fixedCameraTools = fixedCameraTcpTools(scene.instances, assets);
  const fixedPose = isFixedCamera(operation) ? onCameraTcpPose(operation) : null;
  const system = robotSystemForOperation(operation, scene.instances, assets);
  const tcpTools = system ? availableTcpTools(scene.instances, operation.robotId, system).filter(tool => operation.type !== 'camera' || tool.kind === 'camera') : [];
  const robotInstance = scene.instances.find(instance => instance.id === operation.robotId);
  const robotMount = scene.instances.find(instance => instance.id === robotInstance?.parentId);
  const targetSign = flangeTargetZSign(operation, scene.instances);
  const localSign = flangeAxisSign(operation, scene.instances);
  let points = [];
  try { points = operation.type === 'cutting' ? allOperationPoints(operation, process) : operationPoints(operation, process); } catch { /* incomplete operation */ }
  const activeIndices = operation.type === 'cutting' ? points.filter(point => !operation.disabledPointIndices?.includes(point.sourceIndex)).map(point => point.sourceIndex) : points.map(point => point.sourceIndex);
  const patch = change => onChange({ operations: updateItem(process.operations, operation.id, change) });
  const bindFixedCamera = tool => {
    const cameraBinding = { ...operation.camera, mount: 'tohand', fixedInstanceId: tool?.instanceId || '', fixedTcpToolId: tool?.id || '' };
    const pose = tool ? onCameraTcpPose({ ...operation, camera: cameraBinding }) : null;
    if (tool && !pose) { onNotice('所选相机 TCP 尚未加载，请检查场景搭建中的绑定部件'); return; }
    patch({ robotId: '', robotSystemId: '', tcpToolId: '', camera: { ...cameraBinding, position: pose?.position, rotation: pose?.rotation } });
  };
  const changeCameraMount = mount => {
    if (mount === 'tohand') { bindFixedCamera(null); return; }
    const matching = robots.map(robot => ({ robot, tool: preferredTcpTool(availableTcpTools(scene.instances, robot.instanceId, robot).filter(tool => tool.kind === 'camera'), { type: 'camera' }) })).find(item => item.tool);
    const { fixedInstanceId, fixedTcpToolId, position, rotation, ...settings } = operation.camera || {};
    patch({ robotId: matching?.robot.instanceId || '', robotSystemId: matching?.robot.id || '', tcpToolId: matching?.tool.id || '', camera: { ...settings, mount: 'inhand' } });
  };
  return <div className="process-operation"><div className="process-operation-head"><button onClick={() => setOpen(!open)}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{operation.name}</button><span>{stateOf(operation, process.station)}</span><button aria-label={`删除 ${operation.name}`} onClick={() => onChange({ operations: process.operations.filter(item => item.id !== operation.id) })}><Trash2 size={14} /></button></div>{open && <div className="process-operation-body">
    <label className="process-field">工序名称<input value={operation.name} onChange={event => patch({ name: event.target.value })} /></label>
    {operation.type === 'camera' && <label className="process-field">相机安装方式<select value={camera.mount} onChange={event => changeCameraMount(event.target.value)}><option value="inhand">In-hand · 机器人末端</option><option value="tohand">To-hand · 固定相机</option></select></label>}
    {isFixedCamera(operation) && <><label className="process-field">场景相机 TCP<select value={operation.camera?.fixedInstanceId && operation.camera?.fixedTcpToolId ? `${operation.camera.fixedInstanceId}:${operation.camera.fixedTcpToolId}` : ''} onChange={event => { const tool = fixedCameraTools.find(item => `${item.instanceId}:${item.id}` === event.target.value); bindFixedCamera(tool); }}><option value="">请选择场景搭建中创建的相机 TCP</option>{fixedCameraTools.map(tool => <option key={`${tool.instanceId}:${tool.id}`} value={`${tool.instanceId}:${tool.id}`}>{tool.instanceName} / {tool.name}</option>)}</select></label>{!fixedCameraTools.length && <p className="process-help">请先在场景搭建中为固定相机组件创建“虚拟相机”TCP。</p>}{operation.camera?.fixedTcpToolId && !fixedPose && <p className="process-help">绑定的相机 TCP 尚未加载或已失效；请检查场景组件和绑定部件。</p>}</>}
    {!isFixedCamera(operation) && <label className="process-field">执行机器人系统<select value={system ? `${system.instanceId}:${system.id}` : ''} onChange={event => { const selected = robots.find(robot => `${robot.instanceId}:${robot.id}` === event.target.value); const tools = selected ? availableTcpTools(scene.instances, selected.instanceId, selected).filter(tool => operation.type !== 'camera' || tool.kind === 'camera') : []; patch({ robotId: selected?.instanceId || '', robotSystemId: selected?.id || '', tcpToolId: preferredTcpTool(tools, { type: operation.type })?.id || '' }); }}><option value="">请选择机器人</option>{robots.map(robot => <option key={`${robot.instanceId}:${robot.id}`} value={`${robot.instanceId}:${robot.id}`}>{robot.label}{robot.externalJointNames?.length ? ` · ${robot.externalJointNames.length} 外部轴` : ''}</option>)}</select></label>}
    {system && !isFixedCamera(operation) && <label className="process-field">附加轴规划<select value={operation.useExternalAxes ? 'yes' : 'no'} onChange={event => patch({ useExternalAxes: event.target.value === 'yes' })}><option value="no">关闭 · 底座固定</option><option value="yes">启用 · 使用上游外部轴</option></select></label>}
    {robotMount && !isFixedCamera(operation) && <p className="process-help">场景关系：挂载于 {robotMount.name}{robotInstance.parentLink ? ` / ${robotInstance.parentLink}` : ''}。附加轴规划关闭时，该挂载轴保持场景轴值；可在场景搭建中解除挂载。</p>}
    {system && !isFixedCamera(operation) && <label className="process-field">TCP Tool<select value={operation.tcpToolId || ''} onChange={event => patch({ tcpToolId: event.target.value })}><option value="">{operation.type === 'camera' ? '请选择末端相机 TCP' : tcpTools.length ? '按工艺类型自动选择' : '未配置 · 使用法兰原点'}</option>{tcpTools.map(tool => <option key={`${tool.instanceId}:${tool.id}`} value={tool.id}>{tool.name} · {processStrategies[tool.kind]?.label || tool.kind || '通用'}</option>)}</select></label>}
    {system && operation.type !== 'camera' && <div className="process-flange-direction"><strong>法兰 TCP 轴方向</strong><span>绿色箭头：当前法兰面正方向 · 黄色箭头：目标世界 {targetSign > 0 ? '+Z' : '-Z'}</span><code>{flangeDirection ? `当前世界方向 (${flangeDirection.map(value => value.toFixed(2)).join(', ')}) · Z ${flangeDirection[2] >= 0 ? '正' : '负'}向` : '机器人加载后显示方向'}</code><label className="process-field">法兰本地面法向<select value={localSign} onChange={event => onFlangeAxisChange(operation, Number(event.target.value))}><option value={1}>自动识别正向</option><option value={-1}>自动识别反向</option></select></label><label className="process-field">法兰目标世界 Z 方向<select value={targetSign} onChange={event => onFlangeTargetChange(operation, Number(event.target.value))}><option value={-1}>-Z · 朝下</option><option value={1}>+Z · 朝上</option></select></label></div>}
    {system && operation.type !== 'camera' && tcpTools.length > 0 && <div className="process-actions"><button onClick={() => onAlignTcp(operation)}>将 TCP +Z 对齐法兰面正方向</button></div>}
    {process.trajectories?.[operation.id]?.tcpToolName && <p className="process-help">当前规划 TCP：{process.trajectories[operation.id].tcpToolName}</p>}
    {system && !tcpTools.length && !isFixedCamera(operation) && <p className="process-help">{operation.type === 'camera' ? '请先在场景搭建中为机器人末端工具设置“虚拟相机”TCP。' : '请在场景搭建中右键末端工具设置 TCP Tool；未配置时仅使用法兰原点。'}</p>}
    <label className="process-field">共享区域锁<input value={operation.zone && operation.zone !== 'shared' ? operation.zone : ''} placeholder={`默认：${operationZone(operation)}`} onChange={event => patch({ zone: event.target.value })} /></label><p className="process-help">留空按工艺分区；需要互斥的工序填写相同区域名称。</p>
    <label className="process-field">前置工序<select value={operation.dependsOn || ''} onChange={event => patch({ dependsOn: event.target.value })}><option value="">无</option>{process.operations.slice(0, process.operations.findIndex(item => item.id === operation.id)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    {operation.type !== 'camera' && <label className="process-field">安全高度 / mm<input type="number" min="1" value={operation.safeHeightMm} onChange={event => patch({ safeHeightMm: Number(event.target.value) })} /></label>}
    {operation.type === 'camera' && <div className="process-camera-settings"><div className="process-section-title"><strong>虚拟相机参数</strong><span>TCP +Z 为成像方向</span></div><label className="process-field">成像类型<select value={camera.imagingType} onChange={event => patch({ camera: { ...operation.camera, imagingType: event.target.value } })}><option value="structured-light">3D 结构光 · 锥体</option><option value="line-laser">线激光 · 三角片</option></select></label><div className="process-camera-density"><span>点云采样密度 / %</span><div><input type="range" min="300" max="1200" step="10" value={camera.densityPercent} aria-label="点云采样密度" onChange={event => patch({ camera: { ...operation.camera, densityPercent: Number(event.target.value) } })} /><input type="number" min="300" max="1200" step="10" value={camera.densityPercent} aria-label="点云采样密度百分比" onChange={event => patch({ camera: { ...operation.camera, densityPercent: Math.max(300, Math.min(1200, Number(event.target.value) || 300)) } })} /><span>%</span></div></div>{isFixedCamera(operation) ? <div className="process-camera-tcp-pose"><div><span>场景 TCP 位置 XYZ</span><code>{fixedPose ? fixedPose.position.map(value => (value * 1000).toFixed(1)).join(', ') + ' mm' : '等待绑定'}</code></div><div><span>场景 TCP 姿态 ABC</span><code>{fixedPose ? fixedPose.rotation.map(value => (value * 180 / Math.PI).toFixed(1)).join(', ') + '°' : '等待绑定'}</code></div></div> : <><VectorInput label="拍照目标 TCP" value={operation.camera?.position || points[0]?.position} onChange={position => patch({ camera: { ...operation.camera, position } })} /><VectorInput label="目标姿态" axes={['A', 'B', 'C']} unit="°" factor={180 / Math.PI} step={1} precision={1} value={operation.camera?.rotation || new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(points[0]?.tcpQuaternion || [0, 0, 0, 1]), 'ZYX').toArray().slice(0, 3)} onChange={rotation => patch({ camera: { ...operation.camera, rotation } })} /></>}<label className="process-field">有效距离 / mm<input type="number" min="1" value={camera.rangeMm} onChange={event => patch({ camera: { ...operation.camera, rangeMm: Number(event.target.value) } })} /></label><label className="process-field">工作距离 / mm<input type="number" min="1" value={camera.distanceMm} onChange={event => patch({ camera: { ...operation.camera, distanceMm: Number(event.target.value) } })} /></label><label className="process-field">{camera.imagingType === 'line-laser' ? '线扇角' : '视锥角'} / °<input type="number" min="1" max="150" value={camera.imagingType === 'line-laser' ? camera.lineWidthDeg : camera.fovDeg} onChange={event => patch({ camera: { ...operation.camera, [camera.imagingType === 'line-laser' ? 'lineWidthDeg' : 'fovDeg']: Number(event.target.value) } })} /></label><label className="process-field">拍照时长 / ms<input type="number" min="1" value={camera.photoMs} onChange={event => patch({ camera: { ...operation.camera, photoMs: Number(event.target.value) } })} /></label><label className="process-field">计算等待 / ms<input type="number" min="1" value={camera.computeMs} onChange={event => patch({ camera: { ...operation.camera, computeMs: Number(event.target.value) } })} /></label><div className="process-camera-roi"><strong>ROI / 视野百分比</strong>{['左', '下', '右', '上'].map((label, index) => <label key={label}>{label}<input type="number" min="-100" max="100" value={Math.round(camera.roi[index] * 100)} onChange={event => patch({ camera: { ...operation.camera, roi: camera.roi.map((value, at) => at === index ? Number(event.target.value) / 100 : value) } })} /></label>)}</div><p className="process-help">规划后从视锥和 ROI 内的所有网格表面采样点云；工件使用橙色高亮，垫块和切割台等其他网格使用蓝灰色。</p>{cameraResult && <p className="process-camera-result">模拟点云：{process.trajectories[operation.id].cameraResult.pointCount} 点 · {process.trajectories[operation.id].cameraResult.width} × {process.trajectories[operation.id].cameraResult.height} 采样</p>}<button className="process-point-cloud-button" disabled={!cameraResult} onClick={() => onViewPointCloud(operation.id)}><ScanLine size={14} /> {cameraResult ? `查看模拟 3D 点云 · ${cameraResult.pointCount} 点` : '规划后查看 3D 点云'}</button></div>}
    {operation.type === 'cutting' && <label className="process-field">坡口角度 / °<input type="number" min="1" max="89" step="1" value={operation.bevelAngleDeg ?? 45} onChange={event => patch({ bevelAngleDeg: Math.max(1, Math.min(89, Number(event.target.value) || 45)) })} /></label>}
    {operation.type === 'cutting' && <div className="process-pose-settings"><button type="button" className="process-pose-settings-toggle" aria-expanded={poseSettingsOpen} onClick={() => setPoseSettingsOpen(value => !value)}><Settings2 size={14} /> 切割姿态约束设置 <ChevronDown size={13} /></button>{poseSettingsOpen && <div className="process-pose-settings-fields"><label className="process-field">TCP 目标姿态允许误差 / °<input type="number" min="1" max="90" step="1" value={operation.tcpToleranceDeg ?? defaultCuttingPoseLimits.tcpToleranceDeg} onChange={event => patch({ tcpToleranceDeg: Math.max(1, Math.min(90, Number(event.target.value) || defaultCuttingPoseLimits.tcpToleranceDeg)) })} /></label><label className="process-field">法兰目标方向最大偏角 / °<input type="number" min="0" max="180" step="1" value={operation.flangeTiltLimitDeg ?? defaultCuttingPoseLimits.flangeTiltLimitDeg} onChange={event => patch({ flangeTiltLimitDeg: Math.max(0, Math.min(180, Number(event.target.value) || 0)) })} /></label><p className="process-help">0° 为法兰 +Z 与所选世界 {targetSign > 0 ? '+Z' : '-Z'} 完全对齐。修改后需重新规划。</p></div>}</div>}
    {operation.type === 'handling' && <div className="process-pose-settings"><button type="button" className="process-pose-settings-toggle" aria-expanded={poseSettingsOpen} onClick={() => setPoseSettingsOpen(value => !value)}><Settings2 size={14} /> 搬运姿态约束设置 <ChevronDown size={13} /></button>{poseSettingsOpen && <div className="process-pose-settings-fields"><label className="process-field">法兰目标方向最大偏角 / °<input type="number" min="0" max="180" step="1" value={operation.flangeTiltLimitDeg ?? defaultHandlingFlangeTiltDeg} onChange={event => patch({ flangeTiltLimitDeg: Math.max(0, Math.min(180, Number(event.target.value) || 0)) })} /></label><p className="process-help">0° 为法兰 +Z 与所选世界 {targetSign > 0 ? '+Z' : '-Z'} 完全对齐；默认允许 20° 偏角。</p></div>}</div>}
    <div className="process-section-title"><strong>{operation.type === 'camera' ? '拍照点位与移动速度' : '工艺点位与速度'}</strong><span>mm / mm/s</span></div>
    <div className="process-point-list">{points.map((point, index) => {
      const field = editablePointField(operation, index);
      const disabled = operation.type === 'cutting' && operation.disabledPointIndices?.includes(point.sourceIndex);
      return <div className={`process-point-row ${disabled ? 'disabled' : ''} ${selectedPoint?.operationId === operation.id && activeIndices[selectedPoint.index] === point.sourceIndex ? 'selected' : ''}`} key={point.sourceIndex}>
        <span className="process-point-name">{operation.type === 'cutting' && <input type="checkbox" checked={!disabled} aria-label={`启用第 ${point.sourceIndex + 1} 个${point.kind}点`} onChange={event => patch({ disabledPointIndices: event.target.checked ? (operation.disabledPointIndices || []).filter(value => value !== point.sourceIndex) : [...(operation.disabledPointIndices || []), point.sourceIndex] })} />}{point.sourceIndex + 1}. {point.kind}</span>
        <input type="number" min="0.1" step="1" value={point.speedMmS} disabled={disabled} aria-label={`${point.kind} 点速度`} onChange={event => patch({ pointSpeeds: { ...operation.pointSpeeds, [point.sourceIndex]: Math.max(0.1, Number(event.target.value)) } })} />
        <code>{point.position.map(value => Math.round(value * 1000)).join(', ')} mm</code>
        {field && <><div className="process-point-vector"><VectorInput label={field === 'pickup' ? '抓取点' : '放置点'} value={operation[field]} onChange={position => patch({ [field]: position })} /></div><div className="process-point-snap">{['center', 'edge'].map(anchor => <button className={`process-snap-icon ${snapTarget?.kind === 'point' && snapTarget.operationId === operation.id && snapTarget.index === index && snapTarget.anchor === anchor ? 'active' : ''}`} key={anchor} title={`${point.kind}吸附${anchor === 'center' ? '面心' : '边缘'}`} aria-label={`${point.kind}吸附${anchor === 'center' ? '面心' : '边缘'}`} onClick={() => onChooseSnap({ kind: 'point', operationId: operation.id, index, anchor })}><Magnet size={14} />{anchor === 'center' ? <CircleDot size={12} /> : <Diamond size={12} />}</button>)}</div></>}
      </div>;
    })}</div>
    {operation.type === 'cutting' && <p className="process-help">取消勾选可跳过不可达点；相邻点会直接连接，轮廓对应线段将不再切割。修改后需重新规划。</p>}
  </div>}</div>;
}

export function ProcessInspector({ scene, assets, selection, selectedPoint, snapTarget, onChange, onNotice, onChooseSnap, onAlignTcp, onFlangeAxisChange, onFlangeTargetChange, onFlangeDirection, onCameraTcpPose, onPlanOperations, collisionDialogOpen = false, onCloseCollision }) {
  const process = scene.process || emptyProcess();
  const collision = collisionSettings(process);
  const tasks = processTasks(process);
  const [cycleTaskId, setCycleTaskId] = useState(null);
  const [pointCloudOperationId, setPointCloudOperationId] = useState(null);
  const [newOperationType, setNewOperationType] = useState('');
  const cycleTask = tasks.find(item => item.id === cycleTaskId);
  const pointCloudOperation = process.operations.find(item => item.id === pointCloudOperationId);
  const pointCloudTask = pointCloudOperation && tasks.find(item => item.id === pointCloudOperation.taskId || item.workpieceIds?.includes(pointCloudOperation.workpieceId));
  const pointCloudWorkpiece = process.workpieces.find(item => item.id === pointCloudOperation?.workpieceId);
  const pointCloudPoint = pointCloudOperation && pointCloudWorkpiece ? operationPoints(pointCloudOperation, process)[0] : null;
  const part = selection?.type === 'part' ? process.workpieces.find(item => item.id === selection.id) : null;
  const task = part ? tasks.find(item => item.workpieceIds?.includes(part.id)) : tasks.find(item => item.id === selection?.id) || tasks[0];
  const operations = task ? operationsFor(process, task, part) : [];
  const executable = selectedOperations(process);
  const signals = stationSignals(process);
  const update = patch => onChange(current => applyProcessUpdate(current, patch));
  const addOperation = type => {
    if (!part || !task) return;
    const robots = sceneRobotSystems(scene.instances, assets);
    const matching = robots.map(system => ({ system, tool: preferredTcpTool(availableTcpTools(scene.instances, system.instanceId, system), { type }) })).find(item => item.tool?.kind === type);
    const chosen = matching?.system || (robots.length === 1 ? robots[0] : null);
    const operation = { id: crypto.randomUUID().slice(0, 8), taskId: task.id, workpieceId: part.id, type, name: `${processStrategies[type].label} ${operations.length + 1}`, robotId: chosen?.instanceId || '', robotSystemId: chosen?.id || '', tcpToolId: matching?.tool?.id || '', zone: '', dependsOn: operations.at(-1)?.id || '', safeHeightMm: 100, bevelAngleDeg: 45, ...(type === 'cutting' ? defaultCuttingPoseLimits : type === 'handling' ? { flangeTiltLimitDeg: defaultHandlingFlangeTiltDeg } : {}), pointSpeedMmS: type === 'cutting' ? 30 : 200, pointSpeeds: {}, pickup: [...part.position], place: [part.position[0] + 1, part.position[1], part.position[2]], ...(type === 'camera' ? { camera: { ...defaultCameraSettings } } : {}) };
    update({ operations: [...process.operations, operation] });
    setNewOperationType('');
  };

  const start = () => {
    if (process.station.state === 'running') { update({ station: { ...process.station, state: 'paused' } }); return; }
    if (process.station.state === 'paused') {
      const stale = executable.some(operation => {
        const system = robotSystemForOperation(operation, scene.instances, assets);
        const trajectory = process.trajectories?.[operation.id];
        if (isFixedCamera(operation)) return !trajectory || trajectory.version !== processTrajectoryVersion || !trajectory.cameraResult?.pose;
        return !system || !trajectory || trajectory.version !== processTrajectoryVersion || trajectory.flangeAxisSign !== flangeAxisSign(operation, scene.instances) || trajectory.flangeTargetZSign !== flangeTargetZSign(operation, scene.instances) || trajectory.tcpToolId !== (preferredTcpTool(availableTcpTools(scene.instances, operation.robotId, system), operation)?.id || null)
          || !trajectory.axes?.length || trajectory.axes.some(axis => !operationAllowsAxis(operation, system, axis.instanceId, axis.jointName, scene.instances));
      });
      if (stale) { onNotice('当前暂停轨迹的规划规则或机器人/TCP 配置已变化，请复位后重新启动'); return; }
      update({ station: { ...process.station, state: 'running' } });
      return;
    }
    try {
      if (!executable.length) throw new Error('请先勾选至少一个有工序的任务');
      for (const operation of executable) {
        if (!isFixedCamera(operation) && !operation.robotId) throw new Error(`${operation.name} 尚未指定执行机器人`);
        if (!operationPoints(operation, process).length) throw new Error(`${operation.name} 没有可执行点位`);
        if (operation.dependsOn && process.operations.some(item => item.id === operation.dependsOn) && !executable.some(item => item.id === operation.dependsOn)) throw new Error(`${operation.name} 依赖未勾选任务中的工序`);
      }
      const trajectories = onPlanOperations(executable.map(operation => operation.id));
      update({ trajectories, station: scheduleStation({ ...process, trajectories, station: resetStation() }).station });
    } catch (error) { onNotice(error.message); }
  };

  return <><aside className="process-detail-panel">
    <div className="process-panel-heading"><div><strong>{part ? '零件详情' : '任务详情'}</strong><small>{part ? 'PART INSPECTOR' : 'TASK INSPECTOR'}</small></div></div>
    {!task ? <div className="process-detail-empty">在左侧新建任务或导入零件。</div> : <div className="process-detail-scroll">
      <section><div className="process-section-title"><strong>碰撞检测显示</strong><span>COLLISION</span></div><button className="process-collision-open" type="button" onClick={() => onCloseCollision?.(true)}><span><strong>{collision.showCollision ? '碰撞膨胀区已显示' : '碰撞膨胀区已隐藏'}</strong><small>蓝色场景网格 · 红色工具头 · 距离连线</small></span><Settings2 size={14} /></button></section>
      {part ? <>
        <div className="process-detail-identity"><Box size={19} /><div><strong>{part.name}</strong><span>{task.name} · {operations.length} 道工序</span></div></div>
        <section><div className="process-section-title"><strong>零件属性</strong><span>PART</span></div><div className="process-info-row"><span>轮廓</span><strong>{part.contours.length} 条</strong></div><div className="process-info-row"><span>尺寸</span><strong>{part.size.map(value => Math.round(value * 1000)).join(' × ')} mm</strong></div><label className="process-field">板厚 / mm<input type="number" min="0.1" max="1000" step="0.1" value={part.thickness * 1000} onChange={event => update({ workpieces: updateItem(process.workpieces, part.id, { thickness: Math.max(0.0001, Number(event.target.value) / 1000) }) })} /></label><VectorInput label="场景位置" value={part.position} onChange={position => update({ workpieces: updateItem(process.workpieces, part.id, { position }) })} /><VectorInput label="场景姿态" axes={['A', 'B', 'C']} unit="°" factor={180 / Math.PI} step={0.1} precision={2} value={part.rotation || [0, 0, 0]} onChange={rotation => update({ workpieces: updateItem(process.workpieces, part.id, { rotation }) })} /><div className="process-point-snap">{['center', 'edge'].map(anchor => <button className={`process-snap-icon ${snapTarget?.kind === 'workpiece' && snapTarget.id === part.id && snapTarget.anchor === anchor ? 'active' : ''}`} key={anchor} title={`零件吸附${anchor === 'center' ? '面心' : '边缘'}`} aria-label={`零件吸附${anchor === 'center' ? '面心' : '边缘'}`} onClick={() => onChooseSnap({ kind: 'workpiece', id: part.id, anchor })}><Magnet size={14} />{anchor === 'center' ? <CircleDot size={12} /> : <Diamond size={12} />}</button>)}</div><p className="process-help">A/B/C 分别绕 X/Y/Z 轴旋转，按 ZYX 顺序组合。拖动零件可改 X/Y，按住 Shift 拖动可改 Z。</p></section>
        <section><div className="process-section-title"><strong>工艺点位</strong><span>{operations.length} 道工序</span></div><div className="process-add-operation"><select aria-label="新增工艺" value={newOperationType} onChange={event => setNewOperationType(event.target.value)}><option value="">选择工艺类型</option>{Object.entries(processStrategies).map(([type, strategy]) => <option key={type} value={type}>{strategy.label}</option>)}</select><button disabled={!newOperationType} onClick={() => addOperation(newOperationType)}><Plus size={14} /> 新增工艺</button></div>{operations.map(operation => <OperationEditor key={operation.id} operation={operation} process={process} assets={assets} scene={scene} onChange={update} onChooseSnap={onChooseSnap} onAlignTcp={onAlignTcp} onFlangeAxisChange={onFlangeAxisChange} onFlangeTargetChange={onFlangeTargetChange} onFlangeDirection={onFlangeDirection} onCameraTcpPose={onCameraTcpPose} onNotice={onNotice} onViewPointCloud={setPointCloudOperationId} selectedPoint={selectedPoint} snapTarget={snapTarget} />)}</section>
      </> : <>
        <div className="process-detail-identity"><CirclePlay size={19} /><div><strong>{task.name}</strong><span>{task.workpieceIds?.length || 0} 个零件 · {taskStatus(process, task)}</span></div></div>
        <section><div className="process-section-title"><strong>任务状态</strong><span>{taskStatus(process, task)}</span></div><label className="process-field">任务名称<input value={task.name} onChange={event => update({ tasks: updateItem(tasks, task.id, { name: event.target.value }) })} /></label><div className="process-status-list">{operations.map(operation => <div key={operation.id}><span>{operation.name}</span><strong>{stateOf(operation, process.station)}</strong></div>)}{!operations.length && <p className="process-help">选择零件后添加工序。</p>}</div><button className="process-cycle-button" onClick={() => setCycleTaskId(task.id)}><Clock3 size={15} /> 节拍分析</button></section>
        <section><div className="process-section-title"><strong>状态机与信号</strong><span>{process.station.state}</span></div><div className="process-signals"><span>START <b className={signals.start ? 'on' : ''}>{Number(signals.start)}</b></span><span>CUT <b className={signals.cutting ? 'on' : ''}>{Number(signals.cutting)}</b></span><span>HANDLE <b className={signals.handling ? 'on' : ''}>{Number(signals.handling)}</b></span><span>LOCK <b className={signals.lock ? 'on' : ''}>{Number(signals.lock)}</b></span></div><p className="process-help">{signals.zones.length ? `已锁定区域：${signals.zones.join('、')}` : '当前没有区域锁。'} 不同区域且不同机器人可并行。</p><div className="process-actions"><button className="process-primary" disabled={!executable.length} onClick={start}>{process.station.state === 'running' ? <Pause size={14} /> : <CirclePlay size={14} />}{process.station.state === 'running' ? '暂停' : process.station.state === 'paused' ? '继续' : '启动'}</button><button onClick={() => update({ station: resetStation() })}>复位</button></div></section>
        <section><div className="process-section-title"><strong>过程监控</strong><span>MONITOR</span></div><ProcessMonitor process={process} operations={operations} onViewPointCloud={setPointCloudOperationId} /></section>
      </>}
    </div>}
  </aside>{cycleTask && <CycleAnalysisDialog task={cycleTask} process={process} instances={scene.instances} assets={assets} onClose={() => setCycleTaskId(null)} />}{pointCloudOperation && process.trajectories?.[pointCloudOperation.id]?.cameraResult?.pose && <PointCloudDialog task={pointCloudTask} workpiece={pointCloudWorkpiece} operation={pointCloudOperation} trajectory={process.trajectories[pointCloudOperation.id]} point={pointCloudPoint} result={process.trajectories[pointCloudOperation.id].cameraResult} onClose={() => setPointCloudOperationId(null)} />}{collisionDialogOpen && <div className="modal-backdrop" onClick={() => onCloseCollision?.(false)}><div className="collision-dialog" role="dialog" aria-modal="true" aria-labelledby="collision-dialog-title" onClick={event => event.stopPropagation()}><div className="modal-header"><div><small>COLLISION DETECTION</small><h2 id="collision-dialog-title">碰撞检测设置</h2></div><button className="icon-button" type="button" aria-label="关闭碰撞检测设置" onClick={() => onCloseCollision?.(false)}><X size={18} /></button></div><div className="collision-legend"><span><i className="scene" />蓝色 · 场景网格膨胀区</span><span><i className="tool" />红色 · 工具头膨胀区</span></div><label className="process-field">场景网格膨胀 / mm<input type="number" min="0" max="100" step="1" value={collision.sceneInflationMm} onChange={event => update({ collision: { ...collision, sceneInflationMm: Math.max(0, Math.min(100, Number(event.target.value) || 0)) } })} /><small>范围 0–100 mm</small></label><label className="process-field">工具头膨胀 / mm<input type="number" min="0" max="100" step="1" value={collision.toolInflationMm} onChange={event => update({ collision: { ...collision, toolInflationMm: Math.max(0, Math.min(100, Number(event.target.value) || 0)) } })} /><small>范围 0–100 mm</small></label><label className="process-field">最近距离预警 / mm<input type="number" min="0" max="2000" step="1" value={collision.warningDistanceMm} onChange={event => update({ collision: { ...collision, warningDistanceMm: Math.max(0, Math.min(2000, Number(event.target.value) || 0)) } })} /><small>工具头与最近碰撞区域之间的距离</small></label><div className="collision-toggles"><button type="button" className={collision.showCollision ? 'active' : ''} onClick={() => update({ collision: { ...collision, showCollision: !collision.showCollision } })}><span>显示碰撞膨胀区</span><b>{collision.showCollision ? '开' : '关'}</b></button><button type="button" className={collision.showDistance ? 'active' : ''} onClick={() => update({ collision: { ...collision, showDistance: !collision.showDistance } })}><span>显示距离连线</span><b>{collision.showDistance ? '开' : '关'}</b></button></div><p className="process-help">距离连线连接工具头与最近的膨胀碰撞区域，绿色表示安全，橙色表示进入预警距离，红色表示已交叠。</p><div className="modal-actions"><button className="ghost-button" type="button" onClick={() => onCloseCollision?.(false)}>关闭</button></div></div></div>}</>;
}
