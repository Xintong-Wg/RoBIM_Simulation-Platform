import { useState } from 'react';
import { buildPostControl, parsePostSignalCsv, validatePostSignals } from './postControl.js';

export function postControlStatus(scene, system, settings) {
  try {
    if (!system) return { error: '请选择机器人系统' };
    const control = buildPostControl(scene, system);
    let error = '';
    try { validatePostSignals(control, settings); } catch (failure) { error = failure.message; }
    return { control, error };
  } catch (failure) { return { error: failure.message }; }
}

export function PostControlFields({ status, value, onChange }) {
  const [importError, setImportError] = useState('');
  const signals = status.control?.signals || [];
  const configured = signals.filter(signal => Number.isInteger(value.signals?.[signal.key]) && value.signals[signal.key] > 0).length;
  const template = () => {
    const quote = entry => `"${String(entry ?? '').replaceAll('"', '""')}"`;
    const csv = [['signal', 'direction', 'number', 'description'], ...signals.map(signal => [signal.key, signal.direction, value.signals?.[signal.key] || '', signal.label])].map(row => row.map(quote).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'fanuc-io-map.csv';
    anchor.click();
    URL.revokeObjectURL(url);
  };
  return <fieldset className="post-control-fields"><legend>工序控制与 I/O 映射 · {configured}/{signals.length}</legend>
    <p>按仿真工序顺序等待前步完成。PLC 须原子分配每道工序的全部干涉区、机器人、工件和目标空位；收到完成信号后更新占位。相机等外部工序的完成信号也须接入。</p>
    <div className="post-dialog-fields">
      <label>等待超时 / ms<input type="number" min="100" max="3600000" value={value.timeoutMs} onChange={event => onChange({ ...value, timeoutMs: Number(event.target.value) })} /></label>
      <label>保留 R 起始编号<input type="number" min="1" max="9999" value={value.registerStart} onChange={event => onChange({ ...value, registerStart: Number(event.target.value) })} /></label>
      <label>保留姿态 PR 编号<input type="number" min="1" max="9999" value={value.positionRegister} onChange={event => onChange({ ...value, positionRegister: Number(event.target.value) })} /></label>
    </div>
    <p>占用 R[{value.registerStart}]–R[{Number(value.registerStart) + (status.control?.operations.length || 0) + 11}]、PR[{value.positionRegister}]；请避开现场已有寄存器。TCP / 法兰夹角使用仿真参数，并随基座映射转换参考方向。</p>
    <div className="post-control-tools"><button className="ghost-button" type="button" onClick={template} disabled={!signals.length}>下载 I/O 点表模板</button><label>导入已填点表<input type="file" accept=".csv,text/csv" disabled={!signals.length} onChange={async event => {
      const input = event.target;
      const file = input.files?.[0];
      if (!file) return;
      try { const mapped = parsePostSignalCsv(await file.text(), status.control); onChange({ ...value, signals: { ...value.signals, ...mapped } }); setImportError(''); }
      catch (failure) { setImportError(failure.message); }
      finally { input.value = ''; }
    }} /></label></div>
    {importError && <p role="alert" className="post-control-error">{importError}</p>}
    <details><summary>查看导出的工序判断与资源范围</summary>{status.control?.operations.map(operation => <div className="post-control-operation" key={operation.id}><strong>{operation.name}</strong><p>前步：{operation.dependsOnIds.map(id => status.control.graph.find(item => item.id === id)?.name || id).join('、') || '无'}</p><p>资源：{operation.resources.join(' / ')}{operation.destination ? ` / 目标区 ${operation.destination.name}（容量 ${operation.destination.capacity}）` : ''}</p><p>{operation.orientation.enabled ? `TCP：${operation.orientation.tcp.angleDeg}° ± ${operation.orientation.tcp.toleranceDeg}°；法兰：${operation.orientation.flange.angleDeg}° ± ${operation.orientation.flange.toleranceDeg}°` : '本工序不限制 TCP / 法兰极角'}</p></div>)}</details>
    <details open={signals.length < 15}><summary>配置 DI / DO 编号（{signals.length} 项，未配置完整无法生成 / 发送）</summary><div className="post-io-list">{signals.map(signal => <label key={signal.key}><span>{signal.label}<small>{signal.key}</small></span><span>{signal.direction}<input aria-label={`${signal.label} ${signal.direction}`} type="number" min="1" max="4096" placeholder="未配置" value={value.signals?.[signal.key] ?? ''} onChange={event => onChange({ ...value, signals: { ...value.signals, [signal.key]: event.target.value === '' ? null : Number(event.target.value) } })} /></span></label>)}</div></details>
    {status.error && <p role="status" className="post-control-error">{status.error}</p>}
  </fieldset>;
}
