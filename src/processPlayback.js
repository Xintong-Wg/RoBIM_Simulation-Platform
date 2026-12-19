import { availableTcpTools, flangeAxisSign, isFixedCamera, operationPointSteps, operationPoints, processTrajectoryVersion, resetStation, scheduleStation, selectedOperations, tickStation } from './processSimulation.js';
import { operationAllowsAxis, preferredTcpTool, robotSystemForOperation } from './robotSystems.js';
import { flangePlanningOrientation, tcpPlanningOrientation } from './planningOrientation.js';
import { assertSingleAxisTrajectory } from './singleAxisMotion.js';
import { checkSavedJoints } from './jointEnvelope.js';
import { HANDLING_GANTRY_ASSET_ID } from '../parametricHandlingGantry.js';
import { processStrategyPoseDefaults } from './processStrategyRegistry.js';
import { fixtureFlipTrajectory, isFixtureFlip } from './fixtureFlip.js';

export function playbackLinks(process, instances, fraction = 0) {
  const visibility = new Map();
  for (const instance of instances) {
    if (instance.exchangeLinks) visibility.set(instance.id, { ...instance.exchangeLinks });
  }
  if (!visibility.size) return visibility;
  const apply = event => {
    for (const [id, links] of Object.entries(event.links)) {
      if (visibility.has(id)) Object.assign(visibility.get(id), links);
    }
  };
  for (const id of process.station.completed || []) {
    for (const event of process.trajectories[id]?.linkEvents || []) apply(event);
  }
  for (const id of process.station.active || []) {
    const trajectory = process.trajectories[id];
    const elapsed = (process.station.elapsed?.[id] || 0) + fraction;
    for (const event of trajectory?.linkEvents || []) {
      const end = trajectory.steps.slice(0, event.index + 1).reduce((sum, duration) => sum + duration, 0);
      if (elapsed >= end) apply(event);
    }
  }
  return visibility;
}

export function validateProcessPlayback(process, scene, assets) {
  const operations = selectedOperations(process);
  if (!operations.length) throw new Error('请先勾选至少一个有工序的任务');
  for (const operation of operations) {
    try {
      if (isFixtureFlip(operation)) {
        const expected = fixtureFlipTrajectory(operation, scene, assets, processTrajectoryVersion);
        const stored = process.trajectories?.[operation.id];
        if (!stored || stored.version !== expected.version
          || JSON.stringify(stored.fixtureFlip) !== JSON.stringify(expected.fixtureFlip)) throw new Error('翻面轨迹需要重新规划');
        continue;
      }
      if (!isFixedCamera(operation) && !operation.robotId) throw new Error('尚未指定执行机器人');
      if (!operationPoints(operation, process).length) throw new Error('没有可执行点位');
      if ((operation.dependsOnIds?.length ? operation.dependsOnIds : operation.dependsOn ? [operation.dependsOn] : []).some(id => process.operations.some(item => item.id === id) && !operations.some(item => item.id === id))) throw new Error('依赖未勾选任务中的工序');
      const trajectory = process.trajectories?.[operation.id];
      const system = robotSystemForOperation(operation, scene.instances, assets);
      const tool = system && preferredTcpTool(availableTcpTools(scene.instances, operation.robotId, system), operation);
      const stale = isFixedCamera(operation) ? !trajectory || trajectory.version !== processTrajectoryVersion || !trajectory.cameraResult?.pose
        : !system || !trajectory || trajectory.version !== processTrajectoryVersion || trajectory.flangeAxisSign !== flangeAxisSign(operation, scene.instances)
          || JSON.stringify(trajectory.flangeOrientation) !== JSON.stringify(flangePlanningOrientation(operation, scene.instances, processStrategyPoseDefaults(operation.type).flangeTiltLimitDeg))
          || JSON.stringify(trajectory.tcpOrientation) !== JSON.stringify(tcpPlanningOrientation(operation, processStrategyPoseDefaults(operation.type).tcpToleranceDeg))
          || Boolean(trajectory.ignorePlanningCollisions) !== (operation.ignorePlanningCollisions === true && !isFixedCamera(operation))
          || Boolean(trajectory.ignoreProcessLimits) !== (operation.ignoreProcessLimits === true)
          || (trajectory.tcpToleranceDeg != null && trajectory.tcpToleranceDeg !== (operation.tcpToleranceDeg ?? processStrategyPoseDefaults(operation.type).tcpToleranceDeg))
          || trajectory.tcpToolId !== (tool?.id || null) || !trajectory.axes?.length
          || trajectory.axes.some(axis => !operationAllowsAxis(operation, system, axis.instanceId, axis.jointName, scene.instances));
      if (stale) throw new Error('轨迹尚未规划或已失效，请先点击规划');
      for (const axis of trajectory.axes || []) {
        const instance = scene.instances.find(item => item.id === axis.instanceId);
        const asset = assets.find(item => item.id === instance?.assetId);
        if ((asset?.id === HANDLING_GANTRY_ASSET_ID || asset?.metadata?.motionPolicy === 'single-axis') && axis.motionPolicy !== 'single-axis') throw new Error('桁架逐轴运动约束已更新，请重新规划');
      }
      checkSavedJoints(trajectory, scene.instances, assets);
      assertSingleAxisTrajectory(trajectory);
    } catch (error) { error.operation = operation; throw error; }
  }
}

