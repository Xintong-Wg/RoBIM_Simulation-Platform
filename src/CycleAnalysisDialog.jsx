import { useEffect } from 'react';
import { Clock3, X } from 'lucide-react';
import { analyzeTaskCycle } from './cycleAnalysis.js';

const seconds = value => `${value.toFixed(1)} s`;

export function CycleAnalysisDialog({ task, process, instances, assets, onClose }) {
  const report = analyzeTaskCycle(process, task, instances, assets);
  useEffect(() => {
    const onKeyDown = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return <div className="modal-backdrop" onClick={onClose}>
    <div className="cycle-dialog" role="dialog" aria-modal="true" aria-labelledby="cycle-dialog-title" onClick={event => event.stopPropagation()}>
      <div className="modal-header"><div><small>PROCESS CYCLE REPORT</small><h2 id="cycle-dialog-title"><Clock3 size={20} /> 节拍分析报告</h2><p>{task.name} · 基于当前工艺点位与工作站资源锁</p></div><button className="icon-button" autoFocus title="关闭报告" aria-label="关闭报告" onClick={onClose}><X size={18} /></button></div>
      {report.operationCount ? <div className="cycle-dialog-content">
        <div className="cycle-metrics"><div><span>预计任务节拍</span><strong>{seconds(report.totalSeconds)}</strong></div><div><span>工序工作量</span><strong>{seconds(report.workSeconds)}</strong></div><div><span>已分析工序</span><strong>{report.rows.length} / {report.operationCount}</strong></div></div>
        <div className="cycle-report-heading"><strong>工序时间线</strong><span>按前置工序、机器人、共享区域与共用轴排程</span></div>
        <div className="cycle-table-wrap"><table className="cycle-table"><thead><tr><th>工序</th><th>机器人</th><th>开始</th><th>耗时</th><th>结束</th><th>行程</th></tr></thead><tbody>{report.rows.map(row => <tr key={row.operation.id}><td><strong>{row.name}</strong><small>{row.operation.type === 'cutting' ? '切割' : '搬运'} · {row.pointCount} 点 · {row.planned ? '有逆解轨迹' : '点位估算'}</small></td><td>{row.robotName}</td><td>{seconds(row.startSeconds)}</td><td>{seconds(row.durationSeconds)}</td><td>{seconds(row.endSeconds)}</td><td>{Math.round(row.distanceMm)} mm</td></tr>)}</tbody></table></div>
        {report.bottleneck && <p className="cycle-bottleneck">耗时最长：<strong>{report.bottleneck.name}</strong>，约 {seconds(report.bottleneck.durationSeconds)}。</p>}
        {report.warnings.length > 0 && <div className="cycle-warnings"><strong>待完善</strong><ul>{report.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
        <p className="cycle-method">估算采用 0.5 秒仿真时间步和逐点速度；不含机器人加减速、切割启停、抓放动作与设备 I/O。未生成逆解轨迹时不计入机器人到首点的行程。该报告不代表实际产线节拍。</p>
      </div> : <div className="cycle-empty">该任务尚无工序。先选择零件，配置切割或搬运工序后再分析。</div>}
      <div className="modal-actions"><button className="ghost-button" onClick={onClose}>关闭</button></div>
    </div>
  </div>;
}
