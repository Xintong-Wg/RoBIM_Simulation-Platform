import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareFrontend, preparePython } from './prepare.js';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apiPort = Number(process.env.PORT || 4174);
const apiUrl = `http://localhost:${apiPort}/api/bootstrap`;
let backend;
let vite;
let backendError;
prepareFrontend(appRoot);

async function apiReady() {
  try {
    const response = await fetch(apiUrl, { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return false;
    const data = await response.json();
    return data.backend === 'python' && Array.isArray(data.assets) && Array.isArray(data.scenes);
  } catch {
    return false;
  }
}

function stop() {
  vite?.kill();
  backend?.kill();
}

process.on('SIGINT', () => { stop(); process.exit(130); });
process.on('SIGTERM', () => { stop(); process.exit(143); });
process.on('exit', stop);

if (!(await apiReady())) {
  backend = spawn(preparePython(appRoot), ['-m', 'uvicorn', 'server.app:app', '--host', '0.0.0.0', '--port', String(apiPort)], { cwd: appRoot, stdio: 'inherit' });
  backend.on('error', error => { backendError = error; });
  const deadline = Date.now() + 30000;
  while (!(await apiReady())) {
    if (backendError) throw backendError;
    if (backend.exitCode !== null || backend.signalCode !== null) throw new Error(`API 服务退出：${backend.exitCode ?? backend.signalCode}`);
    if (Date.now() >= deadline) throw new Error(`API 服务未在 30 秒内就绪：${apiUrl}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
} else {
  console.log(`复用已运行的 API 服务：${apiUrl}`);
}

vite = spawn(process.execPath, [path.join(appRoot, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '0.0.0.0', '--open'], { cwd: appRoot, stdio: 'inherit' });
vite.on('error', error => { console.error(error); stop(); process.exitCode = 1; });
vite.on('exit', (code, signal) => {
  backend?.kill();
  process.exitCode = code ?? (signal ? 1 : 0);
});
