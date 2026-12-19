import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareFrontend, preparePython } from './prepare.js';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 4174);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须是 1–65535 的整数。');
const python = preparePython(appRoot);
prepareFrontend(appRoot, { build: true });
if (process.argv.includes('--prepare')) process.exit(0);

const url = `http://localhost:${port}`;
const apiUrl = `${url}/api/health`;
async function apiResponse() {
  try {
    return await fetch(apiUrl, { signal: AbortSignal.timeout(1000) });
  } catch {
    return null;
  }
}

if (await apiResponse()) throw new Error(`端口已在提供 HTTP 服务：${url}`);
const host = process.env.ROBIM_PACKAGED === '1' ? '127.0.0.1' : '0.0.0.0';
const child = spawn(python, ['-m', 'uvicorn', 'server.app:app', '--host', host, '--port', String(port)], { cwd: appRoot, stdio: 'inherit' });
child.on('error', error => { console.error(`无法启动 Python 后端（${python}）：${error.message}`); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));

const deadline = Date.now() + 30000;
while (child.pid && child.exitCode === null && child.signalCode === null) {
  const response = await apiResponse();
  if (response?.ok && child.exitCode === null && child.signalCode === null) {
    await response.body?.cancel();
    console.log(`平台已就绪，访问 ${url}`);
    if (process.argv.includes('--open')) {
      const command = process.platform === 'win32' ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
      const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
      const browser = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
      browser.on('error', () => console.warn(`无法自动打开浏览器。请访问 ${url}`));
      browser.unref();
    }
    break;
  }
  if (Date.now() >= deadline) {
    child.kill();
    throw new Error(`平台未在 30 秒内就绪：${apiUrl}`);
  }
  await delay(250);
}
