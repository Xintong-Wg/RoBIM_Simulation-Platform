export const MARKER_ASSET_ID = 'builtin-marker-zone';

export const markerAsset = {
  id: MARKER_ASSET_ID,
  name: '标记组件',
  kind: 'marker-zone',
  files: [],
  links: ['body'],
  metadata: { defaultColor: '#e99754', states: { idle: '#e99754' } },
};

export const markerKinds = [
  { value: 'loading', label: '上料区', color: '#47b6e8' },
  { value: 'placement', label: '放置区', color: '#e9aa4b' },
  { value: 'unloading', label: '下料区', color: '#67c58e' },
  { value: 'interference', label: '干涉区', color: '#dc5b68' },
];

export const markerKind = value => markerKinds.find(item => item.value === value) || markerKinds[0];

export const markerSize = value => Array.isArray(value) && value.length === 2
  ? value.map(size => Math.max(0.1, Math.min(100, Number(size) || 1)))
  : [1.2, 1.2];

export const markerHeight = instance => instance.markerType === 'interference'
  ? Math.max(0.1, Math.min(100, Number(instance.markerHeight) || 2))
  : 0.012;

export const markerCapacity = instance => Math.max(1, Math.min(999, Math.floor(Number(instance?.markerCapacity) || 1)));

export const markerCapacities = scene => Object.fromEntries((scene.instances || []).filter(instance => instance.assetId === MARKER_ASSET_ID && instance.markerType !== 'interference').map(instance => [instance.id, { name: instance.name, capacity: markerCapacity(instance) }]));

export const markerZones = (scene, type) => (scene.instances || []).filter(instance => instance.assetId === MARKER_ASSET_ID && instance.markerType === type);

export function currentWorkpieceZone(process, workpieceId) {
  const workpiece = process.workpieces.find(item => item.id === workpieceId);
  let zoneId = workpiece?.loadingZoneId || null;
  const completed = new Set(process.station?.completed || []);
  for (const operation of process.operations || []) if (operation.workpieceId === workpieceId && operation.type === 'handling' && completed.has(operation.id)) zoneId = operation.destinationZoneId || null;
  return zoneId;
}

export function zoneOccupancy(process, zoneId) {
  return process.workpieces.filter(workpiece => currentWorkpieceZone(process, workpiece.id) === zoneId).length;
}

export function zoneCapacityStatus(scene, process, zone, operation = null) {
  const completed = new Set(process.station?.completed || []);
  const occupied = zoneOccupancy(process, zone.id);
  const reserved = (process.operations || []).filter(item => item.type === 'handling' && item.destinationZoneId === zone.id && item.id !== operation?.id && !completed.has(item.id) && currentWorkpieceZone(process, item.workpieceId) !== zone.id).length;
  return { occupied, reserved, capacity: markerCapacity(zone), available: Math.max(0, markerCapacity(zone) - occupied - reserved) };
}

export function nextLoadingPlacement(scene, process, workpiece, centerFor) {
  const zones = markerZones(scene, 'loading');
  if (!zones.length) return workpiece;
  const startIndex = process.workpieces.length % zones.length;
  const zone = Array.from({ length: zones.length }, (_, offset) => zones[(startIndex + offset) % zones.length]).find(item => zoneOccupancy(process, item.id) < markerCapacity(item));
  if (!zone) throw new Error(`上料区容量已满（${zones.map(item => `${item.name} ${zoneOccupancy(process, item.id)}/${markerCapacity(item)}`).join('、')}），请等待工件搬走或增加容量`);
  const center = centerFor(zone);
  const stackHeight = process.workpieces.filter(item => item.loadingZoneId === zone.id).reduce((height, item) => height + item.thickness, 0);
  return { ...workpiece, loadingZoneId: zone.id, position: [center[0], center[1], center[2] + stackHeight] };
}

export function nextDestination(scene, process, workpiece, type, centerFor) {
  const zones = markerZones(scene, type);
  if (!zones.length) return null;
  const arrivals = process.operations.filter(operation => operation.type === 'handling' && operation.destinationType === type);
  const startIndex = arrivals.length % zones.length;
  const zone = Array.from({ length: zones.length }, (_, offset) => zones[(startIndex + offset) % zones.length]).find(item => zoneCapacityStatus(scene, process, item).available > 0)
    || zones[startIndex % zones.length];
  return destinationForZone(process, workpiece, type, zone, centerFor);
}

export function destinationForZone(process, workpiece, type, zone, centerFor) {
  const center = centerFor(zone);
  const stackHeight = process.workpieces.filter(item => item.id !== workpiece.id && process.operations.filter(operation => operation.type === 'handling' && operation.workpieceId === item.id).at(-1)?.destinationZoneId === zone.id).reduce((height, item) => height + (item.thickness || 0), 0);
  return { zoneId: zone.id, position: [center[0], center[1], center[2] + stackHeight] };
}

export function shiftMarkerBindings(process, zoneId, delta) {
  if (!process || delta.every(value => Math.abs(value) < 1e-9)) return process;
  const add = (position, offset) => position?.map((value, axis) => value + offset[axis]);
  const zero = [0, 0, 0];
  const loadingParts = new Set(process.workpieces.filter(item => item.loadingZoneId === zoneId).map(item => item.id));
  const carried = new Map();
  const operations = process.operations.map(operation => {
    if (operation.type !== 'handling') return operation;
    const pickupDelta = carried.get(operation.workpieceId) || (loadingParts.has(operation.workpieceId) ? delta : zero);
    const placeDelta = operation.destinationZoneId === zoneId ? delta : zero;
    carried.set(operation.workpieceId, placeDelta);
    return pickupDelta === zero && placeDelta === zero ? operation : { ...operation, pickup: add(operation.pickup, pickupDelta), place: add(operation.place, placeDelta) };
  });
  return {
    ...process,
    workpieces: process.workpieces.map(item => loadingParts.has(item.id) ? { ...item, position: add(item.position, delta) } : item),
    operations,
    trajectories: {},
    station: { state: 'idle', active: [], completed: [], elapsed: {} },
  };
}
