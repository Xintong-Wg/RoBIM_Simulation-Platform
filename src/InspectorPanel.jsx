import { useState } from 'react';
import { Box, Crosshair, Magnet, Move, Plus, Trash2, X } from 'lucide-react';
import { BASE_HEIGHT, RAIL_ASSET_ID, RAIL_HEIGHT, RAIL_WIDTH, railJoints, railParameters } from '../parametricRail.js';
import { GANTRY_ASSET_ID, gantryJoints, gantryParameters } from '../parametricGantry.js';
import { HANDLING_GANTRY_ASSET_ID, handlingGantryFields, handlingGantryJoints, handlingGantryParameters } from '../parametricHandlingGantry.js';
import { MARKER_ASSET_ID, markerCapacity, markerHeight, markerKind, markerKinds, markerSize } from '../markerZone.js';
import { componentLinks } from './componentLinks.js';
import { ColorEditor } from './ColorEditor.jsx';
import { materialTypes } from './materialAppearance.js';
import { sceneRobotSystems } from './robotSystems.js';

export function NumberField({ value, onChange, min = -Infinity, max = Infinity, ariaLabel }) {
  const [draft, setDraft] = useState(null);
  const parse = raw => raw.trim() === '' ? null : Number(raw);
  return <input
    type="text"
    inputMode="decimal"
    aria-label={ariaLabel}
    value={draft ?? Number(value || 0)}
    onFocus={event => setDraft(event.target.value)}
    onChange={event => {
      const raw = event.target.value;
      if (!/^-?(?:\d+\.?\d*|\.\d*)?$/.test(raw)) return;
      setDraft(raw);
      const number = parse(raw);
      if (number !== null && Number.isFinite(number) && number >= min && number <= max) onChange(number);
    }}
    onBlur={event => {
      const number = parse(event.target.value);
      if (number !== null && Number.isFinite(number)) onChange(Math.min(max, Math.max(min, number)));
      setDraft(null);
    }}
  />;
}

function VectorFields({ label, values, onChange, sliders = false, factor = 1 }) {
  return <div className="vector-fields"><span>{label}</span>{['X', 'Y', 'Z'].map((axis, index) => {
    const change = value => onChange(values.map((current, at) => at === index ? value / factor : current));
    const displayValue = Number(((Number(values[index]) || 0) * factor).toFixed(3));
    const range = Math.max(30, Math.ceil(Math.abs(Number(values[index]) || 0)));
    return <div className="vector-axis" key={axis}><label><small>{axis}</small><NumberField value={displayValue} ariaLabel={`${label} ${axis}`} onChange={change} /></label>{sliders && <input type="range" aria-label={`${label} ${axis} 滑块`} min={-range} max={range} step="0.01" value={values[index]} onChange={event => change(Number(event.target.value))} />}</div>;
  })}</div>;
}

export function JointControls({ joints, values, onChange }) {
  if (!joints?.length) return <div className="helper-text">此资源没有可调关节。</div>;
  return <div className="joint-controls"><div className="helper-text">调整轴值会立即更新三维场景。直线轴以毫米显示，旋转轴以角度显示。</div>{joints.map(joint => {
    const factor = joint.type === 'prismatic' ? 1000 : 180 / Math.PI;
    const unit = joint.type === 'prismatic' ? 'mm' : '°';
    const lower = joint.lower === null ? null : Math.round(joint.lower * factor * 1000) / 1000;
    const upper = joint.upper === null ? null : Math.round(joint.upper * factor * 1000) / 1000;
    const current = Number(values?.[joint.name] || 0) * factor;
    const apply = displayValue => {
      const limited = Math.min(upper ?? Infinity, Math.max(lower ?? -Infinity, displayValue));
      onChange(joint.name, limited / factor);
    };
    return <div className="joint-card" key={joint.name}><div className="joint-card-head"><strong>{joint.name}</strong><span>{joint.type === 'prismatic' ? '直线轴' : '旋转轴'}</span></div><div className="joint-value"><NumberField ariaLabel={`${joint.name} 轴值`} value={Number(current.toFixed(3))} min={lower ?? -Infinity} max={upper ?? Infinity} onChange={apply} /><span>{unit}</span></div>{lower !== null && upper !== null && <div className="joint-range"><span>{lower}</span><input aria-label={`${joint.name} 滑块`} type="range" min={lower} max={upper} step={joint.type === 'prismatic' ? 1 : 0.1} value={current} onChange={event => apply(Number(event.target.value))} /><span>{upper}</span></div>}</div>;
  })}</div>;
}

