import { applyWorkflowToProcess, workflowNodeBinding } from './workflowMapping.js';
import { sceneRobotSystems } from './robotSystems.js';
import { availableTcpTools } from './processSimulation.js';

export function workflowDocument(workflow) {
  return {
    name: workflow.name || '新工艺流程',
    description: workflow.description || '',
    loopWorkpieces: workflow.loopWorkpieces !== false,
    nodes: (workflow.nodes || []).map(node => ({
      id: node.id, type: 'workflow', position: node.position || { x: 0, y: 0 },
      data: Object.fromEntries(Object.entries(node.data || {}).filter(([key]) => key !== 'icon')),
    })),
    edges: (workflow.edges || []).map(edge => ({
      id: edge.id || `edge-${edge.source}-${edge.target}-${edge.sourceHandle || ''}`,
      source: edge.source, target: edge.target,
      ...(edge.sourceHandle ? { sourceHandle: edge.sourceHandle } : {}),
      ...(edge.targetHandle ? { targetHandle: edge.targetHandle } : {}),
      ...(edge.branch || edge.data?.branch ? { branch: edge.branch || edge.data.branch } : {}),
    })),
  };
}

export function workflowTasks(scene) {
  const process = scene.process;
  if (process?.tasks?.length) return process.tasks;
  return process?.workpieces?.length ? [{ id: 'legacy', name: '默认任务', workpieceIds: process.workpieces.map(part => part.id) }] : [];
}

export function defaultWorkflowTask(scene, selection) {
  const tasks = workflowTasks(scene);
  return tasks.find(task => selection?.type === 'task' ? task.id === selection.id : selection?.type === 'part' && task.workpieceIds?.includes(selection.id))?.id || tasks[0]?.id || '';
}

export function workflowTargetParts(scene, taskId) {
  const task = workflowTasks(scene).find(item => item.id === taskId);
  return (scene.process?.workpieces || []).filter(part => task?.workpieceIds?.includes(part.id));
}

export function workflowFolderPath(folders, folderId) {
  const path = [];
  const visited = new Set();
  let folder = folders.find(item => item.id === folderId);
  while (folder && !visited.has(folder.id)) {
    visited.add(folder.id);
    path.unshift(folder.name);
    folder = folders.find(item => item.id === folder.parentId);
  }
  return path;
}

export function dispatchWorkflow(scene, assets, workflow, { taskId, workpieceIds }) {
  if (!workflow.id || !Number.isInteger(workflow.version) || !workflow.nodes?.length) throw new Error('请先选择一个已保存且非空的流程版本');
  if (scene.process?.station?.state === 'running') throw new Error('目标场景正在仿真，请先暂停或复位后再下发');
  const eligible = new Set(workflowTargetParts(scene, taskId).map(part => part.id));
  if (!workpieceIds?.length || workpieceIds.some(id => !eligible.has(id)) || new Set(workpieceIds).size !== workpieceIds.length) throw new Error('请选择目标任务中的有效工件');
  const robots = sceneRobotSystems(scene.instances, assets);
  for (const node of workflow.nodes) {
    if (node.data.type === 'decision') continue;
    const data = workflowNodeBinding(scene, workflow, node.data);
    const robot = robots.find(item => `${item.instanceId}:${item.id}` === data.robotKey);
    if (data.robotKey && !robot) throw new Error(`「${node.data.name || node.data.label || node.id}」绑定的机器人不在目标场景中，请另存流程并重新绑定`);
    if (data.tcpToolId) {
      const candidates = robot ? [robot] : robots;
      if (!candidates.some(item => availableTcpTools(scene.instances, item.instanceId, item).some(tool => tool.id === data.tcpToolId))) throw new Error(`「${node.data.name || node.data.label || node.id}」绑定的 TCP 不在目标场景中，请重新绑定`);
    }
  }
  const deployedWorkflow = structuredClone(workflow);
  const process = applyWorkflowToProcess(scene, assets, deployedWorkflow, workpieceIds);
  const deployment = { id: crypto.randomUUID(), workflowId: workflow.id, workflowName: workflow.name, version: workflow.version,
    taskId, workpieceIds: [...workpieceIds], deployedAt: new Date().toISOString() };
  return { ...scene, process: { ...process, workflowDeployments: [...(scene.process?.workflowDeployments || []).slice(-99), deployment] } };
}

export async function workflowApi(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || body.detail || `请求失败：${response.status}`);
  }
  return response.status === 204 ? null : response.json();
}

export const workflowJson = (method, value) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
