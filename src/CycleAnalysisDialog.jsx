import { useEffect } from 'react';
import { Clock3, Download, X } from 'lucide-react';
import { analyzeTaskCycle, createTaskCycleExport } from './cycleAnalysis.js';
import { cycleTimeGroups, summarizeCycleTimes, workpieceCycleTimes } from './cycleTimeDisplay.js';

const minutes = seconds => seconds == null ? '—' : (seconds / 60).toFixed(2);

function CycleTimeChart({ rows, groups, summary }) {
  const maxMinutes = (summary.total ?? 0) / 60;
  const rawStep = maxMinutes / 4 || 0.01;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const step = Math.max(0.01, [1, 2, 2.5, 5, 10].find(value => value * magnitude >= rawStep) * magnitude);
  const limitSeconds = step * 4 * 60;
  return <figure className="cycle-figure">
    <figcaption className="cycle-heading"><h3>节拍构成</h3><span>单位：min</span></figcaption>
    {groups.length > 0 && <div className="cycle-legend">{groups.map(({ id, label }) => <span key={id}><i className={'cycle-color-' + id} />{label}</span>)}</div>}
    {!rows.length && <p className="cycle-empty">暂无可绘制的完整工件节拍。</p>}
    <div className="cycle-chart">
      {[...rows, summary].map(row => {
        const description = groups.filter(({ id }) => row.chart[id] > 0).map(({ id, label }) => label + ' ' + minutes(row.chart[id]) + ' min').join('，');
        return <div className={'cycle-chart-row' + (row === summary ? ' cycle-chart-summary' : '')} key={row === summary ? 'summary' : 'part-' + row.id}>
          <span className="cycle-chart-name" title={row.name}>{row.name}</span>
          <div className="cycle-chart-track" role="img" aria-label={row.name + '：' + (row.total == null ? '暂无数据' : description || '无耗时')} title={description}>
            {groups.filter(({ id }) => row.chart[id] > 0).map(({ id, label }) => <span className={'cycle-color-' + id} key={id} style={{ width: (row.chart[id] / limitSeconds * 100) + '%' }} title={label + ' ' + minutes(row.chart[id]) + ' min'} />)}
          </div>
          <strong className="cycle-chart-total">{minutes(row.total)}</strong>
        </div>;
      })}
      {rows.length > 0 && <div className="cycle-chart-axis" aria-hidden="true"><div>{Array.from({ length: 5 }, (_, index) => <span key={index} style={{ left: index * 25 + '%' }}>{Number((index * step).toFixed(2))}</span>)}</div></div>}
    </div>
  </figure>;
}

export function CycleAnalysisDialog({ task, process, instances, assets, onClose }) {
  const report = analyzeTaskCycle(process, task, instances, assets);
  const rows = report.workpieces.map(workpieceCycleTimes);
  const summary = summarizeCycleTimes(rows);
  const chartRows = rows.filter(row => row.total != null && row.total >= 0).sort((a, b) => a.total - b.total);
  const tableGroups = cycleTimeGroups.filter(({ id }) => id !== 'parallel' && rows.some(row => row.table[id] > 0));
  const chartGroups = cycleTimeGroups.filter(({ id }) => chartRows.some(row => row.chart[id] > 0));
  const hasEstimates = report.warnings.some(warning => warning.includes('尚无匹配的逆解轨迹'));
  const note = [
    !report.complete && '分析尚未完整，仅显示当前可统计的数据。',
    hasEstimates && '无轨迹工序按点位估算。',
    chartGroups.some(({ id }) => id === 'parallel') && '表中各工序分别计时；图中重叠时段只计一次。',
    chartRows.length < rows.length && '未完整排程的工件不计入任务总节拍。',
  ].filter(Boolean).join(' ');
  const exportJson = () => {
    const blob = new Blob([JSON.stringify(createTaskCycleExport(report, task), null, 2)], { type: 'application/json;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = String(task.name || 'task').replace(/[\\/:*?"<>|]/g, '_') + '-节拍分析.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  };
  useEffect(() => {
    const onKeyDown = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return <div className="modal-backdrop" onClick={onClose}>
    <div className="cycle-dialog" role="dialog" aria-modal="true" aria-labelledby="cycle-dialog-title" onClick={event => event.stopPropagation()}>
      <header className="modal-header"><div><h2 id="cycle-dialog-title"><Clock3 size={20} /> 节拍分析</h2><p className="cycle-task-name">{task.name}</p></div><button className="icon-button" autoFocus title="关闭" aria-label="关闭节拍分析" onClick={onClose}><X size={18} /></button></header>
      {report.operationCount && rows.length ? <div className="cycle-dialog-content">
        <section aria-labelledby="cycle-table-title">
          <div className="cycle-heading"><h3 id="cycle-table-title">工件加工时间</h3><span>单位：min · 总计按工件求和</span></div>
          <div className="cycle-table-wrap"><table className="cycle-table" aria-labelledby="cycle-table-title">
            <thead><tr><th scope="col">工件</th>{tableGroups.map(({ id, label }) => <th scope="col" key={id}>{label}</th>)}<th scope="col" className="cycle-total">总节拍</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.id}>
              <th scope="row">{row.name}{row.total == null && <small>未完整排程</small>}</th>
              {tableGroups.map(({ id }) => <td key={id}>{minutes(row.analyzedOperationCount ? row.table[id] : null)}</td>)}
              <td className="cycle-total">{minutes(row.total)}</td>
            </tr>)}</tbody>
            <tfoot><tr>
              <th scope="row">任务总节拍</th>
              {tableGroups.map(({ id }) => <td key={id}>{minutes(summary.total == null ? null : summary.table[id])}</td>)}
              <td className="cycle-total">{minutes(summary.total)}</td>
            </tr></tfoot>
          </table></div>
        </section>
        <CycleTimeChart rows={chartRows} groups={chartGroups} summary={summary} />
        {note && <p className="cycle-note">{note}</p>}
      </div> : <div className="cycle-empty">{report.operationCount ? '暂无关联工件的工序。' : '该任务尚无工序。'}</div>}
      <footer className="modal-actions"><button className="ghost-button" onClick={exportJson}><Download size={14} /> 导出 JSON</button><button className="ghost-button" onClick={onClose}>关闭</button></footer>
    </div>
  </div>;
}
