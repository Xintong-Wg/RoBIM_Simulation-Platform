import * as THREE from 'three';

const localAxes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];

export function rotateTcpAroundLocalAxis(rotation, axisIndex, deltaDegrees) {
  const orientation = new THREE.Quaternion().setFromEuler(new THREE.Euler(...rotation, 'ZYX'));
  orientation.multiply(new THREE.Quaternion().setFromAxisAngle(localAxes[axisIndex], THREE.MathUtils.degToRad(deltaDegrees)));
  const euler = new THREE.Euler().setFromQuaternion(orientation, 'ZYX');
  return [euler.x, euler.y, euler.z];
}
