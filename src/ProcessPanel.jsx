import { processThresholdFields } from './processThresholds.js';
import { processStrategyPoseDefaults } from './processStrategyRegistry.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Box, ChevronDown, ChevronRight, CircleDot, CirclePlay, Clock3, Diamond, Eye, EyeOff, Magnet, Pause, Plus, ScanLine, Trash2, Upload, X } from 'lucide-react';
import { CycleAnalysisDialog } from './CycleAnalysisDialog.jsx';
import { PointCloudDialog } from './PointCloudDialog.jsx';
import { allOperationPoints, applyProcessUpdate, availableTcpTools, cameraSettings, canUseOperationAsPredecessor, collisionSettings, defaultCameraSettings, defaultCuttingPoseLimits, defaultHandlingFlangeTiltDeg, editablePointField, emptyProcess, flangeAxisSign, isFixedCamera, nextHandlingPickup, operationPoints, operationZone, orderOperationsByDependency, processSettings, processStrategies, processTasks, processTrajectoryVersion, removeProcessItem, resetStation, scheduleStation, selectedOperations, setOperationGroupSpeed, stationSignals } from './processSimulation.js';
import { ProcessMonitor } from './ProcessMonitor.jsx';
import { externalAxesForRobot, fixedCameraTcpTools, operationAllowsAxis, preferredTcpTool, robotSystemForOperation, sceneRobotSystems } from './robotSystems.js';
import { destinationForZone, markerCapacities, markerZones, nextDestination, nextLoadingPlacement } from '../markerZone.js';
import { createZoneWorkflow } from './zoneWorkflow.js';
import { applyWorkflowToProcess } from './workflowMapping.js';
import { flangePlanningOrientation, tcpPlanningOrientation } from './planningOrientation.js';
import { ProcessButton } from './ProcessUi.jsx';
import { prepareCopiedFixtureOperations } from './fixtureFlip.js';
import { copyProcessItems } from './processCopy.js';
import { CuttingImportDialog } from './CuttingImportDialog.jsx';

const updateItem = (items, id, patch) => items.map(item => item.id === id ? { ...item, ...patch } : item);
const stateOf = (operation, station, process, executableIds) => {
  if (operation.workflowNodeId && (process.workflowsByWorkpiece?.[operation.workpieceId] || process.workflow)?.nodes?.length && !executableIds.has(operation.id)) {
    const waitingForCamera = process.workflow?.nodes?.some(node => node.data?.type === 'decision' && process.operations.some(item => item.workpieceId === operation.workpieceId && item.workflowNodeId === node.data.sourceId && !process.trajectories?.[item.id]?.cameraResult));
    return waitingForCamera ? '待分支' : '已跳过';
  }
  return station.completed?.includes(operation.id) ? '已完成' : station.active?.includes(operation.id) ? station.state === 'paused' ? '已暂停' : '执行中' : station.waiting?.includes(operation.id) ? station.waitingReasons?.[operation.id]?.includes('已满') ? '等待空位' : '等待资源' : '待执行';
};
const operationsFor = (process, task, part) => process.operations.filter(operation => part ? operation.workpieceId === part.id : operation.taskId === task.id || task.id === 'legacy' && !operation.taskId);
const taskStatus = (process, task, executableIds, part) => {
  if (!part && task.enabled === false) return '未勾选';
  const operations = operationsFor(process, task, part).filter(operation => executableIds.has(operation.id));
  if (!operations.length) return '未配置';
  if (operations.every(operation => process.station.completed?.includes(operation.id))) return '已完成';
  if (operations.some(operation => process.station.active?.includes(operation.id))) return process.station.state === 'paused' ? '已暂停' : '执行中';
  return '待执行';
};

function VectorInput({ label, value, onChange, axes = ['X', 'Y', 'Z'], unit = 'mm', factor = 1000, step = 1, precision = 0 }) {
  return <div className="process-vector"><span>{label} / {unit}</span><div>{axes.map((axis, index) => <label key={axis}>{axis}<input type="number" step={step} aria-label={`${label} ${axis}`} value={Number(((value?.[index] || 0) * factor).toFixed(precision))} onChange={event => onChange((value || [0, 0, 0]).map((entry, at) => at === index ? Number(event.target.value) / factor : entry))} /></label>)}</div></div>;
}

function WorkpiecePositionEditor({ part, disabled, onMove }) {
  const [position, setPosition] = useState(part.position);
  useEffect(() => setPosition(part.position), [part.id, part.position]);
  return <fieldset className="process-position-editor" disabled={disabled}><VectorInput label="场景位置" value={position} precision={2} onChange={setPosition} /><button className="ghost-button" disabled={position.every((value, axis) => value === part.position[axis])} onClick={() => onMove(part.id, position)}>调整位置</button><p className="process-help">可拖动视口中的 XYZ 坐标轴调整位置。确认调整后需重新规划工艺路径。</p></fieldset>;
}

