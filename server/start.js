import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectPython } from './python.js';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const python = projectPython(appRoot);
const port = String(process.env.PORT || 4174);
const child = spawn(python, ['-m', 'uvicorn', 'server.app:app', '--host', '0.0.0.0', '--port', port], { cwd: appRoot, stdio: 'inherit' });
child.on('error', error => { console.error(`无法启动 Python 后端（${python}）：${error.message}`); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
