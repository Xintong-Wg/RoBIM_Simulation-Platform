import { useEffect, useState } from 'react';
import { Check, Send } from 'lucide-react';
import { ProcessButton, ProcessDialog } from './ProcessUi.jsx';
import { defaultWorkflowTask, workflowApi, workflowTargetParts, workflowTasks } from './workflowLibrary.js';

export function WorkflowTargetDialog({ workflow, scene, scenes = [], selection, mode = 'dispatch', onSubmit, onClose }) {
  const importing = mode === 'import';
  const [targets, setTargets] = useState(() => [scene, ...scenes.filter(item => item.id !== scene.id)]);
  const [sceneId, setSceneId] = useState(scene.id);
  const [taskId, setTaskId] = useState(() => defaultWorkflowTask(scene, selection));
  const [partIds, setPartIds] = useState(() => {
    const parts = workflowTargetParts(scene, defaultWorkflowTask(scene, selection));
    return importing ? [parts.find(part => part.id === selection?.id)?.id || parts[0]?.id].filter(Boolean) : parts.map(part => part.id);
  });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const target = targets.find(item => item.id === sceneId);
  const tasks = target ? workflowTasks(target) : [];
  const parts = target ? workflowTargetParts(target, taskId) : [];

  useEffect(() => {
    let active = true;
    workflowApi('/api/bootstrap').then(data => {
      if (active) setTargets([scene, ...data.scenes.filter(item => item.id !== scene.id)]);
    }).catch(reason => { if (active) setError(reason.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const changeTarget = (nextSceneId, nextTaskId) => {
    const nextScene = targets.find(item => item.id === nextSceneId);
    const nextTask = nextTaskId ?? defaultWorkflowTask(nextScene, nextSceneId === scene.id ? selection : null);
    setSceneId(nextSceneId);
    setTaskId(nextTask);
    const eligible = workflowTargetParts(nextScene, nextTask);
    setPartIds((importing ? eligible.slice(0, 1) : eligible).map(part => part.id));
    setError('');
  };
  const submit = async () => {
    if (!target || !partIds.length) return;
    setBusy(true);
    setError('');
    try {
      await onSubmit({ scene: target, taskId, workpieceIds: partIds });
      onClose();
    } catch (reason) { setError(reason.message); }
    finally { setBusy(false); }
  };

  return <ProcessDialog title={importing ? '从仿真载入流程' : '下发流程版本'}
    subtitle={importing ? '选择已有工件的工序，载入为新流程草稿' : `${workflow.name} · v${workflow.version} · 下发后需要重新规划仿真`}
    className="workflow-target-dialog" onClose={() => { if (!busy) onClose(); }}
    actions={<><ProcessButton onClick={onClose} disabled={busy}>取消</ProcessButton><ProcessButton variant="primary" onClick={submit} disabled={busy || loading || !partIds.length || Boolean(error && !target)}><Send size={14} />{busy ? '正在处理…' : importing ? '载入为新流程' : `确认下发（${partIds.length} 个工件）`}</ProcessButton></>}>
    <div className="workflow-dialog-fields">
      {!importing && <div className="workflow-dispatch-version"><Check size={16} /><span>已保存版本 v{workflow.version}</span><small>仅下发此版本，不包含未保存编辑</small></div>}
      <label>仿真场景<select aria-label="仿真场景" value={sceneId} disabled={busy || loading} onChange={event => changeTarget(event.target.value)}>{targets.map(item => <option key={item.id} value={item.id}>{item.name}{item.id === scene.id ? '（当前场景）' : ''}</option>)}</select></label>
      <label>仿真任务<select aria-label="仿真任务" value={taskId} disabled={busy || !tasks.length} onChange={event => changeTarget(sceneId, event.target.value)}>{!tasks.length && <option value="">此场景暂无仿真任务</option>}{tasks.map(task => <option key={task.id} value={task.id}>{task.name || '未命名任务'}</option>)}</select></label>
      <div className="workflow-part-heading"><strong>{importing ? '来源工件' : '应用工件'} <small>{partIds.length} / {parts.length}</small></strong>{!importing && <div><button type="button" disabled={busy} onClick={() => setPartIds(parts.map(part => part.id))}>全选</button><button type="button" disabled={busy} onClick={() => setPartIds([])}>清空</button></div>}</div>
      <div className="workflow-part-list">{parts.map(part => <label key={part.id}><input type={importing ? 'radio' : 'checkbox'} name="workflow-target-part" checked={partIds.includes(part.id)} disabled={busy} onChange={event => setPartIds(importing ? [part.id] : event.target.checked ? [...partIds, part.id] : partIds.filter(id => id !== part.id))} /><span title={part.name}>{part.name || part.id}</span></label>)}{!parts.length && <p>当前任务没有工件，请先在工艺仿真中导入或新建工件。</p>}</div>
      {!importing && <p className="workflow-dialog-hint">替换所选工件的工艺流程，并清除目标场景旧轨迹。其他工件保留原流程；当前场景使用实时编辑状态，其他场景保存下发结果。</p>}
      {loading && <p role="status">正在刷新场景列表…</p>}
      {error && <p className="workflow-dialog-error" role="alert">{error}</p>}
    </div>
  </ProcessDialog>;
}
