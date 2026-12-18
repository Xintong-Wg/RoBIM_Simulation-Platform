import { useState } from 'react';
import { Download, Send, X } from 'lucide-react';
import { buildFanucPostPayload, postRobotSystems, postRobotTools } from './postProgram.js';
import { matrixPoseDegrees } from './postCoordinates.js';
import { PostControlFields, postControlStatus } from './PostControlFields.jsx';

const profileFor = (scene, key) => {
  const profile = scene.postProcessorProfiles?.[key] || { userFrame: 0, userTool: 1, toolNumbers: {}, mapping: { version: 1, targetBase: [0, 0, 0, 0, 0, 0], userFramePose: [0, 0, 0, 0, 0, 0], configuration: [0, 0, 0] } };
  return { ...profile, control: { timeoutMs: 30000, registerStart: 1, positionRegister: 1, signals: {}, ...profile.control } };
};
const poseText = values => values.map(value => Number(value.toFixed(3))).join(' / ');

function PoseFields({ label, value, disabled, onChange }) {
  return <fieldset className="post-pose-fields" disabled={disabled}><legend>{label}</legend><div>{['X', 'Y', 'Z', 'W', 'P', 'R'].map((axis, index) => <label key={axis}>{axis} / {index < 3 ? 'mm' : '°'}<input type="number" step={index < 3 ? '0.1' : '0.01'} value={value[index]} onChange={event => onChange(value.map((entry, at) => at === index ? Number(event.target.value) : entry))} /></label>)}</div></fieldset>;
}

async function request(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || body.detail || `请求失败：${response.status}`);
  }
  return response.json();
}

