import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadAssetGroup } from './scene.js';
import { autoTcpFromGeometry } from './tcpGeometry.js';

export function createTcpPreview(container, asset, instance, callbacks) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#e7edf0');
  const camera = new THREE.PerspectiveCamera(45, 1, 0.001, 1000);
  camera.up.set(0, 0, 1);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  container.appendChild(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight('#ffffff', '#8da2b1', 2.5));
  const light = new THREE.DirectionalLight('#ffffff', 2);
  light.position.set(2, -3, 5);
  scene.add(light);
  const marker = new THREE.Group();
  marker.add(new THREE.Mesh(new THREE.SphereGeometry(0.015, 12, 8), new THREE.MeshBasicMaterial({ color: '#f97316', depthTest: false })));
  const axes = new THREE.AxesHelper(0.15);
  axes.setColors('#ef4444', '#3b82f6', '#22c55e');
  marker.add(axes);
  const hover = new THREE.Mesh(new THREE.SphereGeometry(0.012, 10, 8), new THREE.MeshBasicMaterial({ color: '#22c55e', depthTest: false }));
  hover.visible = false;
  scene.add(hover);
  let group = null;
  let linkName = null;
  let disposed = false;
  let picking = false;
  let pointerStart = null;
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const setPointer = event => {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
  };
  const pick = event => {
    if (!group) return null;
    setPointer(event);
    return raycaster.intersectObject(group, true).find(hit => hit.object.isMesh && hit.object.visible && (!linkName || hit.object.userData.meshLink === linkName));
  };
  const onMove = event => {
    const hit = picking ? pick(event) : null;
    hover.visible = Boolean(hit);
    if (hit) hover.position.copy(hit.point);
  };
  const onDown = event => { pointerStart = [event.clientX, event.clientY]; };
  const onUp = event => {
    if (!picking || !pointerStart || Math.hypot(event.clientX - pointerStart[0], event.clientY - pointerStart[1]) > 4) return;
    const hit = pick(event);
    const link = group?.userData.links?.get(linkName) || group;
    if (hit && link) callbacks.onPick(hit.point.clone().applyMatrix4(link.matrixWorld.clone().invert()).toArray());
  };
  renderer.domElement.addEventListener('pointermove', onMove);
  renderer.domElement.addEventListener('pointerdown', onDown);
  renderer.domElement.addEventListener('pointerup', onUp);
  const fit = () => {
    if (!group) return;
    group.updateMatrixWorld(true);
    const bounds = new THREE.Box3();
    group.traverse(node => {
      if (!node.isMesh || !node.visible || node === marker.children[0]) return;
      if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
      bounds.union(node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld));
    });
    if (bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const size = Math.max(bounds.getSize(new THREE.Vector3()).length(), 0.2);
    controls.target.copy(center);
    camera.position.copy(center).add(new THREE.Vector3(size, -size, size * 0.75));
    camera.near = Math.max(0.001, size / 1000);
    camera.far = Math.max(100, size * 100);
    camera.updateProjectionMatrix();
    controls.update();
  };
  const resize = () => {
    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  };
  const observer = new ResizeObserver(resize);
  observer.observe(container);
  resize();
  let frame;
  const animate = () => { frame = requestAnimationFrame(animate); controls.update(); renderer.render(scene, camera); };
  animate();
  loadAssetGroup(asset, instance.parameters).then(loaded => {
    if (disposed) return;
    group = loaded;
    for (const [name, joint] of group.userData.joints || []) {
      const value = Number(instance.jointValues?.[name] || 0);
      if (joint.type === 'prismatic') joint.motion.position.copy(joint.axis).multiplyScalar(value);
      else joint.motion.quaternion.setFromAxisAngle(joint.axis, value);
    }
    group.traverse(node => {
      if (!node.isMesh || !node.userData.meshLink) return;
      const offset = instance.meshOffsets?.[node.userData.meshLink] || [0, 0, 0];
      node.position.copy(node.userData.originPosition).add(new THREE.Vector3(...offset));
    });
    scene.add(group);
    callbacks.onReady();
  }).catch(callbacks.onError);
  return {
    setLink(nextLink) {
      linkName = nextLink;
      if (!group) return;
      group.traverse(node => { if (node.isMesh && node !== marker.children[0]) node.visible = !nextLink || node.userData.meshLink === nextLink; });
      fit();
    },
    setTcp(tcp) {
      marker.removeFromParent();
      if (!group || !tcp) return;
      const link = group.userData.links?.get(tcp.link) || group;
      link.add(marker);
      marker.position.set(...tcp.position);
      marker.rotation.set(...tcp.rotation, 'ZYX');
    },
    setPicking(enabled) { picking = enabled; hover.visible = false; renderer.domElement.style.cursor = enabled ? 'crosshair' : 'grab'; },
    autoGenerate(kind, link) { if (!group) return null; group.updateMatrixWorld(true); return autoTcpFromGeometry(group, link, kind); },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      renderer.domElement.removeEventListener('pointermove', onMove);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointerup', onUp);
      if (group) group.traverse(node => { if (node.isMesh) node.material?.dispose(); });
      marker.traverse(node => { node.geometry?.dispose(); node.material?.dispose(); });
      hover.geometry.dispose(); hover.material.dispose();
      controls.dispose(); renderer.dispose(); container.removeChild(renderer.domElement);
    },
  };
}
