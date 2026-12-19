import * as THREE from 'three';
import { cameraSettings, editablePointField, operationPointSteps, operationPoints, stitchedContours, visibleOperation, visibleWorkpiece, workpieceRotation } from './processSimulation.js';
import { cameraFrustum } from './virtualCamera.js';
import { workpieceSolid } from '@robim/cutting-library';

function workpieceGroup(workpiece, customGeometry = null) {
  const group = new THREE.Group();
  group.position.set(...workpiece.position);
  group.rotation.copy(workpieceRotation(workpiece));
  if (customGeometry) {
    const mesh = new THREE.Mesh(customGeometry.clone(), new THREE.MeshStandardMaterial({ color: '#6f8797', metalness: 0.45, roughness: 0.55, side: THREE.DoubleSide }));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return group;
  }
  const solid = workpieceSolid(workpiece);
  for (const kind of ['plate', 'bevel']) {
    if (!solid[kind].length) continue;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(solid[kind], 3));
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({ color: kind === 'bevel' ? '#ff8b30' : '#6f8797', metalness: 0.45, roughness: 0.55, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  for (const contour of stitchedContours(workpiece.contours)) {
    const vertices = contour.points.map(point => new THREE.Vector3(point[0], point[1], workpiece.thickness + 0.001));
    if (contour.closed) vertices.push(vertices[0].clone());
    const geometry = new THREE.BufferGeometry().setFromPoints(vertices);
    group.add(new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: contour.closed ? '#ff8b30' : '#9b7c7a' })));
  }
  return group;
}

function displayedParts(process, display) {
  const { active = [], completed = [] } = process.station || {};
  const operations = process.operations || [];
  const byId = new Map(operations.map(operation => [operation.id, operation.workpieceId]));
  const parts = new Set(active.map(id => byId.get(id)).filter(Boolean));
  for (let index = completed.length - 1; !parts.size && index >= 0; index--) {
    const id = byId.get(completed[index]);
    if (id) parts.add(id);
  }
  if (!parts.size) {
    const first = operations.find(op => op.workpieceId && visibleOperation(process, op)
      && !process.tasks?.some(task => task.id === op.taskId && task.enabled === false));
    parts.add(display.preview || first?.workpieceId);
  }
  for (const id of display.pinned || []) parts.add(id);
  return parts;
}

