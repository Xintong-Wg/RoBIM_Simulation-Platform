import * as THREE from 'three';
import { cameraSettings, editablePointField, operationPointSteps, operationPoints, stitchedContours, visibleOperation, visibleWorkpiece, workpieceRotation } from './processSimulation.js';
import { cameraFrustum } from './virtualCamera.js';

function contains(polygon, point) {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const current = polygon[index];
    const before = polygon[previous];
    if ((current[1] > point[1]) !== (before[1] > point[1]) && point[0] < (before[0] - current[0]) * (point[1] - current[1]) / (before[1] - current[1]) + current[0]) inside = !inside;
  }
  return inside;
}

function shapePath(points, target) {
  target.moveTo(...points[0]);
  for (const point of points.slice(1)) target.lineTo(...point);
  target.closePath();
  return target;
}

function workpieceGroup(workpiece) {
  const group = new THREE.Group();
  group.position.set(...workpiece.position);
  group.rotation.copy(workpieceRotation(workpiece));
  const closed = stitchedContours(workpiece.contours).filter(contour => contour.closed && contour.points.length >= 3);
  const depth = closed.map((contour, index) => closed.filter((other, otherIndex) => otherIndex !== index && contains(other.points, contour.points[0])).length);
  for (let index = 0; index < closed.length; index++) {
    if (depth[index] % 2) continue;
    const shape = shapePath(closed[index].points, new THREE.Shape());
    for (let otherIndex = 0; otherIndex < closed.length; otherIndex++) {
      if (depth[otherIndex] !== depth[index] + 1 || !contains(closed[index].points, closed[otherIndex].points[0])) continue;
      shape.holes.push(shapePath(closed[otherIndex].points, new THREE.Path()));
    }
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: workpiece.thickness, bevelEnabled: false, curveSegments: 16 });
    const material = new THREE.MeshStandardMaterial({ color: '#6f8797', metalness: 0.45, roughness: 0.55, side: THREE.DoubleSide });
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

