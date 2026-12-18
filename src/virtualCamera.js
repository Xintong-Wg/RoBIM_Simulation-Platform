import * as THREE from 'three';
import { acceleratedRaycast, MeshBVH } from 'three-mesh-bvh';
import { cameraSettings } from './processSimulation.js';

export function cameraFrustum(operation, pose) {
  const settings = cameraSettings(operation);
  const origin = new THREE.Vector3().fromArray(pose?.position || [0, 0, 0]);
  const orientation = new THREE.Quaternion().fromArray(pose?.quaternion || [0, 0, 0, 1]);
  const down = -new THREE.Vector3(0, 0, 1).applyQuaternion(orientation).z;
  const toFloor = !settings.rangeMm && origin.z > 0 && down > 0.001;
  const depth = toFloor ? origin.z / down : (settings.rangeMm || 800) / 1000;
  // Each corner and sampling ray ends at its own intersection with the floor.
  function rayLength(direction) {
    if (toFloor && direction.z < -0.001) return -origin.z / direction.z;
    return depth / direction.clone().applyQuaternion(orientation.clone().invert()).z;
  }
  function endpoint(local) {
    const direction = new THREE.Vector3(...local).normalize().applyQuaternion(orientation);
    return direction.multiplyScalar(rayLength(direction)).add(origin);
  }
  const halfAngle = THREE.MathUtils.degToRad(settings.imagingType === 'line-laser' ? settings.lineWidthDeg : settings.fovDeg) / 2;
  const densityScale = settings.densityPercent / 100;
  return {
    depth, endpoint, rayLength,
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
  const frustum = cameraFrustum(operation, pose);
  const origin = new THREE.Vector3(...pose.position);
  const orientation = new THREE.Quaternion().fromArray(pose.quaternion);
  const { depth, halfWidth, halfHeight, columns, rows } = frustum;
  const [left, bottom, right, top] = frustum.roi;
  const raycaster = new THREE.Raycaster(origin, new THREE.Vector3(0, 0, 1), 0.001);
  raycaster.firstHitOnly = true;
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
  const originalRaycasts = new Map();
  try {
    for (const mesh of targets) {
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of materials) if (material && !originalSides.has(material)) { originalSides.set(material, material.side); material.side = THREE.DoubleSide; }
      if (mesh.geometry?.getAttribute('position') && !mesh.isSkinnedMesh && !mesh.isInstancedMesh && mesh.raycast === THREE.Mesh.prototype.raycast) {
        mesh.geometry.boundsTree ||= new MeshBVH(mesh.geometry, { indirect: true });
        originalRaycasts.set(mesh, mesh.raycast);
        mesh.raycast = acceleratedRaycast;
      }
    }
    for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
      const horizontal = -1 + 2 * (column + 0.5) / columns;
      const vertical = rows === 1 ? 0 : 1 - 2 * (row + 0.5) / rows;
      if (horizontal < left || horizontal > right || vertical < bottom || vertical > top) continue;
      const localDirection = new THREE.Vector3(horizontal * halfWidth / depth, vertical * halfHeight / depth, 1).normalize();
      raycaster.set(origin, localDirection.clone().applyQuaternion(orientation));
      raycaster.far = frustum.rayLength(raycaster.ray.direction) + 1e-7;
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
    for (const [material, side] of originalSides) material.side = side;
    for (const [mesh, raycast] of originalRaycasts) mesh.raycast = raycast;
  }
  return { positions, colors, pointCount: positions.length / 3, width: columns, height: rows, sources: [...counts].map(([name, pointCount]) => ({ name, pointCount })).sort((first, second) => second.pointCount - first.pointCount), pose: { position: [...pose.position], quaternion: [...pose.quaternion] } };
}
