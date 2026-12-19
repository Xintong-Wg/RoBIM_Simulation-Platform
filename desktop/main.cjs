const { app, BrowserWindow, dialog, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const APP_ID = 'com.robim.simulation.platform';
const PORT = Number(process.env.ROBIM_PORT || 4174);
const HOST = '127.0.0.1';
const URL = `http://${HOST}:${PORT}`;
const HEALTH_URL = `${URL}/api/health`;

let backend;
let mainWindow;
let stopping = false;

app.setAppUserModelId(APP_ID);

function runtimeRoot() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'platform')
    : path.resolve(__dirname, '..');
}

function dataRoot() {
  if (process.env.ROBIM_DATA_DIR) return path.resolve(process.env.ROBIM_DATA_DIR);
  if (!app.isPackaged) return path.join(runtimeRoot(), 'resources');
  const base = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'RoBIM Simulation Platform')
    : app.getPath('userData');
  return path.join(base, 'data');
}

function pythonPath(root) {
  const packaged = process.platform === 'win32'
    ? path.join(root, '.venv', 'Scripts', 'python.exe')
    : path.join(root, '.venv', 'bin', 'python');
  if (fs.existsSync(packaged)) return packaged;
  return process.env.PYTHON || (process.platform === 'win32' ? 'python.exe' : 'python3');
}

function copySeedIfNeeded(root) {
  if (!app.isPackaged) return dataRoot();
  const target = dataRoot();
  const marker = path.join(target, '.robim-data-initialized');
  if (fs.existsSync(marker)) return target;
  const seed = path.join(root, 'resources-seed');
  fs.mkdirSync(target, { recursive: true });
  if (fs.existsSync(seed)) {
    fs.cpSync(seed, target, { recursive: true, force: false, errorOnExist: false });
  }
  fs.writeFileSync(marker, JSON.stringify({ schemaVersion: 1, initializedAt: new Date().toISOString() }, null, 2));
  return target;
}

function waitForHealth(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (Date.now() >= deadline) return reject(new Error(`平台服务未在 ${timeoutMs / 1000} 秒内就绪。`));
      const request = http.get(HEALTH_URL, response => {
        response.resume();
        if (response.statusCode === 200) return resolve();
        setTimeout(poll, 250);
      });
      request.on('error', () => setTimeout(poll, 250));
      request.setTimeout(1000, () => request.destroy());
    };
    poll();
  });
}

function startBackend(root, data) {
  const script = path.join(root, 'server', 'start.js');
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    PORT: String(PORT),
    PYTHON: pythonPath(root),
    SCENE_LIBRARY_PATH: data,
    SCENE_SKIP_SEED: '1',
    ROBIM_PACKAGED: app.isPackaged ? '1' : '0',
  };
  backend = spawn(process.execPath, [script, '--no-open'], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  backend.stdout.on('data', chunk => process.stdout.write(`[RoBIM] ${chunk}`));
  backend.stderr.on('data', chunk => process.stderr.write(`[RoBIM] ${chunk}`));
  backend.on('error', error => console.error('RoBIM backend error:', error));
  backend.on('exit', (code, signal) => {
    if (!stopping && code !== 0) console.error(`RoBIM backend exited: ${code ?? signal}`);
  });
}

async function createWindow() {
  const root = runtimeRoot();
  const data = copySeedIfNeeded(root);
  startBackend(root, data);
  await waitForHealth();

  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#f4f6f7',
    icon: fs.existsSync(path.join(root, 'branding', 'robim-simulation-logo.png'))
      ? path.join(root, 'branding', 'robim-simulation-logo.png')
      : path.join(root, 'public', 'brand', 'robim-simulation-logo.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  await mainWindow.loadURL(URL);
}

function stopBackend() {
  stopping = true;
  if (!backend || backend.killed) return;
  backend.kill();
  setTimeout(() => backend && !backend.killed && backend.kill('SIGKILL'), 2500).unref();
}

app.whenReady().then(async () => {
  try {
    await createWindow();
  } catch (error) {
    console.error(error);
    dialog.showErrorBox('RoBIM 平台启动失败', `${error.message}\n\n请确认安装包包含 Python 运行时，或在开发模式安装 Python 3.13+。`);
    app.quit();
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', stopBackend);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(URL)) shell.openExternal(url);
    return { action: 'deny' };
  });
});





