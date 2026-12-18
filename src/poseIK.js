import * as THREE from 'three';
import { jointEnvelope } from './jointEnvelope.js';

function linearSolve(matrix, vector) {
  const n = vector.length, rows = matrix.map((row, i) => [...row, vector[i]]);
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(rows[j][i]) > Math.abs(rows[pivot][i])) pivot = j;
    if (Math.abs(rows[pivot][i]) < 1e-14) return null;
    [rows[i], rows[pivot]] = [rows[pivot], rows[i]];
    const divisor = rows[i][i];
    for (let k = i; k <= n; k++) rows[i][k] /= divisor;
    for (let j = 0; j < n; j++) if (j !== i) {
      const factor = rows[j][i];
      for (let k = i; k <= n; k++) rows[j][k] -= factor * rows[i][k];
    }
  }
  return rows.map(row => row[n]);
}

// Solve translation and rotation together. Position-nullspace orientation
// descent stalls at wrists and limits even when a nearby full-pose solution exists.
export function solvePoseIK(axes, tool, target, options) {
  const frame = options.orientationFrame || tool;
  const z = new THREE.Vector3(...options.preferredDirection).normalize();
  const y = new THREE.Vector3(...options.preferredY).projectOnPlane(z).normalize();
  const x = y.clone().cross(z).normalize();
  y.copy(z).cross(x);
  const desired = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  const goal = new THREE.Vector3(...target), original = axes.map(axis => axis.value);
  const envelope = jointEnvelope(axes);
  let values = envelope.project(original), damping = 0.015, best = null;
  if (!values) return null;
  const scale = options.poseOrientationScale ?? 0.35;
  const tolerance = Math.min(options.tolerance ?? 0.002, 0.00025);
  const angularTolerance = options.angularTolerance ?? 0.003;
  const apply = pose => {
    axes.forEach((axis, i) => {
      if (axis.type === 'prismatic') axis.motion.position.copy(axis.axis).multiplyScalar(pose[i]);
      else axis.motion.quaternion.setFromAxisAngle(axis.axis, pose[i]);
    });
    tool.updateWorldMatrix(true, false);
    frame.updateWorldMatrix(true, false);
  };
  const residual = () => {
    const position = tool.getWorldPosition(new THREE.Vector3());
    const delta = desired.clone().multiply(frame.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize();
    if (delta.w < 0) delta.set(-delta.x, -delta.y, -delta.z, -delta.w);
    const sinHalf = Math.hypot(delta.x, delta.y, delta.z);
    const angle = 2 * Math.atan2(sinHalf, delta.w);
    const rotation = new THREE.Vector3(delta.x, delta.y, delta.z).multiplyScalar(sinHalf > 1e-10 ? angle / sinHalf : 2);
    const error = goal.clone().sub(position);
    return { position, error: error.length(), angularError: angle, vector: [...error.toArray(), ...rotation.multiplyScalar(scale).toArray()], cost: error.lengthSq() + angle * angle * scale * scale };
  };
  try {
    for (let iteration = 0; iteration < (options.maxIterations ?? 200); iteration++) {
      apply(values);
      const current = residual();
      if (current.error <= (options.tolerance ?? 0.002) && (!best || current.angularError < best.angularError)) best = { values: [...values], error: current.error, angularError: current.angularError };
      if (current.error <= tolerance && current.angularError <= angularTolerance) return best;
      const columns = axes.map(axis => {
        const mount = axis.motion.parent;
        const direction = axis.axis.clone().transformDirection(mount.matrixWorld);
        if (axis.type === 'prismatic') return [...direction.toArray(), 0, 0, 0];
        const translation = direction.clone().cross(current.position.clone().sub(mount.getWorldPosition(new THREE.Vector3())));
        return [...translation.toArray(), ...direction.multiplyScalar(scale).toArray()];
      });
      let accepted = false;
      for (let attempt = 0; attempt < 6; attempt++) {
        // Active limits remove columns that would push farther outside their range.
        let active = columns;
        let step;
        for (let pass = 0; pass < 2; pass++) {
          const normal = Array.from({ length: 6 }, (_, r) => Array.from({ length: 6 }, (_, c) => active.reduce((sum, column) => sum + column[r] * column[c], r === c ? damping * damping : 0)));
          const solved = linearSolve(normal, current.vector);
          if (!solved) break;
          step = active.map(column => column.reduce((sum, value, i) => sum + value * solved[i], 0));
          // The gantry makes the chain redundant. Use its nullspace to retain
          // arm travel instead of slowly winding the wrist into a hard stop.
          const center = axes.map((axis, i) => axis.type === 'prismatic' || active[i].every(value => value === 0) ? 0 : 0.005 * ((axis.lower + axis.upper) / 2 - values[i]) / Math.max(axis.upper - axis.lower, 0.001));
          const projected = linearSolve(normal, Array.from({ length: 6 }, (_, r) => active.reduce((sum, column, i) => sum + column[r] * center[i], 0)));
          if (projected) step = step.map((value, i) => value + center[i] - active[i].reduce((sum, entry, r) => sum + entry * projected[r], 0));
          active = active.map((column, i) => (values[i] <= axes[i].lower + 1e-8 && step[i] < 0 || values[i] >= axes[i].upper - 1e-8 && step[i] > 0) ? column.map(() => 0) : column);
        }
        if (!step) break;
        const ratio = Math.max(1, ...step.map((value, i) => Math.abs(value) / (axes[i].type === 'prismatic' ? 0.5 : 0.25)));
        const candidate = envelope.project(values.map((value, i) => value + step[i] / ratio));
        if (!candidate) break;
        apply(candidate);
        if (residual().cost < current.cost - 1e-16) {
          values = candidate;
          damping = Math.max(0.0001, damping * 0.6);
          accepted = true;
          break;
        }
        damping *= 3;
      }
      if (!accepted) break;
    }
    apply(values);
    const final = residual();
    if (final.error <= (options.tolerance ?? 0.002) && (!best || final.angularError < best.angularError)) best = { values: [...values], error: final.error, angularError: final.angularError };
    return best;
  } finally { apply(original); }
}