// Cache only scheduler events, rather than every half-second of a long cut.
// Placement events must be retained even if they do not finish an operation.
export function buildPlaybackTimeline(process, scene, startPositions = new Map(), assets = []) {
  const operations = selectedOperations(process);
  if (!operations.length || operations.some(operation => !process.trajectories?.[operation.id])) return null;
  for (const operation of operations) {
    checkSavedJoints(process.trajectories[operation.id], scene?.instances || [], assets);
  }
  const workpieces = process.workpieces.map(part => startPositions.has(part.id) ? { ...part, position: [...startPositions.get(part.id)] } : part);
  let current = scheduleStation({ ...process, workpieces, station: resetStation() }, scene);
  let tick = 0;
  const events = [{ tick, process: current }];
  while (current.station.state === 'running') {
    let advance = Infinity;
    for (const id of current.station.active) {
      const operation = current.operations.find(item => item.id === id);
      const steps = operationPointSteps(operation, current, current.trajectories[id]);
      const elapsed = current.station.elapsed[id] || 0;
      advance = Math.min(advance, Math.max(1, steps.reduce((sum, step) => sum + step, 0)) - elapsed);
      const place = steps.slice(0, 5).reduce((sum, step) => sum + step, 0);
      if (operation.type === 'handling' && place > elapsed) advance = Math.min(advance, place - elapsed);
    }
    if (!Number.isFinite(advance) || advance < 1) throw new Error('仿真工序时长无效，请重新规划');
    const elapsed = { ...current.station.elapsed };
    for (const id of current.station.active) elapsed[id] += advance - 1;
    current = tickStation({ ...current, station: { ...current.station, elapsed } });
    tick += advance;
    events.push({ tick, process: current });
  }
  return { events, duration: tick * 0.5, blocked: current.station.state === 'blocked' };
}

export function samplePlaybackTimeline(timeline, seconds) {
  const time = Math.max(0, Math.min(timeline.duration, Number(seconds) || 0));
  const ticks = time * 2;
  let low = 0, high = timeline.events.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (timeline.events[middle].tick <= ticks) low = middle;
    else high = middle - 1;
  }
  const event = timeline.events[low];
  const wholeTicks = Math.floor(ticks - event.tick);
  const elapsed = { ...event.process.station.elapsed };
  for (const id of event.process.station.active) elapsed[id] += wholeTicks;
  return { time, fraction: ticks - event.tick - wholeTicks, process: { ...event.process, station: { ...event.process.station, elapsed } } };
}

export function playbackTimeLabel(seconds) {
  const tenths = Math.floor(Math.max(0, seconds) * 10 + 1e-6);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
}
