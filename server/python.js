import fs from 'node:fs';
import path from 'node:path';

export function projectPython(appRoot) {
  if (process.env.PYTHON) return process.env.PYTHON;
  const candidates = process.platform === 'win32'
    ? [path.join(appRoot, '.venv', 'Scripts', 'python.exe'), path.join(appRoot, 'venv', 'Scripts', 'python.exe')]
    : [path.join(appRoot, '.venv', 'bin', 'python'), path.join(appRoot, 'venv', 'bin', 'python')];
  const python = candidates.find(candidate => fs.existsSync(candidate));
  if (!python) throw new Error('未找到项目 Python 环境。请先用 Python 3.10+ 创建 .venv，再运行 .venv 中的 python -m pip install -r server/requirements.txt。');
  return python;
}
