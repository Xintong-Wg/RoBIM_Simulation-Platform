import * as THREE from 'three';

export function matrixPoseDegrees(elements) {
  const matrix = new THREE.Matrix4().fromArray(elements);
  const rotation = new THREE.Euler().setFromRotationMatrix(matrix, 'ZYX');
  return [matrix.elements[12] * 1000, matrix.elements[13] * 1000, matrix.elements[14] * 1000, ...[rotation.x, rotation.y, rotation.z].map(THREE.MathUtils.radToDeg)];
}

export function capturePostGeometry({ base, flange, tool, axes, trajectory }) {
  const original = axes.map(axis => ({ position: axis.motion.position.clone(), quaternion: axis.motion.quaternion.clone() }));
  const capture = values => {
    if (!Array.isArray(values) || values.length !== axes.length || values.some(value => !Number.isFinite(value))) throw new Error('后处理轨迹轴值不完整，请重新规划');
    axes.forEach((axis, index) => {
      if (axis.type === 'prismatic') axis.motion.position.copy(axis.axis).multiplyScalar(values[index]);
      else axis.motion.quaternion.setFromAxisAngle(axis.axis, values[index]);
    });
    tool.updateWorldMatrix(true, false);
    return tool.matrixWorld.toArray();
  };
  try {
    const start = capture(trajectory.start);
    base.updateWorldMatrix(true, false);
    flange.updateWorldMatrix(true, false);
    const baseWorld = base.matrixWorld.toArray();
    const toolInFlange = flange.matrixWorld.clone().invert().multiply(tool.matrixWorld).toArray();
    return {
      baseWorld,
      toolInFlange,
      start,
      points: trajectory.points.map(capture),
      segments: (trajectory.segments || []).map(segment => segment?.map(capture)),
      home: trajectory.home ? capture(trajectory.home) : null,
    };
  } finally {
    axes.forEach((axis, index) => {
      axis.motion.position.copy(original[index].position);
      axis.motion.quaternion.copy(original[index].quaternion);
    });
    tool.updateWorldMatrix(true, false);
  }
}
