import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { emptyProcess } from '../src/processSimulation.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'robim-workflow-ui-'));
const output = path.resolve(projectRoot, process.env.WORKFLOW_QA_OUTPUT || 'resources/backups/workflow-library-qa');
const port = Number(process.env.WORKFLOW_QA_PORT || 4187);
const origin = `http://127.0.0.1:${port}`;
const python = process.env.PYTHON || path.join(projectRoot, '.venv', 'Scripts', 'python.exe');
const chrome = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
fs.mkdirSync(path.join(temporary, 'scenes'), { recursive: true });
fs.mkdirSync(path.join(temporary, 'workflows'), { recursive: true });
fs.mkdirSync(output, { recursive: true });
const parts = ['a', 'b', 'c'].map((id, index) => ({ id, name: `测试零件 ${id}`, position: [index * .2, 0, 0], rotation: [0, 0, 0], thickness: .01, size: [.1, .1], contours: [] }));
const source = { id: 'current', name: '当前验证场景', description: '', updatedAt: '2026-12-08T10:00:00.000Z', instances: [], process: { ...emptyProcess(), tasks: [{ id: 'task-a', name: '任务 A', workpieceIds: ['a'] }, { id: 'task-b', name: '任务 B', workpieceIds: ['b', 'c'] }], workpieces: parts } };
const target = { ...structuredClone(source), id: 'other', name: '另一仿真场景', updatedAt: '2026-12-07T10:00:00.000Z' };
const legacy = { id: 'legacy', name: '原有切割流程', version: 7, loopWorkpieces: false, nodes: [{ id: 'cut', type: 'workflow', position: { x: 100, y: 100 }, data: { type: 'cutting', label: '切割', name: '切割', parameters: { safeHeightMm: 100 } } }], edges: [] };
for (const scene of [source, target]) fs.writeFileSync(path.join(temporary, 'scenes', `${scene.id}.json`), JSON.stringify(scene));
fs.writeFileSync(path.join(temporary, 'workflows', 'legacy.json'), JSON.stringify(legacy));
const backend = spawn(python, ['-m', 'uvicorn', 'server.app:app', '--host', '127.0.0.1', '--port', String(port)], { cwd: projectRoot, env: { ...process.env, SCENE_LIBRARY_PATH: temporary, SCENE_SKIP_SEED: '1' }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
let backendLog = '';
backend.stderr.on('data', chunk => { backendLog += chunk; });
let browser;
let socket;
const errors = [];
const results = [];
const record = message => { results.push(message); console.log(message); };
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const api = async (url, options) => {
  const response = await fetch(`${origin}${url}`, options);
  assert.equal(response.ok, true, `${url}: ${response.status} ${await response.clone().text()}`);
  return response.status === 204 ? null : response.json();
};

try {
  const deadline = Date.now() + 30000;
  while (true) {
    try { await api('/api/bootstrap'); break; } catch (error) { if (Date.now() >= deadline || backend.exitCode !== null) throw new Error(`${error.message}\n${backendLog}`); await delay(200); }
  }
  browser = spawn(chrome, ['--headless=new', '--disable-gpu-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${path.join(temporary, 'chrome')}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  const endpoint = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('浏览器启动超时')), 30000);
    browser.once('error', reject);
    browser.stderr.on('data', data => { const match = String(data).match(/DevTools listening on (ws:\/\/[^\s]+)/); if (match) { clearTimeout(timeout); resolve(match[1]); } });
  });
  const tabs = await (await fetch(`http://${new URL(endpoint).host}/json/list`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject, timeout } = pending.get(message.id); pending.delete(message.id); clearTimeout(timeout);
      if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
    }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`CDP 超时：${method}`)); }, 30000);
    pending.set(id, { resolve, reject, timeout }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async expression => {
    const limit = Date.now() + 20000;
    while (!(await evaluate(expression))) { if (Date.now() >= limit) throw new Error(`等待界面超时：${expression}\n${await evaluate('document.body.innerText')}`); await delay(120); }
  };
  const click = async (text, selector = 'button') => {
    await waitFor(`[...document.querySelectorAll(${JSON.stringify(selector)})].some(button => button.getClientRects().length && button.textContent.trim() === ${JSON.stringify(text)} && !button.disabled)`);
    await evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].find(button => button.getClientRects().length && button.textContent.trim() === ${JSON.stringify(text)} && !button.disabled).click()`);
  };
  const input = (label, value) => evaluate(`(() => { const field=document.querySelector('[aria-label=${JSON.stringify(label)}]'); if (!field) throw new Error('缺少字段'); Object.getOwnPropertyDescriptor(field.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype,'value').set.call(field, ${JSON.stringify(value)}); field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', {bubbles:true})); })()`);
  const screenshot = async name => { const result = await call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(output, `${name}.png`), Buffer.from(result.data, 'base64')); };
  await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: origin });
  await waitFor("document.querySelector('.scene-heading input')?.value === '当前验证场景'");
  await click('工艺仿真', '.workspace-tabs button');
  await evaluate("[...document.querySelectorAll('.process-tree-label')].find(button => button.textContent.includes('任务 B')).click()");
  await click('工艺配置', '.workspace-tabs button');
  await waitFor("document.querySelector('.workflow-canvas-caption')?.textContent.includes('原有切割流程')");
  await evaluate("[...document.querySelectorAll('[role=tab]')].find(button => button.textContent.includes('流程库')).click()");
  assert.equal(await evaluate("document.querySelector('.workflow-toolbar') === null && document.querySelector('.workflow-targets') === null"), true);
  record('PASS 管理操作已迁至左侧流程库，旧模板 v7 自动迁移');

  await click('新建文件夹');
  await input('文件夹名称', '钢结构产品线');
  await click('保存', '[role=dialog] button');
  await waitFor("!document.querySelector('[role=dialog]')");
  await click('钢结构产品线', '.workflow-tree-label');
  await click('新建文件夹');
  assert.equal(await evaluate("document.querySelector('[aria-label=上级文件夹]').selectedOptions[0].textContent"), '钢结构产品线');
  await input('文件夹名称', '桁架双机器人');
  await click('保存', '[role=dialog] button');
  await waitFor("!document.querySelector('[role=dialog]')");
  const folder = (await api('/api/workflow-library')).folders.find(item => item.name === '桁架双机器人');
  await input('流程分类文件夹', folder.id);
  await input('流程名称', '桁架切割验证');
  await click('保存新版本');
  await waitFor("document.querySelector('.workflow-detail-heading')?.textContent.includes('v8')");
  assert.equal((await api('/api/workflows/legacy/versions/7')).name, '原有切割流程');
  assert.equal((await api('/api/workflow-library/index')).workflows[0].indexPath, '钢结构产品线/桁架双机器人/桁架切割验证');
  await screenshot('01-library-tree');
  record('PASS 多级分类、保存新版本和不可变历史版本');

  await click('下发');
  await waitFor("document.querySelector('[aria-label=仿真场景]')?.disabled === false");
  assert.equal(await evaluate("document.querySelector('[aria-label=仿真场景]').value"), 'current');
  assert.equal(await evaluate("document.querySelector('[aria-label=仿真任务]').value"), 'task-b');
  assert.equal(await evaluate("document.querySelectorAll('.workflow-part-list input:checked').length"), 2);
  await screenshot('02-dispatch-defaults');
  await click('清空', '[role=dialog] button');
  assert.equal(await evaluate("[...document.querySelectorAll('[role=dialog] button')].find(button=>button.textContent.includes('确认下发')).disabled"), true);
  await click('全选', '[role=dialog] button');
  await click('确认下发（2 个工件）', '[role=dialog] button');
  await waitFor("!document.querySelector('[role=dialog]')");
  let saved = (await api('/api/bootstrap')).scenes.find(item => item.id === 'current');
  assert.deepEqual(saved.process.operations.map(operation => operation.workpieceId).sort(), ['b', 'c']);
  assert.equal(saved.process.workflowDeployments.at(-1).version, 8);
  record('PASS 下发默认当前场景、当前任务、全部工件，结果持久化');

  await click('下发');
  await waitFor("document.querySelector('[aria-label=仿真场景]')?.disabled === false");
  await input('仿真场景', 'other');
  assert.equal(await evaluate("document.querySelector('[aria-label=仿真任务]').value"), 'task-a');
  assert.equal(await evaluate("document.querySelectorAll('.workflow-part-list input:checked').length"), 1);
  await click('确认下发（1 个工件）', '[role=dialog] button');
  await waitFor("!document.querySelector('[role=dialog]')");
  saved = (await api('/api/bootstrap')).scenes.find(item => item.id === 'other');
  assert.deepEqual(saved.process.operations.map(operation => operation.workpieceId), ['a']);
  assert.equal(await evaluate("document.querySelector('.scene-heading strong').textContent"), '当前验证场景');
  record('PASS 跨场景下发并保存，当前场景保持选中');

  await evaluate("[...document.querySelectorAll('.workflow-tree-version')].find(button => button.textContent.includes('v7')).click()");
  await waitFor("document.querySelector('.workflow-detail-heading')?.textContent.includes('v7')");
  await input('流程名称', '修改中的历史版本');
  await evaluate("[...document.querySelectorAll('.workflow-tree-version')].find(button => button.textContent.includes('v8')).click()");
  await waitFor("document.querySelector('[role=dialog]')?.textContent.includes('保留当前流程修改')");
  await click('取消', '[role=dialog] button');
  assert.equal(await evaluate("document.querySelector('[aria-label=流程名称]').value"), '修改中的历史版本');
  await click('工艺仿真', '.workspace-tabs button');
  await click('工艺配置', '.workspace-tabs button');
  await waitFor("document.querySelector('.workflow-canvas-caption')?.textContent.includes('修改中的历史版本')");
  await evaluate("[...document.querySelectorAll('[role=tab]')].find(button => button.textContent.includes('流程库')).click()");
  await click('保存新版本');
  await waitFor("document.querySelector('.workflow-detail-heading')?.textContent.includes('v9')");
  assert.equal((await api('/api/workflows/legacy/versions/9')).basedOnVersion, 7);
  record('PASS 历史版本编辑另存新版本，未保存保护及切换工作区恢复草稿');

  await click('从仿真载入');
  await waitFor("document.querySelector('[aria-label=仿真场景]')?.disabled === false");
  await click('载入为新流程', '[role=dialog] button');
  await waitFor("document.querySelector('.workflow-detail-heading')?.textContent.includes('新流程草稿')");
  await input('流程名称', '仿真回收流程');
  await click('保存流程');
  await waitFor("document.querySelector('.workflow-detail-heading')?.textContent.includes('v1')");
  record('PASS 从仿真回收工艺并另存独立流程');
  assert.deepEqual(errors, []);
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await screenshot('03-library-1280');
  await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await screenshot('04-library-mobile');
  record('PASS 无浏览器运行异常，已保存桌面及窄屏截图');
  fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ passed: results, errors, temporary }, null, 2));
  console.log(JSON.stringify({ result: 'PASS', output }));
} catch (error) {
  fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify({ error: error.stack, errors, results, temporary, backendLog }, null, 2));
  throw error;
} finally {
  socket?.close();
  browser?.kill();
  backend.kill();
}
