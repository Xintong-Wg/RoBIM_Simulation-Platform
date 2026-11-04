import { useEffect, useState } from 'react';

const palette = ['#89939e', '#e56b24', '#f2ad26', '#39a77c', '#2c8ac0', '#7a69c5', '#e05d7e', '#2f4250', '#ffffff', '#1e2329'];

function validColor(value) {
  if (!/^#[0-9a-fA-F]{6}$/.test(value)) return null;
  return value.toLowerCase();
}

export function ColorEditor({ color, onChange }) {
  const [draft, setDraft] = useState(color);
  useEffect(() => setDraft(color), [color]);
  const choose = value => {
    setDraft(value);
    onChange(value);
  };

  return <div className="color-editor">
    <div className="section-heading">当前状态颜色</div>
    <div className="color-palette" role="group" aria-label="预设调色板">
      {palette.map(value => <button key={value} className={color.toLowerCase() === value ? 'active' : ''} style={{ background: value }} aria-label={`选择颜色 ${value}`} title={value} onClick={() => choose(value)} />)}
    </div>
    <div className="color-input-row">
      <label className="color-picker-label">自定义<input type="color" aria-label="自定义颜色调色板" value={validColor(color) || '#89939e'} onChange={event => choose(event.target.value)} /></label>
      <label className="color-code-label">色号<input aria-label="颜色色号" value={draft} onChange={event => { setDraft(event.target.value); const value = validColor(event.target.value); if (value) onChange(value); }} onBlur={() => setDraft(color)} placeholder="#RRGGBB" maxLength={7} /></label>
    </div>
    <span className="color-editor-help">颜色按当前组件的状态保存，并写入导出包的 scene.json。</span>
  </div>;
}
