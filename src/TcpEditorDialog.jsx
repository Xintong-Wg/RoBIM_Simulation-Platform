import { useEffect, useRef, useState } from 'react';
import { Crosshair, Plus, Trash2, WandSparkles, X } from 'lucide-react';
import { createTcpPreview } from './tcpPreview.js';
import { detectTcpKind } from './tcpGeometry.js';
import { rotateTcpAroundLocalAxis } from './tcpRotation.js';

const axisNames = ['X', 'Y', 'Z'];
const degreeValues = rotation => (rotation || [0, 0, 0]).map(value => Number((value * 180 / Math.PI).toFixed(2)));
const displayAnglesFor = tool => tool.calibrationAnglesDeg?.length === 3 && tool.calibrationRotation?.every((value, index) => Math.abs(value - tool.rotation?.[index]) < 1e-8) ? tool.calibrationAnglesDeg : degreeValues(tool.rotation);
const calibrated = generated => {
  const rotation = generated.rotation || [0, 0, 0];
  return { ...generated, calibrationAnglesDeg: degreeValues(rotation), calibrationRotation: [...rotation] };
};

function SignedSliderInput({ label, axis, value, unit, step, onChange }) {
  const [draft, setDraft] = useState(String(Number(value.toFixed(2))));
  useEffect(() => setDraft(String(Number(value.toFixed(2)))), [value]);
  const extent = unit === '°' ? Math.max(360, Math.ceil(Math.abs(value) / 90) * 90 + 90) : Math.max(500, Math.ceil(Math.abs(value) / 100) * 100 + 100);
  const commit = () => {
    const parsed = Number(draft.trim());
    if (draft.trim() && Number.isFinite(parsed)) onChange(parsed);
    else setDraft(String(Number(value.toFixed(2))));
  };
  return <div className={`tcp-axis-control axis-${axis.toLowerCase()}`}><label><span>{label}</span><input type="text" inputMode="decimal" aria-label={`${label} / ${unit}`} value={draft} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /><span>{unit}</span></label><input type="range" min={-extent} max={extent} step={step} value={value} aria-label={`${label} 拖动调整`} onChange={event => onChange(Number(event.target.value))} /></div>;
}

function TcpVector({ label, value, onChange }) {
  const current = value || [0, 0, 0];
  return <div className="tcp-vector"><span>{label} / mm</span><div>{axisNames.map((axis, index) => <SignedSliderInput key={axis} label={axis} axis={axis} value={current[index] * 1000} unit="mm" step={0.1} onChange={millimeters => onChange(current.map((entry, at) => at === index ? millimeters / 1000 : entry))} />)}</div></div>;
}

