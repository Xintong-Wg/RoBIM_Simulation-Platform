import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const windows = process.platform === 'win32';
const venvPython = windows ? 'Scripts/python.exe' : 'bin/python';
const viteEntry = 'node_modules/vite/bin/vite.js';

function probe(root, [command, ...args], code) {
  return spawnSync(command, [...args, '-c', code], {
    cwd: root, stdio: 'ignore', windowsHide: true, timeout: 15000,
  }).status === 0;
}

function run(root, command, args, action) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) {
    throw new Error(`${action}失败（${result.error?.message ?? result.signal ?? result.status}）。`);
  }
}

function preparePython(root) {
  const lock = path.join(root, 'tools/python-requirements.lock');
  const locked = existsSync(lock);
  const minimum = locked ? 13 : 10;
  const supported = `import sys; raise SystemExit(sys.version_info < (3, ${minimum}))`;
  const cutting = path.join(root, 'cutting_library');
  const ready = 'import fastapi, uvicorn, python_multipart, ezdxf, robim_cutting';
  if (process.env.PYTHON) {
    const override = process.env.PYTHON;
    if (probe(root, [override], ready)) return override;
    throw new Error('PYTHON 指定的环境无法运行平台。取消该设置可自动配置项目 .venv。');
  }

  const venv = path.join(root, '.venv');
  const local = path.join(venv, venvPython);
  const legacy = path.join(root, 'venv', venvPython);
  if (probe(root, [local], ready)) return local;
  if (probe(root, [legacy], ready)) return legacy;

  if (!probe(root, [local], supported)) {
    const candidates = [['python'], ['python3']];
    if (windows) candidates.push(['py', `-3.${minimum}`], ['py', '-3']);
    const base = candidates.find(candidate => probe(root, candidate, supported));
    if (!base) throw new Error(`未找到 Python 3.${minimum}+。安装 Python 后重新启动即可自动配置项目环境。`);
    const [command, ...args] = base;
    console.log('正在配置项目 Python 环境 .venv…');
    run(root, command, [...args, '-m', 'venv', venv], '创建或修复 Python 环境');
  }

  console.log('正在安装项目 Python 依赖…');
  const requirements = locked ? lock : path.join(root, 'server/requirements.txt');
  run(root, local, ['-m', 'pip', 'install', '-r', requirements, cutting], '安装 Python 依赖');
  if (!probe(root, [local], ready)) throw new Error('已安装的项目 Python 依赖无法导入。');
  return local;
}

function npm(root, args, action) {
  if (windows) run(root, 'cmd.exe', ['/d', '/c', 'npm.cmd', ...args], action);
  else run(root, 'npm', args, action);
}

export function prepareFrontend(root, { build = false } = {}) {
  if (build && existsSync(path.join(root, 'dist/index.html')) && existsSync(path.join(root, 'dist/assets'))) return;
  if (!existsSync(path.join(root, viteEntry))) {
    console.log('正在安装前端依赖…');
    npm(root, ['ci', '--include=dev'], '安装前端依赖');
  }
  if (build) npm(root, ['run', 'build'], '构建前端');
}

export { preparePython };