export function createProcessViewport(scene) {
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
    update(process) {
      const rebuild = !process || renderedOperations !== process.operations || renderedWorkpieces !== process.workpieces || renderedTrajectories !== process.trajectories;
      if (rebuild) {
        dispose(root);
        workpieces.clear();
        pointBatches.clear();
        activeMarkers.clear();
        cameraClouds.clear();
        operationVisuals.clear();
        renderedPoints.clear();
        renderedOperations = process?.operations || null;
        renderedWorkpieces = process?.workpieces || null;
        renderedTrajectories = process?.trajectories || null;
      }
      if (!process) return;
      if (rebuild) for (const workpiece of process.workpieces || []) {
        const group = workpieceGroup(workpiece);
        group.userData.workpieceId = workpiece.id;
        workpieces.set(workpiece.id, group);
        root.add(group);
      }
      if (rebuild) this.select(selectedId);
      for (const [id, group] of workpieces) group.visible = visibleWorkpiece(process, id);
      for (const operation of process.operations || []) {
        const visible = visibleOperation(process, operation);
        if (rebuild) operationVisuals.set(operation.id, []);
        const addVisual = object => { root.add(object); operationVisuals.get(operation.id).push(object); };
        let points = renderedPoints.get(operation.id);
        if (rebuild) {
          try { points = operationPoints(operation, process); } catch { continue; }
          renderedPoints.set(operation.id, points);
        }
        if (!points.length) continue;
        if (rebuild) {
          const trajectory = process.trajectories?.[operation.id];
          const pointPositions = points.map((point, index) => trajectory?.tcpPositions?.[index] || point.position);
          const pathPositions = pointPositions.flatMap((position, index) => [...(trajectory?.segmentTcpPositions?.[index] || []), position]);
          const geometry = new THREE.BufferGeometry().setFromPoints(pathPositions.map(position => new THREE.Vector3(...position)));
          addVisual(new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: operation.type === 'cutting' ? '#fa7024' : operation.type === 'camera' ? '#06b6d4' : '#3477da', transparent: true, opacity: 0.8 })));
          const axisPositions = [];
          const axisColors = [];
          const defaultOrientation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
          const directions = [new THREE.Vector3(0.065, 0, 0), new THREE.Vector3(0, 0.065, 0), new THREE.Vector3(0, 0, 0.065)];
          const colors = [[1, 0.2, 0.2], [0.25, 0.55, 1], [0.2, 0.9, 0.35]];
          const pointCount = Math.min(points.length, 1000);
          const markers = new THREE.InstancedMesh(new THREE.SphereGeometry(0.018, 8, 6), new THREE.MeshBasicMaterial({ depthTest: false }), pointCount);
          markers.userData.operationId = operation.id;
          markers.renderOrder = 5;
          const matrix = new THREE.Matrix4();
          for (let index = 0; index < pointCount; index++) {
            matrix.makeTranslation(...pointPositions[index]);
            markers.setMatrixAt(index, matrix);
            markers.setColorAt(index, new THREE.Color(selectedPoint?.operationId === operation.id && selectedPoint.index === index ? '#f43f5e' : '#fbbf24'));
            const origin = new THREE.Vector3(...pointPositions[index]);
            const orientation = trajectory?.tcpFrames?.[index] ? new THREE.Quaternion().fromArray(trajectory.tcpFrames[index]) : points[index].tcpQuaternion ? new THREE.Quaternion().fromArray(points[index].tcpQuaternion) : defaultOrientation;
            directions.forEach((direction, axis) => {
              axisPositions.push(...origin.toArray(), ...origin.clone().add(direction.clone().applyQuaternion(orientation)).toArray());
              axisColors.push(...colors[axis], ...colors[axis]);
            });
          }
          markers.instanceMatrix.needsUpdate = true;
          markers.instanceColor.needsUpdate = true;
          pointBatches.set(operation.id, { markers, points, pointPositions, operation });
          addVisual(markers);
          const axesGeometry = new THREE.BufferGeometry();
          axesGeometry.setAttribute('position', new THREE.Float32BufferAttribute(axisPositions, 3));
          axesGeometry.setAttribute('color', new THREE.Float32BufferAttribute(axisColors, 3));
          addVisual(new THREE.LineSegments(axesGeometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.75 })));
          if (operation.type === 'camera') {
            const settings = cameraSettings(operation);
            const frustum = cameraFrustum(operation);
            const depth = frustum.depth;
            const spread = frustum.halfWidth;
            const capturedPose = trajectory?.cameraResult?.pose;
            const origin = new THREE.Vector3(...(capturedPose?.position || pointPositions[0]));
            const orientation = new THREE.Quaternion().fromArray(capturedPose?.quaternion || trajectory?.tcpFrames?.[0] || points[0].tcpQuaternion);
            const corners = settings.imagingType === 'line-laser' ? [[-spread, 0, depth], [spread, 0, depth]] : [[-spread, -spread, depth], [spread, -spread, depth], [spread, spread, depth], [-spread, spread, depth]];
            const segments = [];
            const toWorld = point => new THREE.Vector3(...point).applyQuaternion(orientation).add(origin);
            for (let corner = 0; corner < corners.length; corner++) {
              segments.push(origin.clone(), toWorld(corners[corner]));
              segments.push(toWorld(corners[corner]), toWorld(corners[(corner + 1) % corners.length]));
            }
            const [left, bottom, right, top] = settings.roi;
            const roiCorners = settings.imagingType === 'line-laser' ? [[left * spread, 0, depth], [right * spread, 0, depth]] : [[left * spread, bottom * spread, depth], [right * spread, bottom * spread, depth], [right * spread, top * spread, depth], [left * spread, top * spread, depth]];
            for (let corner = 0; corner < roiCorners.length; corner++) segments.push(toWorld(roiCorners[corner]), toWorld(roiCorners[(corner + 1) % roiCorners.length]));
            const faces = [];
            for (let corner = 0; corner < corners.length; corner++) faces.push(...origin.toArray(), ...toWorld(corners[corner]).toArray(), ...toWorld(corners[(corner + 1) % corners.length]).toArray());
            if (corners.length === 4) for (const triangle of [[0, 1, 2], [0, 2, 3]]) for (const corner of triangle) faces.push(...toWorld(corners[corner]).toArray());
            const volumeGeometry = new THREE.BufferGeometry();
            volumeGeometry.setAttribute('position', new THREE.Float32BufferAttribute(faces, 3));
            addVisual(new THREE.Mesh(volumeGeometry, new THREE.MeshBasicMaterial({ color: '#22d3ee', transparent: true, opacity: capturedPose ? 0.5 : 0.1, side: THREE.DoubleSide, depthWrite: false })));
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
          const activeMarker = new THREE.Mesh(new THREE.SphereGeometry(0.025, 12, 8), new THREE.MeshBasicMaterial({ color: '#f43f5e' }));
          activeMarker.visible = false;
          activeMarkers.set(operation.id, activeMarker);
          addVisual(activeMarker);
        }
        for (const object of operationVisuals.get(operation.id) || []) if (object !== activeMarkers.get(operation.id) && object !== cameraClouds.get(operation.id)) object.visible = visible;
        const activeMarker = activeMarkers.get(operation.id);
        if (!activeMarker) continue;
        activeMarker.visible = visible && process.station?.state === 'running' && process.station.active?.includes(operation.id);
        if (activeMarker.visible && !activeMarker.userData.wasVisible) activeMarker.position.set(...(process.trajectories?.[operation.id]?.tcpPositions?.[0] || points[0].position));
        activeMarker.userData.wasVisible = activeMarker.visible;
        const cloud = cameraClouds.get(operation.id);
        if (cloud) {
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
        for (let index = 0; index < batch.markers.count; index++) batch.markers.setColorAt(index, new THREE.Color(point?.operationId === operationId && point?.index === index ? '#f43f5e' : '#fbbf24'));
        batch.markers.instanceColor.needsUpdate = true;
      }
    },
    pickPoint(raycaster) {
      const hit = raycaster.intersectObjects([...pointBatches.values()].map(batch => batch.markers).filter(marker => marker.visible))[0];
      const batch = pointBatches.get(hit?.object.userData.operationId);
      return batch && hit.instanceId !== undefined ? { operationId: batch.operation.id, index: hit.instanceId, editable: Boolean(editablePointField(batch.operation, hit.instanceId)) } : null;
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
