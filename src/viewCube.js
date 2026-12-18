import * as THREE from 'three';

const views = [
  { name: '右', direction: [1, 0, 0], rotation: -Math.PI / 2 },
  { name: '左', direction: [-1, 0, 0], rotation: Math.PI / 2 },
  { name: '后', direction: [0, 1, 0], rotation: Math.PI },
  { name: '前', direction: [0, -1, 0], rotation: 0 },
  { name: '上', direction: [0, 0, 1], rotation: 0 },
  { name: '下', direction: [0, 0, -1], rotation: Math.PI },
];

function faceTexture(name, rotation) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fafafa';
  context.fillRect(0, 0, 128, 128);
  context.strokeStyle = '#a1a1aa';
  context.lineWidth = 3;
  context.strokeRect(2, 2, 124, 124);
  context.translate(64, 64);
  context.rotate(rotation);
  context.fillStyle = '#18181b';
  context.font = '600 65px "Source Han Sans SC", "Microsoft YaHei", sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(name, 0, 1);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createViewCube(container, camera, controls) {
  const cubeCanvas = document.createElement('canvas');
  cubeCanvas.className = 'view-cube-canvas';
  cubeCanvas.width = 110;
  cubeCanvas.height = 110;
  cubeCanvas.setAttribute('aria-label', '点击方块表面切换视图');
  container.appendChild(cubeCanvas);

  const cubeScene = new THREE.Scene();
  const cubeCamera = new THREE.OrthographicCamera(-1.35, 1.35, 1.35, -1.35, 0.1, 10);
  cubeCamera.up.set(0, 0, 1);
  const geometry = new THREE.BoxGeometry(1.5, 1.5, 1.5);
  const materials = views.map(view => new THREE.MeshBasicMaterial({ map: faceTexture(view.name, view.rotation) }));
  const cube = new THREE.Mesh(geometry, materials);
  cubeScene.add(cube);
  const outline = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), new THREE.LineBasicMaterial({ color: '#71717a' }));
  cubeScene.add(outline);
  const renderer = new THREE.WebGLRenderer({ canvas: cubeCanvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(110, 110, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const raycaster = new THREE.Raycaster();
  let transition = null;
  let dirty = true;

  const goTo = index => {
    const direction = new THREE.Vector3(...views[index].direction);
    if (Math.abs(direction.z) === 1) direction.y = -0.0001;
    direction.normalize();
    const distance = camera.position.distanceTo(controls.target);
    transition = {
      start: camera.position.clone(),
      end: controls.target.clone().addScaledVector(direction, Math.max(distance, 0.01)),
      startedAt: performance.now(),
    };
  };

  const faceAt = event => {
    const rect = cubeCanvas.getBoundingClientRect();
    const pointer = new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    raycaster.setFromCamera(pointer, cubeCamera);
    return raycaster.intersectObject(cube)[0]?.face?.materialIndex;
  };
  const onCanvasClick = event => {
    const index = faceAt(event);
    if (index !== undefined) goTo(index);
  };
  const onCanvasMove = event => {
    const hovered = faceAt(event);
    materials.forEach((material, index) => material.color.set(index === hovered ? '#ffb37d' : '#ffffff'));
    dirty = true;
  };
  const onCanvasLeave = () => { materials.forEach(material => material.color.set('#ffffff')); dirty = true; };
  cubeCanvas.addEventListener('click', onCanvasClick);
  cubeCanvas.addEventListener('mousemove', onCanvasMove);
  cubeCanvas.addEventListener('mouseleave', onCanvasLeave);

  const update = () => {
    if (transition) {
      const progress = Math.min((performance.now() - transition.startedAt) / 280, 1);
      const eased = 1 - (1 - progress) ** 3;
      camera.position.copy(transition.start).lerp(transition.end, eased);
      controls.update();
      if (progress === 1) transition = null;
    }
    const position = camera.position.clone().sub(controls.target).normalize().multiplyScalar(4);
    if (!dirty && cubeCamera.position.distanceToSquared(position) < 1e-12 && 1 - Math.abs(cubeCamera.quaternion.dot(camera.quaternion)) < 1e-12) return;
    cubeCamera.position.copy(position);
    cubeCamera.quaternion.copy(camera.quaternion);
    cubeCamera.updateMatrixWorld();
    renderer.render(cubeScene, cubeCamera);
    dirty = false;
  };

  const dispose = () => {
    cubeCanvas.removeEventListener('click', onCanvasClick);
    cubeCanvas.removeEventListener('mousemove', onCanvasMove);
    cubeCanvas.removeEventListener('mouseleave', onCanvasLeave);
    geometry.dispose();
    outline.geometry.dispose();
    outline.material.dispose();
    for (const material of materials) {
      material.map.dispose();
      material.dispose();
    }
    renderer.dispose();
    cubeCanvas.remove();
  };

  return { update, dispose, goTo };
}
