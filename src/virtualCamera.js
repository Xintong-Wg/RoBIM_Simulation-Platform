import * as THREE from 'three';
import { cameraSettings } from './processSimulation.js';

export function cameraFrustum(operation) {
  const settings = cameraSettings(operation);
  const depth = settings.rangeMm / 1000;
  const halfAngle = THREE.MathUtils.degToRad(settings.imagingType === 'line-laser' ? settings.lineWidthDeg : settings.fovDeg) / 2;
  const densityScale = settings.densityPercent / 100;
  return {
    depth,
    halfWidth: Math.tan(halfAngle) * depth,
    halfHeight: settings.imagingType === 'line-laser' ? 0 : Math.tan(halfAngle) * depth,
    columns: settings.imagingType === 'line-laser' ? Math.max(1, Math.round(96 * densityScale)) : Math.max(1, Math.round(40 * Math.sqrt(densityScale))),
    rows: settings.imagingType === 'line-laser' ? 1 : Math.max(1, Math.round(30 * Math.sqrt(densityScale))),
    roi: settings.roi,
  };
}

function pointColor(name) {
  return /(零件|工件|part|workpiece)/i.test(String(name || '')) ? [1, 0.35, 0.05] : [0.08, 0.3, 0.5];
}

export function capturePointCloud(operation, pose, meshes) {
  const frustum = cameraFrustum(operation);
  const origin = new THREE.Vector3(...pose.position);
  const orientation = new THREE.Quaternion().fromArray(pose.quaternion);
  const { depth, halfWidth, halfHeight, columns, rows } = frustum;
  const [left, bottom, right, top] = frustum.roi;
  const raycaster = new THREE.Raycaster(origin, new THREE.Vector3(0, 0, 1), 0.001);
  const names = new Map();
  const targets = meshes.map(item => {
    const mesh = item.mesh || item;
    if (mesh?.isMesh && mesh.visible !== false) {
      mesh.updateWorldMatrix(true, false);
      names.set(mesh, item.name || mesh.name || mesh.uuid);
    }
    return mesh;
  }).filter(mesh => mesh?.isMesh && mesh.visible !== false);
  const positions = [];
  const colors = [];
  const counts = new Map();
  const originalSides = new Map();
  for (const mesh of targets) {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    originalSides.set(mesh, materials.map(material => material?.side));
    materials.forEach(material => { if (material) material.side = THREE.DoubleSide; });
  }
  try {
    for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
      const horizontal = -1 + 2 * (column + 0.5) / columns;
      const vertical = rows === 1 ? 0 : 1 - 2 * (row + 0.5) / rows;
      if (horizontal < left || horizontal > right || vertical < bottom || vertical > top) continue;
      const localDirection = new THREE.Vector3(horizontal * halfWidth / depth, vertical * halfHeight / depth, 1).normalize();
      raycaster.set(origin, localDirection.clone().applyQuaternion(orientation));
      raycaster.far = depth / localDirection.z;
      const hits = raycaster.intersectObjects(targets, false);
      const nearestByMesh = new Map();
      for (const hit of hits) if (!nearestByMesh.has(hit.object)) nearestByMesh.set(hit.object, hit);
      for (const hit of nearestByMesh.values()) {
        positions.push(...hit.point.toArray());
        colors.push(...pointColor(names.get(hit.object)));
        const name = names.get(hit.object);
        counts.set(name, (counts.get(name) || 0) + 1);
      }
    }
  } finally {
    for (const [mesh, sides] of originalSides) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      materials.forEach((material, index) => { if (material && sides[index] !== undefined) material.side = sides[index]; });
    }
  }
  return { positions, colors, pointCount: positions.length / 3, width: columns, height: rows, sources: [...counts].map(([name, pointCount]) => ({ name, pointCount })).sort((first, second) => second.pointCount - first.pointCount), pose: { position: [...pose.position], quaternion: [...pose.quaternion] } };
}
