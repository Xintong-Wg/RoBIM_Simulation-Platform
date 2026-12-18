const STRATEGY_TYPE_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
const RESERVED_TYPES = new Set(['decision']);

export const GENERIC_PROCESS_DEFAULTS = {
  kind: 'process',
  category: '工艺',
  zone: '工艺区',
  safeHeightMm: 100,
  pointSpeedMmS: 50,
  travelSpeedMmS: 150,
  tcpToleranceDeg: 180,
  flangeTiltLimitDeg: 360,
  tcpReferenceAngleDeg: 0,
  tcpTiltLimitDeg: 360,
  flangeReferenceAngleDeg: 0,
  useExternalAxes: false,
  enforceFullPose: true,
  allowSkipPoints: false,
  movesWorkpiece: false,
  tcpKind: '',
  parameterKeys: [],
};

const FALLBACK_DEFAULTS = {
  kind: 'process',
  category: '工艺',
  zone: '共享区',
  safeHeightMm: 100,
  pointSpeedMmS: 200,
  travelSpeedMmS: 400,
  tcpToleranceDeg: 180,
  flangeTiltLimitDeg: 20,
  tcpReferenceAngleDeg: 0,
  tcpTiltLimitDeg: 360,
  flangeReferenceAngleDeg: 0,
  useExternalAxes: false,
  enforceFullPose: false,
  allowSkipPoints: false,
  movesWorkpiece: false,
  tcpKind: '',
  parameterKeys: [],
};

const strategies = new Map();
export const processStrategies = {};

export function validateStrategyType(type) {
  if (typeof type !== 'string' || !STRATEGY_TYPE_PATTERN.test(type) || RESERVED_TYPES.has(type)) {
    throw new Error(`非法工艺类型标识: ${String(type)}；需匹配 ${STRATEGY_TYPE_PATTERN.source} 且不能为 decision`);
  }
  return type;
}

function finiteNumber(value, fallback) {
  return value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value) : fallback;
}

export function registerProcessStrategy(definition, { replace = false } = {}) {
  if (!definition || typeof definition !== 'object') throw new Error('工艺策略定义必须是对象');
  const type = validateStrategyType(definition.type);
  if (!replace && strategies.has(type)) throw new Error(`工艺策略重复注册: ${type}`);
  if (typeof definition.label !== 'string' || !definition.label.trim()) throw new Error(`工艺策略 ${type} 缺少 label`);
  if (typeof definition.generate !== 'function') throw new Error(`工艺策略 ${type} 缺少 generate(operation, workpiece) 函数`);
  const parameterKeys = [...new Set([
    ...(definition.parameters || []).map(field => field?.key).filter(Boolean),
    ...(definition.parameterKeys || []),
  ])];
  const defaults = {
    ...GENERIC_PROCESS_DEFAULTS,
    ...(definition.defaults || {}),
    parameterKeys,
  };
  const strategy = {
    ...definition,
    type,
    runtimeType: definition.runtimeType || type,
    label: definition.label.trim(),
    defaults,
    poseConstraints: { ...(definition.poseConstraints || {}) },
    parameterKeys,
  };
  strategies.set(type, strategy);
  processStrategies[type] = strategy;
  return strategy;
}

export function getProcessStrategy(type) {
  return strategies.get(type) || null;
}

export function hasProcessStrategy(type) {
  return strategies.has(type);
}

export function listProcessStrategies() {
  return [...strategies.values()];
}

export function processStrategyDefaults(type) {
  return strategies.get(type)?.defaults || FALLBACK_DEFAULTS;
}

export function processStrategyPoseDefaults(type) {
  const defaults = processStrategyDefaults(type);
  return {
    tcpToleranceDeg: defaults.tcpToleranceDeg,
    flangeTiltLimitDeg: defaults.flangeTiltLimitDeg,
    tcpReferenceAngleDeg: defaults.tcpReferenceAngleDeg,
    tcpTiltLimitDeg: defaults.tcpTiltLimitDeg,
    flangeReferenceAngleDeg: defaults.flangeReferenceAngleDeg,
  };
}

export function processStrategyParameterKeys(type) {
  return processStrategyDefaults(type).parameterKeys || [];
}

export function strategyMatchesTcpKind(operation, kind) {
  const strategy = getProcessStrategy(operation.type);
  return (strategy?.defaults.tcpKind || operation.type) === kind;
}

export function resolvePoseLimitDeg(value, fallback, min = 0, max = 360) {
  return Math.min(max, Math.max(min, finiteNumber(value, fallback)));
}
