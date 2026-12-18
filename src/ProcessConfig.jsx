import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, Handle, Position, addEdge, useEdgesState, useNodesState, useReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ChevronDown, GitBranch, House, Magnet, ScanLine, Settings2, Upload } from 'lucide-react';
import { externalAxesForRobot, sceneRobotSystems } from './robotSystems.js';
import { availableTcpTools, processTasks, resetStation, setTaskPlanningOption } from './processSimulation.js';
import { workflowFromProcess } from './workflowMapping.js';
import { markerZones } from '../markerZone.js';
import { WorkflowLibraryPanel } from './WorkflowLibraryPanel.jsx';
import { WorkflowTargetDialog } from './WorkflowTargetDialog.jsx';
import { ProcessButton, ProcessDialog, ProcessSwitch } from './ProcessUi.jsx';
import { workflowApi, workflowDocument, workflowFolderPath, workflowJson } from './workflowLibrary.js';

import { withProcessThresholdFields } from './processThresholds.js';

const orientationFields = (flangeLimit, tcpLimit) => [
  { key: 'flangeReferenceAngleDeg', label: '法兰 +Z 与世界 −Z 的目标夹角', unit: '°', default: 0, min: 0, max: 180 },
  { key: 'flangeTiltLimitDeg', label: '法兰目标夹角允许偏差', unit: '°', default: flangeLimit, min: 0, max: 360 },
  { key: 'tcpReferenceAngleDeg', label: 'TCP +Z 与世界 −Z 的目标夹角', unit: '°', default: 0, min: 0, max: 180 },
  { key: 'tcpTiltLimitDeg', label: 'TCP 目标夹角允许偏差', unit: '°', default: tcpLimit, min: 0, max: 360 },
];
const orientationKeys = new Set(['flangeReferenceAngleDeg', 'flangeTiltLimitDeg', 'tcpReferenceAngleDeg', 'tcpTiltLimitDeg']);
const orientationDefaults = { handling: [20, 10], cutting: [70, 20], home: [20, 10], camera: [360, 45] };
const fieldsForSkill = skill => {
  const fields = [...(skill.parameters || [])];
  if (skill.type === 'handling' && !fields.some(field => field.key === 'pickupAnchor')) fields.unshift({ key: 'pickupAnchor', label: '抓取基准', type: 'select', options: [{ value: 'origin', label: '工件原点' }, { value: 'surface-center', label: '工件上表面中心' }], default: 'origin' });
  if (skill.type === 'cutting' && !fields.some(field => field.key === 'includeContourDemo')) fields.unshift({ key: 'includeContourDemo', label: '走轮廓边演示路径', type: 'checkbox', default: true });
  if (skill.type === 'camera') for (const field of [
    { key: 'photoMs', label: '拍照时间', unit: 'ms', default: 500, min: 1 },
    { key: 'computeMs', label: '计算等待', unit: 'ms', default: 1000, min: 1 },
    { key: 'tcpToleranceDeg', label: '成像方向允许误差', unit: '°', default: 45, min: 0, max: 180 },
  ]) if (!fields.some(item => item.key === field.key)) fields.push(field);
  const defaults = orientationDefaults[skill.type];
  if (!defaults) return withProcessThresholdFields(skill, fields);
  return withProcessThresholdFields(skill, [...fields.filter(field => !orientationKeys.has(field.key) && field.key !== 'bevelAngleDeg' && !(skill.type === 'handling' && field.key === 'tcpToleranceDeg')), ...orientationFields(...defaults).filter(field => skill.type !== 'cutting' || !field.key.startsWith('tcp'))]);
};

