import { useEffect, useRef, useState } from 'react';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';

export function ProcessDisplaySettings({ grid, onGridChange, layers, onLayerChange }) {
  const [open, setOpen] = useState(false);
  const panel = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    if (!open) return;
    const closeOutside = event => {
      if (!panel.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
    };
  }, [open]);
  return <div className="process-display" ref={panel} onKeyDown={event => {
    if (open && event.key === 'Escape') {
      event.stopPropagation();
      setOpen(false);
      trigger.current.focus();
    }
  }}>
    <button type="button" ref={trigger} className={open ? 'active' : ''} aria-expanded={open} onClick={() => setOpen(!open)}>
      <SlidersHorizontal size={15} /> 显示设置 <ChevronDown size={14} />
    </button>
    {open && <div className="process-display-options" role="group" aria-label="显示设置">
      <label><input type="checkbox" checked={layers.points} onChange={event => onLayerChange({ ...layers, points: event.target.checked })} />路径点</label>
      <label><input type="checkbox" checked={layers.lines} onChange={event => onLayerChange({ ...layers, lines: event.target.checked })} />路径线</label>
      <label><input type="checkbox" checked={grid} onChange={event => onGridChange(event.target.checked)} />地面网格</label>
    </div>}
  </div>;
}
