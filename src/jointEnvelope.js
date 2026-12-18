const radians = Math.PI / 180;
const tolerance = 1e-9;
const profiles = new Map([
  ['abb-irb6740-310-280', { shoulderMin: -25, elbowMax: 75, sumMax: 140 }],
  ['abb-irb4600-40-255', { sumMax: 125 }],
]);

export function jointEnvelope(axes) {
  const limits = axes.map(axis => [axis.lower ?? -Infinity, axis.upper ?? Infinity]);
  const pairs = [];
  axes.forEach((axis, shoulder) => {
    const profile = profiles.get(axis.assetId);
    if (!profile || axis.name !== 'joint_2') return;
    const elbow = axes.findIndex(other => other.instanceId === axis.instanceId && other.name === 'joint_3');
    if (elbow < 0) throw new Error('缺少三轴，无法校验肩肘联动限位');
    const sumMax = profile.sumMax * radians;
    const upperArm = limits[shoulder];
    const forearm = limits[elbow];
    if (profile.shoulderMin != null) upperArm[0] = Math.max(upperArm[0], profile.shoulderMin * radians);
    if (profile.elbowMax != null) forearm[1] = Math.min(forearm[1], profile.elbowMax * radians);
    upperArm[1] = Math.min(upperArm[1], sumMax - forearm[0]);
    forearm[1] = Math.min(forearm[1], sumMax - upperArm[0]);
    pairs.push({ shoulder, elbow, sumMax });
  });
  const feasible = limits.every(([lower, upper]) => lower <= upper + tolerance);
  function allows(values) {
    return feasible && values?.length === axes.length && limits.every(([lower, upper], index) =>
      Number.isFinite(values[index]) && values[index] >= lower - tolerance && values[index] <= upper + tolerance)
      && pairs.every(({ shoulder, elbow, sumMax }) => values[shoulder] + values[elbow] <= sumMax + tolerance);
  }
  function project(values) {
    if (!feasible) return null;
    const result = limits.map(([lower, upper], index) => Math.max(lower, Math.min(upper, values[index])));
    for (const { shoulder, elbow, sumMax } of pairs) {
      const excess = result[shoulder] + result[elbow] - sumMax;
      if (excess <= 0) continue;
      const share = Math.max(excess / 2, excess - (result[elbow] - limits[elbow][0]));
      result[shoulder] -= Math.min(result[shoulder] - limits[shoulder][0], share);
      result[elbow] = sumMax - result[shoulder];
    }
    return allows(result) ? result : null;
  }
  function check(values) {
    if (allows(values)) return;
    const invalid = limits.findIndex(([lower, upper], index) => !Number.isFinite(values?.[index]) || values[index] < lower - tolerance || values[index] > upper + tolerance);
    const pair = pairs.find(({ shoulder, elbow, sumMax }) => values?.[shoulder] + values?.[elbow] > sumMax + tolerance);
    const reason = invalid >= 0 ? axes[invalid].name : pair ? 'J2 + J3 ≤ ' + Math.round(pair.sumMax / radians) + '°' : '轴配置';
    throw new Error('本体防自碰硬限位超限（' + reason + '），请调整姿态并重新规划');
  }
  return { limits, allows, project, check };
}

export function checkSavedJoints(trajectory, instances, assets) {
  const axes = trajectory.axes?.map(axis => {
    const instance = instances.find(item => item.id === axis.instanceId);
    const asset = assets.find(item => item.id === instance?.assetId);
    const joint = asset?.joints?.find(item => item.name === axis.jointName);
    return { ...axis, name: axis.jointName, assetId: instance?.assetId, lower: joint?.lower ?? -Infinity, upper: joint?.upper ?? Infinity };
  });
  if (!axes?.some(axis => profiles.has(axis.assetId))) return;
  for (const axis of axes) {
    if (profiles.has(axis.assetId) && !axes.some(other => other.instanceId === axis.instanceId && other.name === 'joint_2')) {
      throw new Error('肩肘轴数据缺失，请重新规划');
    }
  }
  const envelope = jointEnvelope(axes);
  for (const pose of [trajectory.start, trajectory.home, trajectory.retractValues]) if (pose) envelope.check(pose);
  for (const pose of trajectory.points || []) envelope.check(pose);
  for (const segment of trajectory.segments || []) for (const pose of segment || []) envelope.check(pose);
}
