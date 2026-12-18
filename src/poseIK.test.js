import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { solvePositionIK } from './processSimulation.js';
import { traceCartesianSegment } from './transitPlanning.js';

const fixtures = JSON.parse(fs.readFileSync(new URL('../test/fixtures/gantry-cutting-kinematics.json', import.meta.url)));

// Saved station transforms and authored process frames; no meshes/WebGL or
// developer-local resources are needed to reproduce the numeric regressions.
for (const [fixtureIndex, fixture] of fixtures.entries()) {
  test(`gantry ${fixtureIndex + 1}: continuous full-pose IK and playback stay on saved library segments`, async () => {
    const root = new THREE.Group(), axes = [];
    root.position.fromArray(fixture.base.position); root.rotation.set(...fixture.base.rotation, 'ZYX');
    let parent = root;
    for (const joint of fixture.chain) {
      const mount = new THREE.Group(), motion = new THREE.Group();
      mount.position.fromArray(joint.position); mount.rotation.set(...joint.rotation, 'ZYX');
      parent.add(mount); mount.add(motion); parent = motion;
      if (joint.type !== 'fixed') axes.push({ ...joint, motion, axis: new THREE.Vector3(...joint.axis), value: 0 });
    }
    const tool = new THREE.Group(); tool.position.fromArray(fixture.tool.position); tool.rotation.set(...fixture.tool.rotation, 'ZYX'); parent.add(tool);
    const apply = values => {
      axes.forEach((axis, i) => {
        axis.value = values[i];
        if (axis.type === 'prismatic') axis.motion.position.copy(axis.axis).multiplyScalar(values[i]);
        else axis.motion.quaternion.setFromAxisAngle(axis.axis, values[i]);
      });
      tool.updateWorldMatrix(true, false);
    };
    assert.equal(axes.length, 8);
    for (const example of fixture.cases) {
      const result = await traceCartesianSegment(example.from, example.to, example.start, axes, {
        angularTolerance: example.angularTolerance,
        solve: (target, seed) => {
          apply(seed);
          const before = tool.matrixWorld.clone();
          const q = new THREE.Quaternion().fromArray(target.quaternion);
          const solved = solvePositionIK(axes, tool, target.position, { localStep: true, tolerance: 0.0005, maxIterations: 240, preferredDirection: new THREE.Vector3(0, 0, 1).applyQuaternion(q).toArray(), preferredY: new THREE.Vector3(0, 1, 0).applyQuaternion(q).toArray() });
          assert.deepEqual(tool.matrixWorld.elements, before.elements, 'IK must restore the robot after each candidate');
          return solved;
        },
        inspect: values => { apply(values); return { position: tool.getWorldPosition(new THREE.Vector3()).toArray(), quaternion: tool.getWorldQuaternion(new THREE.Quaternion()).toArray() }; },
      });
      assert.ok(result.samples.length);
      assert.ok(result.maxPositionError <= 0.002, `segment ${example.index} position error`);
      assert.ok(result.maxAngularError <= example.angularTolerance);
      for (const values of result.samples) values.forEach((value, i) => assert.ok(value >= axes[i].lower && value <= axes[i].upper));
    }
  });
}
