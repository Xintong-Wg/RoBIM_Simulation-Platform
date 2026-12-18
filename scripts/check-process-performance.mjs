import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

async function inspectViewport() {
  const sceneSource = await (await fetch('/src/scene.js')).text();
  const threeUrl = sceneSource.match(/import \* as THREE from "([^"]+)"/)[1];
  const THREE = await import(threeUrl);
  const { createViewport } = await import('/src/scene.js');
  const { handlingGantryAsset, handlingGantryParameters } = await import('/parametricHandlingGantry.js');
  const { emptyProcess } = await import('/src/processSimulation.js');
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const container = document.createElement('div');
  container.style.cssText = 'position:fixed;inset:0;width:800px;height:500px';
  document.body.append(container);
  const asset = handlingGantryAsset();
  const instance = { id: 'perf-gantry', assetId: asset.id, name: asset.name, position: [0, 0, 0], rotation: [0, 0, 0], parameters: handlingGantryParameters(), snapPoints: asset.metadata.snapPoints, ...asset.metadata.instanceDefaults };
  let mainScene;
  let cubeRenders = 0;
  const originalAdd = THREE.Scene.prototype.add;
  THREE.Scene.prototype.add = function(...objects) {
    if (objects.some(object => object.userData.processViewportRoot)) mainScene = this;
    return originalAdd.apply(this, objects);
  };
  const originalDraws = new Map(['drawArrays', 'drawElements'].map(name => [name, WebGL2RenderingContext.prototype[name]]));
  for (const [name, original] of originalDraws) WebGL2RenderingContext.prototype[name] = function(...args) {
    if (this.canvas.classList.contains('view-cube-canvas')) cubeRenders++;
    return original.apply(this, args);
  };
  let viewport;
  try {
    viewport = createViewport(container, { measure() {} });
    viewport.setInstances([instance]);
    await viewport.add(instance, asset);
    const part = { id: 'perf-part', position: [1, 1, 0], thickness: 0.01, contours: [{ closed: true, points: [[0, 0], [0.2, 0], [0.2, 0.2], [0, 0.2]] }] };
    const operation = { id: 'perf-op', type: 'handling', name: 'Performance', robotId: instance.id, robotSystemId: 'handling_head_1', tcpToolId: 'handling-tcp-1', workpieceId: part.id, pickup: [1, 1, 0], place: [2, 1, 0], safeHeightMm: 100 };
    const process = { ...emptyProcess(), workpieces: [part], operations: [operation], trajectories: { 'perf-op': {} } };
    viewport.setProcess(process);
    const root = mainScene.children.find(child => child.userData.processViewportRoot);
    assert(root.children.length === 0, 'Process geometry should be deferred in scene mode');
    viewport.setProcessMode(true);
    const group = root.children.find(child => child.userData.workpieceId === part.id);
    assert(group, 'Process workpiece must become visible');
    const geometry = group.children[0].geometry;
    const waitFrames = async count => { for (let index = 0; index < count; index++) await new Promise(requestAnimationFrame); };
    await waitFrames(8);
    cubeRenders = 0;
    let traversals = 0;
    const originalTraverse = mainScene.traverse;
    mainScene.traverse = function(callback) { traversals++; return originalTraverse.call(this, callback); };
    await waitFrames(15);
    assert(cubeRenders <= 7, 'Static view cube should reuse its render');
    assert(traversals === 0, 'Cached collision overlay should not traverse the scene every frame');
    const steadyTraversals = traversals;
    viewport.setProcess({ ...process, workpieces: [{ ...part, position: [2, 2, 0] }] });
    assert(root.children.find(child => child.userData.workpieceId === part.id).children[0].geometry === geometry, 'Playback must reuse workpiece geometry');
    viewport.setProcessJointValues(new Map([[instance.id, { handling_x_1: 1, handling_y_1: 1, handling_z_1: 0.3 }]]));
    await waitFrames(10);
    assert(traversals > 0, 'Collision topology must refresh after workpiece changes');
    assert(group.position.x === 2 && group.position.y === 2, 'Moved workpiece pose must reach the viewport');
    viewport.setProcessMode(false);
    await waitFrames(2);
    return { result: 'PASS', checks: ['deferred process geometry', 'reused placement geometry', 'cached collision topology', 'collision invalidation', 'view cube render reuse'], steadyTraversals, cubeDrawCalls: cubeRenders };
  } finally {
    viewport?.dispose();
    container.remove();
    THREE.Scene.prototype.add = originalAdd;
    for (const [name, original] of originalDraws) WebGL2RenderingContext.prototype[name] = original;
  }
}

const chrome = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const baseUrl = process.env.SCENE_URL || 'http://localhost:5174';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-performance-'));
const browser = spawn(chrome, ['--headless=new', '--disable-gpu-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
let socket;
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome startup timed out')), 20000);
    browser.once('error', error => { clearTimeout(timer); reject(error); });
    browser.stderr.on('data', data => {
      const match = String(data).match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  const address = new URL(endpoint);
  const tabs = await (await fetch(`http://${address.host}/json/list`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let nextId = 0;
  const pending = new Map();
  const errors = [];
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
    if (message.id && pending.has(message.id)) {
      const callbacks = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(callbacks.timer);
      if (message.error) callbacks.reject(new Error(message.error.message));
      else callbacks.resolve(message.result);
    }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 60000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await call('Runtime.enable');
  await call('Page.navigate', { url: baseUrl });
  await new Promise(resolve => setTimeout(resolve, 2000));
  const evaluation = await call('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: `(${inspectViewport.toString()})()` });
  if (evaluation.exceptionDetails) throw new Error(JSON.stringify(evaluation.exceptionDetails));
  console.log(JSON.stringify(evaluation.result.value));
  await call('Page.navigate', { url: `${baseUrl}/test/handling-gantry.html` });
  const deadline = Date.now() + 60000;
  let finished = false;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const result = await call('Runtime.evaluate', { expression: '({ status: document.body?.dataset.result, text: document.querySelector("#result")?.textContent })', returnByValue: true });
    const state = result.result.value;
    if (!state.status) continue;
    console.log(JSON.stringify(state));
    if (state.status !== 'pass') process.exitCode = 1;
    finished = true;
    break;
  }
  if (!finished) throw new Error('Browser planning regression timed out');
  if (errors.length) throw new Error(JSON.stringify(errors));
} finally {
  socket?.close();
  browser.kill();
}
