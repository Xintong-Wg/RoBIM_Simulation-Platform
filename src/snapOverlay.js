import * as THREE from 'three';

const MAX_PROXIMITY = 3;
const SNAP_DISTANCE = 1.2;
const vertical = new THREE.Vector3(0, 1, 0);

function markerTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = 96;
  const context = canvas.getContext('2d');
  const glow = context.createRadialGradient(48, 48, 8, 48, 48, 46);
  glow.addColorStop(0, '#ff58ccaa');
  glow.addColorStop(0.45, '#ff58cc55');
  glow.addColorStop(1, '#ff58cc00');
  context.fillStyle = glow;
  context.fillRect(0, 0, 96, 96);
  context.beginPath();
  context.arc(48, 48, 23, 0, Math.PI * 2);
  context.fillStyle = '#ff5bc8';
  context.fill();
  context.lineWidth = 6;
  context.strokeStyle = '#ffffff';
  context.stroke();
  context.beginPath();
  context.arc(48, 48, 8, 0, Math.PI * 2);
  context.fillStyle = '#fff5fc';
  context.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createSnapOverlay(scene, camera, container) {
  const root = new THREE.Group();
  root.visible = false;
  scene.add(root);
  const texture = markerTexture();
  const markers = new Map();
  const connection = new THREE.Mesh(
    new THREE.CylinderGeometry(1, 1, 1, 8),
    new THREE.MeshBasicMaterial({ color: '#ff55c6', transparent: true, opacity: 0.92, depthTest: false, depthWrite: false }),
  );
  connection.renderOrder = 999;
  connection.visible = false;
  root.add(connection);
  const label = document.createElement('div');
  label.className = 'snap-proximity-label';
  label.hidden = true;
  container.appendChild(label);

  function update(instances, selectedId, objects) {
    if (!root.visible) return;
    const points = [];
    const visibleKeys = new Set();
    const pixelSize = distance => distance * 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / Math.max(container.clientHeight, 1);
    for (const instance of instances) {
      const object = objects.get(instance.id);
      if (!object) continue;
      for (const point of instance.snapPoints || []) {
        if (!Array.isArray(point.position) || point.position.length !== 3) continue;
        const target = point.link ? object.userData.links?.get(point.link) : object;
        if (!target) continue;
        target.updateWorldMatrix(true, false);
        const position = new THREE.Vector3(...point.position).applyMatrix4(target.matrixWorld);
        const key = `${instance.id}:${point.id}`;
        visibleKeys.add(key);
        let marker = markers.get(key);
        if (!marker) {
          marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false }));
          marker.renderOrder = 1000;
          root.add(marker);
          markers.set(key, marker);
        }
        marker.position.copy(position);
        const size = pixelSize(camera.position.distanceTo(position)) * (instance.id === selectedId ? 34 : 27);
        marker.scale.set(size, size, 1);
        points.push({ instanceId: instance.id, position, marker });
      }
    }
    for (const [key, marker] of markers) {
      if (visibleKeys.has(key)) continue;
      marker.removeFromParent();
      marker.material.dispose();
      markers.delete(key);
    }

    let closest = null;
    if (selectedId) {
      for (const source of points.filter(point => point.instanceId === selectedId)) {
        for (const target of points) {
          if (target.instanceId === selectedId) continue;
          const distance = source.position.distanceTo(target.position);
          if (distance <= MAX_PROXIMITY && (!closest || distance < closest.distance)) closest = { source, target, distance };
        }
      }
    }
    connection.visible = Boolean(closest);
    label.hidden = !closest;
    if (!closest) return;
    const { source, target, distance } = closest;
    const midpoint = source.position.clone().add(target.position).multiplyScalar(0.5);
    connection.position.copy(midpoint);
    connection.quaternion.setFromUnitVectors(vertical, target.position.clone().sub(source.position).normalize());
    const radius = pixelSize(camera.position.distanceTo(midpoint)) * 2;
    connection.scale.set(radius, Math.max(distance, 0.001), radius);
    connection.material.color.set(distance <= SNAP_DISTANCE ? '#ff32ba' : '#e98acb');
    source.marker.scale.multiplyScalar(1.35);
    target.marker.scale.multiplyScalar(1.35);
    const projected = midpoint.project(camera);
    label.hidden = projected.z < -1 || projected.z > 1;
    label.style.left = `${(projected.x + 1) * container.clientWidth / 2}px`;
    label.style.top = `${(1 - projected.y) * container.clientHeight / 2}px`;
    label.textContent = `${Math.round(distance * 1000)} mm · ${distance <= SNAP_DISTANCE ? '可吸附' : '接近中'}`;
  }

  function setVisible(visible) {
    root.visible = visible;
    if (!visible) label.hidden = true;
  }

  function dispose() {
    for (const marker of markers.values()) {
      marker.removeFromParent();
      marker.material.dispose();
    }
    markers.clear();
    texture.dispose();
    connection.geometry.dispose();
    connection.material.dispose();
    connection.removeFromParent();
    root.removeFromParent();
    label.remove();
  }

  return { update, setVisible, dispose };
}
