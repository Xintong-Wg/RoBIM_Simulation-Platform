import * as THREE from 'three';

export function detectTcpKind(name = '') {
  return /相机|视觉|扫描|camera|scanner|sensor/i.test(name) ? 'camera' : /磁|吸|抓|搬|grip|magnet/i.test(name) ? 'handling' : 'cutting';
}

export function autoTcpFromGeometry(group, linkName, kind) {
  const link = group.userData.links?.get(linkName) || group;
  link.updateWorldMatrix(true, true);
  const inverse = link.matrixWorld.clone().invert();
  const bounds = new THREE.Box3();
  const vertices = [];
  link.traverse(node => {
    if (!node.isMesh || node.userData.meshLink !== linkName) return;
    const attribute = node.geometry.getAttribute('position');
    if (!attribute) return;
    for (let index = 0; index < attribute.count; index++) {
      const vertex = new THREE.Vector3().fromBufferAttribute(attribute, index).applyMatrix4(node.matrixWorld).applyMatrix4(inverse);
      bounds.expandByPoint(vertex);
      vertices.push(vertex);
    }
  });
  if (!vertices.length) return null;
  const center = bounds.getCenter(new THREE.Vector3());
  const size = bounds.getSize(new THREE.Vector3());
  const axis = size.x >= size.y && size.x >= size.z ? 0 : size.y >= size.z ? 1 : 2;
  const high = Math.abs(bounds.max.getComponent(axis)) >= Math.abs(bounds.min.getComponent(axis));
  const extreme = high ? bounds.max.getComponent(axis) : bounds.min.getComponent(axis);
  const tolerance = Math.max(size.getComponent(axis) * 0.01, 0.0001);
  const edge = vertices.filter(vertex => Math.abs(vertex.getComponent(axis) - extreme) <= tolerance);
  const position = kind === 'handling' || kind === 'camera'
    ? edge.reduce((sum, vertex) => sum.add(vertex), new THREE.Vector3()).divideScalar(edge.length || 1)
    : edge.reduce((closest, vertex) => vertex.distanceToSquared(center) < closest.distanceToSquared(center) ? vertex : closest, edge[0]);
  const direction = position.clone().sub(center).normalize();
  const rotation = new THREE.Euler().setFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction), 'ZYX');
  return { position: position.toArray(), rotation: [rotation.x, rotation.y, rotation.z] };
}