const fallbackSkills = [
  { type: 'handling', label: '搬运', description: '上料、转运与放置', icon: Magnet, parameters: [{ key: 'handlingType', label: '搬运类型', type: 'select', options: [{ value: 'loading', label: '上料' }, { value: 'unloading', label: '下料' }], default: 'loading' }, { key: 'destinationMode', label: '搬运终点', type: 'select', options: [{ value: 'auto', label: '自动轮询标记点' }, { value: 'specified', label: '指定标记点' }], default: 'auto' }, { key: 'safeHeightMm', label: '安全高度', unit: 'mm', default: 100 }, { key: 'pointSpeedMmS', label: '工艺速度', unit: 'mm/s', default: 200 }, ...orientationFields(20, 10), { key: 'useExternalAxes', label: '启用外部轴', unit: '', default: false }] },
  { type: 'cutting', label: '切割', description: '按图纸坡口工艺刀路切割', icon: ScanLine, parameters: [{ key: 'safeHeightMm', label: '安全高度', unit: 'mm', default: 100 }, { key: 'cutHeightMm', label: '切割高度', unit: 'mm', default: 10, min: .1, max: 100 }, { key: 'transitionLengthMm', label: '转角过渡距离', unit: 'mm', default: 20, min: .1 }, { key: 'pointSpeedMmS', label: '切割速度', unit: 'mm/s', default: 30 }, { key: 'tcpToleranceDeg', label: 'TCP 工艺目标姿态允许误差', unit: '°', default: 20, min: 1, max: 90 }, ...orientationFields(70, 20).filter(field => !field.key.startsWith('tcp')), { key: 'useExternalAxes', label: '启用外部轴', unit: '', default: false }] },
  { type: 'waiting', label: '等待点', description: '从前置工序 retract 点抬升等待', icon: Settings2, parameters: [{ key: 'useExternalAxes', label: '启用外部轴', unit: '', default: true }, { key: 'tcpOffsetMm', label: 'TCP 偏移 XYZ', unit: 'mm', default: [0, 0, 800] }, { key: 'externalAxisOffsets', label: '外部轴偏移 JSON', unit: '', default: {} }] },
  { type: 'home', label: '回 HOME', description: '沿避障轨迹返回场景 HOME 轴值', icon: House, parameters: [{ key: 'useExternalAxes', label: '外部轴一起回 HOME', unit: '', default: false }, { key: 'travelSpeedMmS', label: '回位速度', unit: 'mm/s', default: 400 }, ...orientationFields(20, 10)] },
  { type: 'camera', label: '虚拟相机', description: '拍照与点云采集', icon: Settings2, parameters: [{ key: 'pointSpeedMmS', label: '移动速度', unit: 'mm/s', default: 200 }] },
  { type: 'decision', label: '条件判断', description: '根据前一步结果分支', icon: GitBranch, parameters: [{ key: 'field', label: '判断字段', unit: '', default: 'pointCount' }, { key: 'operator', label: '运算符', unit: '', default: '>' }, { key: 'value', label: '目标值', unit: '', default: 0 }] },
];

const WorkflowNode = memo(function WorkflowNode({ data, selected }) {
  const Icon = data.icon || Settings2;
  return <div className={`workflow-node ${selected ? 'selected' : ''} ${data.type === 'decision' ? 'decision' : ''}`}>
    <Handle type="target" position={Position.Left} />
    <div className="workflow-node-top"><Icon size={14} /><span>{data.label}</span><small>{data.type}</small></div>
    <strong>{data.name || data.label}</strong>
    <span className="workflow-node-status">{data.type === 'decision' ? '分支节点' : '工艺技能'}</span>
    <Handle type="source" position={Position.Right} id="default" />
    {data.type === 'decision' && <><Handle type="source" position={Position.Bottom} id="yes" /><Handle type="source" position={Position.Top} id="no" /></>}
  </div>;
});

const nodeTypes = { workflow: WorkflowNode };

function makeNode(skill, index) {
  const parameters = Object.fromEntries((skill.parameters || []).map(field => [field.key, field.default]));
  return { id: `node-${crypto.randomUUID().slice(0, 8)}`, type: 'workflow', position: { x: 80 + (index % 3) * 250, y: 90 + Math.floor(index / 3) * 150 }, data: { type: skill.type, runtimeType: skill.runtimeType || skill.type, label: skill.label, description: skill.description, name: skill.label, parameters, icon: skill.icon } };
}

