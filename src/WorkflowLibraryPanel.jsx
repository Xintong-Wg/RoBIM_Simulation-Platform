import { useState } from 'react';
import { ChevronDown, ChevronRight, Copy, FilePlus2, Folder, FolderOpen, FolderPlus, GitBranch, History, MoreHorizontal, RefreshCw, Save, Search, Send, Upload } from 'lucide-react';
import { ProcessButton, ProcessDialog } from './ProcessUi.jsx';
import { workflowApi, workflowFolderPath, workflowJson } from './workflowLibrary.js';

export function WorkflowLibraryPanel({ library, templateId, version, folderId, name, description, loopWorkpieces, dirty, busy, onName, onDescription, onLoop, onFolder, onLoad, onNew, onSave, onDuplicate, onImport, onDispatch, onRefresh, onNotice }) {
  const [selectedFolder, setSelectedFolder] = useState(null);
  const [expanded, setExpanded] = useState({});
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState(null);
  const [formName, setFormName] = useState('');
  const [formParent, setFormParent] = useState('');
  const [error, setError] = useState('');
  const [mutating, setMutating] = useState(false);
  const folders = library.folders || [];
  const workflows = library.workflows || [];
  const current = workflows.find(item => item.id === templateId);
  const activeFolder = folders.find(item => item.id === selectedFolder);
  const folderOptions = folders.map(folder => ({ ...folder, path: workflowFolderPath(folders, folder.id).join(' / ') }));
  const matchingFlows = workflows.filter(item => !query || `${item.name} ${workflowFolderPath(folders, item.folderId).join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  const visibleFolders = new Set();
  if (query) {
    for (const workflow of matchingFlows) {
      let parent = folders.find(item => item.id === workflow.folderId);
      while (parent) { visibleFolders.add(parent.id); parent = folders.find(item => item.id === parent.parentId); }
    }
    for (const folder of folders.filter(item => item.name.toLowerCase().includes(query.toLowerCase()))) {
      let parent = folder;
      while (parent) { visibleFolders.add(parent.id); parent = folders.find(item => item.id === parent.parentId); }
    }
  }
  const toggle = key => setExpanded(value => ({ ...value, [key]: value[key] === false }));
  const openFolderForm = editing => {
    setDialog({ type: 'folder', id: editing ? selectedFolder : null });
    setFormName(editing ? activeFolder.name : '');
    setFormParent((editing ? activeFolder.parentId : selectedFolder) || '');
    setError('');
  };
  const mutate = async action => {
    setMutating(true);
    setError('');
    try { await action(); await onRefresh(); setDialog(null); }
    catch (reason) { setError(reason.message); onNotice(reason.message); }
    finally { setMutating(false); }
  };
  const dropInto = (event, targetFolder) => {
    const identity = event.dataTransfer.getData('workflow-library-item');
    if (!identity) return;
    event.preventDefault();
    event.stopPropagation();
    let dragged;
    try { dragged = JSON.parse(identity); } catch { return; }
    mutate(() => workflowApi(dragged.type === 'folder' ? `/api/workflow-folders/${dragged.id}` : `/api/workflows/${dragged.id}/location`, workflowJson('PATCH', dragged.type === 'folder' ? { parentId: targetFolder } : { folderId: targetFolder })));
  };
  const dragProps = (type, id) => ({ draggable: !busy, onDragStart: event => { event.dataTransfer.setData('workflow-library-item', JSON.stringify({ type, id })); event.dataTransfer.effectAllowed = 'move'; } });
  const dropProps = targetFolder => ({ onDragOver: event => { if (event.dataTransfer.types.includes('workflow-library-item')) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }, onDrop: event => dropInto(event, targetFolder) });
  const renderBranch = (parentId = null, depth = 0) => <>
    {folders.filter(folder => folder.parentId === parentId && (!query || visibleFolders.has(folder.id))).map(folder => <div key={folder.id} role="treeitem" aria-expanded={expanded[folder.id] !== false || Boolean(query)}>
      <div className={`workflow-tree-row ${selectedFolder === folder.id ? 'folder-selected' : ''}`} style={{ paddingLeft: 10 + depth * 16 }} {...dropProps(folder.id)} {...dragProps('folder', folder.id)}>
        <button type="button" className="workflow-tree-toggle" aria-label={`${expanded[folder.id] === false ? '展开' : '收起'}文件夹 ${folder.name}`} onClick={() => toggle(folder.id)}>{expanded[folder.id] === false ? <ChevronRight size={13} /> : <ChevronDown size={13} />}</button>
        <button type="button" className="workflow-tree-label" title={folder.name} onClick={() => setSelectedFolder(folder.id)}>{expanded[folder.id] === false ? <Folder size={15} /> : <FolderOpen size={15} />}<span>{folder.name}</span></button>
        <button type="button" className="workflow-tree-menu" aria-label={`管理文件夹 ${folder.name}`} onClick={() => { setSelectedFolder(folder.id); setDialog({ type: 'folder-menu', folder }); }}><MoreHorizontal size={14} /></button>
      </div>
      {(expanded[folder.id] !== false || query) && <div role="group">{renderBranch(folder.id, depth + 1)}</div>}
    </div>)}
    {matchingFlows.filter(item => (item.folderId || null) === parentId).map(workflow => <div key={workflow.id} role="treeitem" aria-expanded={expanded[`flow:${workflow.id}`] !== false}>
      <div className={`workflow-tree-row ${templateId === workflow.id ? 'active' : ''}`} style={{ paddingLeft: 10 + depth * 16 }} {...dragProps('workflow', workflow.id)}>
        <button type="button" className="workflow-tree-toggle" aria-label={`${expanded[`flow:${workflow.id}`] === false ? '展开' : '收起'}流程 ${workflow.name}`} onClick={() => toggle(`flow:${workflow.id}`)}>{expanded[`flow:${workflow.id}`] === false ? <ChevronRight size={13} /> : <ChevronDown size={13} />}</button>
        <button type="button" className="workflow-tree-label" title={workflow.name} onClick={() => { setSelectedFolder(workflow.folderId || null); onLoad(workflow.id, workflow.version); }}><GitBranch size={14} /><span>{workflow.name}</span><small>v{workflow.version}</small></button>
      </div>
      {expanded[`flow:${workflow.id}`] !== false && <div role="group">{(workflow.versions || []).map(snapshot => <button key={snapshot.version} type="button" role="treeitem" aria-selected={templateId === workflow.id && version === snapshot.version} className={`workflow-tree-version ${templateId === workflow.id && version === snapshot.version ? 'selected' : ''}`} style={{ paddingLeft: 42 + depth * 16 }} onClick={() => { setSelectedFolder(workflow.folderId || null); onLoad(workflow.id, snapshot.version); }}><History size={12} /><span>v{snapshot.version}</span>{snapshot.version === workflow.version && <em>最新</em>}<small>{snapshot.updatedAt ? new Date(snapshot.updatedAt).toLocaleDateString('zh-CN') : '原有版本'}</small></button>)}</div>}
    </div>)}
  </>;

  return <div className="workflow-library-manager">
    <div className="workflow-library-actions"><button type="button" disabled={busy} onClick={() => onNew(selectedFolder)}><FilePlus2 size={14} />新建流程</button><button type="button" disabled={busy || mutating} onClick={() => openFolderForm(false)}><FolderPlus size={14} />新建文件夹</button><button type="button" title="刷新流程库" aria-label="刷新流程库" disabled={busy} onClick={() => onRefresh().catch(reason => onNotice(reason.message))}><RefreshCw size={14} /></button></div>
    <label className="workflow-library-search"><Search size={14} /><input aria-label="搜索流程或分类" placeholder="搜索流程 / 产品线 / 构型" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="workflow-library-tree" role="tree" aria-label="流程库" aria-busy={busy || mutating}>
      <button type="button" className={`workflow-tree-root ${selectedFolder === null ? 'folder-selected' : ''}`} {...dropProps(null)} onClick={() => setSelectedFolder(null)}><FolderOpen size={15} /><span>全部流程</span><small>{workflows.length}</small></button>
      {renderBranch()}
      {!workflows.length && !folders.length && <p className="workflow-library-empty">新建文件夹，按产品线、设备构型组织流程。原有模板会自动出现在这里。</p>}
      {query && !matchingFlows.length && !visibleFolders.size && <p className="workflow-library-empty">没有匹配的流程或分类</p>}
    </div>
    <div className="workflow-library-details">
      <div className="workflow-detail-heading"><strong>{templateId ? `流程版本 v${version}` : '新流程草稿'}</strong><small>{dirty ? '有未保存修改' : templateId ? '已保存' : '未保存'}</small></div>
      <label>流程名称<input aria-label="流程名称" value={name} maxLength={100} onChange={event => onName(event.target.value)} /></label>
      <label>分类文件夹<select aria-label="流程分类文件夹" value={folderId || ''} onChange={event => onFolder(event.target.value || null)}><option value="">全部流程 / 根目录</option>{folderOptions.map(folder => <option key={folder.id} value={folder.id}>{folder.path}</option>)}</select></label>
      <label>流程说明<textarea aria-label="流程说明" rows={2} maxLength={1000} value={description} placeholder="用途、工艺定义或构型说明" onChange={event => onDescription(event.target.value)} /></label>
      <label className="workflow-library-check"><input type="checkbox" checked={loopWorkpieces} onChange={event => onLoop(event.target.checked)} />逐件循环执行</label>
      <div className="workflow-library-save"><button type="button" disabled={busy || !name.trim()} onClick={onSave}><Save size={14} />{templateId ? '保存新版本' : '保存流程'}</button><button type="button" disabled={busy || !templateId || dirty || !version} onClick={onDispatch} title={dirty ? '请先保存新版本再下发' : '将选中版本下发到仿真'}><Send size={14} />下发</button></div>
      <div className="workflow-library-secondary"><button type="button" disabled={busy} onClick={onImport}><Upload size={13} />从仿真载入</button><button type="button" disabled={busy} onClick={() => onDuplicate(selectedFolder)}><Copy size={13} />另存流程</button>{current && <button type="button" disabled={busy} onClick={() => { setError(''); setDialog({ type: 'delete-flow', workflow: current }); }}>删除流程</button>}</div>
      <small className="workflow-library-tip">拖动流程或文件夹调整分类。选择历史版本可继续编辑并保存为新版本。</small>
    </div>
    {dialog?.type === 'folder-menu' && <ProcessDialog title={`管理文件夹 · ${dialog.folder.name}`} onClose={() => setDialog(null)} actions={<ProcessButton onClick={() => setDialog(null)}>关闭</ProcessButton>}><div className="workflow-folder-menu"><ProcessButton onClick={() => { setFormName(dialog.folder.name); setFormParent(dialog.folder.parentId || ''); setError(''); setDialog({ type: 'folder', id: dialog.folder.id }); }}>重命名 / 移动文件夹</ProcessButton><ProcessButton onClick={() => { setFormName(''); setFormParent(dialog.folder.id); setError(''); setDialog({ type: 'folder', id: null }); }}>新建子文件夹</ProcessButton><ProcessButton onClick={() => { setError(''); setDialog({ type: 'delete-folder', folder: dialog.folder }); }}>删除文件夹</ProcessButton></div></ProcessDialog>}
    {dialog?.type === 'folder' && <ProcessDialog title={dialog.id ? '编辑文件夹' : '新建文件夹'} subtitle="可按产品线 / 构型 / 工艺类型建立多级分类" onClose={() => { if (!mutating) setDialog(null); }} actions={<><ProcessButton disabled={mutating} onClick={() => setDialog(null)}>取消</ProcessButton><ProcessButton variant="primary" disabled={mutating || !formName.trim()} onClick={() => mutate(() => workflowApi(dialog.id ? `/api/workflow-folders/${dialog.id}` : '/api/workflow-folders', workflowJson(dialog.id ? 'PATCH' : 'POST', { name: formName, parentId: formParent || null })))}>{mutating ? '保存中…' : '保存'}</ProcessButton></>}><div className="workflow-dialog-fields"><label>文件夹名称<input aria-label="文件夹名称" autoFocus value={formName} maxLength={100} onChange={event => setFormName(event.target.value)} /></label><label>上级文件夹<select aria-label="上级文件夹" value={formParent} onChange={event => setFormParent(event.target.value)}><option value="">根目录</option>{folderOptions.filter(folder => folder.id !== dialog.id).map(folder => <option key={folder.id} value={folder.id}>{folder.path}</option>)}</select></label>{error && <p className="workflow-dialog-error" role="alert">{error}</p>}</div></ProcessDialog>}
    {(dialog?.type === 'delete-flow' || dialog?.type === 'delete-folder') && <ProcessDialog title={dialog.type === 'delete-flow' ? '删除流程及历史版本' : '删除文件夹'} onClose={() => { if (!mutating) setDialog(null); }} actions={<><ProcessButton disabled={mutating} onClick={() => setDialog(null)}>取消</ProcessButton><ProcessButton variant="primary" disabled={mutating} onClick={() => mutate(async () => {
      if (dialog.type === 'delete-flow') { await workflowApi(`/api/workflows/${dialog.workflow.id}`, { method: 'DELETE' }); onNew(selectedFolder, true); }
      else { await workflowApi(`/api/workflow-folders/${dialog.folder.id}`, { method: 'DELETE' }); setSelectedFolder(dialog.folder.parentId || null); }
    })}>{mutating ? '删除中…' : '确认删除'}</ProcessButton></>}><p>确认删除「{dialog.workflow?.name || dialog.folder?.name}」？{dialog.type === 'delete-flow' ? '其历史版本将一并删除，已下发到场景的流程副本保留。' : '只能删除空文件夹。'}</p>{error && <p className="workflow-dialog-error" role="alert">{error}</p>}</ProcessDialog>}
  </div>;
}
