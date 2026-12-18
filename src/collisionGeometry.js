import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

const collisionTrees = new WeakMap();
const rayDirection = new THREE.Vector3(0.641, 0.503, 0.579).normalize();

function collisionTree(geometry) {
  let tree = collisionTrees.get(geometry);
  if (!tree) {
    tree = geometry.boundsTree || new MeshBVH(geometry, { indirect: true });
    collisionTrees.set(geometry, tree);
  }
  return tree;
}

function containsSurfacePoint(mesh, other, tree) {
  const positions = other.geometry.getAttribute('position');
  if (!positions || positions.count < 3) return false;
  const point = new THREE.Vector3();
  for (let index = 0; index < 3; index++) point.add(new THREE.Vector3().fromBufferAttribute(positions, index));
  point.divideScalar(3).applyMatrix4(other.matrixWorld).applyMatrix4(mesh.matrixWorld.clone().invert());
  const hits = tree.raycast(new THREE.Ray(point, rayDirection), THREE.DoubleSide);
  const distances = hits.map(hit => hit.distance).sort((first, second) => first - second);
  return distances.filter((distance, index) => distance > 1e-6 && (index === 0 || distance - distances[index - 1] > 1e-5)).length % 2 === 1;
}

export function meshesIntersect(first, second) {
  if (first.geometry.getAttribute('position').count < second.geometry.getAttribute('position').count) return meshesIntersect(second, first);
  const firstTree = collisionTree(first.geometry);
  const relative = first.matrixWorld.clone().invert().multiply(second.matrixWorld);
  if (firstTree.intersectsGeometry(second.geometry, relative)) return true;
  return containsSurfacePoint(first, second, firstTree) || containsSurfacePoint(second, first, collisionTree(second.geometry));
}
