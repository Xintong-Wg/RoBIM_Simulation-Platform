import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const chrome = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jinchengxin-browser-'));
const browser = spawn(chrome, ['--headless=new', '--disable-gpu-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
let socket;
try {
  const endpoint = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('浏览器启动超时')), 30000);
    browser.once('error', reject);
    browser.stderr.on('data', data => {
      const match = String(data).match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  const address = new URL(endpoint);
  const tabs = await (await fetch(`http://${address.host}/json/list`)).json();
  socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    if (message.id && pending.has(message.id)) {
      const callbacks = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) callbacks.reject(new Error(message.error.message));
      else callbacks.resolve(message.result);
    }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const sourceIndex = process.argv.indexOf('--source');
  const source = sourceIndex >= 0 ? process.argv[sourceIndex + 1] : null;
  const parameters = new URLSearchParams({ full: '1', ...(source ? { source } : {}) });
  await call('Page.navigate', { url: `http://localhost:5174/test/jinchengxin.html?${parameters}` });
  let previous = '';
  const deadline = Date.now() + 15 * 60 * 1000;
  while (Date.now() < deadline) {
    const evaluation = await call('Runtime.evaluate', { expression: '({ status: document.body?.dataset.result, results: window.jinchengxinValidation || [] })', returnByValue: true });
    const state = evaluation.result.value;
    const latest = state?.results?.at(-1);
    const message = latest && JSON.stringify(latest);
    if (message && message !== previous) { console.log(message); previous = message; }
    if (state?.status) {
      const reportPath = path.resolve(`resources/backups/jinchengxin-${source ? 'original' : 'latest'}-validation.json`);
      fs.writeFileSync(reportPath, JSON.stringify(state, null, 2));
      console.log(JSON.stringify({ status: state.status, passed: state.results.filter(item => item.result === 'PASS').length, reportPath }));
      if (state.status !== 'pass') process.exitCode = 1;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  if (Date.now() >= deadline) throw new Error('场景验证超时');
} finally {
  socket?.close();
  browser.kill();
}
