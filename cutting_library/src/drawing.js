import DxfParser from 'dxf-parser';
function arcPoints(center, radius, start, end, segments = 48) {
  let sweep = end - start;
  if (sweep <= 0) sweep += Math.PI * 2;
  const count = Math.max(8, Math.ceil(segments * sweep / (Math.PI * 2)));
  return Array.from({ length: count + 1 }, (_, index) => [center.x + radius * Math.cos(start + sweep * index / count), center.y + radius * Math.sin(start + sweep * index / count)]);
}

function entityContours(entity) {
  if (entity.type === 'LWPOLYLINE' || entity.type === 'POLYLINE') {
    const vertices = entity.vertices || [];
    const points = [];
    for (let index = 0; index < vertices.length; index++) {
      const from = vertices[index];
      const to = vertices[(index + 1) % vertices.length];
      points.push([from.x, from.y]);
      if (!to || (!entity.shape && index === vertices.length - 1)) continue;
      if (Math.abs(from.bulge || 0) > 1e-8) {
        const chord = Math.hypot(to.x - from.x, to.y - from.y);
        const angle = 4 * Math.atan(from.bulge);
        const radius = chord / (2 * Math.sin(Math.abs(angle) / 2));
        const midpoint = [(from.x + to.x) / 2, (from.y + to.y) / 2];
        const normal = [-(to.y - from.y) / chord, (to.x - from.x) / chord];
        const offset = chord / (2 * Math.tan(angle / 2));
        const center = [midpoint[0] + normal[0] * offset, midpoint[1] + normal[1] * offset];
        const start = Math.atan2(from.y - center[1], from.x - center[0]);
        const count = Math.max(4, Math.ceil(Math.abs(angle) / (Math.PI / 24)));
        for (let step = 1; step < count; step++) points.push([center[0] + radius * Math.cos(start + angle * step / count), center[1] + radius * Math.sin(start + angle * step / count)]);
      }
    }
    return [{ points, closed: Boolean(entity.shape || entity.closed) }];
  }
  if (entity.type === 'LINE') return [{ points: [[entity.vertices?.[0]?.x ?? entity.start?.x, entity.vertices?.[0]?.y ?? entity.start?.y], [entity.vertices?.[1]?.x ?? entity.end?.x, entity.vertices?.[1]?.y ?? entity.end?.y]], closed: false }];
  if (entity.type === 'CIRCLE') return [{ points: arcPoints(entity.center, entity.radius, 0, Math.PI * 2).slice(0, -1), closed: true }];
  if (entity.type === 'ARC') return [{ points: arcPoints(entity.center, entity.radius, entity.startAngle, entity.endAngle), closed: false }];
  return [];
}

export function stitchedContours(contours, tolerance = 0.00005) {
  const remaining = contours.map(contour => ({ ...contour, closed: contour.closed ?? (typeof contour.hole === 'boolean' && contour.points.length >= 3), points: contour.points.map(point => [...point]) }));
  const result = [];
  const near = (first, second) => Math.hypot(first[0] - second[0], first[1] - second[1]) <= tolerance;
  while (remaining.length) {
    const current = remaining.shift();
    if (!current.points.length) continue;
    while (!current.closed && !near(current.points[0], current.points.at(-1))) {
      const at = remaining.findIndex(contour => near(current.points.at(-1), contour.points[0]) || near(current.points.at(-1), contour.points.at(-1)));
      if (at < 0) break;
      const next = remaining.splice(at, 1)[0];
      if (near(current.points.at(-1), next.points.at(-1))) next.points.reverse();
      current.points.push(...next.points.slice(1));
      current.closed = next.closed;
    }
    if (near(current.points[0], current.points.at(-1))) {
      current.closed = true;
      current.points.pop();
    }
    result.push(current);
  }
  return result;
}

export function parseDxfWorkpiece(source, name, thicknessMm) {
  const thickness = Number(thicknessMm);
  if (!Number.isFinite(thickness) || thickness <= 0 || thickness > 1000) throw new Error('厚度须在 0–1000 mm 之间');
  const drawing = new DxfParser().parseSync(source);
  let contours = (drawing.entities || []).flatMap(entityContours).filter(contour => contour.points.length > 1 && contour.points.every(point => point.every(Number.isFinite)));
  if (!contours.length) throw new Error('DXF 中没有可用的 LINE、POLYLINE、ARC 或 CIRCLE 轮廓');
  if (contours.reduce((count, contour) => count + contour.points.length, 0) > 20000) throw new Error('DXF 超过 2 万个轮廓点，请先简化图纸');
  const minimum = [Infinity, Infinity];
  const maximum = [-Infinity, -Infinity];
  for (const contour of contours) for (const point of contour.points) for (let axis = 0; axis < 2; axis++) {
    minimum[axis] = Math.min(minimum[axis], point[axis]);
    maximum[axis] = Math.max(maximum[axis], point[axis]);
  }
  const center = [(minimum[0] + maximum[0]) / 2, (minimum[1] + maximum[1]) / 2];
  contours = stitchedContours(contours.map(contour => ({ closed: contour.closed, points: contour.points.map(point => [Number(((point[0] - center[0]) / 1000).toFixed(6)), Number(((point[1] - center[1]) / 1000).toFixed(6))]) })));
  return { id: crypto.randomUUID().slice(0, 8), name, thickness: thickness / 1000, position: [0, 0, 0], rotation: [0, 0, 0], contours, size: [(maximum[0] - minimum[0]) / 1000, (maximum[1] - minimum[1]) / 1000] };
}

