import fs from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import * as THREE from 'three';
import { operationPoints, solvePositionIK } from '../src/processSimulation.js';
import { ikSearchSeeds, traceCartesianSegment } from '../src/transitPlanning.js';
import { cuttingSegmentMode } from '@robim/cutting-library';
import { operationAllowsAxis, robotSystemForOperation } from '../src/robotSystems.js';

// Mesh-free reproduction against a saved station. Does not write the project.
const project = JSON.parse(fs.readFileSync(process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'resources/scenes/5620f06a-0f6f-447e-a80a-efdc4f8c1ccf.json'));
const catalog = JSON.parse(fs.readFileSync('resources/assets.json'));
const processData = project.process;
const fixtures = [];
for (const operation of processData.operations.filter(op => op.type === 'cutting' && (process.argv.includes('--all') || processData.workpieces.find(part => part.id === op.workpieceId)?.cuttingSource))) {
  const instance = project.instances.find(item => item.id === operation.robotId);
  const asset = catalog.find(item => item.id === instance.assetId);
  const xml = new DOMParser().parseFromString(fs.readFileSync(`resources/assets/${asset.id}/index.urdf`, 'utf8'), 'text/xml');
  const links = new Map([...xml.getElementsByTagName('link')].map(node => [node.getAttribute('name'), new THREE.Group()]));
  const root = new THREE.Group(), joints = new Map();
  const numbers = value => (value || '0 0 0').split(/\s+/).map(Number);
  for (const node of xml.getElementsByTagName('joint')) {
    const child = name => [...node.childNodes].find(item => item.nodeName === name);
    const mount = new THREE.Group(), motion = new THREE.Group();
    mount.position.fromArray(numbers(child('origin')?.getAttribute('xyz')));
    mount.rotation.set(...numbers(child('origin')?.getAttribute('rpy')), 'ZYX');
    links.get(child('parent').getAttribute('link')).add(mount);
    mount.add(motion); motion.add(links.get(child('child').getAttribute('link')));
    joints.set(node.getAttribute('name'), { motion, type: node.getAttribute('type'), axis: new THREE.Vector3(...numbers(child('axis')?.getAttribute('xyz') || '1 0 0')).normalize() });
  }
  for (const link of links.values()) if (!link.parent) root.add(link);
  root.position.fromArray(instance.position); root.rotation.set(...instance.rotation, 'ZYX');
  const config = instance.tcpTools.find(item => item.id === operation.tcpToolId);
  const tool = new THREE.Group(); tool.position.fromArray(config.position); tool.rotation.set(...config.rotation, 'ZYX'); links.get(config.link).add(tool);
  const system = robotSystemForOperation(operation, project.instances, catalog);
  for (const [name, joint] of joints) {
    const value = instance.jointValues?.[name] || 0;
    if (joint.type === 'prismatic') joint.motion.position.copy(joint.axis).multiplyScalar(value);
    else if (joint.type !== 'fixed') joint.motion.quaternion.setFromAxisAngle(joint.axis, value);
  }
  const axes = asset.joints.flatMap(def => {
    const joint = joints.get(def.name);
    if (!joint || joint.type === 'fixed' || !operationAllowsAxis(operation, system, instance.id, def.name, project.instances)) return [];
    for (let node = tool; node; node = node.parent) if (node === joint.motion) return [{ ...joint, ...def, value: instance.jointValues?.[def.name] || 0 }];
    return [];
  });
  const chain = [];
  for (let node = tool.parent; node; node = node.parent) {
    const found = [...joints].find(([, joint]) => joint.motion === node);
    if (!found) continue;
    const [name, joint] = found;
    const definition = axes.find(axis => axis.name === name);
    chain.unshift({ name, type: joint.type, position: joint.motion.parent.position.toArray(), rotation: joint.motion.parent.rotation.toArray().slice(0, 3), axis: joint.axis.toArray(), ...(definition ? { lower: definition.lower, upper: definition.upper } : {}) });
  }
  const fixture = { base: { position: instance.position, rotation: instance.rotation }, chain, tool: { position: config.position, rotation: config.rotation }, cases: [] };
  const apply = values => {
    axes.forEach((axis, i) => { axis.value = values[i]; if (axis.type === 'prismatic') axis.motion.position.copy(axis.axis).multiplyScalar(values[i]); else axis.motion.quaternion.setFromAxisAngle(axis.axis, values[i]); });
    tool.updateWorldMatrix(true, false);
  };
  const solve = (target, seed, localStep = false) => {
    apply(seed);
    const q = new THREE.Quaternion().fromArray(target.quaternion || target.tcpQuaternion);
    return solvePositionIK(axes, tool, target.position, { localStep, maxIterations: 240, tolerance: 0.0005, preferredDirection: new THREE.Vector3(0, 0, 1).applyQuaternion(q).toArray(), preferredY: new THREE.Vector3(0, 1, 0).applyQuaternion(q).toArray() });
  };
  const points = operationPoints(operation, processData);
  let current = axes.map(axis => axis.value), maxError = 0, maxAngle = 0, count = 0;
  console.log(JSON.stringify({ part: processData.workpieces.find(p => p.id === operation.workpieceId).name, operation: operation.id, points: points.length, axes: axes.length }));
  for (let index = 0; index < points.length; index++) {
    const mode = cuttingSegmentMode(points[index - 1], points[index]);
    if (mode === 'process' && [1, 10, 11, 14, 53, 55, 423, 452].includes(index)) {
      const frame = point => ({ position: point.position, tcpQuaternion: point.tcpQuaternion });
      fixture.cases.push({ index, from: frame(points[index - 1]), to: frame(points[index]), start: [...current], angularTolerance: THREE.MathUtils.degToRad(operation.tcpToleranceDeg) });
    }
    try {
      if (mode === 'process') {
        const trace = await traceCartesianSegment(points[index - 1], points[index], current, axes, {
          solve: (target, seed) => solve(target, seed, true), angularTolerance: THREE.MathUtils.degToRad(operation.tcpToleranceDeg),
          inspect: values => { apply(values); return { position: tool.getWorldPosition(new THREE.Vector3()).toArray(), quaternion: tool.getWorldQuaternion(new THREE.Quaternion()).toArray() }; },
        });
        current = trace.goal; count += trace.samples.length;
        maxError = Math.max(maxError, trace.maxPositionError); maxAngle = Math.max(maxAngle, trace.maxAngularError);
      } else {
        let result = null, bestScore = Infinity;
        for (const [attempt, seed] of ikSearchSeeds(axes, current, 18).entries()) {
          const candidate = solve(points[index], seed);
          if (candidate && candidate.angularError < THREE.MathUtils.degToRad(operation.tcpToleranceDeg)) {
            const cost = Math.hypot(...candidate.values.map((value, i) => (value - current[i]) / (axes[i].upper - axes[i].lower))) + candidate.values.reduce((sum, value, i) => sum + Math.max(0, 0.05 - Math.min(value - axes[i].lower, axes[i].upper - value) / (axes[i].upper - axes[i].lower)), 0) + candidate.angularError * 0.3;
            if (cost < bestScore) { result = candidate; bestScore = cost; }
          }
          if (attempt >= 3 && result) break;
        }
        if (!result) throw new Error('安全点无法逆解');
        current = result.values; count++;
      }
    } catch (error) {
      console.log(JSON.stringify({ failed: [index, index + 1], mode, error: error.message, current }));
      process.exitCode = 1;
      break;
    }
  }
  console.log(JSON.stringify({ samples: count, maxErrorMm: maxError * 1000, maxAngleDeg: THREE.MathUtils.radToDeg(maxAngle) }));
  fixtures.push(fixture);
}
if (process.argv.includes('--fixture')) {
  fs.mkdirSync('test/fixtures', { recursive: true });
  fs.writeFileSync('test/fixtures/gantry-cutting-kinematics.json', JSON.stringify(fixtures, null, 2) + '\n');
}
