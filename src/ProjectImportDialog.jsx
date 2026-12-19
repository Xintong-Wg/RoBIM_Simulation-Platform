import React, { useState } from 'react';
import { Upload, X } from 'lucide-react';
import './project-import.css';

export default function ProjectImportDialog({ busy, file, preview, conflict, onConflict, onFile, onSubmit, onClose }) {
  const [trusted, setTrusted] = useState(false);
  const scene = preview?.scenes?.[0];
  const station = preview?.kind === 'station';
  return <div className="modal-backdrop" onClick={() => !busy && onClose()}>
    <form className="import-modal project-import-modal" role="dialog" aria-modal="true" aria-label="导入整站或资源"
      onClick={event => event.stopPropagation()} onSubmit={onSubmit}>
      <div className="modal-header">
        <div><small>PROJECT IMPORT</small><h2>导入整站或资源</h2></div>
        <button type="button" className="icon-button" aria-label="关闭" disabled={busy} onClick={onClose}><X size={18} /></button>
      </div>
      <label className="drop-zone"><Upload size={26} />
        <strong>{file?.name || '选择整站 ZIP'}</strong>
        <span>无需解压。也支持场景 JSON、独立工艺包和旧项目 ZIP。</span>
        <input type="file" disabled={busy} accept=".json,.zip,.robim-project" onChange={event => {
          const selected = event.target.files[0];
          event.target.value = '';
          if (selected) { setTrusted(false); onFile(selected); }
        }} />
      </label>
      {busy && <div role="status">{preview ? '正在安装并打开，请稍候…' : '正在校验文件、模型和流程版本…'}</div>}
      {preview && <section className="import-preview">
        <strong>{preview.name}</strong>
        {station ? <>
          <div>{preview.assets} 项资源 · {scene.instances} 个实例 · {scene.workpieces} 件测试零件</div>
          <div>{scene.tasks} 个仿真任务 · {scene.operations} 道工序 · {scene.trajectories} 条轨迹</div>
          {preview.packages.map(item => <div key={item.id}>工艺包：{item.name} v{item.version}（{item.reused ? '复用' : '安装'}）</div>)}
          {preview.workflowRefs.map(item => <div key={item.workflowId}>流程：{item.workflowId} v{item.workflowVersion}</div>)}
        </> : preview.package ? <div>{preview.package.kind} · v{preview.package.version}</div>
          : <div>{preview.scenes?.length || 0} 个场景 · {scene?.tasks || 0} 个仿真任务</div>}
        {preview.warnings?.slice(0, 5).map(warning => <div key={warning}>{warning}</div>)}
      </section>}
      {(!station || preview.warnings.length > 0) && <label className="field-label">{station ? '相同场景 ID' : '同名数据处理'}
        <select value={conflict} disabled={busy} onChange={event => onConflict(event.target.value)}>
          <option value="rename">保留原数据，导入为副本（推荐）</option>
          <option value="overwrite">覆盖并自动备份原数据</option>
          <option value="skip">跳过导入</option>
        </select>
      </label>}
      {station && <label className="station-trust"><input type="checkbox" name="trusted" required checked={trusted}
        disabled={busy} onChange={event => setTrusted(event.target.checked)} />我信任此来源，允许加载包内的工艺代码。导入后不会自动启动仿真。</label>}
      <div className="modal-actions">
        <button type="button" className="ghost-button" disabled={busy} onClick={onClose}>取消</button>
        <button className="accent-button" disabled={!preview || busy || (station && !trusted)}>{station ? '导入并打开' : '开始导入'}</button>
      </div>
    </form>
  </div>;
}
