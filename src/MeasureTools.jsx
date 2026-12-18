import { useEffect, useId, useRef, useState } from 'react';
import { Crosshair, Ruler, Square, X } from 'lucide-react';

const millimeters = value => `${(value * 1000).toFixed(2)} mm`;

export function MeasureTools({ mode, result, onModeChange, onClear }) {
  const [open, setOpen] = useState(false);
  const root = useRef(null);
  const trigger = useRef(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const closeOutside = event => {
      if (!root.current?.contains(event.target)) setOpen(false);
    };
    const closeOnEscape = event => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  return <div className="measure-floating" ref={root}>
    <button ref={trigger} type="button" className={`measure-trigger${mode ? ' active' : ''}`} title={mode ? `测距 · ${mode === 'point' ? '点距' : '面距'}` : '测距'} aria-label="测距" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen(current => !current)}>
      <Ruler size={18} />
    </button>
    {open && <section className="measure-popover" id={panelId} aria-label="测距工具">
      <div className="measure-heading"><strong>测距</strong><button type="button" aria-label="收起测距工具" title="收起" onClick={() => { setOpen(false); trigger.current?.focus(); }}><X size={14} /></button></div>
      <div className="measure-mode-options">
        <button type="button" className={mode === 'point' ? 'active' : ''} aria-pressed={mode === 'point'} onClick={() => onModeChange(mode === 'point' ? null : 'point')}><Crosshair size={15} />点距</button>
        <button type="button" className={mode === 'face' ? 'active' : ''} aria-pressed={mode === 'face'} onClick={() => onModeChange(mode === 'face' ? null : 'face')}><Square size={15} />面距</button>
      </div>
      <p className="measure-hint">{mode === 'point' ? '依次点击两个顶点，测量直线与轴向距离' : mode === 'face' ? '依次点击两个面，测量面中心距离' : '选择一种测距方式'}</p>
      {result && <dl className="measure-readout" aria-live="polite">
        <div><dt>{mode === 'point' ? '直线长度' : '面中心距离'}</dt><dd>{millimeters(result.distance)}</dd></div>
        {mode === 'point' && ['dx', 'dy', 'dz'].map(axis => <div key={axis}><dt>{axis}</dt><dd>{millimeters(result[axis])}</dd></div>)}
      </dl>}
      {mode === 'point' && <small className="measure-coordinate-note">dx / dy / dz 为世界坐标轴向绝对距离</small>}
      {mode && <div className="measure-actions"><button type="button" onClick={onClear}>重新测量</button><button type="button" onClick={() => onModeChange(null)}>退出测距</button></div>}
    </section>}
  </div>;
}
