import * as THREE from 'three';

export function flangeMountDirection(position, rotation) {
  return position.clone().applyQuaternion(rotation.clone().invert()).normalize();
}

export function flangeFaceDirection(flange) {
  return flange.userData.mountDirection?.clone() || new THREE.Vector3(0, 0, 1);
}

export function flangeWorldTilt(direction, targetZSign) {
  return Math.acos(THREE.MathUtils.clamp(direction.z * targetZSign, -1, 1));
}

export function alignedTcpEuler(normal, currentRotation) {
  const previous = new THREE.Quaternion().setFromEuler(new THREE.Euler(...currentRotation, 'ZYX'));
  const xAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(previous).projectOnPlane(normal);
  if (xAxis.lengthSq() < 1e-8) xAxis.set(0, 1, 0).projectOnPlane(normal);
  xAxis.normalize();
  const yAxis = normal.clone().cross(xAxis).normalize();
  const rotation = new THREE.Euler().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, normal), 'ZYX');
  return [rotation.x, rotation.y, rotation.z];
}
