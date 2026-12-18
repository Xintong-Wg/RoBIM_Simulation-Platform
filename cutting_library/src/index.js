import * as THREE from 'three';
import { ProcessPlanning, buildBevelSolid } from '../dist/algorithms.js';
import { stitchedContours } from './drawing.js';
export { parseDxfWorkpiece, stitchedContours } from './drawing.js';
export { ProcessPlanning, buildBevelSolid };
export const version = '1.0.2';

const contains = (polygon, point) => {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j];
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
};

// Old projects contain only centred metre contours. They have no bevel annotations:
// interpret them as vertical cuts, never invent a bevel angle.
function legacyCase(workpiece) {
  const loops = stitchedContours(workpiece.contours || []).filter(c => c.closed && c.points.length >= 3);
  const contours = loops.map((contour, id) => {
    const points = contour.points.map(p => p.map(v => v * 1000));
    const hole = loops.filter(other => other !== contour && contains(other.points, contour.points[0])).length % 2 === 1;
    const area = points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]; return sum + p[0] * q[1] - p[1] * q[0]; }, 0);
    const material_side = (area > 0) !== hole ? 'left' : 'right';
    return { id, points, hole, material_side, edges: points.map((p, i) => ({ points: [p, points[(i + 1) % points.length]], bevels: [] })) };
  });
  return { contours, cuts: [], meta: { units: 'mm', thickness: workpiece.thickness * 1000, material_side: contours[0]?.material_side || 'left', process: '火焰', kerf: 3 } };
}

export function sourceForWorkpiece(workpiece) {
  if (!workpiece) throw new Error('切割工序需要选择工件');
  const source = workpiece.cuttingSource || legacyCase(workpiece);
  if (source.meta?.units !== 'mm' || !(source.meta.thickness > 0)) throw new Error('工艺库数据缺少毫米单位或板厚');
  return source;
}

function atDistance(points, distance) {
  for (let i = 1; i < points.length; i++) {
    const length = Math.hypot(...points[i].map((v, a) => v - points[i - 1][a]));
    if (distance <= length) return points[i - 1].map((v, a) => v + (points[i][a] - v) * distance / length);
    distance -= length;
  }
  return [...points.at(-1)];
}

// The original drawing importer supplies annotated bevel knives. Complete the
// unannotated intervals here, in the library, with explicit vertical knives.
function completeContours(source) {
  const result = structuredClone(source);
  const cuts = [];
  for (const contour of [...result.contours].sort((a, b) => Number(b.hole) - Number(a.hole))) {
    cuts.push(...result.cuts.filter(c => c.contour_id === contour.id));
    for (const [edgeIndex, edge] of contour.edges.entries()) {
      let cursor = 0;
      const length = edge.points.slice(1).reduce((sum, p, i) => sum + Math.hypot(...p.map((v, a) => v - edge.points[i][a])), 0);
      const ranges = [...(edge.bevels || [])].map(b => b.range || [0, length]).sort((a, b) => a[0] - b[0]);
      for (const [start, end] of [...ranges, [length, length]]) {
        if (start - cursor > 1e-5) {
          const points = [atDistance(edge.points, cursor)];
          let travel = 0;
          for (let i = 1; i < edge.points.length; i++) {
            travel += Math.hypot(...edge.points[i].map((v, a) => v - edge.points[i - 1][a]));
            if (travel > cursor && travel < start) points.push(edge.points[i]);
          }
          points.push(atDistance(edge.points, start));
          const make = (cmd, p, i = 0) => {
            const before = points[Math.max(0, i - 1)], after = points[Math.min(points.length - 1, i + 1)];
            const tangent = new THREE.Vector3(after[0] - before[0], after[1] - before[1], 0).normalize().toArray();
            return { cmd, impact: [p[0], p[1], 0], to: [p[0], p[1], cmd === 'RAPID' || cmd === 'RETRACT' ? 100 : 10], axis: [0, 0, -1], path_tangent: tangent, speed: cmd === 'CUT' ? 1800 : 9000, ...(cmd === 'PIERCE' ? { dwell: 1.2 } : {}) };
          };
          cuts.push({ id: `straight-${contour.id}-${edgeIndex}-${cursor}`, contour_id: contour.id, segments: [edgeIndex], hole: contour.hole, vertical: true,
            moves: [make('RAPID', points[0]), make('DESCEND', points[0]), make('PIERCE', points[0]), ...points.slice(1).map((p, i) => make('CUT', p, i + 1)), make('ARC_OFF', points.at(-1), points.length - 1), make('RETRACT', points.at(-1), points.length - 1)] });
        }
        cursor = Math.max(cursor, end);
      }
    }
  }
  result.cuts = cuts;
  return result;
}

export function workpiecesFromDrawing(result, filename = 'drawing.dxf') {
  if (!result.cases?.length) throw new Error('工艺库未识别到可用零件');
  return result.cases.map(source => {
    const outer = source.contours.find(c => !c.hole);
    const xs = outer.points.map(p => p[0]), ys = outer.points.map(p => p[1]);
    const min = [Math.min(...xs), Math.min(...ys)], max = [Math.max(...xs), Math.max(...ys)];
    const center = min.map((v, i) => (v + max[i]) / 2);
    return { id: crypto.randomUUID().slice(0, 8), name: source.name || filename, thickness: source.meta.thickness / 1000,
      position: [0, 0, 0], rotation: [0, 0, 0], size: max.map((v, i) => (v - min[i]) / 1000),
      contours: source.contours.map(c => ({ closed: true, hole: c.hole, points: c.points.map(p => p.map((v, i) => (v - center[i]) / 1000)) })),
      cuttingLibraryVersion: version, cuttingOriginMm: center, cuttingSource: source,
      // Older deployed importers already resolve titled thickness but omit its source.
      cuttingThicknessSource: source.meta.thickness_source || (/^.*?\s*\/\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)\s*[*×xX]\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)\s*[*×xX]\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)/.test(source.name || '') ? 'drawing' : 'input'),
      cuttingWarnings: [...(result.report?.warnings || []), ...(source.warnings || [])] };
  });
}

