import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { X } from 'lucide-react';
import { cameraSettings } from './processSimulation.js';

export function PointCloudDialog({ task, workpiece, operation, trajectory, point, result, onClose }) {
  const canvas = useRef(null);
  const settings = cameraSettings(operation);
  const position = result?.pose?.position || operation.camera?.position || point?.position || [0, 0, 0];
  const rotation = result?.pose?.quaternion ? new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(result.pose.quaternion), 'ZYX').toArray().slice(0, 3) : operation.camera?.rotation || new THREE.Euler().setFromQuaternion(new THREE.Quaternion().fromArray(point?.tcpQuaternion || [0, 0, 0, 1]), 'ZYX').toArray().slice(0, 3);
  const millimeters = values => values.map(value => (value * 1000).toFixed(1)).join(', ');
  const degrees = values => values.map(value => (value * 180 / Math.PI).toFixed(1)).join(', ');
  const roi = settings.roi.map(value => `${Math.round(value * 100)}%`).join(' / ');

  useEffect(() => {
    const closeOnEscape = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  useEffect(() => {
    if (!canvas.current || !result?.positions?.length) return;
    const container = canvas.current;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#ffffff');
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(result.positions, 3));
    const hasColors = Array.isArray(result.colors) && result.colors.length === result.positions.length;
    if (hasColors) geometry.setAttribute('color', new THREE.Float32BufferAttribute(result.colors, 3));
    geometry.computeBoundingBox();
    const bounds = geometry.boundingBox;
    const center = bounds.getCenter(new THREE.Vector3());
    const radius = Math.max(bounds.getSize(new THREE.Vector3()).length() / 2, 0.05);
    const cloud = new THREE.Points(geometry, new THREE.PointsMaterial({ color: hasColors ? '#ffffff' : '#1d4e72', vertexColors: hasColors, size: Math.max(0.002, Math.min(0.015, radius / 90)), sizeAttenuation: true }));
    scene.add(cloud);
    const axes = new THREE.AxesHelper(radius * 0.45);
    axes.setColors('#ef4444', '#3b82f6', '#22c55e');
    axes.position.copy(center);
    scene.add(axes);
    const grid = new THREE.GridHelper(radius * 2.4, 12, '#d2dce5', '#edf1f5');
    grid.rotation.x = Math.PI / 2;
    grid.position.set(center.x, center.y, bounds.min.z - radius * 0.08);
    scene.add(grid);
    const camera = new THREE.PerspectiveCamera(45, 1, Math.max(radius / 1000, 0.001), radius * 100);
    camera.up.set(0, 0, 1);
    camera.position.copy(center).add(new THREE.Vector3(1.7, -1.7, 1.25).multiplyScalar(radius));
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.appendChild(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(center);
    controls.minDistance = radius * 0.1;
    controls.maxDistance = radius * 30;
    controls.update();
    const render = () => renderer.render(scene, camera);
    const resize = () => {
      const width = Math.max(1, container.clientWidth);
      const height = Math.max(1, container.clientHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
      render();
    };
    controls.addEventListener('change', render);
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    return () => {
      observer.disconnect();
      controls.removeEventListener('change', render);
      controls.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      geometry.dispose();
      cloud.material.dispose();
      axes.geometry.dispose();
      axes.material.dispose();
      grid.geometry.dispose();
      grid.material.dispose();
    };
  }, [result]);

  return <div className="modal-backdrop" onClick={onClose}>
    <div className="point-cloud-dialog" role="dialog" aria-modal="true" aria-label={`${task?.id || operation.taskId || '未知任务'} ${workpiece?.id || operation.workpieceId || '未知零件'} ${operation.name}`} onClick={event => event.stopPropagation()}>
      <div className="point-cloud-heading"><div className="point-cloud-identity"><div><span>任务号</span><strong>{task?.id || operation.taskId || '—'}</strong></div><div><span>零件号</span><strong>{workpiece?.id || operation.workpieceId || '—'}</strong></div><div><span>工序名</span><strong>{operation.name}</strong></div></div><button className="icon-button" autoFocus aria-label="关闭点云窗口" onClick={onClose}><X size={18} /></button></div>
      <div className="point-cloud-parameters"><div><span>安装方式</span><strong>{settings.mount === 'tohand' ? 'To-hand 固定相机' : 'In-hand 机器人末端'}</strong></div><div><span>成像类型</span><strong>{settings.imagingType === 'line-laser' ? '线激光' : '3D 结构光'}</strong></div><div><span>{settings.mount === 'tohand' ? '相机位姿' : 'TCP Tool'}</span><strong>{settings.mount === 'tohand' ? '世界坐标固定' : trajectory?.tcpToolName || '未配置'}</strong></div><div><span>工作 / 有效距离</span><strong>{settings.distanceMm} mm / {settings.rangeMm ? `${settings.rangeMm} mm` : '自动至地面'}</strong></div><div><span>{settings.imagingType === 'line-laser' ? '线扇角' : '视锥角'}</span><strong>{settings.imagingType === 'line-laser' ? settings.lineWidthDeg : settings.fovDeg}°</strong></div><div><span>点云采样密度</span><strong>{settings.densityPercent}%</strong></div><div><span>拍照 / 计算等待</span><strong>{settings.photoMs} / {settings.computeMs} ms</strong></div><div><span>ROI 左 / 下 / 右 / 上</span><strong>{roi}</strong></div><div><span>实际相机位置 XYZ</span><strong>{millimeters(position)} mm</strong></div><div><span>实际相机姿态 ABC</span><strong>{degrees(rotation)}°</strong></div></div>
      <div className="point-cloud-view" ref={canvas}>{!result?.pointCount && <div className="point-cloud-empty">视锥或 ROI 内没有采样到可见网格表面</div>}</div>
      {!!result?.sources?.length && <div className="point-cloud-sources"><span>命中网格 {result.sources.length} 个</span>{result.sources.map(source => <span key={source.name} title={source.name}>{source.name} · {source.pointCount} 点</span>)}</div>}
      <div className="point-cloud-footer"><span>{result?.pointCount || 0} 个点 · {result?.width || 0} × {result?.height || 0} 条采样射线</span><span>拖动旋转 · 滚轮缩放 · X 红 / Y 蓝 / Z 绿</span></div>
    </div>
  </div>;
}
