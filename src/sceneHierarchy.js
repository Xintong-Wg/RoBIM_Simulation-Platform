import * as THREE from 'three';

export const hierarchyDragType = 'application/x-robim-scene-node';

export function isSceneDescendant(instances, candidateId, ancestorId) {
  const seen = new Set();
  let item = instances.find(instance => instance.id === candidateId);
  while (item?.parentId && !seen.has(item.id)) {
    if (item.parentId === ancestorId) return true;
    seen.add(item.id);
    item = instances.find(instance => instance.id === item.parentId);
  }
  return false;
}

export function matrixPose(matrix) {
  const position = new THREE.Vector3(), quaternion = new THREE.Quaternion();
  matrix.decompose(position, quaternion, new THREE.Vector3());
  const rotation = new THREE.Euler().setFromQuaternion(quaternion, 'ZYX');
  return { position: position.toArray(), rotation: [rotation.x, rotation.y, rotation.z] };
}

export function moveSceneNode(instances, id, target, worldMatrix) {
  const source = instances.find(item => item.id === id);
  const sibling = target.instanceId ? instances.find(item => item.id === target.instanceId) : null;
  if (!source || target.instanceId && !sibling || sibling?.id === id) throw new Error('不能将零件拖放到自身或不存在的层级');
  const relative = target.mode === 'before' || target.mode === 'after';
  const parentId = relative ? sibling?.parentId || null : sibling?.id || null;
  const parentLink = parentId ? relative ? sibling?.parentLink || null : target.link || null : null;
  if (parentId === id || parentId && isSceneDescendant(instances, parentId, id)) throw new Error('不能将零件移到自己的子层级');
  const world = worldMatrix(id);
  const parent = parentId ? worldMatrix(parentId, parentLink) : new THREE.Matrix4();
  if (!world || !parent) throw new Error('层级模型尚未加载，请稍后重试');
  const moved = { ...source, parentId, parentLink, ...matrixPose(parent.clone().invert().multiply(world)) };
  const result = instances.filter(item => item.id !== id);
  if (relative) result.splice(result.findIndex(item => item.id === sibling.id) + (target.mode === 'after' ? 1 : 0), 0, moved);
  else result.push(moved);
  return result;
}

export function detachSceneBranch(instances, sourceId, extracted, links) {
  const retained = new Set(links);
  const source = instances.find(item => item.id === sourceId);
  if (!source) throw new Error('原组件已移除，请重新选择零件');
  return [...instances.map(item => {
    if (item.id === sourceId) {
      const tcpTools = item.tcpTools?.filter(tool => !retained.has(tool.link));
      return { ...item, removedLinks: [...new Set([...(item.removedLinks || []), ...links])],
        snapPoints: item.snapPoints?.filter(point => !retained.has(point.link)), tcpTools,
        activeTcpId: tcpTools?.some(tool => tool.id === item.activeTcpId) ? item.activeTcpId : tcpTools?.[0]?.id || null };
    }
    // Keep mounted components attached to the same link on the independent branch.
    return item.parentId === sourceId && retained.has(item.parentLink) ? { ...item, parentId: extracted.id } : item;
  }), extracted];
}
