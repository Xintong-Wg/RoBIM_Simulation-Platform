import assert from 'node:assert/strict';
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import * as THREE from 'three';
import { operationJointSampleAtTime } from '../src/processSimulation.js';
import { createProcessViewport } from '../src/processViewport.js';

const count = 100000;
const trajectory = { steps: Array(count).fill(1), points: Array.from({ length: count }, (_, index) => [index]), start: [-1] };
let started = performance.now();
for (let index = 0; index < 1000; index++) assert.deepEqual(operationJointSampleAtTime({}, {}, trajectory, count - 0.5), [count - 1.5]);
console.log(JSON.stringify({ stages: count, samples: 1000, samplingMs: performance.now() - started }));

if (process.argv[2]) {
  const project = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  assert.ok(project.process?.workpieces.length, 'The project must contain process workpieces');
  const viewport = createProcessViewport(new THREE.Scene());
  try {
    started = performance.now();
    viewport.update(project.process);
    console.log(JSON.stringify({ project: project.name, initialViewportMs: performance.now() - started }));
    started = performance.now();
    for (let index = 0; index < 10; index++) viewport.update({ ...project.process, workpieces: project.process.workpieces.map((part, partIndex) => partIndex ? part : { ...part, position: [index, 0, 0] }) });
    console.log(JSON.stringify({ placementUpdates: 10, placementMs: performance.now() - started }));
  } finally {
    viewport.dispose();
  }
}