function SkillField({ field, value, onChange }) {
  if (field.key === 'externalAxisOffsets') return null;
  if (field.key === 'useExternalAxes' || field.type === 'checkbox') return <label className="workflow-check-field"><input type="checkbox" checked={Boolean(value ?? field.default)} onChange={event => onChange(event.target.checked)} />{field.label}</label>;
  if (field.type === 'select') return <label>{field.label}<small>{field.unit}</small><select value={value ?? field.default ?? ''} onChange={event => onChange(event.target.value)}>{(field.options || []).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>;
  if (Array.isArray(field.default)) return <div className="workflow-vector-field"><span>{field.label}<small>{field.unit}</small></span><div>{['X', 'Y', 'Z'].map((axis, index) => <label key={axis}>{axis}<input type="number" step="1" value={Number(Array.isArray(value) ? value[index] ?? 0 : field.default[index] ?? 0)} onChange={event => onChange((Array.isArray(value) ? value : field.default).map((entry, at) => at === index ? Number(event.target.value) || 0 : Number(entry) || 0))} /></label>)}</div></div>;
  if (field.default && typeof field.default === 'object') return <label>{field.label}<small>{field.unit}</small><input type="text" value={typeof value === 'string' ? value : JSON.stringify(value || {})} onChange={event => { try { onChange(JSON.parse(event.target.value || '{}')); } catch { /* keep editing invalid JSON */ } }} /></label>;
  return <>{field.key === 'flangeReferenceAngleDeg' && <div className="workflow-orientation-heading"><strong>法兰朝向限制</strong><small>绕世界 −Z 的方位角自由</small></div>}{field.key === 'tcpReferenceAngleDeg' && <div className="workflow-orientation-heading"><strong>TCP 朝向限制</strong><small>与法兰独立设置</small></div>}<label>{field.label}<small>{field.unit}</small><input type={typeof field.default === 'number' ? 'number' : 'text'} min={field.min} max={field.max} step={typeof field.default === 'number' ? 'any' : undefined} value={value ?? field.default ?? ''} onChange={event => { const parsed = typeof field.default === 'number' ? Number(event.target.value) : event.target.value; onChange(typeof parsed === 'number' && field.unit === '°' ? Math.max(field.min ?? 0, Math.min(field.max ?? 360, parsed)) : parsed); }} /></label>{field.key === 'tcpTiltLimitDeg' && <small className="workflow-orientation-hint">允许偏差设为 360° 即不限制该方向；法兰和 TCP 两项需分别设置。回 HOME 使用此节点的独立设置。修改后点击“应用到仿真”并重新规划。</small>}</>;
}

function TaskPlanningSettings({ scene, selection, busy, onChange }) {
  const process = scene.process;
  const tasks = process ? processTasks(process) : [];
  const [taskId, setTaskId] = useState(selection?.type === 'task' ? selection.id : tasks.find(task => task.workpieceIds?.includes(selection?.id))?.id);
  const task = tasks.find(item => item.id === taskId) || tasks[0];
  if (!task) return <section className="process-config-planning"><p>请先在工艺仿真中创建任务。</p></section>;
  const disabled = busy || ['running', 'paused'].includes(process.station?.state);
  const operations = process.operations.filter(operation => operation.taskId ? operation.taskId === task.id : task.workpieceIds?.includes(operation.workpieceId));
  const options = [
    { key: 'ignoreProcessLimits', label: '屏蔽工艺姿态限制', description: '极端采样包含手动排除的点位，仍验证位置逆解和轴限位。' },
    { key: 'ignorePlanningCollisions', label: '屏蔽干涉（仅仿真）', description: '碰撞和最小避障距离不阻断规划。报告仍记录干涉，轨迹仅供仿真回放。' },
  ];
  return <section className="process-config-planning" aria-label="任务规划设置">
    <label className="process-config-task">仿真任务<select value={task.id} disabled={disabled} onChange={event => setTaskId(event.target.value)}>{tasks.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    {options.map(({ key, label, description }) => <div className="process-config-option" key={key}>
      <div><strong>{label}</strong><p>{description}</p></div>
      <ProcessSwitch label={label} checked={task[key] === true} disabled={disabled} onChange={checked => onChange(current => setTaskPlanningOption(current, task.id, key, checked))} />
    </div>)}
    {operations.some(operation => operation.ignoreProcessLimits) && <details className="process-config-overrides">
      <summary>已应用的工序姿态设置</summary>
      {operations.map(operation => <div className="process-config-option" key={operation.id}>
        <div><strong>{operation.name}</strong><p>{process.workpieces.find(part => part.id === operation.workpieceId)?.name}</p></div>
        <ProcessSwitch label={`屏蔽 ${operation.name}（${operation.id}）工艺姿态限制`} checked={operation.ignoreProcessLimits === true} disabled={disabled || task.ignoreProcessLimits === true} onChange={checked => onChange(current => ({
          ...current, operations: current.operations.map(item => item.id === operation.id ? { ...item, ignoreProcessLimits: checked } : item), trajectories: {}, station: resetStation(),
        }))} />
      </div>)}
    </details>}
    <p className="process-config-planning-note">更改设置后请重新规划。</p>
  </section>;
}

function WorkflowEditor({ scene, scenes, assets, selection, planningBusy, onPlanningChange, onDispatch }) {
  const [skills, setSkills] = useState(() => fallbackSkills.map(skill => ({ ...skill, parameters: fieldsForSkill(skill) })));
  const [library, setLibrary] = useState({ folders: [], workflows: [] });
  const [libraryTab, setLibraryTab] = useState('components');
  const [templateId, setTemplateId] = useState('');
  const [templateVersion, setTemplateVersion] = useState(null);
  const [templateName, setTemplateName] = useState('新工艺流程');
  const [description, setDescription] = useState('');
  const [folderId, setFolderId] = useState(null);
  const [savedFolder, setSavedFolder] = useState(null);
  const [savedSignature, setSavedSignature] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [targetDialog, setTargetDialog] = useState(null);
  const [pendingAction, setPendingAction] = useState(null);
  const [errorDialog, setErrorDialog] = useState('');
  const loadGeneration = useRef(0);
  const [loopWorkpieces, setLoopWorkpieces] = useState(true);
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [notice, setNotice] = useState('');
  const { screenToFlowPosition, fitView } = useReactFlow();
  const selected = nodes.find(node => node.id === selectedId);
  const robots = useMemo(() => sceneRobotSystems(scene.instances, assets), [scene.instances, assets]);
  const selectedRobot = selected && (robots.find(robot => `${robot.instanceId}:${robot.id}` === selected.data.robotKey)
    || robots.find(robot => availableTcpTools(scene.instances, robot.instanceId, robot).some(tool => tool.kind === (selected.data.type === 'waiting' || selected.data.type === 'home' ? 'handling' : selected.data.type)))
    || (robots.length === 1 ? robots[0] : null));
  const externalAxes = useMemo(() => externalAxesForRobot(scene.instances, assets, selectedRobot), [scene.instances, assets, selectedRobot]);
  const loadTemplate = useCallback((template, availableSkills = skills) => {
    const loadedNodes = (template.nodes || []).map(node => ({ ...node, type: 'workflow', data: { ...node.data,
      parameters: node.data?.type === 'handling' && node.data.parameters?.tcpTiltLimitDeg == null && node.data.parameters?.tcpToleranceDeg != null ? { ...node.data.parameters, tcpTiltLimitDeg: node.data.parameters.tcpToleranceDeg } : node.data?.parameters || {},
      icon: (availableSkills.find(skill => skill.type === node.data?.type) || {}).icon || Settings2 } }));
    const loadedEdges = (template.edges || []).map(edge => ({ ...edge, data: { ...edge.data, branch: edge.branch || edge.data?.branch }, label: edge.branch === 'yes' ? '是' : edge.branch === 'no' ? '否' : edge.label }));
    setTemplateId(template.id || ''); setTemplateVersion(template.version || null); setTemplateName(template.name || '新工艺流程');
    setDescription(template.description || ''); setFolderId(template.folderId || null); setSavedFolder(template.folderId || null);
    setLoopWorkpieces(template.loopWorkpieces !== false); setNodes(loadedNodes); setEdges(loadedEdges); setSelectedId(null);
    setSavedSignature(JSON.stringify(workflowDocument({ ...template, nodes: loadedNodes, edges: loadedEdges })));
    requestAnimationFrame(() => requestAnimationFrame(() => fitView({ padding: .2 })));
  }, [skills, setNodes, setEdges, fitView]);
  const refreshLibrary = async () => {
    const next = await workflowApi('/api/workflow-library');
    setLibrary(next);
    const current = next.workflows.find(item => item.id === templateId);
    if (current && folderId === savedFolder) { setFolderId(current.folderId || null); setSavedFolder(current.folderId || null); }
    return next;
  };
  useEffect(() => {
    let active = true;
    Promise.all([workflowApi('/api/workflow-skills'), workflowApi('/api/workflow-library')]).then(async ([available, saved]) => {
      const enriched = [...available.map(item => ({ ...item, parameters: fieldsForSkill(item), icon: item.type === 'handling' ? Magnet : item.type === 'cutting' ? ScanLine : item.type === 'home' ? House : Settings2 })), fallbackSkills.find(item => item.type === 'decision')];
      if (!active) return;
      setSkills(enriched); setLibrary(saved);
      let draft;
      try { draft = JSON.parse(sessionStorage.getItem(`robim-workflow-draft:${scene.id}`) || 'null'); } catch {}
      const linked = scene.process?.workflow || { id: scene.workflowRefs?.[0]?.workflowId };
      const initial = saved.workflows.find(item => item.id === linked?.id) || saved.workflows[0];
      if (draft && (!draft.id || saved.workflows.some(item => item.id === draft.id))) {
        loadTemplate(draft, enriched); setSavedSignature(draft.savedSignature); setSavedFolder(draft.savedFolder || null);
      } else if (initial) {
        loadTemplate(initial, enriched);
      } else if (scene.process?.operations?.length) {
        loadTemplate({ ...workflowFromProcess(scene.process), id: '', version: null }, enriched);
      } else loadTemplate({ name: '新工艺流程', nodes: [], edges: [] }, enriched);
      setReady(true);
    }).catch(error => { if (active) { setNotice(error.message); setErrorDialog(error.message); } });
    return () => { active = false; };
  }, []);
  const onConnect = useCallback(connection => setEdges(current => addEdge({ ...connection, id: `edge-${crypto.randomUUID().slice(0, 8)}`, data: { branch: connection.sourceHandle === 'yes' || connection.sourceHandle === 'no' ? connection.sourceHandle : undefined } }, current)), [setEdges]);
  const addSkill = skill => { const node = makeNode(skill, nodes.length); setNodes(current => [...current, node]); setSelectedId(node.id); };
  const newTemplate = (destination = null) => { loadTemplate({ name: '新工艺流程', folderId: destination, nodes: [], edges: [] }); setNotice(''); };
  const updateSelected = patch => setNodes(current => current.map(node => node.id === selectedId ? { ...node, data: { ...node.data, ...patch } } : node));
  const handlingParameters = selected?.data.type === 'handling' ? selected.data.parameters || {} : null;
  const handlingZoneType = handlingParameters?.handlingType === 'unloading' ? 'unloading' : 'placement';
  const handlingZones = markerZones(scene, handlingZoneType);
  const graph = useMemo(() => workflowDocument({ name: templateName, description, loopWorkpieces, nodes, edges }), [templateName, description, loopWorkpieces, nodes, edges]);
  const dirty = ready && (JSON.stringify(graph) !== savedSignature || folderId !== savedFolder || !templateId && nodes.length > 0);
  useEffect(() => {
    if (!ready) return;
    try { sessionStorage.setItem(`robim-workflow-draft:${scene.id}`, JSON.stringify({ ...graph, id: templateId, version: templateVersion, folderId, savedFolder, savedSignature })); } catch {}
  }, [ready, graph, templateId, templateVersion, folderId, savedFolder, savedSignature, scene.id]);
  useEffect(() => {
    const warn = event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const guard = action => { if (dirty) setPendingAction(() => action); else action(); };
  const selectVersion = async (identity, version) => {
    const generation = ++loadGeneration.current;
    setBusy(true);
    try {
      const snapshot = await workflowApi(`/api/workflows/${identity}/versions/${version}`);
      if (generation !== loadGeneration.current) return;
      loadTemplate({ ...snapshot, folderId: library.workflows.find(item => item.id === identity)?.folderId });
      setNotice(`已载入 ${snapshot.name} · v${version}`);
    } catch (error) { setNotice(error.message); }
    finally { if (generation === loadGeneration.current) setBusy(false); }
  };
  const save = async () => {
    setBusy(true);
    try {
      const saved = await workflowApi(templateId ? `/api/workflows/${templateId}` : '/api/workflows', workflowJson(templateId ? 'PUT' : 'POST', { ...graph, folderId,
        ...(templateId ? { expectedVersion: library.workflows.find(item => item.id === templateId)?.version, basedOnVersion: templateVersion } : {}) }));
      loadTemplate(saved); await refreshLibrary(); setNotice(`已保存流程 ${saved.name} · v${saved.version}`); return saved;
    } catch (error) { setNotice(error.message); setErrorDialog(error.message); return null; }
    finally { setBusy(false); }
  };
  const openDispatch = async () => {
    if (dirty || !templateId || !templateVersion) return;
    setBusy(true);
    try { const snapshot = await workflowApi(`/api/workflows/${templateId}/versions/${templateVersion}`); setTargetDialog({ mode: 'dispatch', workflow: snapshot }); }
    catch (error) { setNotice(error.message); }
    finally { setBusy(false); }
  };
  const importProcess = target => {
    const imported = workflowFromProcess(target.scene.process, target.workpieceIds[0]);
    if (!imported.nodes.length) throw new Error('该工件没有可复用工序');
    loadTemplate({ ...imported, id: '', version: null, name: `${imported.name} · ${target.scene.process.workpieces.find(item => item.id === target.workpieceIds[0])?.name || '工件'}`.slice(0, 100), folderId });
    setNotice('已从仿真载入新流程草稿，请保存流程版本'); setLibraryTab('workflows');
  };

  return <div className="workflow-builder">
    <aside className="workflow-library">
      <div className="workflow-library-tabs" role="tablist" aria-label="工艺配置资源"><button type="button" role="tab" aria-selected={libraryTab === 'components'} onClick={() => setLibraryTab('components')}>组件库 <small>{skills.length}</small></button><button type="button" role="tab" aria-selected={libraryTab === 'workflows'} onClick={() => setLibraryTab('workflows')}>流程库 <small>{library.workflows.length}</small></button><button type="button" role="tab" aria-selected={libraryTab === 'planning'} onClick={() => setLibraryTab('planning')}>规划设置</button></div>
      {libraryTab === 'planning' && <TaskPlanningSettings key={scene.id} scene={scene} selection={selection} busy={planningBusy} onChange={onPlanningChange} />}
      <div className="workflow-components-pane" hidden={libraryTab !== 'components'}><div className="workflow-library-list">{skills.map(skill => { const Icon = skill.icon || Settings2; return <button key={skill.type} type="button" className="workflow-library-item" draggable={!busy} disabled={busy || !ready} onDragStart={event => event.dataTransfer.setData('workflow-skill', skill.type)} onClick={() => addSkill(skill)}><Icon size={17} /><span><strong>{skill.label}</strong><small>{skill.description}</small></span><ChevronDown size={14} /></button>; })}</div><div className="workflow-library-note"><strong>组件与流程</strong><p>拖入组件并连接工艺步骤。切换到“流程库”管理分类、保存版本及下发仿真。</p><button type="button" className="workflow-open-library" onClick={() => setLibraryTab('workflows')}>进入流程库</button></div></div>
      <div className="workflow-flows-pane" hidden={libraryTab !== 'workflows'}><WorkflowLibraryPanel library={library} templateId={templateId} version={templateVersion} folderId={folderId} name={templateName} description={description} loopWorkpieces={loopWorkpieces} dirty={dirty} busy={busy || !ready}
        onName={setTemplateName} onDescription={setDescription} onLoop={setLoopWorkpieces} onFolder={setFolderId}
        onLoad={(identity, version) => guard(() => selectVersion(identity, version))}
        onNew={(destination, force) => force ? newTemplate(destination) : guard(() => newTemplate(destination))}
        onSave={save} onDuplicate={destination => { loadTemplate({ ...graph, name: `${templateName} · 副本`.slice(0, 100), folderId: destination }); setNotice('已创建流程副本草稿，请保存'); }}
        onImport={() => guard(() => setTargetDialog({ mode: 'import' }))} onDispatch={openDispatch}
        onRefresh={refreshLibrary} onNotice={setNotice} /></div>
    </aside>
    <section className="workflow-canvas">
      <div className="workflow-canvas-caption"><div><small>{workflowFolderPath(library.folders, folderId).join(' / ') || '流程库'}</small><strong>{templateName}</strong><span>{templateId ? `v${templateVersion}` : '草稿'}{dirty ? ' · 未保存' : ''}</span></div><small>{nodes.length} 个节点 · {edges.length} 条连线{busy ? ' · 处理中…' : ''}</small></div>
      <div className="workflow-canvas-area" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (busy) return; const skill = skills.find(item => item.type === event.dataTransfer.getData('workflow-skill')); if (!skill) return; const node = makeNode(skill, nodes.length); node.position = screenToFlowPosition({ x: event.clientX - 90, y: event.clientY - 30 }); setNodes(current => [...current, node]); setSelectedId(node.id); }}><ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect} onNodeClick={(_, node) => setSelectedId(node.id)} nodesDraggable={!busy} nodesConnectable={!busy} fitView><Background color="#d9dee5" gap={20} /><Controls /><MiniMap nodeColor={node => node.data.type === 'decision' ? '#9a7b31' : '#d66a2c'} /></ReactFlow>{!nodes.length && <div className="workflow-empty"><Upload size={24} /><strong>从左侧拖入组件</strong><span>连接节点后，在流程库保存并下发</span></div>}</div>
    </section>
    <aside className="workflow-inspector"><div className="workflow-heading"><div><strong>参数面板</strong><small>NODE INSPECTOR</small></div>{selected && <span>{selected.data.type}</span>}</div>{selected ? <div className="workflow-inspector-body"><label>节点名称<input value={selected.data.name || ''} onChange={event => updateSelected({ name: event.target.value })} /></label><p>{selected.data.description}</p>{selected.data.type === 'decision' && <label>依据相机节点<select value={selected.data.sourceId || ''} onChange={event => updateSelected({ sourceId: event.target.value })}><option value="">请选择</option>{nodes.filter(node => node.data.type === 'camera').map(node => <option key={node.id} value={node.id}>{node.data.name || node.data.label}</option>)}</select></label>}{selected.data.type !== 'decision' && <><label>执行机器人<select value={selected.data.robotKey || ''} onChange={event => updateSelected({ robotKey: event.target.value })}><option value="">按 TCP 类型自动匹配</option>{robots.map(robot => <option key={`${robot.instanceId}:${robot.id}`} value={`${robot.instanceId}:${robot.id}`}>{robot.label}</option>)}</select></label><label>干涉区 / 资源锁<input value={selected.data.zone || ''} placeholder="留空使用工艺默认区域" onChange={event => updateSelected({ zone: event.target.value })} /></label></>}{(skills.find(skill => skill.type === selected.data.type)?.parameters || []).filter(field => !(selected.data.type === 'handling' && field.key === 'destinationZoneId')).map(field => <SkillField key={field.key} field={field} value={selected.data.parameters?.[field.key]} onChange={value => updateSelected({ parameters: { ...selected.data.parameters, [field.key]: value, ...(field.key === 'handlingType' ? { destinationZoneId: '' } : {}) } })} />)}{selected.data.type === 'handling' && <label>指定终点标记<small>{handlingParameters?.destinationMode === 'specified' ? '从当前类型标记中选择' : '自动轮询时忽略'}</small><select disabled={handlingParameters?.destinationMode !== 'specified'} value={handlingParameters?.destinationZoneId || ''} onChange={event => updateSelected({ parameters: { ...selected.data.parameters, destinationZoneId: event.target.value } })}><option value="">请选择{handlingZoneType === 'placement' ? '放置区' : '下料区'}</option>{handlingZones.map(zone => <option key={zone.id} value={zone.id}>{zone.name}</option>)}</select></label>}{selected.data.type === 'waiting' && <div className="workflow-axis-offsets"><strong>外部轴偏移</strong>{externalAxes.length ? externalAxes.map(axis => <label key={axis.key}>{axis.label} / {axis.unit}<input type="number" value={selected.data.parameters?.externalAxisOffsets?.[axis.key] ?? selected.data.parameters?.externalAxisOffsets?.[axis.name] ?? 0} onChange={event => updateSelected({ parameters: { ...selected.data.parameters, externalAxisOffsets: { ...(selected.data.parameters?.externalAxisOffsets || {}), [axis.key]: Number(event.target.value) || 0 } } })} /></label>) : <small>请选择机器人后显示可用外部轴</small>}</div>}<button type="button" className="workflow-remove" onClick={() => { setNodes(current => current.filter(node => node.id !== selected.id)); setEdges(current => current.filter(edge => edge.source !== selected.id && edge.target !== selected.id)); setSelectedId(null); }}>删除节点</button></div> : <div className="workflow-inspector-empty"><Settings2 size={22} /><strong>选择一个节点</strong><span>在这里配置机器人能力、速度、工艺参数和分支条件。</span></div>}{notice && <div className="workflow-notice">{notice}</div>}</aside>
    {targetDialog && <WorkflowTargetDialog {...targetDialog} scene={scene} scenes={scenes} selection={selection} onClose={() => setTargetDialog(null)} onSubmit={targetDialog.mode === 'import' ? importProcess : async target => {
      await onDispatch(targetDialog.workflow, target);
      setNotice(`已下发 ${targetDialog.workflow.name} · v${targetDialog.workflow.version} 到「${target.scene.name}」，共 ${target.workpieceIds.length} 个工件；请重新规划`);
    }} />}
    {pendingAction && <ProcessDialog title="保留当前流程修改" subtitle="切换流程前，选择如何处理未保存编辑" onClose={() => setPendingAction(null)} actions={<><ProcessButton disabled={busy} onClick={() => setPendingAction(null)}>取消</ProcessButton><ProcessButton disabled={busy} onClick={() => { const action = pendingAction; setPendingAction(null); action(); }}>放弃修改并继续</ProcessButton><ProcessButton variant="primary" disabled={busy} onClick={async () => { const saved = await save(); if (saved) { const action = pendingAction; setPendingAction(null); action(); } }}>保存后继续</ProcessButton></>}><p>「{templateName}」包含未保存修改。保存会新增流程版本，已有版本保持不变。</p></ProcessDialog>}
    {errorDialog && <ProcessDialog title="流程操作未完成" onClose={() => setErrorDialog('')} actions={<ProcessButton onClick={() => { setErrorDialog(''); refreshLibrary().catch(error => setNotice(error.message)); }}>知道了</ProcessButton>}><p role="alert">{errorDialog}</p></ProcessDialog>}
  </div>;
}

export function ProcessConfig(props) {
  return <ReactFlowProvider><WorkflowEditor {...props} /></ReactFlowProvider>;
}
