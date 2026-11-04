import { MeshoptSimplifier } from 'meshoptimizer';

export async function simplifySource(source, percentage) {
  await MeshoptSimplifier.ready;
  const indices = source.indices;
  if (percentage >= 100 || indices.length <= 36) return { indices: indices.slice(), error: 0 };

  const representatives = new Map();
  const welded = new Uint32Array(indices.length);
  for (let offset = 0; offset < indices.length; offset++) {
    const index = indices[offset];
    const positionOffset = index * 3;
    const key = `${source.positions[positionOffset]},${source.positions[positionOffset + 1]},${source.positions[positionOffset + 2]}`;
    if (!representatives.has(key)) representatives.set(key, index);
    welded[offset] = representatives.get(key);
  }
  const [compact, count] = MeshoptSimplifier.compactMesh(welded);
  const positions = new Float32Array(count * 3);
  const original = new Uint32Array(count);
  for (let old = 0; old < compact.length; old++) {
    const next = compact[old];
    if (next === 0xffffffff) continue;
    original[next] = old;
    positions[next * 3] = source.positions[old * 3];
    positions[next * 3 + 1] = source.positions[old * 3 + 1];
    positions[next * 3 + 2] = source.positions[old * 3 + 2];
  }
  const target = Math.max(12, Math.floor(indices.length * percentage / 300) * 3);
  const [reduced, error] = MeshoptSimplifier.simplify(welded, positions, 3, target, 0.002 + (1 - percentage / 100) * 0.02, ['LockBorder']);
  return { indices: Uint32Array.from(reduced, index => original[index]), error };
}

export async function exportStl(parts, onProgress = () => {}) {
  const triangles = parts.reduce((count, part) => count + part.indices.length / 3, 0);
  if (!triangles) throw new Error('没有可导出的三角面');
  if (triangles > 0xffffffff) throw new Error('STL 面数超出格式上限，请分批导出');

  const bytes = 84 + triangles * 50;
  const chunks = [];
  let buffer = new ArrayBuffer(Math.min(bytes, 4 * 1024 * 1024));
  let data = new DataView(buffer);
  new Uint8Array(buffer, 0, 80).set(new TextEncoder().encode('RoBIM simplified mesh | units: millimetres | Z-up'));
  data.setUint32(80, triangles, true);
  let offset = 84;
  let written = 0;

  const flush = () => {
    chunks.push(new Blob([new Uint8Array(buffer, 0, offset)]));
    buffer = new ArrayBuffer(4 * 1024 * 1024);
    data = new DataView(buffer);
    offset = 0;
  };

  for (const part of parts) {
    const { positions, indices } = part;
    for (let index = 0; index < indices.length; index += 3) {
      if (offset + 50 > buffer.byteLength) flush();
      const vertices = [indices[index], indices[index + 1], indices[index + 2]].map(vertex => [positions[vertex * 3] * 1000, positions[vertex * 3 + 1] * 1000, positions[vertex * 3 + 2] * 1000]);
      const [first, second, third] = vertices;
      const edgeA = second.map((value, axis) => value - first[axis]);
      const edgeB = third.map((value, axis) => value - first[axis]);
      const normal = [edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1], edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2], edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0]];
      const length = Math.hypot(...normal);
      if (length) normal.forEach((value, axis) => { normal[axis] = value / length; });
      for (const vector of [normal, ...vertices]) {
        if (!vector.every(Number.isFinite)) throw new Error('导出坐标包含无效数值');
        for (const value of vector) { data.setFloat32(offset, value, true); offset += 4; }
      }
      offset += 2;
      written++;
      if (written % 16384 === 0) {
        onProgress(written, triangles);
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
  }
  if (offset) chunks.push(new Blob([new Uint8Array(buffer, 0, offset)]));
  return { blob: new Blob(chunks, { type: 'model/stl' }), triangles, bytes };
}