export function createProcessViewport(scene, { loadAsset = null } = {}) {
  const geometryCache = new Map();
  const assetCache = new Map();
  const customGeometries = new Map();
  const pendingAssets = new Set();
  const ensureCustomGeometry = (workpiece, assets, onReady) => {
    if (!loadAsset || !workpiece.meshAssetId || customGeometries.has(workpiece.id)) return customGeometries.get(workpiece.id) || null;
    const asset = (assets || []).find(item => item.id === workpiece.meshAssetId);
    if (!asset) return null;
    if (!assetCache.has(asset.id)) assetCache.set(asset.id, loadAsset(asset).catch(() => null));
    if (!pendingAssets.has(workpiece.id)) {
      pendingAssets.add(workpiece.id);
      assetCache.get(asset.id).then(group => {
        let geometry = null;
        group?.traverse(node => { if (!geometry && node.isMesh) geometry = node.geometry; });
        if (geometry) geometryCache.set(asset.id, geometry);
        customGeometries.set(workpiece.id, geometry);
        onReady?.();
      }).finally(() => pendingAssets.delete(workpiece.id));
    }
    return geometryCache.get(asset.id) || null;
  };
  const root = new THREE.Group();
  root.userData.processViewportRoot = true;
  root.visible = false;
  scene.add(root);
  const workpieces = new Map();
  const pointBatches = new Map();
  const activeMarkers = new Map();
  const cameraClouds = new Map();
  const operationVisuals = new Map();
  const renderedPoints = new Map();
  let renderedOperations = null;
  let renderedWorkpieces = null;
  let renderedTrajectories = null;
  let selectedId = null;
  let pathDisplay = {};
  let currentProcess = null;
  let selectedPoint = null;
  const snapMarker = new THREE.Mesh(new THREE.SphereGeometry(0.028, 12, 8), new THREE.MeshBasicMaterial({ color: '#22c55e', depthTest: false }));
  snapMarker.userData.collisionHelper = true;
  snapMarker.visible = false;
  snapMarker.renderOrder = 10;
  scene.add(snapMarker);
  const dispose = object => {
    object.traverse(node => { node.geometry?.dispose(); if (Array.isArray(node.material)) node.material.forEach(material => material.dispose()); else node.material?.dispose(); });
    object.clear();
  };
  return {
    setVisible(visible) { root.visible = visible; if (!visible) snapMarker.visible = false; },
    setDisplay(display) { pathDisplay = display; },
    update(process, assets = null) {
      const display = pathDisplay;
      currentProcess = process;
      let shapesChanged = false;
      const workpieceIds = new Set((process?.workpieces || []).map(part => part.id));
      for (const [id, group] of workpieces) if (!workpieceIds.has(id)) {
        dispose(group);
        group.removeFromParent();
        workpieces.delete(id);
        customGeometries.delete(id);
        shapesChanged = true;
      }
      for (const workpiece of process?.workpieces || []) {
        let group = workpieces.get(workpiece.id);
        const previous = group?.userData.workpiece;
        const customGeometry = workpiece.meshAssetId ? ensureCustomGeometry(workpiece, assets, () => this.update(currentProcess, assets)) : null;
        const meshKey = customGeometry ? `${workpiece.meshAssetId}:custom` : 'default';
        if (!previous || previous.contours !== workpiece.contours || previous.thickness !== workpiece.thickness || previous.cuttingSource !== workpiece.cuttingSource || previous.cuttingOriginMm !== workpiece.cuttingOriginMm || group.userData.meshKey !== meshKey) {
          if (group) { dispose(group); group.removeFromParent(); }
          group = workpieceGroup(workpiece, customGeometry);
          group.userData.meshKey = meshKey;
          group.userData.workpieceId = workpiece.id;
          workpieces.set(workpiece.id, group);
          root.add(group);
          shapesChanged = true;
        }
        if (previous !== workpiece) {
          group.position.set(...workpiece.position);
          group.rotation.copy(workpieceRotation(workpiece));
          group.userData.workpiece = workpiece;
        }
      }
      const unplannedPlacement = renderedWorkpieces !== process?.workpieces && process?.operations?.some(operation => !process.trajectories?.[operation.id]);
      const rebuild = !process || shapesChanged || unplannedPlacement || renderedOperations !== process.operations || renderedTrajectories !== process.trajectories;
      if (rebuild) {
        for (const visuals of operationVisuals.values()) for (const object of visuals) { dispose(object); object.removeFromParent(); }
        pointBatches.clear();
        activeMarkers.clear();
        cameraClouds.clear();
        operationVisuals.clear();
        renderedPoints.clear();
        renderedOperations = process?.operations || null;
        renderedTrajectories = process?.trajectories || null;
      }
      renderedWorkpieces = process?.workpieces || null;
      if (!process) return;
      if (shapesChanged) this.select(selectedId);
      for (const [id, group] of workpieces) group.visible = visibleWorkpiece(process, id);
      const parts = displayedParts(process, display);
      for (const operation of process.operations || []) {
        const visible = (!operation.workpieceId || parts.has(operation.workpieceId)) && visibleOperation(process, operation);
        if (rebuild) operationVisuals.set(operation.id, []);
        const addVisual = (object, layer) => {
          if (layer) object.userData.pathLayer = layer;
          root.add(object);
          operationVisuals.get(operation.id).push(object);
        };
        let points = renderedPoints.get(operation.id);
        if (rebuild) {
          try { points = operationPoints(operation, process); } catch { points = []; }
          renderedPoints.set(operation.id, points);
        }
        if (!points.length) continue;
        if (rebuild) {
          const trajectory = process.trajectories?.[operation.id];
          const pointPositions = points.map((point, index) => trajectory?.tcpPositions?.[index] || point.position);
          const pathPositions = pointPositions.flatMap((position, index) => [...(trajectory?.segmentTcpPositions?.[index] || []), position]);
          if (trajectory?.initialPosition) pathPositions.unshift(trajectory.initialPosition);
          for (const position of trajectory?.segmentTcpPositions?.[points.length] || []) pathPositions.push(position);
          const geometry = new THREE.BufferGeometry().setFromPoints(pathPositions.map(position => new THREE.Vector3(...position)));
          addVisual(new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: operation.type === 'cutting' ? '#fa7024' : operation.type === 'camera' ? '#06b6d4' : '#3477da', transparent: true, opacity: 0.8 })), 'lines');
          const axisPositions = [];
          const axisColors = [];
          const defaultOrientation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
          const directions = [new THREE.Vector3(0.065, 0, 0), new THREE.Vector3(0, 0.065, 0), new THREE.Vector3(0, 0, 0.065)];
          const colors = [[1, 0.2, 0.2], [0.25, 0.55, 1], [0.2, 0.9, 0.35]];
          const pointCount = Math.min(points.length, 1000);
          const markerGeometry = new THREE.BufferGeometry().setFromPoints(pointPositions.slice(0, pointCount).map(position => new THREE.Vector3(...position)));
          const markerColors = new THREE.Float32BufferAttribute(new Float32Array(pointCount * 3), 3);
          markerGeometry.setAttribute('color', markerColors);
          const markers = new THREE.Points(markerGeometry, new THREE.PointsMaterial({ size: 3, sizeAttenuation: false, vertexColors: true, depthTest: false, depthWrite: false }));
          markers.userData.operationId = operation.id;
          markers.renderOrder = 5;
          for (let index = 0; index < pointCount; index++) {
            const color = new THREE.Color(selectedPoint?.operationId === operation.id && selectedPoint.index === index ? '#f43f5e' : '#fbbf24');
            markerColors.setXYZ(index, color.r, color.g, color.b);
            const origin = new THREE.Vector3(...pointPositions[index]);
            const orientation = trajectory?.tcpFrames?.[index] ? new THREE.Quaternion().fromArray(trajectory.tcpFrames[index]) : points[index].tcpQuaternion ? new THREE.Quaternion().fromArray(points[index].tcpQuaternion) : defaultOrientation;
            directions.forEach((direction, axis) => {
              axisPositions.push(...origin.toArray(), ...origin.clone().add(direction.clone().applyQuaternion(orientation)).toArray());
              axisColors.push(...colors[axis], ...colors[axis]);
            });
          }
          pointBatches.set(operation.id, { markers, points, pointPositions, operation });
          addVisual(markers, 'points');
          const axesGeometry = new THREE.BufferGeometry();
          axesGeometry.setAttribute('position', new THREE.Float32BufferAttribute(axisPositions, 3));
          axesGeometry.setAttribute('color', new THREE.Float32BufferAttribute(axisColors, 3));
          addVisual(new THREE.LineSegments(axesGeometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75 })), 'points');
          if (operation.type === 'camera') {
            const settings = cameraSettings(operation);
            const capturedPose = trajectory?.cameraResult?.pose;
            const origin = new THREE.Vector3(...(capturedPose?.position || pointPositions[0]));
            const orientation = new THREE.Quaternion().fromArray(capturedPose?.quaternion || trajectory?.tcpFrames?.[0] || points[0].tcpQuaternion);
            const { depth, halfWidth: spread, endpoint: toWorld } = cameraFrustum(operation, {
              position: origin.toArray(), quaternion: orientation.toArray(),
            });
            const corners = settings.imagingType === 'line-laser' ? [[-spread, 0, depth], [spread, 0, depth]] : [[-spread, -spread, depth], [spread, -spread, depth], [spread, spread, depth], [-spread, spread, depth]];
            const segments = [];
            for (let corner = 0; corner < corners.length; corner++) {
              segments.push(origin.clone(), toWorld(corners[corner]));
              segments.push(toWorld(corners[corner]), toWorld(corners[(corner + 1) % corners.length]));
            }
            const [left, bottom, right, top] = settings.roi;
            const roiCorners = settings.imagingType === 'line-laser' ? [[left * spread, 0, depth], [right * spread, 0, depth]] : [[left * spread, bottom * spread, depth], [right * spread, bottom * spread, depth], [right * spread, top * spread, depth], [left * spread, top * spread, depth]];
            for (let corner = 0; corner < roiCorners.length; corner++) segments.push(toWorld(roiCorners[corner]), toWorld(roiCorners[(corner + 1) % roiCorners.length]));
            const faces = [];
            for (let corner = 0; corner < (corners.length === 2 ? 1 : 4); corner++) faces.push(...origin.toArray(), ...toWorld(corners[corner]).toArray(), ...toWorld(corners[(corner + 1) % corners.length]).toArray());
            if (corners.length === 4) for (const triangle of [[0, 1, 2], [0, 2, 3]]) for (const corner of triangle) faces.push(...toWorld(corners[corner]).toArray());
            const volumeGeometry = new THREE.BufferGeometry();
            volumeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(faces, 3));
            addVisual(new THREE.Mesh(volumeGeometry, new THREE.MeshBasicMaterial({ color: '#22d3ee', transparent: true, opacity: capturedPose ? 0.2 : 0.08, side: THREE.DoubleSide, depthWrite: false })));
            addVisual(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segments), new THREE.LineBasicMaterial({ color: '#06b6d4', transparent: true, opacity: 0.75, depthTest: false })));
            const cloudGeometry = new THREE.BufferGeometry();
            const cloudPositions = capturedPose ? trajectory.cameraResult.positions : [];
            const cloudColors = capturedPose ? trajectory.cameraResult.colors : [];
            cloudGeometry.setAttribute('position', new THREE.Float32BufferAttribute(cloudPositions, 3));
            const hasCloudColors = Array.isArray(cloudColors) && cloudColors.length === cloudPositions.length;
            if (hasCloudColors) cloudGeometry.setAttribute('color', new THREE.Float32BufferAttribute(cloudColors, 3));
            const cloud = new THREE.Points(cloudGeometry, new THREE.PointsMaterial({ color: hasCloudColors ? '#ffffff' : '#22d3ee', vertexColors: hasCloudColors, size: 0.009, sizeAttenuation: true, depthTest: false }));
            cloud.visible = false;
            cameraClouds.set(operation.id, cloud);
            addVisual(cloud);
          }
          const activeMarker = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]), new THREE.PointsMaterial({ color: '#f43f5e', size: 5, sizeAttenuation: false, depthTest: false, depthWrite: false }));
          activeMarker.renderOrder = 6;
          activeMarker.visible = false;
          activeMarkers.set(operation.id, activeMarker);
          addVisual(activeMarker);
        }
        for (const object of operationVisuals.get(operation.id) || []) {
          object.visible = visible && display[object.userData.pathLayer] !== false;
        }
        const activeMarker = activeMarkers.get(operation.id);
        if (!activeMarker) continue;
        activeMarker.visible = visible && display.points !== false && process.station?.state === 'running' && process.station.active?.includes(operation.id);
        if (activeMarker.visible && !activeMarker.userData.wasVisible) activeMarker.position.set(...(process.trajectories?.[operation.id]?.tcpPositions?.[0] || points[0].position));
        activeMarker.userData.wasVisible = activeMarker.visible;
        const cloud = cameraClouds.get(operation.id);
        if (cloud && visible) {
          const steps = operationPointSteps(operation, process, process.trajectories?.[operation.id]);
          cloud.visible = visible && (process.station?.completed?.includes(operation.id) || (process.station?.elapsed?.[operation.id] || 0) >= (steps[0] || 0) + (steps[1] || 0));
        }
      }
    },
    select(id) {
      selectedId = id;
      for (const [workpieceId, group] of workpieces) group.traverse(node => {
        if (node.isMesh) node.material.emissive.set(workpieceId === id ? '#4d2410' : '#000000');
      });
    },
    selectPoint(point) {
      selectedPoint = point;
      for (const [operationId, batch] of pointBatches) {
        const colors = batch.markers.geometry.getAttribute('color');
        for (let index = 0; index < colors.count; index++) {
          const color = new THREE.Color(point?.operationId === operationId && point?.index === index ? '#f43f5e' : '#fbbf24');
          colors.setXYZ(index, color.r, color.g, color.b);
        }
        colors.needsUpdate = true;
      }
    },
    pickPoint(raycaster) {
      // Keep the previous sphere's pick tolerance without enlarging the visible point.
      const threshold = raycaster.params.Points.threshold;
      let hit;
      try {
        raycaster.params.Points.threshold = 0.018;
        hit = raycaster.intersectObjects([...pointBatches.values()].map(batch => batch.markers).filter(marker => marker.visible))[0];
      } finally {
        raycaster.params.Points.threshold = threshold;
      }
      const batch = pointBatches.get(hit?.object.userData.operationId);
      return batch && hit.index !== undefined ? { operationId: batch.operation.id, index: hit.index, editable: Boolean(editablePointField(batch.operation, hit.index)) } : null;
    },
    pointPosition(operationId, index) {
      const position = pointBatches.get(operationId)?.pointPositions[index];
      return position ? new THREE.Vector3(...position) : null;
    },
    setActivePointPosition(operationId, position) { activeMarkers.get(operationId)?.position.set(...position); },
    nearbyAnchor(position, sceneObjects, maxDistance = 0.08) {
      const origin = new THREE.Vector3(...position);
      const targets = [...sceneObjects.filter(object => !object.userData.markerZone), ...[...workpieces.values()].filter(group => group.visible)];
      const directions = [
        new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0),
        new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0),
        new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, -1),
      ];
      let nearest = null;
      for (const direction of directions) {
        const ray = new THREE.Raycaster(origin, direction, 0.00001, maxDistance);
        const hit = ray.intersectObjects(targets, true).find(item => item.object.isMesh && !item.object.userData.markerZone && item.face);
        if (hit && (!nearest || hit.distance < nearest.distance)) nearest = hit;
      }
      snapMarker.visible = Boolean(nearest);
      if (nearest) snapMarker.position.copy(nearest.point);
      return nearest?.point.toArray() || null;
    },
    hoverAnchor(raycaster, sceneObjects, excludedWorkpieceId, mode) {
      const targets = [...sceneObjects.filter(object => !object.userData.markerZone), ...[...workpieces].filter(([id, object]) => id !== excludedWorkpieceId && object.visible).map(([, object]) => object)];
      const intersection = raycaster.intersectObjects(targets, true).find(hit => hit.object.isMesh && !hit.object.userData.markerZone && hit.face);
      if (!intersection) { snapMarker.visible = false; return null; }
      const positions = intersection.object.geometry.getAttribute('position');
      const vertices = [intersection.face.a, intersection.face.b, intersection.face.c].map(index => new THREE.Vector3().fromBufferAttribute(positions, index).applyMatrix4(intersection.object.matrixWorld));
      let candidate;
      if (mode === 'center') candidate = vertices[0].clone().add(vertices[1]).add(vertices[2]).divideScalar(3);
      else candidate = [[0, 1], [1, 2], [2, 0]].map(([start, end]) => new THREE.Line3(vertices[start], vertices[end]).closestPointToPoint(intersection.point, true, new THREE.Vector3())).sort((first, second) => first.distanceToSquared(intersection.point) - second.distanceToSquared(intersection.point))[0];
      snapMarker.position.copy(candidate);
      snapMarker.visible = true;
      return candidate.toArray();
    },
    clearAnchor() { snapMarker.visible = false; },
    pick(raycaster) {
      raycaster.params.Line.threshold = 0.005;
      const hits = raycaster.intersectObjects([...workpieces.values()].filter(group => group.visible), true);
      let node = hits[0]?.object;
      while (node && !node.userData.workpieceId) node = node.parent;
      return node?.userData.workpieceId || null;
    },
    position(id) { return workpieces.get(id)?.position.clone() || null; },
    setWorkpiecePosition(id, position) { workpieces.get(id)?.position.set(...position); },
    setWorkpiecePose(id, part) {
      const group = workpieces.get(id);
      if (!group) return;
      group.position.set(...part.position);
      group.rotation.copy(workpieceRotation(part));
    },
    collisionMeshes(excludedId) {
      const meshes = [];
      for (const [id, group] of workpieces) if (id !== excludedId) group.traverse(node => { if (node.isMesh) meshes.push({ name: `零件 ${id}`, mesh: node }); });
      return meshes;
    },
    captureMeshes() {
      const meshes = [];
      for (const [id, group] of workpieces) group.traverse(node => { if (node.isMesh) meshes.push({ mesh: node, name: `零件 ${id}` }); });
      return meshes;
    },
    bounds() { return new THREE.Box3().setFromObject(root); },
    snapHeight(id, sceneObjects) {
      const group = workpieces.get(id);
      if (!group) return null;
      const raycaster = new THREE.Raycaster(new THREE.Vector3(group.position.x, group.position.y, 1000), new THREE.Vector3(0, 0, -1), 0, 2000);
      const targets = [...sceneObjects.filter(object => !object.userData.markerZone), ...[...workpieces].filter(([workpieceId]) => workpieceId !== id).map(([, object]) => object)];
      const hit = raycaster.intersectObjects(targets, true).find(intersection => {
        if (!intersection.face || intersection.object.userData.markerZone) return false;
        const normal = intersection.face.normal.clone().transformDirection(intersection.object.matrixWorld);
        return normal.z > 0.7;
      });
      return hit?.point.z ?? null;
    },
    dispose() { dispose(root); root.removeFromParent(); snapMarker.geometry.dispose(); snapMarker.material.dispose(); snapMarker.removeFromParent(); },
  };
}