const cache = new WeakMap();
export function prepareWorkpiece(workpiece, operation = {}) {
  const settings = { height: Number(operation.cutHeightMm ?? 10), safeHeight: Number(operation.safeHeightMm ?? 100), maxStep: Number(operation.maxAxisStepDeg ?? 5), maxRate: Number(operation.maxAngularSpeedDegS ?? 20), transitionLength: Number(operation.transitionLengthMm ?? 20), flameDiameter: Number(operation.flameDiameterMm ?? 2), kerfWidth: Number(operation.kerfWidthMm ?? 3), arcExitExtension: Number(operation.arcExitExtensionMm ?? 5) };
  if (Object.values(settings).some(v => !Number.isFinite(v)) || settings.safeHeight <= 0 || settings.maxStep <= 0 || settings.maxStep > 180 || settings.maxRate <= 0 || settings.transitionLength <= 0) throw new Error('工艺库参数无效');
  const key = workpiece.cuttingSource || workpiece.contours;
  const includeContourDemo = operation.includeContourDemo !== false;
  const signature = JSON.stringify([settings, workpiece.thickness, includeContourDemo]);
  const cached = key && cache.get(key);
  if (cached?.signature === signature) return cached.prepared;
  const source = sourceForWorkpiece(workpiece);
  const prepared = ProcessPlanning.prepare(includeContourDemo ? completeContours(source) : structuredClone(source), settings);
  for (const cut of prepared.cuts) if (cut.error || cut.planning_error) throw new Error(`工艺库刀路 ${cut.id}：${cut.error || cut.planning_error}`);
  if (key) cache.set(key, { signature, prepared });
  return prepared;
}

export function cuttingPoints(operation, workpiece) {
  const prepared = prepareWorkpiece(workpiece, operation);
  const center = workpiece.cuttingOriginMm || [0, 0];
  const rotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(...(workpiece.rotation || [0, 0, 0]), 'ZYX'));
  const transform = p => new THREE.Vector3((p[0] - center[0]) / 1000, (p[1] - center[1]) / 1000, (p[2] + prepared.meta.thickness) / 1000).applyQuaternion(rotation).add(new THREE.Vector3(...workpiece.position)).toArray();
  return prepared.cuts.flatMap((cut, cutIndex) => {
    let entered = false;
    return cut.moves.map((move, moveIndex) => {
      const routingBoundary = !entered && ['TRANSIT', 'RAPID'].includes(move.cmd);
      if (move.cmd === 'RAPID') entered = true;
      const kind = ({ RAPID: 'approach', DESCEND: 'descend', PIERCE: 'pierce', LEAD: 'lead', CUT: 'cut', ARC_OFF: 'arc-off', RETRACT: 'retract', TRANSIT: 'transfer' })[move.cmd];
      return { kind, processSource: 'cutting-library', cutId: String(cut.id), cutIndex, moveIndex, command: move.cmd,
        pointType: move.point_type, pointLabel: ProcessPlanning.roles[move.point_type], routingBoundary,
        flameOn: ProcessPlanning.active(move.cmd) && move.cmd !== 'ARC_OFF',
        position: transform(move.to), impact: transform(move.impact),
        tcpQuaternion: rotation.clone().multiply(new THREE.Quaternion().fromArray(move.quaternion)).toArray(),
        minimumDuration: Math.max(move.min_duration || 0, move.cmd === 'PIERCE' ? move.dwell || 1.2 : 0),
        diagnostic: cut.ray_warning || move.note || '', abnormal: Boolean(cut.abnormal_path) };
    });
  });
}

export function cuttingSegmentMode(previous, point) {
  if (point?.processSource !== 'cutting-library') return null;
  if (!previous) {
    if (!point.routingBoundary) throw new Error('工艺路径必须从工艺库安全进点开始');
    return 'rrt';
  }
  return point.routingBoundary ? 'rrt' : 'process';
}

export function workpieceSolid(workpiece) {
  const source = sourceForWorkpiece(workpiece), center = workpiece.cuttingOriginMm || [0, 0];
  const all = { plate: [], bevel: [] };
  for (const outer of source.contours.filter(c => !c.hole)) {
    const ordered = [outer, ...source.contours.filter(c => c.hole && contains(outer.points, c.points[0]))];
    const triangles = THREE.ShapeUtils.triangulateShape(outer.points.map(p => new THREE.Vector2(...p)), ordered.slice(1).map(c => c.points.map(p => new THREE.Vector2(...p))));
    const solid = buildBevelSolid(ordered, source.meta.thickness, triangles);
    for (const kind of ['plate', 'bevel']) for (let i = 0; i < solid[kind].length; i += 3) all[kind].push((solid[kind][i] - center[0]) / 1000, (solid[kind][i + 1] - center[1]) / 1000, (solid[kind][i + 2] + source.meta.thickness) / 1000);
  }
  return all;
}
