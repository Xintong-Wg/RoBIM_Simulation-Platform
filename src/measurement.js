import * as THREE from 'three';

export function createMeasurement(scene, camera, container, onChange) {
  const points = [];
  const markers = [];
  const lineMaterial = new THREE.LineBasicMaterial({ color: '#ec4899', depthTest: false });
  const markerGeometry = new THREE.SphereGeometry(0.035, 12, 8);
  const label = document.createElement('div');
  label.className = 'measurement-label';
  label.hidden = true;
  container.appendChild(label);
  let line;
  let mode = null;

  const clear = () => {
    points.length = 0;
    for (const marker of markers) { scene.remove(marker); marker.material.dispose(); }
    markers.length = 0;
    if (line) { scene.remove(line); line.geometry.dispose(); line = null; }
    label.hidden = true;
    onChange(null, null);
  };

  const pick = hit => {
    if (!mode || !hit?.object?.isMesh) return false;
    let point = hit.point.clone();
    if (hit.face && mode === 'face') {
      const position = hit.object.geometry.getAttribute('position');
      point = new THREE.Vector3().fromBufferAttribute(position, hit.face.a)
        .add(new THREE.Vector3().fromBufferAttribute(position, hit.face.b))
        .add(new THREE.Vector3().fromBufferAttribute(position, hit.face.c))
        .multiplyScalar(1 / 3).applyMatrix4(hit.object.matrixWorld);
    } else if (hit.face && mode === 'point') {
      const position = hit.object.geometry.getAttribute('position');
      const vertices = [hit.face.a, hit.face.b, hit.face.c].map(index => new THREE.Vector3().fromBufferAttribute(position, index).applyMatrix4(hit.object.matrixWorld));
      point = vertices.reduce((best, vertex) => vertex.distanceToSquared(hit.point) < best.distanceToSquared(hit.point) ? vertex : best, vertices[0]);
    }
    if (points.length === 2) clear();
    points.push(point);
    const marker = new THREE.Mesh(markerGeometry, new THREE.MeshBasicMaterial({ color: '#ec4899', depthTest: false }));
    marker.position.copy(point);
    marker.renderOrder = 999;
    scene.add(marker);
    markers.push(marker);
    if (points.length === 2) {
      const distance = points[0].distanceTo(points[1]);
      const result = {
        distance,
        dx: Math.abs(points[1].x - points[0].x),
        dy: Math.abs(points[1].y - points[0].y),
        dz: Math.abs(points[1].z - points[0].z),
      };
      line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), lineMaterial);
      line.renderOrder = 998;
      scene.add(line);
      label.textContent = mode === 'point'
        ? `直线长度  ${(distance * 1000).toFixed(2)} mm\n${['dx', 'dy', 'dz'].map(axis => `${axis}  ${(result[axis] * 1000).toFixed(2)} mm`).join('\n')}`
        : `${(distance * 1000).toFixed(2)} mm`;
      label.hidden = false;
      onChange(distance, result);
    } else onChange(null, null);
    return true;
  };

  return {
    setMode(nextMode) { mode = nextMode; clear(); },
    pick,
    clear,
    update() {
      if (points.length !== 2) return;
      const middle = points[0].clone().add(points[1]).multiplyScalar(0.5).project(camera);
      label.style.left = `${(middle.x + 1) * container.clientWidth / 2}px`;
      label.style.top = `${(1 - middle.y) * container.clientHeight / 2}px`;
    },
    dispose() {
      clear();
      markerGeometry.dispose();
      lineMaterial.dispose();
      label.remove();
    },
  };
}
