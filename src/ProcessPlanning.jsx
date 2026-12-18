import { useState } from 'react';
import { GANTRY_ASSET_ID, gantryJoints, gantryParameters } from '../parametricGantry.js';
import { RAIL_ASSET_ID, railJoints, railParameters } from '../parametricRail.js';
import { HANDLING_GANTRY_ASSET_ID, handlingGantryJoints } from '../parametricHandlingGantry.js';
import { planRrtConnect } from './processSimulation.js';

export function ProcessPlanning({ scene, assets, onChange, onNotice, onPreviewJointPath }) {
  const [robotId, setRobotId] = useState('');
  const [goalValues, setGoalValues] = useState({});
  const robots = scene.instances.filter(instance => (assets.find(item => item.id === instance.assetId)?.joints || []).filter(joint => joint.type === 'revolute' || joint.type === 'continuous').length >= 4);
  const robot = robots.find(item => item.id === robotId) || robots[0];
  const asset = assets.find(item => item.id === robot?.assetId);
  const axes = [];
  let parent = scene.instances.find(item => item.id === robot?.parentId);
  const visited = new Set();
  while (parent && !visited.has(parent.id)) {
    visited.add(parent.id);
    const parentAsset = assets.find(item => item.id === parent.assetId);
    const joints = parent.assetId === RAIL_ASSET_ID ? railJoints(railParameters(parent.parameters)) : parent.assetId === GANTRY_ASSET_ID ? gantryJoints(gantryParameters(parent.parameters)) : parent.assetId === HANDLING_GANTRY_ASSET_ID ? handlingGantryJoints(parent.parameters) : parentAsset?.joints || [];
    axes.unshift(...joints.map(joint => ({ instance: parent, joint })));
    parent = scene.instances.find(item => item.id === parent.parentId);
  }
  axes.push(...(asset?.joints || []).map(joint => ({ instance: robot, joint })));
  const limitedAxes = axes.filter(({ joint }) => joint.type !== 'fixed' && Number.isFinite(joint.lower) && Number.isFinite(joint.upper));
  const planned = scene.process?.plans?.find(item => item.robotId === robot?.id);

  const plan = () => {
    if (!limitedAxes.length) return;
    try {
      const start = limitedAxes.map(({ instance, joint }) => Number(instance.jointValues?.[joint.name] || 0));
      const goal = limitedAxes.map(({ instance, joint }) => Number(goalValues[`${instance.id}:${joint.name}`] ?? instance.jointValues?.[joint.name] ?? 0));
      const ranges = limitedAxes.map(({ joint }) => [joint.lower, joint.upper]);
      const points = planRrtConnect(start, goal, ranges, () => true);
      const entry = { id: crypto.randomUUID().slice(0, 8), robotId: robot.id, axes: limitedAxes.map(({ instance, joint }) => ({ instanceId: instance.id, jointName: joint.name })), points };
      onChange(current => ({ ...current, plans: [...(current.plans || []).filter(item => item.robotId !== robot.id), entry] }));
      onNotice(`生成 ${points.length} 个关节采样点；尚未执行碰撞检查`);
    } catch (error) { onNotice(error.message); }
  };

  return <details className="process-planning"><summary>关节空间规划 · RRTConnect</summary><p className="process-help">包含挂载导轨轴；仅检查轴限位，未进行逆解和碰撞检测。</p><label className="process-field">机器人<select value={robot?.id || ''} onChange={event => setRobotId(event.target.value)}><option value="">请选择</option>{robots.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>{limitedAxes.map(({ instance, joint }) => { const factor = joint.type === 'prismatic' ? 1000 : 180 / Math.PI; const key = `${instance.id}:${joint.name}`; return <label className="process-field" key={key}>{instance.name} · {joint.name} / {joint.type === 'prismatic' ? 'mm' : '°'}<input type="number" value={Number(((goalValues[key] ?? instance.jointValues?.[joint.name] ?? 0) * factor).toFixed(2))} onChange={event => setGoalValues(current => ({ ...current, [key]: Number(event.target.value) / factor }))} /></label>; })}<button className="process-primary" disabled={!limitedAxes.length} onClick={plan}>生成关节轨迹</button>{planned && <><p className="process-help">{planned.points.length} 个采样点 · 仅供预览</p><input className="process-path-slider" type="range" min="0" max={planned.points.length - 1} defaultValue="0" key={planned.id} aria-label="关节轨迹预览" onChange={event => onPreviewJointPath(planned, Number(event.target.value))} /></>}</details>;
}
