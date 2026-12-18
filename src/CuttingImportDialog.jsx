import { useEffect, useRef, useState } from 'react';
import { ProcessButton, ProcessDialog } from './ProcessUi.jsx';
import { importCuttingDrawing } from './cuttingLibrary.js';

function DrawingPreview({ part }) {
  const [width, height] = part.size.map(value => value * 1000);
  const margin = Math.max(width, height) * .08 || 1;
  const line = points => points.map(point => `${point[0]},${-point[1]}`).join(' ');
  const origin = part.cuttingOriginMm;
  return <div className="cutting-preview-part"><svg viewBox={`${-width / 2 - margin} ${-height / 2 - margin} ${width + margin * 2} ${height + margin * 2}`} role="img" aria-label={`${part.name} 轮廓与坡口预览`}>
    <path d={part.contours.map(contour => `M ${line(contour.points.map(point => point.map(value => value * 1000)))} Z`).join(' ')} className="cutting-preview-plate" fillRule="evenodd" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    {part.cuttingSource.contours.flatMap(contour => contour.edges.filter(edge => edge.bevels?.length).map((edge, index) => <polyline key={`${contour.id}-${index}`} points={line(edge.points.map(point => point.map((value, axis) => value - origin[axis])))} fill="none" className="cutting-preview-bevel" strokeWidth="3" vectorEffect="non-scaling-stroke" />))}
  </svg><strong>{part.name}</strong><small>{width.toFixed(1)} × {height.toFixed(1)} mm · 板厚 {(part.thickness * 1000).toFixed(1)} mm · 坡口 {part.cuttingSource.meta.annotation_count || 0} 处</small></div>;
}

export function CuttingImportDialog({ files, onConfirm, onClose }) {
  const [entries, setEntries] = useState(() => files.map(file => ({ file, thickness: '10', loading: true, parts: [] })));
  const alive = useRef(true);
  const requests = useRef(new Map());
  const patch = (index, change) => setEntries(current => current.map((entry, at) => at === index ? { ...entry, ...change } : entry));
  const parse = async (index, file, thickness) => {
    const request = Symbol();
    requests.current.set(index, request);
    patch(index, { loading: true, error: '' });
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error('DXF 超过 20 MB');
      if (!Number.isFinite(Number(thickness)) || Number(thickness) <= 0 || Number(thickness) > 1000) throw new Error('板厚应大于 0 且不超过 1000 mm');
      const parts = await importCuttingDrawing(file, Number(thickness));
      if (alive.current && requests.current.get(index) === request) patch(index, { parts, parsedThickness: thickness, loading: false, error: '' });
    } catch (error) {
      if (alive.current && requests.current.get(index) === request) patch(index, { loading: false, error: error.message });
    }
  };
  useEffect(() => {
    alive.current = true;
    files.forEach((file, index) => parse(index, file, '10'));
    return () => { alive.current = false; requests.current.clear(); };
  }, [files]);
  const ready = entries.every(entry => !entry.loading && !entry.error && entry.parts.length && (entry.parts.every(part => part.cuttingThicknessSource === 'drawing') || entry.parsedThickness === entry.thickness));
  return <ProcessDialog title="预览并确认导入图纸" subtitle="灰色为零件轮廓，橙色为已识别的坡口边。确认后加入任务并生成工艺。" className="cutting-import-modal" onClose={onClose} actions={<><ProcessButton size="md" onClick={onClose}>取消</ProcessButton><ProcessButton size="md" variant="primary" disabled={!ready} onClick={() => onConfirm(entries.flatMap(entry => entry.parts))}>确认导入 {entries.reduce((sum, entry) => sum + entry.parts.length, 0)} 个零件</ProcessButton></>}>
    <div className="cutting-import-files">{entries.map((entry, index) => {
      const automatic = entry.parts.length > 0 && entry.parts.every(part => part.cuttingThicknessSource === 'drawing');
      const warnings = [...new Set(entry.parts.flatMap(part => part.cuttingWarnings || []))];
      return <section key={index}><strong>{entry.file.name}</strong>{!entry.loading && (automatic ? <p className="process-help">图框板厚已自动识别，使用图纸中的板厚。</p> : <div className="cutting-import-thickness"><label className="field-label">{entry.parts.some(part => part.cuttingThicknessSource === 'drawing') ? '未标明板厚的零件 / mm' : '板厚 / mm'}<input type="number" min="0.1" max="1000" step="0.1" value={entry.thickness} onChange={event => patch(index, { thickness: event.target.value })} /></label><ProcessButton onClick={() => parse(index, entry.file, entry.thickness)}>更新预览</ProcessButton></div>)}
        {entry.loading ? <p role="status">工艺库正在解析图纸…</p> : entry.error ? <p className="cutting-import-error" role="alert">{entry.error}</p> : <><div className="cutting-preview-grid">{entry.parts.map(part => <DrawingPreview key={part.id} part={part} />)}</div>{warnings.map(warning => <p className="process-help" key={warning}>{warning}</p>)}</>}
        {!entry.loading && !automatic && entry.parsedThickness !== entry.thickness && !entry.error && <p className="process-help">板厚已修改，请更新预览后确认导入。</p>}
      </section>;
    })}</div>
  </ProcessDialog>;
}