export function PostProcessorDialog({ scene, assets, onCaptureGeometry, onReadBase, onSaveProfile, onClose, onNotice }) {
  const systems = postRobotSystems(scene, assets);
  const initialKey = systems[0] ? `${systems[0].instanceId}:${systems[0].id}` : '';
  const [selected, setSelected] = useState(initialKey);
  const [profile, setProfile] = useState(() => profileFor(scene, initialKey));
  const [programName, setProgramName] = useState('ROBOT1');
  const [target, setTarget] = useState('roboguide');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState(21);
  const [username, setUsername] = useState('anonymous');
  const [password, setPassword] = useState('');
  const [remotePath, setRemotePath] = useState('');
  const [generated, setGenerated] = useState(null);
  const [busy, setBusy] = useState(false);
  const system = systems.find(item => `${item.instanceId}:${item.id}` === selected);
  const tools = postRobotTools(scene, system);
  const controlStatus = postControlStatus(scene, system, profile.control);
  let sourceBase = null;
  let baseError = '';
  try { if (system) sourceBase = onReadBase?.(system); }
  catch (error) { baseError = error.message; }
  const updateProfile = patch => {
    const next = { ...profile, ...patch };
    setProfile(next);
    setGenerated(null);
    onSaveProfile?.(selected, next);
  };
  const updateMapping = patch => updateProfile({ mapping: { ...profile.mapping, ...patch } });

  const createProgram = async () => {
      const payload = buildFanucPostPayload(scene, assets, system, { programName, ...profile }, onCaptureGeometry);
      const result = await request('/api/postprocessors/fanuc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      setGenerated(result);
      onSaveProfile?.(selected, profile);
      onNotice(`已生成 ${result.files.join('、')}，共 ${result.motionCount} 条运动指令`);
      return result;
  };

  const generate = async () => {
    setBusy(true);
    try { return await createProgram();
    } catch (error) { onNotice(error.message); return null; }
    finally { setBusy(false); }
  };

  const send = async () => {
    setBusy(true);
    try {
      const result = generated || await createProgram();
      if (!result) return;
      const uploaded = await request(`/api/postprocessors/${result.id}/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ host, port: Number(port), username, password, remotePath }) });
      onNotice(`已向 ${uploaded.host} 上传 ${uploaded.files.join('、')}；请在${target === 'roboguide' ? ' RoboGuide' : '控制器'}中核对程序`);
    } catch (error) { onNotice(error.message); }
    finally { setBusy(false); }
  };

  return <div className="modal-backdrop" onClick={onClose}><div className="post-dialog" role="dialog" aria-modal="true" aria-label="生成与发送后处理程序" onClick={event => event.stopPropagation()}>
    <div className="modal-header"><div><small>FANUC R30iA · LS</small><h2>生成与发送后处理程序</h2></div><button className="icon-button" aria-label="关闭" onClick={onClose}><X size={18} /></button></div>
    <div className="post-dialog-fields">
      <label>机器人系统<select value={selected} onChange={event => { setSelected(event.target.value); setProfile(profileFor(scene, event.target.value)); setGenerated(null); }}>{systems.map(item => <option key={`${item.instanceId}:${item.id}`} value={`${item.instanceId}:${item.id}`}>{item.label}</option>)}</select></label>
      <label>程序名<input value={programName} maxLength={10} onChange={event => { setProgramName(event.target.value.toUpperCase()); setGenerated(null); }} /></label>
      <label>目标用户坐标系 UF<input type="number" min="0" max="9" value={profile.userFrame} onChange={event => updateProfile({ userFrame: Number(event.target.value), mapping: { ...profile.mapping, userFramePose: Number(event.target.value) === 0 ? [0, 0, 0, 0, 0, 0] : profile.mapping.userFramePose } })} /></label>
      <label>默认工具号 UT<input type="number" min="1" max="10" value={profile.userTool} onChange={event => updateProfile({ userTool: Number(event.target.value) })} /></label>
    </div>
    <div className="post-source-base"><strong>仿真本体基座 · {sourceBase?.baseLink || system?.baseLink || '未加载'}</strong><span>{sourceBase ? `世界坐标 XYZ / WPR：${poseText(matrixPoseDegrees(sourceBase.matrix))}（mm / °）` : baseError || '先载入机器人模型'}</span><span>自动移除基座在场景中的平移与旋转，再映射到控制器 WORLD。W/P/R 分别绕 X/Y/Z，按 Rz·Ry·Rx 组合。</span></div>
    <PoseFields label="仿真基座在控制器 WORLD 下的位姿（本体基座对齐时全零）" value={profile.mapping.targetBase} onChange={targetBase => updateMapping({ targetBase })} />
    <PoseFields label={profile.userFrame === 0 ? 'UF0 = WORLD（固定为零）' : `UF${profile.userFrame} 在控制器 WORLD 下的已标定位姿`} disabled={profile.userFrame === 0} value={profile.mapping.userFramePose} onChange={userFramePose => updateMapping({ userFramePose })} />
    <div className="post-dialog-fields">{tools.map(tool => <label key={tool.key}>{tool.name} → 控制器 UT<input type="number" min="1" max="10" value={profile.toolNumbers[tool.key] ?? profile.userTool} onChange={event => updateProfile({ toolNumbers: { ...profile.toolNumbers, [tool.key]: Number(event.target.value) } })} /></label>)}{[{ index: 2, label: 'Fanuc CONFIG · 腕部', choices: ['N', 'F'] }, { index: 1, label: '肘部', choices: ['U', 'D'] }, { index: 0, label: '前后解型', choices: ['T', 'B'] }].map(field => <label key={field.index}>{field.label}<select value={profile.mapping.configuration[field.index]} onChange={event => updateMapping({ configuration: profile.mapping.configuration.map((value, index) => index === field.index ? Number(event.target.value) : value) })}>{field.choices.map((choice, index) => <option key={choice} value={index}>{choice}</option>)}</select></label>)}</div>
    <div className="post-dialog-fields">
      <label>发送目标<select value={target} onChange={event => { setTarget(event.target.value); setHost(event.target.value === 'roboguide' ? '127.0.0.1' : ''); }}><option value="roboguide">RoboGuide 虚拟控制器</option><option value="robot">Fanuc 机器人控制器</option></select></label>
      <label>FTP 地址<input value={host} placeholder="192.168.1.10" onChange={event => setHost(event.target.value)} /></label>
      <label>FTP 端口<input type="number" min="1" max="65535" value={port} onChange={event => setPort(event.target.value)} /></label>
      <label>远程目录<input value={remotePath} placeholder="留空为 FTP 默认目录" onChange={event => setRemotePath(event.target.value)} /></label>
      <label>FTP 用户名<input value={username} onChange={event => setUsername(event.target.value)} /></label>
      <label>FTP 密码<input type="password" value={password} onChange={event => setPassword(event.target.value)} /></label>
    </div>
    <PostControlFields status={controlStatus} value={profile.control} onChange={control => updateProfile({ control })} />
    {generated && <div className="post-dialog-result"><strong>{generated.files.join('、')}</strong><span>{generated.motionCount} 条运动指令 · 首目标 XYZ/WPR：{poseText(generated.firstTarget)}</span><span>ZIP 附坐标对照、I/O 点表及 PLC 控制协议。{generated.control?.signalCount} 个控制信号。</span>{generated.mapping.sources.map((source, index) => <span key={index}>{source.name} · UT{source.userTool} 对应仿真 TCP（相对法兰）：{poseText(source.toolInFlange)}</span>)}{generated.warnings.map(warning => <p key={warning}>{warning}</p>)}</div>}
    {!generated && <p className="post-dialog-note">基座对齐默认零偏置；UF0 使用控制器 WORLD。使用非零 UF 时填写实际标定位姿，各 UT 和 CONFIG 须匹配目标机器人。映射随项目保存。</p>}
    <div className="modal-actions"><button className="ghost-button" onClick={onClose}>关闭</button><button className="ghost-button" disabled={busy || !system || Boolean(baseError) || Boolean(controlStatus.error)} onClick={generate}>生成</button>{generated && <a className="ghost-button" href={generated.downloadUrl}><Download size={14} /> 下载 ZIP</a>}<button className="accent-button" disabled={busy || !system || !host || Boolean(baseError) || Boolean(controlStatus.error)} onClick={send}><Send size={14} /> {busy ? '处理中…' : '发送到目标'}</button></div>
  </div></div>;
}
