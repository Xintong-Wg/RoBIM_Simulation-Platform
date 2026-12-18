import * as THREE from 'three';
import { getProcessStrategy } from './processStrategyRegistry.js';

export function worldDownAngleDeg(direction) {
  const vector = Array.isArray(direction) ? new THREE.Vector3(...direction) : direction;
  return THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(-vector.clone().normalize().z, -1, 1)));
}

export function orientationToleranceDeg(value, fallback, maximum = 360) {
  return THREE.MathUtils.clamp(value !== '' && value != null && Number.isFinite(Number(value)) ? Number(value) : fallback, 0, maximum);
}

export function orientationDeviation(direction, referenceAngleDeg) {
  return THREE.MathUtils.degToRad(Math.abs(worldDownAngleDeg(direction) - referenceAngleDeg));
}

export function coneDirectionFor(direction, referenceAngleDeg, azimuthOffset = 0) {
  const vector = Array.isArray(direction) ? new THREE.Vector3(...direction) : direction;
  const azimuth = Math.atan2(vector.y, vector.x) + azimuthOffset;
  const polar = THREE.MathUtils.degToRad(referenceAngleDeg);
  return new THREE.Vector3(Math.sin(polar) * Math.cos(azimuth), Math.sin(polar) * Math.sin(azimuth), -Math.cos(polar));
}

export function flangePlanningOrientation(operation, instances, fallbackToleranceDeg = 20) {
  const robot = instances.find(instance => instance.id === operation.robotId);
  const systemId = operation.robotSystemId || 'default';
  return {
    angleDeg: orientationToleranceDeg(operation.flangeReferenceAngleDeg, robot?.flangeWorldZSigns?.[systemId] === 1 ? 180 : 0, 180),
    toleranceDeg: operation.ignoreProcessLimits === true ? 360 : orientationToleranceDeg(operation.flangeTiltLimitDeg, getProcessStrategy(operation.type)?.defaults.flangeTiltLimitDeg ?? fallbackToleranceDeg),
  };
}

export function tcpPlanningOrientation(operation, fallbackToleranceDeg = 10) {
  return {
    angleDeg: orientationToleranceDeg(operation.tcpReferenceAngleDeg, 0, 180),
    toleranceDeg: operation.ignoreProcessLimits === true ? 360 : orientationToleranceDeg(operation.tcpTiltLimitDeg, orientationToleranceDeg(operation.tcpToleranceDeg, getProcessStrategy(operation.type)?.defaults.tcpToleranceDeg ?? fallbackToleranceDeg)),
  };
}