export function ProcessTaskTree({ scene, pinnedPaths, onTogglePath, assets = [], selection, onSelect, onChange, onNotice, onItemDeleted, onExportWorkpiece, initialParts, startPositions, zoneCenter = zone => zone.position }) {
  const process = scene.process || emptyProcess();
  const executable = useMemo(() => selectedOperations(process), [process]);
  const executableIds = useMemo(() => new Set(executable.map(operation => operation.id)), [executable]);
  const tasks = processTasks(process);
  const [collapsed, setCollapsed] = useState(new Set());
  const [pendingDelete, setPendingDelete] = useState(null);
  const [importDraft, setImportDraft] = useState(null);
  const [batchCopy, setBatchCopy] = useState(null);
  const [contextMenu, setContextMenu] = useState(null);
  const [width, setWidth] = useState(null);
  const panelRef = useRef(null);
  const drag = useRef(null);
  useEffect(() => { setImportDraft(null); setBatchCopy(null); setContextMenu(null); }, [scene.id]);
  const openMenu = (event, item) => {
    event.preventDefault();
    const target = event.target.closest('[role="treeitem"]') || event.currentTarget.querySelector('[role="treeitem"]');
    const rect = target.getBoundingClientRect();
    onSelect({ type: item.type, id: item.id });
    setContextMenu({ ...item, target, x: event.clientX || rect.left, y: event.clientY || rect.bottom });
  };
  const menuKey = (event, item) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openMenu(event, item);
  };
  const closeMenu = () => {
    contextMenu?.target.focus();
    setContextMenu(null);
  };
  const resize = value => setWidth(Math.min(Math.max(value, 190), Math.max(190, panelRef.current.parentElement.clientWidth * 0.44)));
  const startResize = event => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, width: panelRef.current.getBoundingClientRect().width };
  };
  const moveResize = event => {
    if (drag.current) resize(drag.current.width + event.clientX - drag.current.x);
  };
  const resizeKey = event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    resize(panelRef.current.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? -16 : 16));
  };
  const copy = (item, options) => {
    try {
      const result = copyProcessItems({ ...scene, process }, item, { initialParts, startPositions, centerFor: zoneCenter, ...options });
      onChange(prepareCopiedFixtureOperations(result.process, scene.instances));
      onSelect(result.selection);
      onItemDeleted?.();
      setBatchCopy(null);
    } catch (error) { onNotice(error.message); }
  };
  const copyingDisabled = ['running', 'paused'].includes(process.station?.state);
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

  const importDxf = event => {
    const files = [...event.target.files];
    if (files.length) setImportDraft({ files, taskId: selectedTask?.id || crypto.randomUUID().slice(0, 8) });
    event.target.value = '';
  };
  const confirmImport = imported => {
    try {
      const taskId = tasks.some(task => task.id === importDraft.taskId) ? importDraft.taskId : selectedTask?.id || importDraft.taskId;
      let pendingProcess = process;
      for (const workpiece of imported) {
        const existing = processTasks(pendingProcess);
        const nextTasks = existing.length ? existing.map(task => task.id === taskId ? { ...task, workpieceIds: [...(task.workpieceIds || []), workpiece.id] } : task) : [{ id: taskId, name: '任务 1', workpieceIds: [workpiece.id] }];
        const placed = nextLoadingPlacement(scene, pendingProcess, workpiece, zoneCenter);
        const next = { ...pendingProcess, tasks: nextTasks, workpieces: [...pendingProcess.workpieces, placed] };
        if (pendingProcess.workflow?.nodes?.length) pendingProcess = applyWorkflowToProcess({ ...scene, process: next }, assets, pendingProcess.workflow, [placed.id]);
        else {
          const workflow = createZoneWorkflow(scene, pendingProcess, placed, taskId, assets, zoneCenter);
          pendingProcess = { ...next, operations: [...pendingProcess.operations, ...workflow], station: resetStation() };
        }
      }
      onChange(pendingProcess);
      onSelect({ type: 'part', id: imported.at(-1).id });
      setImportDraft(null);
    } catch (error) { onNotice(error.message); }
  };

  return <><aside className="process-tree-panel" ref={panelRef} style={width === null ? undefined : { '--process-tree-width': `${width}px` }}>
    <div className="process-panel-heading"><div><strong>任务层级</strong><small>TASK HIERARCHY</small></div><button className="process-icon-button" onClick={addTask} title="新建任务" aria-label="新建任务"><Plus size={17} /></button></div>
    <div className="process-tree-tools"><button onClick={addTask}><Plus size={14} /> 新建任务</button><label><Upload size={14} /> 导入零件<input type="file" accept=".dxf" multiple onChange={importDxf} /></label></div>
    <div className="process-tree" role="tree" aria-label="工艺任务与零件">
      {tasks.length === 0 && <div className="process-tree-empty">先新建任务，或导入 DXF 零件开始。</div>}
      {tasks.map(task => {
        const parts = (task.workpieceIds || []).map(id => process.workpieces.find(item => item.id === id)).filter(Boolean);
        const open = !collapsed.has(task.id);
        const taskVisible = task.visible !== false;
        return <div className="process-tree-group" key={task.id}>
          <div className={`process-tree-row task ${selection?.type === 'task' && selection.id === task.id ? 'selected' : ''}`} onContextMenu={event => openMenu(event, { type: 'task', id: task.id, name: task.name })} onKeyDown={event => menuKey(event, { type: 'task', id: task.id, name: task.name })}>
            <button className="process-tree-caret" onClick={() => setCollapsed(current => { const next = new Set(current); if (next.has(task.id)) next.delete(task.id); else next.add(task.id); return next; })} aria-label={open ? '收起任务' : '展开任务'}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
            <input className="process-tree-check" type="checkbox" aria-label={`执行任务 ${task.name}`} checked={task.enabled !== false} onChange={event => onChange(current => ({ ...current, tasks: processTasks(current).map(item => item.id === task.id ? { ...item, enabled: event.target.checked } : item), station: resetStation() }))} />
            <button className="process-tree-label" role="treeitem" aria-selected={selection?.type === 'task' && selection.id === task.id} onClick={() => onSelect({ type: 'task', id: task.id })}><strong>{task.name}</strong><span className="process-state">{taskStatus(process, task, executableIds)}</span><span className="process-tree-count">{parts.length}</span></button>
            <button className="process-tree-visibility" title={`${taskVisible ? '隐藏' : '显示'}任务 ${task.name}`} aria-label={`${taskVisible ? '隐藏' : '显示'}任务 ${task.name}`} aria-pressed={taskVisible} onClick={() => onChange(current => ({ ...current, tasks: processTasks(current).map(item => item.id === task.id ? { ...item, visible: !taskVisible } : item) }))}>{taskVisible ? <Eye size={14} /> : <EyeOff size={14} />}</button>
            <button className="process-tree-delete" title={`删除任务 ${task.name}`} aria-label={`删除任务 ${task.name}`} onClick={() => setPendingDelete({ type: 'task', id: task.id, name: task.name })}><Trash2 size={13} /></button>
          </div>
          {open && <div role="group">{parts.map(part => <div className={`process-tree-row part ${selection?.type === 'part' && selection.id === part.id ? 'selected' : ''}`} key={part.id} onContextMenu={event => openMenu(event, { type: 'part', id: part.id, name: part.name })} onKeyDown={event => menuKey(event, { type: 'part', id: part.id, name: part.name })}>
            <button className="process-tree-part-label" role="treeitem" aria-selected={selection?.type === 'part' && selection.id === part.id} onClick={() => onSelect({ type: 'part', id: part.id })}><span className="process-tree-branch" /><Box size={14} /><span className="process-tree-name" title={part.name}>{part.name}</span><span className={`process-state ${operationsFor(process, task, part).some(operation => process.station.active?.includes(operation.id)) ? 'running' : ''}`}>{taskStatus(process, task, executableIds, part)}</span></button>
            <button className="process-tree-visibility" title={`${part.visible === false ? '显示' : '隐藏'}零件 ${part.name}`} aria-label={`${part.visible === false ? '显示' : '隐藏'}零件 ${part.name}`} aria-pressed={part.visible !== false} onClick={() => onChange(current => ({ ...current, workpieces: updateItem(current.workpieces, part.id, { visible: part.visible === false }) }))}>{part.visible === false ? <EyeOff size={14} /> : <Eye size={14} />}</button>
            <button className="process-tree-delete" title={`删除零件 ${part.name}`} aria-label={`删除零件 ${part.name}`} onClick={() => setPendingDelete({ type: 'part', id: part.id, name: part.name })}><Trash2 size={13} /></button>
          </div>)}{parts.length === 0 && <div className="process-tree-placeholder">此任务还没有零件</div>}</div>}
        </div>;
      })}
    </div>
    <div className="process-tree-footer"><span>{tasks.length} 个任务</span><span>{process.workpieces.length} 个零件</span></div>
    <div className="process-tree-resizer" role="separator" aria-label="调整任务侧栏宽度" aria-orientation="vertical" aria-valuemin={190} aria-valuemax={Math.max(190, Math.floor((panelRef.current?.parentElement.clientWidth || 640) * 0.44))} aria-valuenow={Math.round(width ?? panelRef.current?.getBoundingClientRect().width ?? 280)} tabIndex={0} onPointerDown={startResize} onPointerMove={moveResize} onLostPointerCapture={() => { drag.current = null; }} onKeyDown={resizeKey} />
  </aside>{contextMenu && <div className="tcp-context-backdrop" onClick={closeMenu} onContextMenu={event => { event.preventDefault(); closeMenu(); }}>
    <div className="tcp-context-menu process-tree-menu" role="menu" aria-label={contextMenu.type === 'task' ? '任务操作' : '零件操作'} style={{ left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 216)), top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - (contextMenu.type === 'part' ? 196 : 50))) }} onClick={event => event.stopPropagation()} onKeyDown={event => {
      if (event.key === 'Escape') closeMenu();
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const items = [...event.currentTarget.querySelectorAll('button:enabled')];
        const index = items.indexOf(document.activeElement);
        items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
      }
    }}>
      <button type="button" role="menuitem" autoFocus={!copyingDisabled} disabled={copyingDisabled} onClick={() => { closeMenu(); copy(contextMenu, contextMenu.type === 'task' ? { stack: false } : undefined); }}>{contextMenu.type === 'task' ? '复制任务' : '复制零件并码垛'}</button>
      {contextMenu.type === 'part' && <>
        <button type="button" role="menuitemcheckbox" aria-checked={pinnedPaths.has(contextMenu.id)} onClick={() => { closeMenu(); onTogglePath(contextMenu.id); }}>
          始终显示此零件路径
          <input type="checkbox" tabIndex={-1} aria-hidden="true" checked={pinnedPaths.has(contextMenu.id)} readOnly />
        </button>
        <button type="button" role="menuitem" disabled={copyingDisabled} onClick={() => { closeMenu(); setBatchCopy({ ...contextMenu, count: 2, stack: true }); }}>批量复制零件</button>
        <button type="button" role="menuitem" autoFocus={copyingDisabled} onClick={() => { closeMenu(); onExportWorkpiece(contextMenu.id); }}>导出工件</button>
        <button type="button" role="menuitem" onClick={() => { closeMenu(); onExportWorkpiece(null); }}>导出全部工件数据</button>
      </>}
    </div>
  </div>}{importDraft && <CuttingImportDialog key={scene.id} files={importDraft.files} onConfirm={confirmImport} onClose={() => setImportDraft(null)} />}{batchCopy && <div className="modal-backdrop" onClick={() => setBatchCopy(null)}>
      <form className="delete-modal" role="dialog" aria-modal="true" aria-labelledby="batch-copy-title" onClick={event => event.stopPropagation()} onSubmit={event => { event.preventDefault(); copy(batchCopy, { count: Number(batchCopy.count), stack: batchCopy.stack }); }}>
        <div className="modal-header"><h2 id="batch-copy-title">批量复制零件</h2><button type="button" className="icon-button" aria-label="关闭批量复制" onClick={() => setBatchCopy(null)}><X size={18} /></button></div>
        <p>{batchCopy.name}</p>
        <label className="process-field">复制数量<input type="number" min="1" max="100" step="1" required value={batchCopy.count} onChange={event => setBatchCopy({ ...batchCopy, count: event.target.value })} /></label>
        <label className="process-check"><input type="checkbox" checked={batchCopy.stack} onChange={event => setBatchCopy({ ...batchCopy, stack: event.target.checked })} />码垛</label>
        <div className="modal-actions"><button type="button" className="ghost-button" onClick={() => setBatchCopy(null)}>取消</button><button type="submit" className="ghost-button" disabled={copyingDisabled}>复制</button></div>
      </form>
    </div>}{pendingDelete && <div className="modal-backdrop" onClick={() => setPendingDelete(null)}><div className="delete-modal" role="dialog" aria-modal="true" aria-label={`删除${pendingDelete.type === 'task' ? '任务' : '零件'}`} onClick={event => event.stopPropagation()}><div className="modal-header"><div><small>PROCESS SIMULATION</small><h2>删除{pendingDelete.type === 'task' ? '任务' : '零件'}</h2></div><button className="icon-button" aria-label="取消删除" onClick={() => setPendingDelete(null)}><X size={18} /></button></div><p>确定删除「{pendingDelete.name}」？{pendingDelete.type === 'task' ? '任务中的零件和关联工序将一并删除。' : '关联工序和已规划轨迹将一并清理。'}</p><div className="modal-actions"><button className="ghost-button" onClick={() => setPendingDelete(null)}>取消</button><button className="danger-confirm" onClick={confirmDelete}>删除</button></div></div></div>}</>;
}

