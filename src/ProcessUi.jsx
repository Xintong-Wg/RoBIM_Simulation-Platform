import { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

export function ProcessButton({ variant = 'secondary', size = 'sm', className = '', children, ...props }) {
  return <button type="button" {...props} className={`bmj-process-button bmj-process-button-${variant} bmj-process-button-${size} ${className}`}>{children}</button>;
}

export function ProcessDialog({ title, subtitle, onClose, children, actions, className = '' }) {
  const titleId = useId();
  const dialog = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus();
    const escape = event => { if (event.key === 'Escape') { event.preventDefault(); close.current(); } };
    window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('keydown', escape); if (previous?.isConnected) previous.focus(); };
  }, []);
  const trapFocus = event => {
    if (event.key !== 'Tab') return;
    const fields = [...dialog.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]')].filter(node => node.getClientRects().length);
    const first = fields[0], last = fields.at(-1);
    if (!first) { event.preventDefault(); return; }
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) { event.preventDefault(); first.focus(); }
  };
  return <div className="bmj-process-dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={dialog} className={`bmj-process-dialog ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={trapFocus}>
      <div className="bmj-process-dialog-header"><div><h2 id={titleId}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><ProcessButton variant="ghost" className="bmj-process-dialog-close" aria-label="关闭弹窗" onClick={onClose}><X size={16} /></ProcessButton></div>
      <div className="bmj-process-dialog-content">{children}</div>
      <div className="bmj-process-dialog-actions">{actions}</div>
    </div>
  </div>;
}

export function ProcessSwitch({ label, checked, disabled, onChange }) {
  return <button type="button" className="process-config-switch" role="switch" aria-label={label} aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}>
    <span aria-hidden="true">{checked ? '启用' : '禁用'}</span>
  </button>;
}
