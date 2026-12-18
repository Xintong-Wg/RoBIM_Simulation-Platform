import * as THREE from 'three';
import { jointEnvelope } from './jointEnvelope.js';
import { singleAxisWaypoints, usesSingleAxisMotion } from './singleAxisMotion.js';

// Endpoints are authored by the cutting library. This samples the Cartesian
// segment without introducing lift candidates or an RRT detour near material.
export function processCartesianTargets(from, to, spacing = 0.002) {
  const start = new THREE.Vector3(...from.position), end = new THREE.Vector3(...to.position);
  const first = new THREE.Quaternion().fromArray(from.tcpQuaternion), last = new THREE.Quaternion().fromArray(to.tcpQuaternion);
  const count = Math.max(1, Math.ceil(start.distanceTo(end) / spacing), Math.ceil(first.angleTo(last) / THREE.MathUtils.degToRad(2)));
  return Array.from({ length: count }, (_, i) => {
    const fraction = (i + 1) / count;
    return { position: start.clone().lerp(end, fraction).toArray(), quaternion: first.clone().slerp(last, fraction).toArray() };
  });
}

export function jointInterpolation(start, goal, axes) {
  if (usesSingleAxisMotion(axes)) {
    let previous = start;
    const samples = [];
    for (const target of singleAxisWaypoints(start, goal, axes)) {
      const index = target.findIndex((value, axis) => value !== previous[axis]);
      const count = Math.max(1, Math.ceil(Math.abs(target[index] - previous[index]) / (axes[index].type === 'prismatic' ? 0.04 : 0.12)));
      for (let step = 1; step <= count; step++) samples.push(previous.map((value, axis) => axis === index ? step === count ? target[axis] : value + (target[axis] - value) * step / count : value));
      previous = target;
    }
    return samples.length ? samples : [[...goal]];
  }
  const count = Math.max(1, ...goal.map((value, index) => Math.ceil(Math.abs(value - start[index]) / (axes[index].type === 'prismatic' ? 0.04 : 0.12))));
  return Array.from({ length: count }, (_, step) => start.map((value, index) => value + (goal[index] - value) * (step + 1) / count));
}

// Subdivide the authored Cartesian segment when its joint-space chord cannot
// follow it. Never insert a free-space detour into a material/process segment.
export async function traceCartesianSegment(from, to, start, axes, { solve, inspect, angularTolerance, positionTolerance = 0.002, yieldControl = async () => {} }) {
  const first = new THREE.Vector3(...from.position), last = new THREE.Vector3(...to.position);
  const firstQ = new THREE.Quaternion().fromArray(from.tcpQuaternion), lastQ = new THREE.Quaternion().fromArray(to.tcpQuaternion);
  const targetAt = fraction => ({ position: first.clone().lerp(last, fraction).toArray(), quaternion: firstQ.clone().slerp(lastQ, fraction).toArray() });
  const samples = [], positions = [];
  let maxPositionError = 0, maxAngularError = 0;
  const advance = async (a, b, seed, depth) => {
    await yieldControl();
    const target = targetAt(b), result = await solve(target, seed);
    let reason = '无法连续逆解';
    let leg = null;
    if (result && result.angularError <= angularTolerance) {
      const values = jointInterpolation(seed, result.values, axes);
      const found = [];
      let previous = seed, previousFraction = a;
      leg = { values, positions: found };
      // Inspect the middle of each playback chord too, even when it is shorter
      // than the nominal joint interpolation spacing.
      for (let i = 0; i < values.length && leg; i++) {
        await yieldControl();
        const fraction = a + (b - a) * (i + 1) / values.length;
        for (const [pose, at] of [[previous.map((value, j) => (value + values[i][j]) / 2), (previousFraction + fraction) / 2], [values[i], fraction]]) {
          const actual = await inspect(pose);
          if (!actual) { reason = '碰撞或姿态约束检查失败'; leg = null; break; }
          const expected = targetAt(at);
          const error = new THREE.Vector3(...actual.position).distanceTo(new THREE.Vector3(...expected.position));
          const angularError = new THREE.Quaternion().fromArray(actual.quaternion).angleTo(new THREE.Quaternion().fromArray(expected.quaternion));
          if (error > positionTolerance) { reason = `关节插值位置偏差 ${(error * 1000).toFixed(2)} mm，限值 ${positionTolerance * 1000} mm`; leg = null; break; }
          if (angularError > angularTolerance) { reason = `完整 TCP 姿态偏差 ${THREE.MathUtils.radToDeg(angularError).toFixed(1)}°，限值 ${THREE.MathUtils.radToDeg(angularTolerance).toFixed(1)}°`; leg = null; break; }
          maxPositionError = Math.max(maxPositionError, error);
          maxAngularError = Math.max(maxAngularError, angularError);
          if (at === fraction) found.push(actual.position);
        }
        previous = values[i]; previousFraction = fraction;
      }
    } else if (result) reason = `TCP 姿态偏差 ${THREE.MathUtils.radToDeg(result.angularError).toFixed(1)}°，限值 ${THREE.MathUtils.radToDeg(angularTolerance).toFixed(1)}°`;
    if (leg) {
      samples.push(...leg.values); positions.push(...leg.positions);
      return result.values;
    }
    if (depth >= 8 || (b - a) * first.distanceTo(last) < 0.00005 && (b - a) * firstQ.angleTo(lastQ) < THREE.MathUtils.degToRad(0.05)) {
      const limits = axes.flatMap((axis, i) => Math.min(seed[i] - axis.lower, axis.upper - seed[i]) < (axis.upper - axis.lower) * 0.01 ? [axis.name] : []);
      throw new Error(`段内 ${(b * 100).toFixed(2)}%：${reason}${limits.length ? `；接近限位：${limits.join('、')}` : ''}；工艺路径保持不变`);
    }
    const middle = (a + b) / 2;
    const half = await advance(a, middle, seed, depth + 1);
    return advance(middle, b, half, depth + 1);
  };
  const count = processCartesianTargets(from, to).length;
  let current = start;
  for (let i = 0; i < count; i++) current = await advance(i / count, (i + 1) / count, current, 0);
  return { samples, positions, goal: current, maxPositionError, maxAngularError };
}