function OperationEditor({ operation, process, executableIds, scene, assets, onChange, onChooseSnap, onAlignTcp, onCameraTcpPose, onNotice, onViewPointCloud, selectedPoint, onSelectPoint, pointIK, snapTarget, zoneCenter, view = 'flow' }) {
  const [open, setOpen] = useState(false);
  const selectedRow = useRef(null);
  useEffect(() => { if (selectedPoint?.operationId === operation.id) setOpen(true); }, [selectedPoint, operation.id]);
  useEffect(() => {
    if (!open || selectedPoint?.operationId !== operation.id) return;
    const frame = requestAnimationFrame(() => selectedRow.current?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [open, selectedPoint, operation.id, view, pointIK?.loading]);
  const camera = cameraSettings(operation);
  const cameraTcpOrientation = tcpPlanningOrientation(operation);
  const cameraResult = process.trajectories?.[operation.id]?.cameraResult?.pose ? process.trajectories[operation.id].cameraResult : null;
  const robots = sceneRobotSystems(scene.instances, assets);
  const fixedCameraTools = fixedCameraTcpTools(scene.instances, assets);
  const fixedPose = isFixedCamera(operation) ? onCameraTcpPose(operation) : null;
  const system = robotSystemForOperation(operation, scene.instances, assets);
  const externalAxes = externalAxesForRobot(scene.instances, assets, system);
  const tcpTools = system ? availableTcpTools(scene.instances, operation.robotId, system).filter(tool => operation.type !== 'camera' || tool.kind === 'camera') : [];
  const { points, pointError } = useMemo(() => {
    try { return { points: operation.type === 'cutting' ? allOperationPoints(operation, process) : operationPoints(operation, process), pointError: '' }; }
    catch (error) { return { points: [], pointError: error.message }; }
  }, [operation, process.operations, process.workpieces, process.trajectories, process.tasks, process.workflow, process.workflowsByWorkpiece, process.station?.completed]);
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
  return <div className="process-operation"><div className="process-operation-head"><button onClick={() => setOpen(!open)}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{operation.name}</button><small className="process-operation-type">{processStrategies[operation.type]?.label || operation.type}</small>{operation.interferenceZoneId && <small className="process-operation-lock">干涉区</small>}<span>{stateOf(operation, process.station, process, executableIds)}</span>{view === 'flow' && <button aria-label={`删除 ${operation.name}`} onClick={() => onChange({ operations: process.operations.filter(item => item.id !== operation.id) })}><Trash2 size={14} /></button>}</div>{open && <div className="process-operation-body">
    {view === 'flow' && <>
    <label className="process-field">工序名称<input value={operation.name} onChange={event => patch({ name: event.target.value })} /></label>
    {operation.type === 'camera' && <label className="process-field">相机安装方式<select value={camera.mount} onChange={event => changeCameraMount(event.target.value)}><option value="inhand">In-hand · 机器人末端</option><option value="tohand">To-hand · 固定相机</option></select></label>}
    {isFixedCamera(operation) && <><label className="process-field">场景相机 TCP<select value={operation.camera?.fixedInstanceId && operation.camera?.fixedTcpToolId ? `${operation.camera.fixedInstanceId}:${operation.camera.fixedTcpToolId}` : ''} onChange={event => { const tool = fixedCameraTools.find(item => `${item.instanceId}:${item.id}` === event.target.value); bindFixedCamera(tool); }}><option value="">请选择场景搭建中创建的相机 TCP</option>{fixedCameraTools.map(tool => <option key={`${tool.instanceId}:${tool.id}`} value={`${tool.instanceId}:${tool.id}`}>{tool.instanceName} / {tool.name}</option>)}</select></label>{!fixedCameraTools.length && <p className="process-help">请先在场景搭建中为固定相机组件创建“虚拟相机”TCP。</p>}{operation.camera?.fixedTcpToolId && !fixedPose && <p className="process-help">绑定的相机 TCP 尚未加载或已失效；请检查场景组件和绑定部件。</p>}</>}
    {!isFixedCamera(operation) && <label className="process-field">执行机器人系统<select value={system ? `${system.instanceId}:${system.id}` : ''} onChange={event => { const selected = robots.find(robot => `${robot.instanceId}:${robot.id}` === event.target.value); const tools = selected ? availableTcpTools(scene.instances, selected.instanceId, selected).filter(tool => operation.type !== 'camera' || tool.kind === 'camera') : []; patch({ robotId: selected?.instanceId || '', robotSystemId: selected?.id || '', tcpToolId: preferredTcpTool(tools, { type: operation.type === 'waiting' ? 'handling' : operation.type })?.id || '' }); }}><option value="">请选择机器人</option>{robots.map(robot => <option key={`${robot.instanceId}:${robot.id}`} value={`${robot.instanceId}:${robot.id}`}>{robot.label}{robot.externalJointNames?.length ? ` · ${robot.externalJointNames.length} 外部轴` : ''}</option>)}</select></label>}
    {system && !isFixedCamera(operation) && <label className="process-field">附加轴规划<select value={operation.useExternalAxes ? 'yes' : 'no'} onChange={event => patch({ useExternalAxes: event.target.value === 'yes' })}><option value="no">关闭 · 底座固定</option><option value="yes">启用 · 使用上游外部轴</option></select></label>}
    {system && !isFixedCamera(operation) && <label className="process-field">TCP Tool<select value={operation.tcpToolId || ''} onChange={event => patch({ tcpToolId: event.target.value })}><option value="">{operation.type === 'camera' ? '请选择末端相机 TCP' : tcpTools.length ? '按工艺类型自动选择' : '未配置 · 使用法兰原点'}</option>{tcpTools.map(tool => <option key={`${tool.instanceId}:${tool.id}`} value={tool.id}>{tool.name} · {processStrategies[tool.kind]?.label || tool.kind || '通用'}</option>)}</select></label>}
    {system && operation.type !== 'camera' && tcpTools.length > 0 && <div className="process-actions"><button onClick={() => onAlignTcp(operation)}>将 TCP +Z 对齐法兰面正方向</button></div>}
    {system && !tcpTools.length && !isFixedCamera(operation) && <p className="process-help">{operation.type === 'camera' ? '请先在场景搭建中为机器人末端工具设置“虚拟相机”TCP。' : '请在场景搭建中右键末端工具设置 TCP Tool；未配置时仅使用法兰原点。'}</p>}
    <label className="process-field">干涉区标记<select value={operation.interferenceZoneId || ''} onChange={event => patch({ interferenceZoneId: event.target.value || null })}><option value="">不绑定干涉区</option>{markerZones(scene, 'interference').map(zone => <option key={zone.id} value={zone.id}>{zone.name}</option>)}</select></label>
    <label className="process-field">其他资源锁<input value={operation.zone && operation.zone !== 'shared' ? operation.zone : ''} placeholder="可选：普通资源名称" onChange={event => patch({ zone: event.target.value })} /></label>
    <label className="process-field">{operation.type === 'handling' ? '前步工序 · 切割后下料' : '前置工序'}<select value={operation.dependsOn || ''} onChange={event => onChange({ operations: orderOperationsByDependency(updateItem(process.operations, operation.id, { dependsOn: event.target.value, ...(operation.dependsOnIds ? { dependsOnIds: event.target.value ? [event.target.value] : [] } : {}) })) })}><option value="">无 · 资源空闲时开始</option>{process.operations.filter(item => canUseOperationAsPredecessor(process.operations, operation.id, item.id)).map(item => <option key={item.id} value={item.id}>{processStrategies[item.type]?.label || item.type} · {item.name}{item.workpieceId === operation.workpieceId ? '（当前零件）' : ''}</option>)}</select></label>
    {operation.type !== 'camera' && <label className="process-field">安全高度 / mm<input type="number" min="1" value={operation.safeHeightMm} onChange={event => patch({ safeHeightMm: Number(event.target.value) })} /></label>}
    {operation.type === 'waiting' && <><VectorInput label="等待点 TCP 偏移" factor={1000} unit="mm" value={(operation.tcpOffsetMm || [0, 0, 800]).map(value => value / 1000)} onChange={value => patch({ tcpOffsetMm: value.map(item => item * 1000) })} />{externalAxes.map(axis => <label className="process-field" key={axis.key}>{axis.label} 偏移 / {axis.unit}<input type="number" value={operation.externalAxisOffsets?.[axis.key] ?? operation.externalAxisOffsets?.[axis.name] ?? 0} onChange={event => patch({ externalAxisOffsets: { ...(operation.externalAxisOffsets || {}), [axis.key]: Number(event.target.value) || 0 } })} /></label>)}<p className="process-help">等待点 = 前置工序 retract/retreat 点 + XYZ 偏移（默认 0, 0, +800 mm）；外部轴 = retract 轴值 + 偏移（默认 0）。</p></>}
    <div className="process-threshold-settings">
      <div className="process-section-title"><strong>工艺阈值限制</strong></div>
      {processThresholdFields.filter(field => field.type !== 'checkbox').map(field => <label className="process-field" key={field.key}>
        {field.label} / {field.unit}
        <input type="number" min={field.min} max={field.max} step="any" value={operation[field.key] ?? processStrategyPoseDefaults(operation.type)[field.key] ?? field.default} onChange={event => patch({ [field.key]: Math.max(field.min, Math.min(field.max, Number(event.target.value))) })} />
      </label>)}
    </div>
    {operation.type === 'camera' && <div className="process-camera-settings"><div className="process-section-title"><strong>虚拟相机参数</strong><span>TCP +Z 为成像方向</span></div><label className="process-field">成像类型<select value={camera.imagingType} onChange={event => patch({ camera: { ...operation.camera, imagingType: event.target.value } })}><option value="structured-light">3D 结构光 · 锥体</option><option value="line-laser">线激光 · 三角片</option></select></label><div className="process-camera-density"><span>点云采样密度 / %</span><div><input type="range" min="300" max="1200" step="10" value={camera.densityPercent} aria-label="点云采样密度" onChange={event => patch({ camera: { ...operation.camera, densityPercent: Number(event.target.value) } })} /><input type="number" min="300" max="1200" step="10" value={camera.densityPercent} aria-label="点云采样密度百分比" onChange={event => patch({ camera: { ...operation.camera, densityPercent: Math.max(300, Math.min(1200, Number(event.target.value) || 300)) } })} /><span>%</span></div></div>{isFixedCamera(operation) ? <div className="process-camera-tcp-pose"><div><span>场景 TCP 位置 XYZ</span><code>{fixedPose ? fixedPose.position.map(value => (value * 1000).toFixed(1)).join(', ') + ' mm' : '等待绑定'}</code></div><div><span>场景 TCP 姿态 ABC</span><code>{fixedPose ? fixedPose.rotation.map(value => (value * 180 / Math.PI).toFixed(1)).join(', ') + '°' : '等待绑定'}</code></div></div> : <><VectorInput label="拍照目标 TCP" value={operation.camera?.position || points[0]?.position} onChange={position => patch({ camera: { ...operation.camera, position } })} /><VectorInput label="目标姿态" axes={['A', 'B', 'C']} unit="°" factor={180 / Math.PI} step={1} precision={1} value={operation.camera?.rotation || new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(points[0]?.tcpQuaternion || [0, 0, 0, 1]), 'ZYX').toArray().slice(0, 3)} onChange={rotation => patch({ camera: { ...operation.camera, rotation } })} /></>}<label className="process-field">有效距离 / mm<input type="number" min="0" placeholder="自动至地面" title="留空自动覆盖至地面，输入正数指定距离" value={camera.rangeMm || ''} onChange={event => patch({ camera: { ...operation.camera, rangeMm: Number(event.target.value) } })} /></label><label className="process-field">工作距离 / mm<input type="number" min="1" value={camera.distanceMm} onChange={event => patch({ camera: { ...operation.camera, distanceMm: Number(event.target.value) } })} /></label><label className="process-field">{camera.imagingType === 'line-laser' ? '线扇角' : '视锥角'} / °<input type="number" min="1" max="150" value={camera.imagingType === 'line-laser' ? camera.lineWidthDeg : camera.fovDeg} onChange={event => patch({ camera: { ...operation.camera, [camera.imagingType === 'line-laser' ? 'lineWidthDeg' : 'fovDeg']: Number(event.target.value) } })} /></label><label className="process-field">拍照时长 / ms<input type="number" min="1" value={camera.photoMs} onChange={event => patch({ camera: { ...operation.camera, photoMs: Number(event.target.value) } })} /></label><label className="process-field">计算等待 / ms<input type="number" min="1" value={camera.computeMs} onChange={event => patch({ camera: { ...operation.camera, computeMs: Number(event.target.value) } })} /></label><div className="process-camera-roi"><strong>ROI / 视野百分比</strong>{['左', '下', '右', '上'].map((label, index) => <label key={label}>{label}<input type="number" min="-100" max="100" value={Math.round(camera.roi[index] * 100)} onChange={event => patch({ camera: { ...operation.camera, roi: camera.roi.map((value, at) => at === index ? Number(event.target.value) / 100 : value) } })} /></label>)}</div><p className="process-help">规划后从视锥和 ROI 内的所有网格表面采样点云；工件使用橙色高亮，垫块和切割台等其他网格使用蓝灰色。</p>{cameraResult && <p className="process-camera-result">模拟点云：{process.trajectories[operation.id].cameraResult.pointCount} 点 · {process.trajectories[operation.id].cameraResult.width} × {process.trajectories[operation.id].cameraResult.height} 采样</p>}<button className="process-point-cloud-button" disabled={!cameraResult} onClick={() => onViewPointCloud(operation.id)}><ScanLine size={14} /> {cameraResult ? `查看模拟 3D 点云 · ${cameraResult.pointCount} 点` : '规划后查看 3D 点云'}</button></div>}
    {operation.type === 'cutting' && <><p className="process-help">坡口角度、范围与姿态由图纸标注确定；开启轮廓演示时补齐未标注边；关闭后仅执行图纸坡口刀路。工艺库生成安全进出点，平台规划空程。</p><label className="workflow-check-field"><input type="checkbox" checked={operation.includeContourDemo !== false} onChange={event => patch({ includeContourDemo: event.target.checked, disabledPointIndices: [] })} />走轮廓边演示路径</label><label className="process-field">切割高度 / mm<input type="number" min="0.1" max="100" step="0.1" value={operation.cutHeightMm ?? 10} onChange={event => patch({ cutHeightMm: Number(event.target.value) })} /></label><label className="process-field">转角过渡距离 / mm<input type="number" min="0.1" value={operation.transitionLengthMm ?? 20} onChange={event => patch({ transitionLengthMm: Number(event.target.value) })} /></label></>}
    {operation.type === 'handling' && <><label className="process-field">搬运类型<select value={operation.handlingType || (operation.destinationType === 'unloading' ? 'unloading' : 'loading')} onChange={event => { const handlingType = event.target.value; const destinationType = handlingType === 'unloading' ? 'unloading' : 'placement'; const destination = nextDestination(scene, process, process.workpieces.find(item => item.id === operation.workpieceId), destinationType, zoneCenter); patch({ handlingType, destinationType, destinationMode: 'auto', destinationZoneId: destination?.zoneId || null, place: destination?.position || operation.place }); }}><option value="loading">上料</option><option value="unloading">下料</option></select></label><label className="process-field">搬运终点<select value={operation.destinationMode === 'specified' ? operation.destinationZoneId || '' : ''} onChange={event => { const zone = scene.instances.find(item => item.id === event.target.value); const destinationType = (operation.handlingType || 'loading') === 'unloading' ? 'unloading' : 'placement'; const destination = zone && destinationForZone(process, process.workpieces.find(item => item.id === operation.workpieceId), destinationType, zone, zoneCenter); patch(zone ? { destinationMode: 'specified', destinationType, destinationZoneId: zone.id, place: destination.position } : { destinationMode: 'auto' }); }}><option value="">自动轮询{(operation.handlingType || 'loading') === 'unloading' ? '下料区' : '放置区'}</option>{markerZones(scene, (operation.handlingType || 'loading') === 'unloading' ? 'unloading' : 'placement').map(zone => <option key={zone.id} value={zone.id}>{zone.name}</option>)}</select></label></>}
    </>}
    {operation.type === 'camera' && !isFixedCamera(operation) && <div className="process-camera-limits"><strong>TCP 限制范围</strong>{[
      ['tcpToleranceDeg', '成像方向允许误差', operation.tcpToleranceDeg ?? 45, 180],
      ['tcpReferenceAngleDeg', 'TCP +Z 与世界 −Z 的目标夹角', cameraTcpOrientation.angleDeg, 180],
      ['tcpTiltLimitDeg', 'TCP 目标夹角允许偏差', cameraTcpOrientation.toleranceDeg, 360],
    ].map(([key, label, value, maximum]) => <label className="process-field" key={key}>{label} / °<input type="number" min="0" max={maximum} value={value} onChange={event => patch({ [key]: Math.max(0, Math.min(maximum, Number(event.target.value) || 0)) })} /></label>)}<p className="process-help">自动拍照面向工件表面，绕成像轴的旋转自由；指定目标姿态时约束完整姿态。允许偏差设为 360° 可取消 TCP 目标夹角范围限制。</p></div>}
    {view === 'points' && <>
    {pointError && <p className="process-help" role="alert">{pointError}</p>}
    {operation.type === 'cutting' && operation.disabledPointIndices?.length > 0 && <button onClick={() => patch({ disabledPointIndices: [] })}>恢复完整工艺库刀路（清除旧的逐点跳过）</button>}
    {operation.type !== 'camera' && <div className="process-speed-groups"><label>工艺点速度 · mm/s<input type="number" min="0.1" step="1" value={operation.pointSpeedMmS ?? (operation.type === 'cutting' ? 30 : 200)} onChange={event => patch(setOperationGroupSpeed(operation, 'process', event.target.value, points))} /></label><label>过渡点速度 · mm/s<input type="number" min="0.1" step="1" value={operation.travelSpeedMmS ?? operation.pointSpeedMmS ?? (operation.type === 'cutting' ? 30 : 200)} onChange={event => patch(setOperationGroupSpeed(operation, 'travel', event.target.value, points))} /></label></div>}
    <div className="process-point-list">{points.map((point, index) => {
      const field = editablePointField(operation, index);
      const disabled = operation.type === 'cutting' && operation.disabledPointIndices?.includes(point.sourceIndex);
      const selected = selectedPoint?.operationId === operation.id && activeIndices[selectedPoint.index] === point.sourceIndex;
      return <div ref={selected ? selectedRow : null} className={`process-point-row ${disabled ? 'disabled' : ''} ${selected ? 'selected' : ''}`} key={point.sourceIndex}>
        <span className="process-point-name">{operation.type === 'cutting' && point.processSource !== 'cutting-library' && <input type="checkbox" checked={!disabled} aria-label={`启用第 ${point.sourceIndex + 1} 个${point.kind}点`} onChange={event => patch({ disabledPointIndices: event.target.checked ? (operation.disabledPointIndices || []).filter(value => value !== point.sourceIndex) : [...(operation.disabledPointIndices || []), point.sourceIndex] })} />}<button type="button" disabled={disabled} aria-label={`预览第 ${point.sourceIndex + 1} 个工艺点逆解`} onClick={() => onSelectPoint?.({ operationId: operation.id, index: activeIndices.indexOf(point.sourceIndex) })}>{point.sourceIndex + 1}. {point.pointLabel || point.kind}</button></span>
        <input type="number" min="0.1" step="1" value={point.speedMmS} disabled={disabled} aria-label={`${point.kind} 点速度`} onChange={event => patch({ pointSpeeds: { ...operation.pointSpeeds, [point.sourceIndex]: Math.max(0.1, Number(event.target.value)) } })} />
        <code>{point.position.map(value => Math.round(value * 1000)).join(', ')} mm</code>
        {selectedPoint?.operationId === operation.id && activeIndices[selectedPoint.index] === point.sourceIndex && <details className="process-point-ik" open>
          <summary>逆解关节值 · {pointIK?.loading ? '求解中…' : pointIK?.source || '点位预览'}</summary>
          {pointIK?.error && <p role="alert">{pointIK.error}</p>}
          {pointIK?.values && <>
            <p>位置误差 {pointIK.positionErrorMm.toFixed(2)} mm{pointIK.angularErrorDeg !== null && ` · 姿态误差 ${pointIK.angularErrorDeg.toFixed(2)}°`}</p>
            <table><thead><tr><th>关节 / 外部轴</th><th>逆解值</th></tr></thead><tbody>{pointIK.axes.map((axis, i) => <tr key={`${axis.instanceId}:${axis.jointName}`}><td title={axis.jointName}>{axis.jointName.replace(/^.*(?:manipulator_|ExternalAxis_)/, '')}</td><td>{(pointIK.values[i] * (axis.type === 'prismatic' ? 1000 : 180 / Math.PI)).toFixed(2)} {axis.type === 'prismatic' ? 'mm' : '°'}</td></tr>)}</tbody></table>
            {pointIK.collision && <p role="alert">当前单点姿态存在干涉。</p>}
            {pointIK.source === '单点逆解预览' && <p>仅预览此点姿态；整段路径需另行规划验证。</p>}
          </>}
        </details>}
        {field && <><div className="process-point-vector"><VectorInput label={field === 'pickup' ? '抓取点' : '放置点'} value={operation[field]} onChange={position => patch({ [field]: position })} /></div><div className="process-point-snap">{['center', 'edge'].map(anchor => <button className={`process-snap-icon ${snapTarget?.kind === 'point' && snapTarget.operationId === operation.id && snapTarget.index === index && snapTarget.anchor === anchor ? 'active' : ''}`} key={anchor} title={`${point.kind}吸附${anchor === 'center' ? '面心' : '边缘'}`} aria-label={`${point.kind}吸附${anchor === 'center' ? '面心' : '边缘'}`} onClick={() => onChooseSnap({ kind: 'point', operationId: operation.id, index, anchor })}><Magnet size={14} />{anchor === 'center' ? <CircleDot size={12} /> : <Diamond size={12} />}</button>)}</div></>}
      </div>;
    })}</div>
    </>}
  </div>}</div>;
}

export function ProcessInspector({ onPlaybackToggle, scene, assets, selection, selectedPoint, onSelectPoint, pointIK, snapTarget, onMoveWorkpiece, onChange, onNotice, onProcessError, onChooseSnap, onAlignTcp, onFlangeAxisChange, onFlangeTargetChange, onFlangeDirection, onCameraTcpPose, onPlanOperations, onReset, zoneCenter = zone => zone.position, collisionDialogOpen = false, onCloseCollision, loading = false }) {
  const process = scene.process || emptyProcess();
  const executable = useMemo(() => selectedOperations(process), [process]);
  const executableIds = useMemo(() => new Set(executable.map(operation => operation.id)), [executable]);
  const collision = collisionSettings(process);
  const tasks = processTasks(process);
  const [cycleTaskId, setCycleTaskId] = useState(null);
  const [pointCloudOperationId, setPointCloudOperationId] = useState(null);
  const [newOperationType, setNewOperationType] = useState('');
  const [partTab, setPartTab] = useState('attributes');
  const cycleTask = tasks.find(item => item.id === cycleTaskId);
  const pointCloudOperation = process.operations.find(item => item.id === pointCloudOperationId);
  const pointCloudTask = pointCloudOperation && tasks.find(item => item.id === pointCloudOperation.taskId || item.workpieceIds?.includes(pointCloudOperation.workpieceId));
  const pointCloudWorkpiece = process.workpieces.find(item => item.id === pointCloudOperation?.workpieceId);
  const pointCloudPoint = pointCloudOperation && pointCloudWorkpiece ? operationPoints(pointCloudOperation, process)[0] : null;
  const part = selection?.type === 'part' ? process.workpieces.find(item => item.id === selection.id) : null;
  useEffect(() => setPartTab('attributes'), [part?.id]);
  useEffect(() => { if (selectedPoint?.operationId) setPartTab('points'); }, [selectedPoint?.operationId, selectedPoint?.index]);
  const task = part ? tasks.find(item => item.workpieceIds?.includes(part.id)) : tasks.find(item => item.id === selection?.id) || tasks[0];
  const operations = task ? operationsFor(process, task, part) : [];
  useEffect(() => { if (part && selection?.tab === 'flow' && selection.navigationId) setPartTab('flow'); }, [selection?.navigationId]);
  useEffect(() => {
    if (!part || selection?.tab !== 'flow' || !selection.navigationId || partTab !== 'flow') return;
    const frame = window.requestAnimationFrame(() => {
      const index = operations.findIndex(item => item.id === selection.operationId);
      const element = document.querySelectorAll('.process-detail-panel .process-detail-scroll .process-operation')[index];
      element?.scrollIntoView({ block: 'nearest' });
      element?.classList.add('process-operation-log-target');
      window.setTimeout(() => element?.classList.remove('process-operation-log-target'), 2500);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selection?.navigationId, partTab]);
  const plannedExecutable = executable.filter(operation => process.trajectories?.[operation.id]);
  const signals = stationSignals(process);
  const update = patch => onChange(current => applyProcessUpdate(current, patch));
  const addOperation = type => {
    if (!part || !task) return;
    const robots = sceneRobotSystems(scene.instances, assets);
    const matching = robots.map(system => ({ system, tool: preferredTcpTool(availableTcpTools(scene.instances, system.instanceId, system), { type }) })).find(item => item.tool?.kind === type);
    const predecessor = operations.at(-1);
    const inherited = type === 'waiting' && predecessor ? robots.find(robot => `${robot.instanceId}:${robot.id}` === `${predecessor.robotId}:${predecessor.robotSystemId}`) : null;
    const chosen = inherited || matching?.system || (robots.length === 1 ? robots[0] : null);
    const inheritedTools = chosen ? availableTcpTools(scene.instances, chosen.instanceId, chosen) : [];
    const inheritedTool = type === 'waiting' && predecessor ? inheritedTools.find(tool => tool.id === predecessor.tcpToolId) || preferredTcpTool(inheritedTools, predecessor) : null;
    const pickup = type === 'handling' ? nextHandlingPickup(process, part.id) || part.position : part.position;
    const previousHandling = process.operations.some(item => item.type === 'handling' && item.workpieceId === part.id);
    const destinationType = previousHandling ? 'unloading' : 'placement';
    const destination = type === 'handling' ? nextDestination(scene, process, part, destinationType, zoneCenter) : null;
    const settings = processSettings(process, type);
    const operation = { id: crypto.randomUUID().slice(0, 8), taskId: task.id, workpieceId: part.id, type, name: `${processStrategies[type].label} ${operations.length + 1}`, robotId: chosen?.instanceId || '', robotSystemId: chosen?.id || '', tcpToolId: inheritedTool?.id || matching?.tool?.id || '', zone: '', interferenceZoneId: '', dependsOn: predecessor?.id || '', safeHeightMm: type === 'waiting' ? 800 : 100, tcpOffsetMm: type === 'waiting' ? [0, 0, 800] : undefined, externalAxisOffsets: type === 'waiting' ? {} : undefined, useExternalAxes: type === 'waiting' ? true : false, ...(type === 'cutting' ? defaultCuttingPoseLimits : type === 'handling' ? { flangeTiltLimitDeg: defaultHandlingFlangeTiltDeg } : {}), pointSpeedMmS: type === 'cutting' ? 30 : 200, travelSpeedMmS: type === 'cutting' ? 150 : 400, ...settings, pointSpeeds: {}, pickup: [...pickup], place: destination?.position || [pickup[0] + 1, pickup[1], pickup[2]], ...(destination ? { destinationType, destinationZoneId: destination.zoneId } : {}), ...(type === 'camera' ? { camera: { ...defaultCameraSettings, photoMs: settings.photoMs, computeMs: settings.computeMs } } : {}) };
    update({ operations: [...process.operations, operation] });
    setNewOperationType('');
  };

  const plan = async () => {
    if (loading) return;
    try {
      if (!executable.length) throw new Error('请先勾选至少一个有工序的任务');
      const result = await onPlanOperations();
      onChange(current => {
        const planned = result.plannedScene?.process;
        if (planned && (current.operations !== planned.operations || current.workpieces !== planned.workpieces || current.tasks !== planned.tasks)) return current;
        return applyProcessUpdate(current, { trajectories: result.trajectories, station: resetStation() });
      });
    } catch (error) { onNotice(error.message); }
  };

  const start = onPlaybackToggle;

  return <><aside className="process-detail-panel">
    <div className="process-panel-heading process-detail-heading"><div><strong>{part ? part.name : '任务详情'}</strong><small>{part ? task?.name : 'TASK INSPECTOR'}</small></div><div className="process-heading-actions"><ProcessButton disabled={loading || !executable.length || process.station.state === 'running'} onClick={plan}>规划</ProcessButton><ProcessButton variant="primary" disabled={loading || !executable.length} onClick={start}>{process.station.state === 'running' ? <Pause size={14} /> : <CirclePlay size={14} />}{process.station.state === 'running' ? '暂停' : process.station.state === 'paused' ? '继续' : '开始'}</ProcessButton><ProcessButton disabled={loading || !tasks.some(item => item.enabled !== false)} onClick={onReset}>复位</ProcessButton></div></div>
    {part && <div className="process-part-tabs" role="tablist" aria-label="零件详情">{[['attributes', '零件属性'], ['flow', '工艺流程'], ['points', '工艺点位']].map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={partTab === id} className={partTab === id ? 'active' : ''} onClick={() => setPartTab(id)}>{label}</button>)}</div>}
    {!task ? <div className="process-detail-empty">在左侧新建任务或导入零件。</div> : <div className={`process-detail-scroll${part ? '' : ' process-task-details'}`}>
      {part ? <>
        {partTab === 'attributes' && <section><div className="process-info-row"><span>轮廓</span><strong>{part.contours.length} 条</strong></div><div className="process-info-row"><span>尺寸</span><strong>{part.size.map(value => Math.round(value * 1000)).join(' × ')} mm</strong></div><label className="process-field">板厚 / mm<input type="number" min="0.1" max="1000" step="0.1" value={part.thickness * 1000} readOnly={Boolean(part.cuttingSource)} title={part.cuttingSource ? '板厚由工艺库解析；修改板厚请更新原图并重新导入' : undefined} onChange={event => update({ workpieces: updateItem(process.workpieces, part.id, { thickness: Math.max(0.0001, Number(event.target.value) / 1000) }) })} /></label><WorkpiecePositionEditor part={part} disabled={loading || process.station.state === 'running'} onMove={onMoveWorkpiece} /><VectorInput label="场景姿态" axes={['A', 'B', 'C']} unit="°" factor={180 / Math.PI} step={0.1} precision={2} value={part.rotation || [0, 0, 0]} onChange={rotation => update({ workpieces: updateItem(process.workpieces, part.id, { rotation }) })} /><div className="process-point-snap">{['center', 'edge'].map(anchor => <button className={`process-snap-icon ${snapTarget?.kind === 'workpiece' && snapTarget.id === part.id && snapTarget.anchor === anchor ? 'active' : ''}`} key={anchor} title={`零件吸附${anchor === 'center' ? '面心' : '边缘'}`} aria-label={`零件吸附${anchor === 'center' ? '面心' : '边缘'}`} disabled={loading || process.station.state === 'running'} onClick={() => onChooseSnap({ kind: 'workpiece', id: part.id, anchor })}><Magnet size={14} />{anchor === 'center' ? <CircleDot size={12} /> : <Diamond size={12} />}</button>)}</div></section>}
        {partTab === 'flow' && <section><div className="process-add-operation"><select aria-label="新增工艺" value={newOperationType} onChange={event => setNewOperationType(event.target.value)}><option value="">选择工艺类型</option>{Object.entries(processStrategies).map(([type, strategy]) => <option key={type} value={type}>{strategy.label}</option>)}</select><button disabled={!newOperationType} onClick={() => addOperation(newOperationType)}><Plus size={14} /> 新增工艺</button></div>{operations.map(operation => <OperationEditor executableIds={executableIds} key={operation.id} operation={operation} process={process} assets={assets} scene={scene} onChange={update} onChooseSnap={onChooseSnap} onAlignTcp={onAlignTcp} onFlangeAxisChange={onFlangeAxisChange} onFlangeTargetChange={onFlangeTargetChange} onFlangeDirection={onFlangeDirection} onCameraTcpPose={onCameraTcpPose} onNotice={onNotice} onViewPointCloud={setPointCloudOperationId} selectedPoint={selectedPoint} onSelectPoint={onSelectPoint} pointIK={pointIK?.operationId === operation.id && pointIK?.index === selectedPoint?.index ? pointIK : null} snapTarget={snapTarget} zoneCenter={zoneCenter} />)}</section>}
        {partTab === 'points' && <section>{operations.map(operation => <OperationEditor executableIds={executableIds} key={operation.id} view="points" operation={operation} process={process} assets={assets} scene={scene} onChange={update} onChooseSnap={onChooseSnap} onAlignTcp={onAlignTcp} onFlangeAxisChange={onFlangeAxisChange} onFlangeTargetChange={onFlangeTargetChange} onFlangeDirection={onFlangeDirection} onCameraTcpPose={onCameraTcpPose} onNotice={onNotice} onViewPointCloud={setPointCloudOperationId} selectedPoint={selectedPoint} onSelectPoint={onSelectPoint} pointIK={pointIK?.operationId === operation.id && pointIK?.index === selectedPoint?.index ? pointIK : null} snapTarget={snapTarget} zoneCenter={zoneCenter} />)}</section>}
      </> : <>
        <div className="process-detail-identity"><CirclePlay size={19} /><div><strong>{task.name}</strong><span>{task.workpieceIds?.length || 0} 个零件 · {taskStatus(process, task, executableIds)}</span></div></div>
        <section className="process-task-status"><div className="process-section-title"><strong>任务状态</strong><span>{taskStatus(process, task, executableIds)}</span></div><label className="process-field">任务名称<input value={task.name} onChange={event => update({ tasks: updateItem(tasks, task.id, { name: event.target.value }) })} /></label><div className="process-status-list">{operations.map(operation => <div key={operation.id}><span>{operation.name}</span><strong>{stateOf(operation, process.station, process, executableIds)}</strong></div>)}{!operations.length && <p className="process-help">选择零件后添加工序。</p>}</div><button className="process-cycle-button" onClick={() => setCycleTaskId(task.id)}><Clock3 size={15} /> 节拍分析</button></section>
        <section><div className="process-section-title"><strong>信号状态</strong><span>{process.station.state}</span></div><div className="process-signals"><span>START <b className={signals.start ? 'on' : ''}>{Number(signals.start)}</b></span><span>CUT <b className={signals.cutting ? 'on' : ''}>{Number(signals.cutting)}</b></span><span>HANDLE <b className={signals.handling ? 'on' : ''}>{Number(signals.handling)}</b></span><span>LOCK <b className={signals.lock ? 'on' : ''}>{Number(signals.lock)}</b></span></div><p className="process-help">{signals.zones.length ? `已锁定区域：${signals.zones.join('、')}` : '当前没有区域锁。'} 不同区域且不同机器人可并行。</p>{signals.queue.length > 0 && <p className="process-help">等待队列：{signals.queue.map(item => `${item.name}（${process.station.waitingReasons?.[item.id] || operationZone(item)}）`).join(' → ')}</p>}</section>
        {(process.station.state !== 'idle' || operations.some(operation => process.trajectories?.[operation.id]?.cameraResult?.pose)) && <section><div className="process-section-title"><strong>过程监控</strong></div><ProcessMonitor process={process} operations={operations} onViewPointCloud={setPointCloudOperationId} /></section>}
      </>}
    </div>}
  </aside>{cycleTask && <CycleAnalysisDialog task={cycleTask} process={process} instances={scene.instances} assets={assets} onClose={() => setCycleTaskId(null)} />}{pointCloudOperation && process.trajectories?.[pointCloudOperation.id]?.cameraResult?.pose && <PointCloudDialog task={pointCloudTask} workpiece={pointCloudWorkpiece} operation={pointCloudOperation} trajectory={process.trajectories[pointCloudOperation.id]} point={pointCloudPoint} result={process.trajectories[pointCloudOperation.id].cameraResult} onClose={() => setPointCloudOperationId(null)} />}{collisionDialogOpen && <div className="modal-backdrop" onClick={() => onCloseCollision?.(false)}><div className="collision-dialog" role="dialog" aria-modal="true" aria-labelledby="collision-dialog-title" onClick={event => event.stopPropagation()}><div className="modal-header"><div><small>COLLISION DETECTION</small><h2 id="collision-dialog-title">碰撞检测设置</h2></div><button className="icon-button" type="button" aria-label="关闭碰撞检测设置" onClick={() => onCloseCollision?.(false)}><X size={18} /></button></div><div className="collision-legend"><span><i className="scene" />蓝色 · 场景网格膨胀区</span><span><i className="tool" />红色 · 工具头膨胀区</span></div><label className="process-field">场景网格膨胀 / mm<input type="number" min="0" max="100" step="1" value={collision.sceneInflationMm} onChange={event => update({ collision: { ...collision, sceneInflationMm: Math.max(0, Math.min(100, Number(event.target.value) || 0)) } })} /><small>范围 0–100 mm</small></label><label className="process-field">工具头膨胀 / mm<input type="number" min="0" max="100" step="1" value={collision.toolInflationMm} onChange={event => update({ collision: { ...collision, toolInflationMm: Math.max(0, Math.min(100, Number(event.target.value) || 0)) } })} /><small>范围 0–100 mm</small></label><label className="process-field">最近距离预警 / mm<input type="number" min="0" max="2000" step="1" value={collision.warningDistanceMm} onChange={event => update({ collision: { ...collision, warningDistanceMm: Math.max(0, Math.min(2000, Number(event.target.value) || 0)) } })} /><small>工具头与最近碰撞区域之间的距离</small></label><div className="collision-toggles"><button type="button" className={collision.showCollision ? 'active' : ''} onClick={() => update({ collision: { ...collision, showCollision: !collision.showCollision } })}><span>显示碰撞膨胀区</span><b>{collision.showCollision ? '开' : '关'}</b></button><button type="button" className={collision.showDistance ? 'active' : ''} onClick={() => update({ collision: { ...collision, showDistance: !collision.showDistance } })}><span>显示距离连线</span><b>{collision.showDistance ? '开' : '关'}</b></button></div><p className="process-help">距离连线连接工具头与最近的膨胀碰撞区域，绿色表示安全，橙色表示进入预警距离，红色表示已交叠。</p><div className="modal-actions"><button className="ghost-button" type="button" onClick={() => onCloseCollision?.(false)}>关闭</button></div></div></div>}</>;
}
