import { Box, Trash2 } from 'lucide-react';
import { ColorEditor } from './ColorEditor.jsx';
import { JointControls, NumberField } from './InspectorPanel.jsx';
import { materialTypes } from './materialAppearance.js';
import { HANDLING_GANTRY_ASSET_ID, handlingGantryJoints } from '../parametricHandlingGantry.js';

const axes = ['X', 'Y', 'Z'];

export function PartInspectorPanel({ instance, asset, selection, onUpdate, onRemove, mobileOpen }) {
  const links = selection.links.filter(link => asset.links?.includes(link));
  const state = instance.state || 'idle';
  const mainLink = selection.link;
  const systems = asset.urdfSystems?.systems || [];
  const system = systems.find(item => item.baseLink === mainLink || item.linkNames.includes(mainLink));
  const jointName = asset.urdfSystems?.externalAxes?.find(axis => axis.childLink === mainLink)?.jointName
    || system?.jointNames[system.linkNames.indexOf(mainLink)];
  const jointNames = selection.links.length > 1 && system?.baseLink === mainLink ? system.jointNames : jointName ? [jointName] : [];
  const definitions = asset.id === HANDLING_GANTRY_ASSET_ID ? handlingGantryJoints(instance.parameters) : asset.joints;
  const joints = definitions?.filter(joint => jointNames.includes(joint.name)) || [];
  const color = instance.linkColorOverrides?.[mainLink]?.[state] || instance.colorOverrides?.[state] || asset.metadata?.states?.[state] || asset.metadata?.defaultColor || '#89939e';
  const material = instance.linkMaterialOverrides?.[mainLink]?.[state] || instance.materialOverrides?.[state] || { type: 'original', opacity: 1 };
  const materialType = materialTypes.some(item => item.value === material.type) ? material.type : 'original';
  const opacity = Number.isFinite(Number(material.opacity)) ? Math.max(0, Math.min(1, Number(material.opacity))) : materialType === 'transparent-plastic' ? 0.45 : 1;
  const applyToLinks = (field, value) => onUpdate({ [field]: { ...instance[field], ...Object.fromEntries(links.map(link => [link, value])) } });
  const applyStateToLinks = (field, value) => onUpdate({ [field]: { ...instance[field], ...Object.fromEntries(links.map(link => [link, { ...instance[field]?.[link], [state]: value }])) } });
  const offset = instance.meshOffsets?.[mainLink] || [0, 0, 0];
  const rotation = instance.meshRotations?.[mainLink] || [0, 0, 0];
  const linkOffset = instance.linkOffsets?.[mainLink] || [0, 0, 0];
  const linkRotation = instance.linkRotations?.[mainLink] || [0, 0, 0];
  const setVector = (field, current, index, value, factor = 1) => {
    const next = [...current];
    next[index] = value / factor;
    applyToLinks(field, next);
  };
  const vectorInputs = (label, field, values, factor, apply) => <div className="vector-fields" key={field}><span>{label}</span>{axes.map((axis, index) => <label key={axis}><small>{axis}</small><NumberField ariaLabel={`${label} ${axis}`} value={Number((values[index] * factor).toFixed(3))} onChange={value => apply(field, values, index, value, factor)} /></label>)}</div>;
  const setLinkVector = (field, current, index, value, factor) => {
    const next = [...current];
    next[index] = value / factor;
    onUpdate({ [field]: { ...instance[field], [mainLink]: next } });
  };
  return <aside className={`inspector-panel ${mobileOpen ? 'mobile-open' : ''}`}>
    <div className="panel-top"><div className="panel-title">部件属性</div><span className="inspector-kicker">URDF LINK</span></div>
    <div className="selection-head"><div className="selection-icon"><Box size={22} /></div><div><small>{instance.name} / {links.length} 个部件</small><input aria-label="层级名称" value={instance.linkLabels?.[mainLink] || selection.label} onChange={event => onUpdate({ linkLabels: { ...instance.linkLabels, [mainLink]: event.target.value } })} /></div></div>
    <div className="inspector-body">
      <section><div className="section-heading">部件信息</div><div className="info-row"><span>绑定 link</span><strong>{mainLink}</strong></div><div className="info-row"><span>设备资源</span><strong>{asset.name}</strong></div>{links.length > 1 && <div className="helper-text">当前选中整个机器人系统；下面的调整应用到系统内 {links.length} 个部件。</div>}</section>
      {joints.length > 0 && <section><div className="section-heading">关联轴值</div><JointControls joints={joints} values={instance.jointValues} onChange={(name, value) => onUpdate({ jointValues: { ...instance.jointValues, [name]: value } })} /></section>}
      <section><div className="section-heading">连接位姿</div><div className="helper-text">相对父部件调整此层级及其子层级；轴值和挂载关系随之移动。机器人系统只调整其根部件。</div>{vectorInputs('位置 / 米', 'linkOffsets', linkOffset, 1, setLinkVector)}{vectorInputs('旋转 / °', 'linkRotations', linkRotation, 180 / Math.PI, setLinkVector)}</section>
      <section><div className="section-heading">网格位姿</div><div className="helper-text">仅调整网格外观和碰撞体；关节与挂载坐标不变。</div>{vectorInputs('网格偏移 / 米', 'meshOffsets', offset, 1, setVector)}{vectorInputs('网格旋转 / °', 'meshRotations', rotation, 180 / Math.PI, setVector)}</section>
      <section><div className="section-heading">当前状态外观</div><div className="helper-text">当前状态：{state}。颜色和材质只作用于所选层级。</div><ColorEditor color={color} onChange={value => applyStateToLinks('linkColorOverrides', value)} /><div className="material-editor"><div className="section-heading">材质</div><label className="field-label">材质类型<select aria-label="部件材质类型" value={materialType} onChange={event => applyStateToLinks('linkMaterialOverrides', { type: event.target.value, opacity: event.target.value === 'transparent-plastic' && opacity === 1 ? 0.45 : opacity })}>{materialTypes.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label><label className="field-label material-opacity-label">不透明度 <output>{Math.round(opacity * 100)}%</output><input type="range" aria-label="部件不透明度" min="0" max="100" value={Math.round(opacity * 100)} onChange={event => applyStateToLinks('linkMaterialOverrides', { type: materialType, opacity: Number(event.target.value) / 100 })} /></label></div></section>
      <button className="danger-button" onClick={() => onRemove(selection)}><Trash2 size={15} /> 删除选中层级</button>
    </div>
  </aside>;
}
