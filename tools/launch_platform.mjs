import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const env = {
  ...process.env,
  SCENE_SKIP_SEED: process.env.SCENE_SKIP_SEED || '1',
  SCENE_LIBRARY_PATH: process.env.SCENE_LIBRARY_PATH || fileURLToPath(new URL('../resources', import.meta.url)),
};
const args = ['server/start.js'];
if (process.argv.includes('--prepare')) args.push('--prepare');
else if (!process.argv.includes('--no-open')) args.push('--open');
const child = spawn(process.execPath, args, { cwd, env, stdio: 'inherit' });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