export function InspectorPanel({ selected, asset, instances, activeTab, onTab, onUpdate, onRailParameters, onRemove, onAddSnap, onChangeSnap, snapEdit, onSnapEdit, snapAnchorMode, onSnapAnchorMode, snapPickTolerancePx, mobileOpen }) {
  const format = number => Number(number || 0).toFixed(3);
  const isRail = asset?.id === RAIL_ASSET_ID;
  const isGantry = asset?.id === GANTRY_ASSET_ID;
  const isHandlingGantry = asset?.id === HANDLING_GANTRY_ASSET_ID;
  const isMarker = asset?.id === MARKER_ASSET_ID;
  const rail = railParameters(selected?.parameters);
  const gantry = gantryParameters(selected?.parameters);
  const handlingGantry = handlingGantryParameters(selected?.parameters);
  const joints = isRail ? railJoints(rail) : isGantry ? gantryJoints(gantry) : isHandlingGantry ? handlingGantryJoints(handlingGantry) : asset?.joints;
  const links = componentLinks(asset, selected?.parameters);
  const robotSystems = selected && asset ? sceneRobotSystems([selected], [asset]) : [];
  const [activeLink, setActiveLink] = useState(null);
  const selectedLink = links.some(link => link.name === activeLink) ? activeLink : links[0]?.name;
  const stateColors = asset?.metadata?.states || { idle: asset?.metadata?.defaultColor || '#89939e' };
  const currentState = selected?.state || 'idle';
  const currentColor = selected?.colorOverrides?.[currentState] || stateColors[currentState] || asset?.metadata?.defaultColor || '#89939e';
  const currentMaterial = selected?.materialOverrides?.[currentState] || { type: 'original', opacity: 1 };
  const materialType = materialTypes.some(item => item.value === currentMaterial.type) ? currentMaterial.type : 'original';
  const materialOpacity = Number.isFinite(Number(currentMaterial.opacity)) ? Math.max(0, Math.min(1, Number(currentMaterial.opacity))) : materialType === 'transparent-plastic' ? 0.45 : 1;
  const changeMaterial = patch => onUpdate({ materialOverrides: { ...selected.materialOverrides, [currentState]: { type: materialType, opacity: materialOpacity, ...patch } } });
  const stateNames = [...new Set(['idle', ...Object.keys(stateColors), 'custom'])];
  return <aside className={`inspector-panel ${mobileOpen ? 'mobile-open' : ''}`}>
    <div className="panel-top"><div className="panel-title">属性检查器</div><span className="inspector-kicker">INSPECTOR</span></div>
    {selected ? <>
      <div className="selection-head"><div className="selection-icon"><Box size={22} /></div><div><small>已选组件 / {isMarker ? '区域标记' : isRail || isGantry || isHandlingGantry || asset?.urdf ? 'URDF' : 'MESH'}</small><input value={selected.name} onChange={event => onUpdate({ name: event.target.value })} aria-label="组件名称" /></div></div>
      <div className="tabs inspector-tabs"><button className={activeTab === 'properties' ? 'active' : ''} onClick={() => onTab('properties')}>属性</button><button className={activeTab === 'joints' ? 'active' : ''} onClick={() => onTab('joints')}>轴值 <b>{joints?.length || 0}</b></button><button className={activeTab === 'snaps' ? 'active' : ''} onClick={() => onTab('snaps')}>吸附点 <b>{selected.snapPoints?.length || 0}</b></button><button className={activeTab === 'states' ? 'active' : ''} onClick={() => onTab('states')}>状态</button></div>
      <div className="inspector-body" key={selected.id}>
        {activeTab === 'properties' && !isMarker && <section className="component-section"><div className="section-heading">设备部件</div><div className="component-list">{links.map(link => <button key={link.name} className={selectedLink === link.name ? 'active' : ''} onClick={() => setActiveLink(link.name)}><Box size={14} /><span>{link.label}</span><code>{link.name}</code></button>)}</div><div className="component-help">选中部件后，在“吸附点”中添加绑定点。</div></section>}
        {activeTab === 'properties' && <>
          {isHandlingGantry && <section><div className="section-heading">上下料桁架参数</div>{handlingGantryFields.map(field => <label className="field-label" key={field.key}>{field.label} / m<NumberField ariaLabel={`${field.label} / m`} value={handlingGantry[field.key]} min={field.min} max={field.max} onChange={value => onRailParameters({ [field.key]: value })} /></label>)}<div className="helper-text">双横梁、双搬运头，各含 X/Y/Z/R 轴。X/Y 为导轨长度，行程预留端部空间；Z 向下，R 为手抓旋转。逐轴到位后才切换下一轴；抬升优先、下降最后。尺寸、限位和 URDF 导出同步更新。</div></section>}
          {robotSystems.map(system => <section key={system.id}><div className="section-heading">{system.name} · 法兰轴校准</div><label className="field-label">法兰本地面法向<select value={selected.flangeAxisSigns?.[system.id] === -1 ? -1 : 1} onChange={event => onUpdate({ flangeAxisSigns: { ...selected.flangeAxisSigns, [system.id]: Number(event.target.value) } })}><option value={1}>自动识别正向</option><option value={-1}>自动识别反向</option></select></label></section>)}
          {isRail && <section><div className="section-heading">地轨参数</div><label className="field-label">行走长度 / mm<NumberField ariaLabel="行走长度 / mm" value={rail.lengthMm} min={1000} max={30000} onChange={lengthMm => onRailParameters({ lengthMm })} /></label><label className="field-label">底座数量<select aria-label="底座数量" value={rail.baseCount} onChange={event => onRailParameters({ baseCount: Number(event.target.value) })}><option value="1">1 个</option><option value="2">2 个</option><option value="3">3 个</option></select></label><div className="helper-text">Y 轴行走范围 0 ～ -{rail.lengthMm} mm；宽 {RAIL_WIDTH * 1000} mm，轨面高 {RAIL_HEIGHT * 1000} mm。底座厚 {BASE_HEIGHT * 1000} mm，顶部中心有吸附点。</div></section>}
          {isGantry && <section><div className="section-heading">龙门导轨参数</div>{[['axis1LengthMm', '1 轴行走长度', 1000, 50000], ['axis2LengthMm', '2 轴横向长度', 500, 15000], ['beamHeightMm', '横梁高度', 500, 8000], ['baseHeightMm', '底座高度', 300, 5000], ['modelLengthMm', '地轨模型长边长度', 1000, 50000]].map(([key, label, minimum, maximum]) => <label className="field-label" key={key}>{label} / mm<NumberField ariaLabel={`${label} / mm`} value={gantry[key]} min={minimum} max={maximum} onChange={value => onRailParameters({ [key]: value })} /></label>)}<div className="helper-text">1 轴沿 X 负方向行走，2 轴沿 Y 负方向横移。模型尺寸变化会同步到三维预览和 URDF 导出。</div></section>}
          {isMarker && <section><div className="section-heading">标记区域</div><label className="field-label">区域属性<select aria-label="区域属性" value={markerKind(selected.markerType).value} onChange={event => onUpdate({ markerType: event.target.value, name: selected.name === markerKind(selected.markerType).label ? markerKind(event.target.value).label : selected.name })}>{markerKinds.map(kind => <option key={kind.value} value={kind.value}>{kind.label}</option>)}</select></label>{selected.markerType !== 'interference' && <label className="field-label">可容纳工件数<NumberField ariaLabel="可容纳工件数" value={markerCapacity(selected)} min={1} max={999} onChange={value => onUpdate({ markerCapacity: Math.max(1, Math.min(999, Math.floor(value))) })} /></label>}{['X', 'Y'].map((axis, index) => <label className="field-label" key={axis}>{axis} 方向范围 / mm<NumberField ariaLabel={`${axis} 方向范围 / mm`} value={Math.round(markerSize(selected.markerSize)[index] * 1000)} min={100} max={100000} onChange={value => onUpdate({ markerSize: markerSize(selected.markerSize).map((size, at) => at === index ? value / 1000 : size) })} /></label>)}{selected.markerType === 'interference' && <label className="field-label">Z 方向高度 / mm<NumberField ariaLabel="Z 方向高度 / mm" value={Math.round(markerHeight(selected) * 1000)} min={100} max={100000} onChange={value => onUpdate({ markerHeight: value / 1000 })} /></label>}<div className="helper-text">{selected.markerType === 'interference' ? '立方体底面位于标记位置，同一时刻仅允许一个机器人进入。' : '达到容量上限后，新工件会等待空位；上料区满时导入会提示。'} 点击下方按钮可从场景网格表面定位。</div><button className={`outline-button full ${snapEdit?.pointId === 'center' ? 'active' : ''}`} onClick={() => onSnapEdit('center')}><Magnet size={15} /> {snapEdit?.pointId === 'center' ? '结束中心点选取' : '选取中心吸附点'}</button></section>}
          <section><div className="section-heading">组件关系</div><label className="field-label">父组件<select value={selected.parentId || ''} onChange={event => onUpdate({ parentId: event.target.value || null, parentLink: null })}><option value="">世界坐标（独立）</option>{instances.filter(item => item.id !== selected.id && item.parentId !== selected.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>{selected.parentId && <div className="helper-text">当前挂载到 {instances.find(item => item.id === selected.parentId)?.name || selected.parentId}{selected.parentLink ? ` / ${selected.parentLink}` : ''}。选择世界坐标可解除挂载并保持当前位置。</div>}</section>
          <section><div className="section-heading">位姿</div><VectorFields label="位置 / 米" values={selected.position} onChange={position => onUpdate({ position })} /><VectorFields label="旋转 / °" values={selected.rotation} factor={180 / Math.PI} onChange={rotation => onUpdate({ rotation })} /></section>
          <section><div className="section-heading">资源信息</div><div className="info-row"><span>资源名称</span><strong>{asset?.name}</strong></div><div className="info-row"><span>来源格式</span><strong>{isRail || isGantry || isHandlingGantry ? '参数化 URDF' : asset?.urdf ? 'URDF' : 'STL'}</strong></div><div className="info-row"><span>零位</span><strong>{selected.position.map(format).join(' / ')}</strong></div></section>
          <button className="danger-button" onClick={onRemove}><Trash2 size={15} /> 删除组件</button>
          {!isMarker && <section className="mesh-offset-section"><div className="section-heading">网格相对零点偏移</div><div className="helper-text">只移动部件网格，不改变组件零点、关节或吸附点；导出 URDF 时同步写入。</div><strong>{links.find(link => link.name === selectedLink)?.label} · {selectedLink}</strong><VectorFields label="偏移 / 米" values={selected.meshOffsets?.[selectedLink] || [0, 0, 0]} onChange={offset => onUpdate({ meshOffsets: { ...selected.meshOffsets, [selectedLink]: offset } })} /><button className="outline-button full" onClick={() => onUpdate({ meshOffsets: { ...selected.meshOffsets, [selectedLink]: [0, 0, 0] } })}>重置此部件偏移</button></section>}
        </>}
        {activeTab === 'joints' && <JointControls joints={joints} values={selected.jointValues} onChange={(name, value) => onUpdate({ jointValues: { ...selected.jointValues, [name]: value } })} />}
        {activeTab === 'snaps' && <>
          <div className="helper-text">吸附点坐标相对于绑定部件；随轴值运动。相距 1.2 米内可自动吸附。</div>
          <label className="field-label snap-link-picker">新吸附点绑定部件<select aria-label="新吸附点绑定部件" value={selectedLink || ''} onChange={event => setActiveLink(event.target.value)}>{links.map(link => <option key={link.name} value={link.name}>{link.label} · {link.name}</option>)}</select></label>
          <button className="outline-button full" disabled={!selectedLink} onClick={() => onAddSnap(selectedLink)}><Plus size={15} /> 添加到{links.find(link => link.name === selectedLink)?.label}</button>
          {(selected.snapPoints || []).map(point => <div className={`snap-card ${snapEdit?.pointId === point.id ? 'editing' : ''}`} key={point.id}>
            <div className="snap-card-head"><Magnet size={15} /><input value={point.name} onChange={event => onChangeSnap(point.id, { name: event.target.value })} /><button className="icon-button" title={`删除吸附点 ${point.name}`} onClick={() => onUpdate({ snapPoints: selected.snapPoints.filter(item => item.id !== point.id) })}><X size={14} /></button></div>
            <label className="field-label">绑定部件<select aria-label={`${point.name} 绑定部件`} value={point.link || links[0]?.name || ''} onChange={event => onChangeSnap(point.id, { link: event.target.value })}>{links.map(link => <option key={link.name} value={link.name}>{link.label} · {link.name}</option>)}</select></label>
            <VectorFields label="坐标 / 米" values={point.position} sliders onChange={position => onChangeSnap(point.id, { position })} />
            <button className={`snap-edit-button ${snapEdit?.pointId === point.id ? 'active' : ''}`} aria-pressed={snapEdit?.pointId === point.id} onClick={() => onSnapEdit(point.id)}><Move size={14} /> {snapEdit?.pointId === point.id ? '结束视图编辑' : '视图拖动 / 几何对齐'}</button>
            {snapEdit?.pointId === point.id && <div className="snap-anchor-tools"><span>点击网格选取对齐点，也可拖动三维控制轴自由定位</span><div role="group" aria-label="几何对齐方式">{[['center', '网格中心'], ['midpoint', '边缘中点'], ['edge', '边缘点']].map(([mode, label]) => <button key={mode} className={snapAnchorMode === mode ? 'active' : ''} aria-pressed={snapAnchorMode === mode} onClick={() => onSnapAnchorMode(mode)}>{label}</button>)}</div><small>边缘拾取容差 {snapPickTolerancePx} px（服务端配置）</small></div>}
          </div>)}
        </>}
        {activeTab === 'states' && <><div className="helper-text">按状态设置此组件的颜色和材质，调整后即时显示在三维场景中。</div><label className="field-label">当前状态<select value={currentState} onChange={event => onUpdate({ state: event.target.value })}>{stateNames.map(name => <option key={name} value={name}>{name === 'custom' ? '自定义' : name}</option>)}</select></label><ColorEditor key={`${selected.id}:${currentState}`} color={currentColor} onChange={color => onUpdate({ colorOverrides: { ...selected.colorOverrides, [currentState]: color } })} /><div className="material-editor"><div className="section-heading">当前状态材质</div><label className="field-label">材质类型<select aria-label="材质类型" value={materialType} onChange={event => changeMaterial({ type: event.target.value, opacity: event.target.value === 'transparent-plastic' && materialType !== 'transparent-plastic' && materialOpacity === 1 ? 0.45 : materialOpacity })}>{materialTypes.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label><label className="field-label material-opacity-label">不透明度 <output>{Math.round(materialOpacity * 100)}%</output><input type="range" aria-label="不透明度" min="0" max="100" step="1" value={Math.round(materialOpacity * 100)} onChange={event => changeMaterial({ opacity: Number(event.target.value) / 100 })} /></label><div className="material-editor-help">0% 完全透明，100% 完全不透明；设置随项目和导出 JSON 保存。</div></div>{stateNames.filter(name => name !== 'custom').map(name => <div className="state-row" key={name}><span className="color-swatch" style={{ background: selected.colorOverrides?.[name] || stateColors[name] || asset?.metadata?.defaultColor }} /><span>{name}</span><code>{selected.colorOverrides?.[name] || stateColors[name] || asset?.metadata?.defaultColor}</code></div>)}</>}
      </div>
    </> : <div className="inspector-empty"><div className="empty-symbol"><Crosshair size={28} /></div><strong>选择一个组件</strong><p>在场景视图或层级列表中选择组件，编辑位姿、轴值、吸附点和状态。</p></div>}
  </aside>;
}