export function TcpEditorDialog({ instance, asset, initialLink, onSave, onClose, onError }) {
  const links = asset.links?.length ? asset.links : ['body'];
  const [link, setLink] = useState(initialLink || instance.tcpTools?.find(item => item.id === instance.activeTcpId)?.link || links.find(item => /割|切|抓|搬|磁|\.stl_base_link/i.test(item)) || links.find(item => /flange|tool0/i.test(item)) || links[0]);
  const [tools, setTools] = useState(instance.tcpTools || []);
  const [angleDisplays, setAngleDisplays] = useState(() => Object.fromEntries((instance.tcpTools || []).map(tool => [tool.id, displayAnglesFor(tool)])));
  const [activeId, setActiveId] = useState(instance.activeTcpId || instance.tcpTools?.[0]?.id || null);
  const [ready, setReady] = useState(false);
  const [picking, setPicking] = useState(false);
  const container = useRef(null);
  const preview = useRef(null);
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const activeTool = tools.find(item => item.id === activeId);

  useEffect(() => {
    preview.current = createTcpPreview(container.current, asset, instance, {
      onReady: () => setReady(true),
      onPick: position => {
        setTools(current => current.map(item => item.id === activeRef.current ? { ...item, position } : item));
        setPicking(false);
      },
      onError,
    });
    return () => { preview.current?.dispose(); preview.current = null; };
  }, [asset, instance.id]);
  useEffect(() => { if (ready) preview.current?.setLink(link); }, [link, ready]);
  useEffect(() => { if (ready) preview.current?.setTcp(activeTool); }, [activeTool, ready]);
  useEffect(() => preview.current?.setPicking(picking), [picking, ready]);
  useEffect(() => {
    if (!ready || tools.length) return;
    const kind = detectTcpKind(link);
    const generated = preview.current?.autoGenerate(kind, link) || { position: [0, 0, 0], rotation: [0, 0, 0] };
    const id = crypto.randomUUID().slice(0, 8);
    setTools([{ id, name: kind === 'handling' ? '搬运 TCP' : kind === 'camera' ? '相机 TCP' : '切割 TCP', kind, link, ...calibrated(generated) }]);
    setAngleDisplays({ [id]: degreeValues(generated.rotation) });
    setActiveId(id);
  }, [ready, tools.length]);
  useEffect(() => {
    const cancel = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [onClose]);

  const update = patch => setTools(current => current.map(item => item.id === activeId ? { ...item, ...patch } : item));
  const updateGenerated = generated => {
    update(calibrated(generated));
    setAngleDisplays(current => ({ ...current, [activeId]: degreeValues(generated.rotation) }));
  };
  const changeLocalAngle = (index, nextDegrees) => {
    const display = angleDisplays[activeId] || degreeValues(activeTool.rotation);
    const delta = nextDegrees - display[index];
    const rotation = rotateTcpAroundLocalAxis(activeTool.rotation || [0, 0, 0], index, delta);
    const nextDisplay = display.map((value, at) => at === index ? nextDegrees : value);
    update({ rotation, calibrationAnglesDeg: nextDisplay, calibrationRotation: [...rotation] });
    setAngleDisplays(current => ({ ...current, [activeId]: nextDisplay }));
  };
  const addTool = () => {
    const kind = detectTcpKind(link);
    const generated = preview.current?.autoGenerate(kind, link) || { position: [0, 0, 0], rotation: [0, 0, 0] };
    const id = crypto.randomUUID().slice(0, 8);
    setTools(current => [...current, { id, name: `TCP ${current.length + 1}`, kind, link, ...calibrated(generated) }]);
    setAngleDisplays(current => ({ ...current, [id]: degreeValues(generated.rotation) }));
    setActiveId(id);
  };
  const changeLink = nextLink => {
    setLink(nextLink);
    if (activeTool) {
      const generated = preview.current?.autoGenerate(activeTool.kind, nextLink) || { position: [0, 0, 0], rotation: [0, 0, 0] };
      update({ link: nextLink, ...calibrated(generated) });
      setAngleDisplays(current => ({ ...current, [activeId]: degreeValues(generated.rotation) }));
    }
  };
  return <div className="modal-backdrop" onClick={onClose}><div className="tcp-dialog" role="dialog" aria-modal="true" aria-labelledby="tcp-dialog-title" onClick={event => event.stopPropagation()}>
    <div className="modal-header"><div><small>TOOL CENTER POINT</small><h2 id="tcp-dialog-title">设置 TCP · {instance.name}</h2></div><button className="icon-button" title="关闭" aria-label="关闭 TCP 设置" onClick={onClose}><X size={18} /></button></div>
    <div className="tcp-dialog-body"><div className="tcp-preview"><div ref={container} className="tcp-preview-canvas" /><div className="tcp-preview-hint">{picking ? '点击网格表面设置 TCP 点' : '独立 3D 视图 · 左键旋转，滚轮缩放'}</div><div className="tcp-preview-axis-legend" aria-label="TCP 坐标轴颜色"><span className="axis-x">X 红</span><span className="axis-y">Y 蓝</span><span className="axis-z">Z 绿</span></div></div><div className="tcp-editor-fields">
      <div className="tcp-tool-heading"><strong>TCP Tools</strong><button onClick={addTool} title="新增 TCP"><Plus size={15} /> 新增</button></div>
      <div className="tcp-tool-list">{tools.map(item => <div className={`tcp-tool-row ${item.id === activeId ? 'active' : ''}`} key={item.id}><button onClick={() => { setActiveId(item.id); setLink(item.link); }} title={`切换到 ${item.name}`}>{item.name}</button><button title={`删除 ${item.name}`} aria-label={`删除 ${item.name}`} onClick={() => { setTools(current => current.filter(tool => tool.id !== item.id)); if (item.id === activeId) setActiveId(tools.find(tool => tool.id !== item.id)?.id || null); }}><Trash2 size={13} /></button></div>)}</div>
      {activeTool && <><label className="process-field">名称<input value={activeTool.name} onChange={event => update({ name: event.target.value })} /></label><label className="process-field">工艺类型<select value={activeTool.kind} onChange={event => update({ kind: event.target.value })}><option value="cutting">切割割炬</option><option value="handling">搬运磁铁</option><option value="camera">虚拟相机</option></select></label><label className="process-field">绑定部件<select value={link} onChange={event => changeLink(event.target.value)}>{links.map(item => <option key={item} value={item}>{item}</option>)}</select></label><div className="tcp-pick-actions"><button onClick={() => { const generated = preview.current?.autoGenerate(activeTool.kind, link); if (generated) updateGenerated(generated); else onError(new Error('当前部件没有可识别的网格')); }}><WandSparkles size={14} /> 自动识别特征</button><button className={picking ? 'active' : ''} onClick={() => setPicking(current => !current)}><Crosshair size={14} /> 点选网格</button></div><TcpVector label="TCP 位置" value={activeTool.position} onChange={position => update({ position })} /><div className="tcp-vector"><span>TCP 姿态 A/B/C / ° · 绕当前局部轴旋转</span><div>{axisNames.map((axis, index) => <SignedSliderInput key={`${activeId}:${axis}`} label={`${['A', 'B', 'C'][index]} (${axis})`} axis={axis} value={(angleDisplays[activeId] || degreeValues(activeTool.rotation))[index]} unit="°" step={0.1} onChange={degrees => changeLocalAngle(index, degrees)} />)}</div></div><p className="process-help">位置和角度输入可填正负值。A/B/C 每次绕当前 TCP 的 X/Y/Z 轴旋转，预览轴与保存后的 TCP 姿态一致。相机 TCP 的 +Z 作为成像方向。</p></>}
    </div></div><div className="modal-actions"><button className="ghost-button" onClick={onClose}>取消</button><button className="accent-button" onClick={() => { onSave({ tcpTools: tools, activeTcpId: activeId }); onClose(); }}>保存 TCP</button></div>
  </div></div>;
}
