export const usesSingleAxisMotion = axes => axes?.some(axis => axis.motionPolicy === 'single-axis');

export function singleAxisWaypoints(start, goal, axes) {
  const indices = axes.map((axis, index) => index).filter(index => Math.abs(goal[index] - start[index]) > 1e-12);
  const priority = index => {
    const name = axes[index].name || axes[index].jointName || '';
    if (/^handling_z_/.test(name)) return goal[index] < start[index] ? 0 : 4;
    if (/^handling_x_/.test(name)) return 1;
    if (/^handling_y_/.test(name)) return 2;
    return 3;
  };
  indices.sort((first, second) => priority(first) - priority(second) || first - second);
  const current = [...start];
  return indices.map(index => {
    current[index] = goal[index];
    return [...current];
  });
}

export function assertSingleAxisTrajectory(trajectory) {
  if (!usesSingleAxisMotion(trajectory?.axes)) return;
  let previous = trajectory.start;
  if (!previous?.length || previous.length !== trajectory.axes.length || previous.some(value => !Number.isFinite(value))) throw new Error('逐轴轨迹缺少有效起点，请重新规划');
  const targets = [...trajectory.points, ...(trajectory.home ? [trajectory.home] : [])];
  for (let index = 0; index < targets.length; index++) {
    const target = targets[index];
    const samples = trajectory.segments?.[index]?.length ? trajectory.segments[index] : [target];
    for (const sample of samples) {
      if (sample.length !== previous.length || sample.some(value => !Number.isFinite(value))) throw new Error('逐轴轨迹轴值无效，请重新规划');
      if (sample.filter((value, axis) => Math.abs(value - previous[axis]) > 1e-10).length > 1) throw new Error('桁架轨迹包含多轴同时运动，请重新规划');
      previous = sample;
    }
    if (target.some((value, axis) => Math.abs(value - previous[axis]) > 1e-10)) throw new Error('桁架轴未到位即切换路径点，请重新规划');
  }
}

export function motionAxesConflict(first = [], second = []) {
  return first.some(axis => second.some(other => other.instanceId === axis.instanceId &&
    (other.jointName === axis.jointName || axis.motionPolicy === 'single-axis' || other.motionPolicy === 'single-axis')));
}
