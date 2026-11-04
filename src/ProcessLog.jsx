import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, ClipboardList, RefreshCw } from 'lucide-react';

const time = timestamp => new Date(timestamp).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });

export function ProcessLog({ entries, onReport }) {
  const [expanded, setExpanded] = useState(false);
  const body = useRef(null);
  useEffect(() => { if (expanded && body.current) body.current.scrollTop = body.current.scrollHeight; }, [entries.length, expanded]);
  const warnings = entries.filter(entry => entry.level === 'warning' || entry.level === 'error').length;
  return <section className={`process-log ${expanded ? 'expanded' : ''}`} aria-label="仿真报告日志">
    <div className="process-log-bar"><button className="process-log-toggle" aria-expanded={expanded} onClick={() => setExpanded(current => !current)}><ClipboardList size={16} /><strong>仿真报告</strong><span>{entries.length} 条{warnings ? ` · ${warnings} 项待关注` : ''}</span>{expanded ? <ChevronDown size={15} /> : <ChevronUp size={15} />}</button>{expanded && <button className="process-log-run" onClick={onReport}><RefreshCw size={14} /> 生成报告</button>}</div>
    {expanded && <div className="process-log-body" role="log" aria-live="polite" ref={body}>{entries.length ? entries.map(entry => <div className={`process-log-entry ${entry.level}`} key={entry.id}><time dateTime={new Date(entry.timestamp).toISOString()}>{time(entry.timestamp)}</time><span className="process-log-section">{entry.section}</span><p>{entry.message}</p></div>) : <div className="process-log-empty">点击“生成报告”检查场景、工艺点可达性、轨迹与干涉候选。</div>}</div>}
  </section>;
}
