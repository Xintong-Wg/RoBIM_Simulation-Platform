import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronUp, ClipboardList, FileSpreadsheet, RefreshCw } from 'lucide-react';

const time = timestamp => new Date(timestamp).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });

export function ProcessLog({ entries, activeSceneId, onNavigate, onReport, onExport, exporting, loading = false }) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const body = useRef(null);
  useEffect(() => { if (expanded && body.current) body.current.scrollTop = body.current.scrollHeight; }, [entries.length, expanded]);
  const warnings = entries.filter(entry => entry.level === 'warning' || entry.level === 'error').length;
  return <section className="process-log" aria-label="过程日志">
    <button className="process-log-toggle" aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined} onClick={() => setExpanded(current => !current)}>
      <ClipboardList size={16} /><strong>过程日志</strong><span>{entries.length} 条{warnings ? ` · ${warnings} 项待关注` : ''}</span>{expanded ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
    </button>
    {expanded && <div className="process-log-details" id={detailsId}>
      <div className="process-log-bar">
        <button className="process-log-run" onClick={onReport} disabled={loading}><RefreshCw size={14} /> 生成报告</button>
        <button className="process-log-run" onClick={onExport} disabled={exporting || loading} title="重新检查当前勾选任务并导出 Excel"><FileSpreadsheet size={14} /> {exporting ? '导出中…' : '导出 Excel'}</button>
      </div>
      <div className="process-log-body" role="log" aria-live="polite" ref={body}>{entries.length ? entries.map(entry => <div className={`process-log-entry ${entry.level}`} key={entry.id}><time dateTime={new Date(entry.timestamp).toISOString()}>{time(entry.timestamp)}</time><span className="process-log-section">{entry.section}</span><div className="process-log-content"><p>{entry.message}</p>{entry.workpieceId && entry.sceneId === activeSceneId && (entry.level === 'error' || entry.level === 'warning') && <button type="button" className="process-log-locate" onClick={() => onNavigate(entry)}><ArrowUpRight size={12} /> 定位工艺流程</button>}</div></div>) : <div className="process-log-empty">点击“生成报告”检查场景、工艺点可达性、轨迹与干涉候选。</div>}</div>
    </div>}
  </section>;
}
