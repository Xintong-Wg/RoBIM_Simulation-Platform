// Shared by workflow cards, operation details and the planner.
export const relaxedProcessThresholds = { tcpToleranceDeg: 180, flangeTiltLimitDeg: 360, tcpTiltLimitDeg: 360 };

export const processThresholdFields = [
  { key: 'tcpToleranceDeg', label: 'TCP 工艺目标姿态允许误差', unit: '°', default: 180, min: 0, max: 180 },
  { key: 'flangeReferenceAngleDeg', label: '法兰 +Z 与世界 −Z 的目标夹角', unit: '°', default: 0, min: 0, max: 180 },
  { key: 'flangeTiltLimitDeg', label: '法兰目标夹角允许偏差', unit: '°', default: 360, min: 0, max: 360 },
  { key: 'tcpReferenceAngleDeg', label: 'TCP +Z 与世界 −Z 的目标夹角', unit: '°', default: 0, min: 0, max: 180 },
  { key: 'tcpTiltLimitDeg', label: 'TCP 目标夹角允许偏差', unit: '°', default: 360, min: 0, max: 360 },
  { key: 'ignoreProcessLimits', label: '屏蔽工艺姿态限制（极端采样）', type: 'checkbox', default: false },
];

export function withProcessThresholdFields(skill, fields = skill.parameters || []) {
  if (skill.type === 'decision') return fields;
  const keys = new Set(processThresholdFields.map(field => field.key));
  return [...fields.filter(field => !keys.has(field.key)), ...processThresholdFields];
}

export function processPoseLimits(operation, limits) {
  return operation.ignoreProcessLimits === true
    ? { tcpTolerance: Math.PI, flangeTilt: Math.PI * 2, tcpTilt: Math.PI * 2 }
    : limits;
}