export function worldLiftTargets(start, goal, lift) {
  const height = Math.max(start[2], goal[2]) + lift;
  return [[start[0], start[1], height], [goal[0], goal[1], height]];
}

export function sixthAxisUnwind(values, axes) {
  const index = axes.findIndex(axis => /(?:joint[_-]?6|axis[_-]?6|j6)$/i.test(axis.name));
  if (index < 0 || axes[index].type === 'prismatic') return null;
  const value = values[index];
  if (Math.abs(value) < Math.PI) return null;
  const alternative = value - Math.sign(value) * Math.PI * 2;
  if (alternative < axes[index].lower || alternative > axes[index].upper || Math.abs(alternative) >= Math.abs(value)) return null;
  return values.map((current, axisIndex) => axisIndex === index ? alternative : current);
}

function halton(index, base) {
  let result = 0;
  let fraction = 1 / base;
  while (index > 0) {
    result += fraction * (index % base);
    index = Math.floor(index / base);
    fraction /= base;
  }
  return result;
}

export function ikSearchSeeds(axes, reference, count = 18) {
  const envelope = jointEnvelope(axes);
  const initial = envelope.project(reference);
  if (!initial) return [];
  const seeds = [initial];
  if (count <= 1) return seeds;
  seeds.push(envelope.limits.map(([lower, upper]) => (lower + upper) / 2));
  for (let index = 0; index < axes.length && seeds.length < count; index++) {
    for (const sign of [-1, 1]) {
      if (seeds.length >= count) break;
      const values = [...initial];
      const [lower, upper] = envelope.limits[index];
      values[index] = Math.max(lower, Math.min(upper, values[index] + sign * (upper - lower) * 0.25));
      seeds.push(values);
    }
  }
  const bases = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37];
  for (let sample = 1; seeds.length < count; sample++) {
    seeds.push(envelope.limits.map(([lower, upper], index) => lower + halton(sample, bases[index % bases.length]) * (upper - lower)));
  }
  return seeds.map(envelope.project).filter(Boolean);
}

export function planningRandom(values, salt = 0) {
  let state = 2166136261;
  for (const value of [...values, salt]) {
    state = Math.imul(state ^ Math.round(value * 1000000), 16777619) >>> 0;
  }
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function kinematicJointDistance(firstLink, secondLink, parents) {
  const ancestors = new Map();
  let current = firstLink;
  let distance = 0;
  while (current && !ancestors.has(current)) {
    ancestors.set(current, distance);
    const parent = parents.get(current);
    distance += parent?.moving ? 1 : 0;
    current = parent?.name;
  }
  current = secondLink;
  distance = 0;
  const visited = new Set();
  while (current && !visited.has(current)) {
    if (ancestors.has(current)) return ancestors.get(current) + distance;
    visited.add(current);
    const parent = parents.get(current);
    distance += parent?.moving ? 1 : 0;
    current = parent?.name;
  }
  return Infinity;
}
