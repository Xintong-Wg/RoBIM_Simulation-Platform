import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import JSZip from 'jszip';
import { ensureRobotBaseSnap, exportScene, normalizeUrdfSource, readJoints, readLinks, readUrdfSystems, replaceStepReferences, safeName } from './urdf.js';
import { RAIL_ASSET_ID, railJoints, railSnapPoints } from '../parametricRail.js';
import { GANTRY_ASSET_ID, GANTRY_MESHES, gantryJoints, gantrySnapPoints } from '../parametricGantry.js';
import { HANDLING_GANTRY_ASSET_ID, handlingGantryAsset } from '../parametricHandlingGantry.js';
import { MARKER_ASSET_ID, markerAsset } from '../markerZone.js';
import { assetGroups, defaultAssetGroup } from '../assetGroups.js';

const app = express();
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resourceRoot = path.resolve(process.env.SCENE_LIBRARY_PATH || path.join(appRoot, 'resources'));
const assetsRoot = path.join(resourceRoot, 'assets');
const scenesRoot = path.join(resourceRoot, 'scenes');
const exportsRoot = path.join(resourceRoot, 'exports');
const uploadsRoot = path.join(resourceRoot, '.uploads');
const maxUploadBytes = 2 * 1024 * 1024 * 1024;
const snapPickTolerancePx = Math.max(4, Math.min(64, Number(process.env.SNAP_PICK_TOLERANCE_PX) || 18));
for (const directory of [assetsRoot, scenesRoot, exportsRoot, uploadsRoot]) fs.mkdirSync(directory, { recursive: true });

const catalogPath = path.join(resourceRoot, 'assets.json');
const assetGroupsPath = path.join(resourceRoot, 'asset-groups.json');
const deletedAssetsPath = path.join(resourceRoot, 'deleted-assets.json');
const readAssetGroups = () => fs.existsSync(assetGroupsPath) ? JSON.parse(fs.readFileSync(assetGroupsPath, 'utf8')) : {};
const saveAssetGroups = groups => fs.writeFileSync(assetGroupsPath, JSON.stringify(groups, null, 2));
const readCatalog = () => {
  const groups = readAssetGroups();
  return [markerAsset, ...(fs.existsSync(catalogPath) ? JSON.parse(fs.readFileSync(catalogPath, 'utf8')).filter(asset => asset.id !== MARKER_ASSET_ID) : [])]
    .map(asset => ({ ...asset, group: assetGroups.some(item => item.id === groups[asset.id]) ? groups[asset.id] : defaultAssetGroup(asset) }));
};
const saveCatalog = assets => fs.writeFileSync(catalogPath, JSON.stringify(assets.filter(asset => asset.id !== MARKER_ASSET_ID).map(({ group, ...asset }) => asset), null, 2));
const readDeletedAssets = () => fs.existsSync(deletedAssetsPath) ? JSON.parse(fs.readFileSync(deletedAssetsPath, 'utf8')) : [];
const isDeletedAsset = id => readDeletedAssets().includes(id);
const scenePath = id => path.join(scenesRoot, `${safeName(id)}.json`);
const readScenes = () => fs.readdirSync(scenesRoot).filter(name => name.endsWith('.json')).map(name => JSON.parse(fs.readFileSync(path.join(scenesRoot, name), 'utf8')));
let cadPython;
function getCadPython() {
  if (cadPython) return cadPython;
  const configured = process.env.CAD_PYTHON;
  const candidates = configured ? [configured] : [
    'python',
    'python3',
    path.join(process.env.ProgramData || 'C:\\ProgramData', 'miniconda3', 'python.exe'),
    path.join(process.env.USERPROFILE || '', 'miniconda3', 'python.exe'),
    path.join(process.env.USERPROFILE || '', 'anaconda3', 'python.exe'),
  ];
  for (const candidate of candidates) {
    const result = spawnSync(candidate, ['-c', 'import cadquery'], { stdio: 'ignore', timeout: 15000 });
    if (result.status === 0) {
      cadPython = candidate;
      console.log(`STEP 转换器 Python：${candidate}`);
      return candidate;
    }
  }
  throw new Error(configured ? `CAD_PYTHON 指定的解释器无法导入 cadquery：${configured}` : '未找到可导入 cadquery 的 Python；请安装 cadquery 或设置 CAD_PYTHON');
}
function runPython(script, args, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(getCadPython(), [path.join(appRoot, 'server', script), ...args], { stdio: ['ignore', 'pipe', 'pipe'], signal });
    let stderr = '';
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; child.kill(); }, 30 * 60 * 1000);
    child.stdout.on('data', chunk => { process.stdout.write(chunk); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-8000); });
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('close', code => {
      clearTimeout(timeout);
      if (code === 0) resolve();
      else reject(new Error(timedOut ? '模型处理超过 30 分钟，请检查模型或提高服务器资源' : stderr.trim() || `模型处理进程退出：${code}`));
    });
  });
}
async function convertStep(source, target, signal) {
  await runPython('convert_step.py', [source, target], signal);
  if (!fs.existsSync(target)) throw new Error('STEP 转换未生成 STL');
  const fullBytes = fs.statSync(target).size;
  if (fullBytes <= 300 * 1024 * 1024) return { previewSimplified: false };
  const preview = `${target}.preview.stl`;
  try {
    console.log(`STL ${Math.round(fullBytes / 1024 / 1024)} MB，开始分块生成轻量预览`);
    await runPython('simplify_large_stl.py', [target, preview], signal);
    if (!fs.existsSync(preview) || fs.statSync(preview).size > 300 * 1024 * 1024) throw new Error('轻量预览未能缩至 300 MB 以下');
    fs.rmSync(target);
    fs.renameSync(preview, target);
    return { previewSimplified: true };
  } finally {
    fs.rmSync(preview, { force: true });
  }
}
const safeUploadName = value => path.basename(value).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '') || 'file';

function seedRgv() {
  if (isDeletedAsset('rgv-2-axis') || readCatalog().some(asset => asset.id === 'rgv-2-axis')) return;
  const sourceRoot = path.resolve(appRoot, '..', 'rgv_description');
  if (!fs.existsSync(path.join(sourceRoot, 'urdf', 'rgv.urdf'))) return;
  const destination = path.join(assetsRoot, 'rgv-2-axis');
  fs.mkdirSync(destination, { recursive: true });
  const files = ['rgv.urdf', 'rgv_rail.stl', 'rgv_carriage.stl', 'rgv_transfer.stl'];
  fs.copyFileSync(path.join(sourceRoot, 'urdf', 'rgv.urdf'), path.join(destination, files[0]));
  for (const name of files.slice(1)) fs.copyFileSync(path.join(sourceRoot, 'meshes', name), path.join(destination, name));
  saveCatalog([...readCatalog(), { id: 'rgv-2-axis', name: 'RGV 双轴总成', urdf: 'rgv.urdf', files, unit: 'mm', joints: readJoints(fs.readFileSync(path.join(destination, 'rgv.urdf'), 'utf8')), metadata: { defaultColor: '#8b98a2', states: { idle: '#8b98a2', running: '#e99022', fault: '#dd5555' }, snapPoints: [{ id: 'rail-end', name: '地轨零位', position: [4.91, 14.245, 0.27], rotation: [0, 0, 0] }] } }]);
}
function seedRgvRail() {
  if (isDeletedAsset('rgv-rail-2') || readCatalog().some(asset => asset.id === 'rgv-rail-2')) return;
  const source = path.resolve(appRoot, '..', 'rgv_description', 'meshes', 'rgv_rail.stl');
  if (!fs.existsSync(source)) return;
  const destination = path.join(assetsRoot, 'rgv-rail-2');
  fs.mkdirSync(destination, { recursive: true });
  fs.copyFileSync(source, path.join(destination, 'rgv_rail.stl'));
  saveCatalog([...readCatalog(), { id: 'rgv-rail-2', name: 'RGV 地轨', urdf: null, files: ['rgv_rail.stl'], unit: 'mm', joints: [], metadata: { defaultColor: '#727d84', snapPoints: [] } }]);
}
function seedAbb() {
  if (isDeletedAsset('abb-irb4600-40-255') || readCatalog().some(asset => asset.id === 'abb-irb4600-40-255')) return;
  const sourceRoot = path.resolve(appRoot, '..', 'abb_irb4600_description');
  const urdfSource = path.join(sourceRoot, 'urdf', 'irb4600_40_255.urdf');
  if (!fs.existsSync(urdfSource)) return;
  const destination = path.join(assetsRoot, 'abb-irb4600-40-255');
  fs.mkdirSync(destination, { recursive: true });
  const meshFiles = fs.readdirSync(path.join(sourceRoot, 'meshes')).filter(name => /\.stl$/i.test(name));
  const stepFiles = fs.readdirSync(path.join(sourceRoot, 'step')).filter(name => /\.(step|stp)$/i.test(name));
  fs.copyFileSync(urdfSource, path.join(destination, 'irb4600_40_255.urdf'));
  for (const name of meshFiles) fs.copyFileSync(path.join(sourceRoot, 'meshes', name), path.join(destination, name));
  for (const name of stepFiles) fs.copyFileSync(path.join(sourceRoot, 'step', name), path.join(destination, name));
  const files = ['irb4600_40_255.urdf', ...meshFiles, ...stepFiles];
  const metadata = { defaultColor: '#e56b24', states: { idle: '#e56b24', running: '#f19a24', fault: '#c94343' }, snapPoints: [{ id: 'base-mount', name: '底座中心', position: [0, 0, 0], rotation: [0, 0, 0] }, { id: 'flange', name: '法兰中心', link: 'flange', position: [0, 0, 0], rotation: [0, 0, 0] }] };
  saveCatalog([...readCatalog(), { id: 'abb-irb4600-40-255', name: 'ABB IRB 4600-40/2.55', urdf: 'irb4600_40_255.urdf', files, unit: 'mm', joints: readJoints(fs.readFileSync(urdfSource, 'utf8')), metadata }]);
}
function seedAbb6740() {
  if (isDeletedAsset('abb-irb6740-310-280') || readCatalog().some(asset => asset.id === 'abb-irb6740-310-280')) return;
  const sourceRoot = path.resolve(appRoot, '..', 'abb_irb6740_description');
  const urdfSource = path.join(sourceRoot, 'urdf', 'irb6740_310_280.urdf');
  if (!fs.existsSync(urdfSource)) return;
  const destination = path.join(assetsRoot, 'abb-irb6740-310-280');
  fs.mkdirSync(destination, { recursive: true });
  const meshFiles = fs.readdirSync(path.join(sourceRoot, 'meshes')).filter(name => /\.stl$/i.test(name));
  const stepFiles = fs.readdirSync(path.join(sourceRoot, 'step')).filter(name => /\.(step|stp)$/i.test(name));
  fs.copyFileSync(urdfSource, path.join(destination, 'irb6740_310_280.urdf'));
  for (const name of meshFiles) fs.copyFileSync(path.join(sourceRoot, 'meshes', name), path.join(destination, name));
  for (const name of stepFiles) fs.copyFileSync(path.join(sourceRoot, 'step', name), path.join(destination, name));
  const files = ['irb6740_310_280.urdf', ...meshFiles, ...stepFiles];
  const metadata = { defaultColor: '#e56b24', states: { idle: '#e56b24', running: '#f19a24', fault: '#c94343' }, snapPoints: [{ id: 'base-mount', name: '底座中心', position: [0, 0, 0], rotation: [0, 0, 0] }, { id: 'flange', name: '法兰中心', link: 'flange', position: [0, 0, 0], rotation: [0, 0, 0] }] };
  saveCatalog([...readCatalog(), { id: 'abb-irb6740-310-280', name: 'ABB IRB 6740-310/2.80', urdf: 'irb6740_310_280.urdf', files, unit: 'mm', joints: readJoints(fs.readFileSync(urdfSource, 'utf8')), metadata }]);
}
function seedParametricRail() {
  if (isDeletedAsset(RAIL_ASSET_ID) || readCatalog().some(asset => asset.id === RAIL_ASSET_ID)) return;
  saveCatalog([...readCatalog(), {
    id: RAIL_ASSET_ID,
    name: '参数化地轨',
    kind: 'parametric-rail',
    urdf: null,
    files: [],
    unit: 'm',
    joints: railJoints(),
    metadata: { defaultColor: '#687781', snapPoints: railSnapPoints() },
  }]);
}
function seedParametricGantry() {
  if (isDeletedAsset(GANTRY_ASSET_ID) || readCatalog().some(asset => asset.id === GANTRY_ASSET_ID)) return;
  const source = 'D:\\大界\\project\\【坡口切割】招商\\场景搭建\\龙门\\web_urdf_龙门';
  if (!Object.values(GANTRY_MESHES).every(name => fs.existsSync(path.join(source, name)))) return;
  const destination = path.join(assetsRoot, GANTRY_ASSET_ID);
  fs.mkdirSync(destination, { recursive: true });
  for (const name of Object.values(GANTRY_MESHES)) fs.copyFileSync(path.join(source, name), path.join(destination, name));
  saveCatalog([...readCatalog(), { id: GANTRY_ASSET_ID, name: '参数化龙门导轨', kind: 'parametric-gantry', urdf: null, files: Object.values(GANTRY_MESHES), unit: 'mm', joints: gantryJoints(), links: ['gantry_base', 'gantry_carriage', 'gantry_slider'], metadata: { defaultColor: '#89939e', snapPoints: gantrySnapPoints() } }]);
}
if (process.env.SCENE_SKIP_SEED !== '1') {
  seedRgv();
  seedRgvRail();
  seedAbb();
  seedAbb6740();
  seedParametricRail();
  seedParametricGantry();
  if (!isDeletedAsset(HANDLING_GANTRY_ASSET_ID) && !readCatalog().some(asset => asset.id === HANDLING_GANTRY_ASSET_ID)) saveCatalog([...readCatalog(), handlingGantryAsset()]);
}
const catalog = readCatalog();
let catalogChanged = false;
for (const asset of catalog) {
  if (asset.urdf && !asset.joints) {
    asset.joints = readJoints(fs.readFileSync(path.join(assetsRoot, asset.id, asset.urdf), 'utf8'));
    catalogChanged = true;
  }
  if (asset.urdf && !asset.links) {
    asset.links = readLinks(fs.readFileSync(path.join(assetsRoot, asset.id, asset.urdf), 'utf8'));
    catalogChanged = true;
  }
  if (asset.urdf && asset.urdfSystems?.version !== 1) {
    asset.urdfSystems = readUrdfSystems(fs.readFileSync(path.join(assetsRoot, asset.id, asset.urdf), 'utf8'));
    catalogChanged = true;
  }
  if (ensureRobotBaseSnap(asset)) catalogChanged = true;
  if (['abb-irb4600-40-255', 'abb-irb6740-310-280'].includes(asset.id)) {
    const flange = asset.metadata?.snapPoints?.find(point => point.id === 'flange');
    if (flange && !flange.link) {
      flange.link = 'flange';
      flange.position = [0, 0, 0];
      catalogChanged = true;
    }
  }
}
if (catalogChanged) {
  saveCatalog(catalog);
}

app.use(express.json({ limit: '32mb' }));
const upload = multer({
  storage: multer.diskStorage({ destination: uploadsRoot, filename: (_request, file, callback) => callback(null, `${crypto.randomUUID()}${path.extname(file.originalname)}`) }),
  limits: { fileSize: maxUploadBytes, files: 100 },
});

app.get('/api/bootstrap', (_request, response) => response.json({ assets: readCatalog(), scenes: readScenes(), libraryPath: resourceRoot, assetPath: assetsRoot, projectPath: scenesRoot, snapPickTolerancePx }));

app.post('/api/assets', upload.array('files', 100), async (request, response, next) => {
  let directory;
  try {
    if (!request.files?.length) throw new Error('请选择 URDF、STL、STEP 或 JSON 文件');
    const id = `asset-${crypto.randomUUID().slice(0, 8)}`;
    directory = path.join(assetsRoot, id);
    fs.mkdirSync(directory);
    const files = [];
    const replacements = new Map();
    let previewSimplified = false;
    for (const file of request.files) {
      const name = safeUploadName(Buffer.from(file.originalname, 'latin1').toString('utf8'));
      if (files.includes(name)) throw new Error(`文件名重复：${name}`);
      fs.renameSync(file.path, path.join(directory, name));
      files.push(name);
    }
    for (const name of [...files]) {
      if (!/\.(step|stp)$/i.test(name)) continue;
      const generatedName = `${path.parse(name).name}.stl`;
      if (files.includes(generatedName)) throw new Error(`STEP 转换目标与已有文件重名：${generatedName}`);
      try {
        const conversion = await convertStep(path.join(directory, name), path.join(directory, generatedName));
        previewSimplified ||= conversion.previewSimplified;
      }
      catch (error) { throw new Error(`STEP 转换失败：${name}。${error.message}`); }
      files.push(generatedName);
      replacements.set(name.toLowerCase(), generatedName);
    }
    const urdf = files.find(name => name.toLowerCase().endsWith('.urdf')) || null;
    const meshFiles = files.filter(name => /\.stl$/i.test(name));
    if (!urdf && !meshFiles.length) throw new Error('至少需要一个 URDF 或网格文件');
    const metadataFile = files.find(name => name.toLowerCase().endsWith('.json'));
    const metadata = metadataFile ? JSON.parse(fs.readFileSync(path.join(directory, metadataFile), 'utf8')) : {};
    if (urdf && replacements.size) {
      const original = fs.readFileSync(path.join(directory, urdf), 'utf8');
      fs.writeFileSync(path.join(directory, `${urdf}.source`), original);
      files.push(`${urdf}.source`);
      fs.writeFileSync(path.join(directory, urdf), replaceStepReferences(original, replacements));
    }
    const originalUrdfSource = urdf ? fs.readFileSync(path.join(directory, urdf), 'utf8') : null;
    const urdfSource = originalUrdfSource === null ? null : normalizeUrdfSource(originalUrdfSource);
    if (urdfSource !== originalUrdfSource) fs.writeFileSync(path.join(directory, urdf), urdfSource);
    const joints = urdfSource ? readJoints(urdfSource) : [];
    const links = urdfSource ? readLinks(urdfSource) : ['body'];
    const urdfSystems = urdfSource ? readUrdfSystems(urdfSource) : null;
    const asset = { id, name: String(request.body.name || urdf || meshFiles[0]).slice(0, 100), urdf, files, unit: request.body.unit === 'm' ? 'm' : 'mm', joints, links, urdfSystems, metadata, previewSimplified };
    ensureRobotBaseSnap(asset);
    asset.group = defaultAssetGroup(asset);
    saveCatalog([...readCatalog(), asset]);
    response.status(201).json(asset);
  } catch (error) {
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
    next(error);
  } finally {
    for (const file of request.files || []) fs.rmSync(file.path, { force: true });
  }
});

app.post('/api/simplify/convert-step', upload.single('file'), async (request, response, next) => {
  const source = request.file?.path;
  const target = path.join(uploadsRoot, `${crypto.randomUUID()}.stl`);
  const cleanup = () => {
    if (source) fs.rmSync(source, { force: true });
    fs.rmSync(target, { force: true });
  };
  const abort = new AbortController();
  response.on('close', () => { if (!response.writableEnded) abort.abort(); });
  try {
    if (!source || !/\.(step|stp)$/i.test(request.file.originalname)) throw new Error('请选择 STEP 或 STP 文件');
    const conversion = await convertStep(source, target, abort.signal);
    if (response.destroyed) { cleanup(); return; }
    if (conversion.previewSimplified) response.set('X-Preview-Simplified', '1');
    response.type('model/stl').sendFile(target, { dotfiles: 'allow' }, error => {
      cleanup();
      if (error && !response.headersSent) next(error);
    });
  } catch (error) {
    cleanup();
    if (!response.destroyed) next(new Error(`STEP 转换失败：${error.message}`));
  }
});

app.get('/api/assets/:id/files/:name', (request, response) => {
  const asset = readCatalog().find(item => item.id === request.params.id);
  if (!asset || !asset.files.includes(request.params.name)) return response.sendStatus(404);
  response.sendFile(path.join(assetsRoot, asset.id, request.params.name));
});

app.patch('/api/assets/:id/group', (request, response, next) => {
  try {
    const asset = readCatalog().find(item => item.id === request.params.id);
    if (!asset) return response.sendStatus(404);
    const group = request.body?.group;
    if (!assetGroups.some(item => item.id === group)) return response.status(400).json({ error: '无效的资源分组' });
    const groups = readAssetGroups();
    if (group === defaultAssetGroup(asset)) delete groups[asset.id];
    else groups[asset.id] = group;
    saveAssetGroups(groups);
    response.json({ ...asset, group });
  } catch (error) { next(error); }
});

app.delete('/api/assets/:id', (request, response, next) => {
  try {
    const assets = readCatalog();
    const asset = assets.find(item => item.id === request.params.id);
    if (!asset) return response.sendStatus(404);
    if (asset.id === MARKER_ASSET_ID) return response.status(400).json({ error: '内置标记组件不可删除' });
    const usedBy = readScenes().find(scene => scene.instances?.some(instance => instance.assetId === asset.id));
    if (usedBy) return response.status(409).json({ error: `资源仍被项目「${usedBy.name}」使用，请先移除相关组件或项目` });
    const directory = path.resolve(assetsRoot, asset.id);
    if (!directory.startsWith(`${assetsRoot}${path.sep}`)) throw new Error('无效的资源路径');
    if (fs.existsSync(directory)) fs.rmSync(directory, { recursive: true });
    saveCatalog(assets.filter(item => item.id !== asset.id));
    const groups = readAssetGroups();
    delete groups[asset.id];
    saveAssetGroups(groups);
    const deleted = readDeletedAssets();
    if (!deleted.includes(asset.id)) fs.writeFileSync(deletedAssetsPath, JSON.stringify([...deleted, asset.id], null, 2));
    response.sendStatus(204);
  } catch (error) { next(error); }
});

app.put('/api/scenes/:id', (request, response, next) => {
  try {
    const scene = request.body;
    if (!scene || scene.id !== request.params.id || !Array.isArray(scene.instances)) throw new Error('场景数据格式错误');
    scene.name = typeof scene.name === 'string' ? scene.name.trim() : '';
    scene.description = typeof scene.description === 'string' ? scene.description.trim() : '';
    if (!scene.name || scene.name.length > 100 || scene.description.length > 1000) throw new Error('项目名称或描述长度无效');
    scene.updatedAt = new Date().toISOString();
    fs.writeFileSync(scenePath(scene.id), JSON.stringify(scene, null, 2));
    response.json(scene);
  } catch (error) { next(error); }
});

app.delete('/api/scenes/:id', (request, response) => {
  const target = scenePath(request.params.id);
  if (!fs.existsSync(target)) return response.sendStatus(404);
  fs.unlinkSync(target);
  response.sendStatus(204);
});

app.post('/api/export/:id', async (request, response, next) => {
  try {
    if (!fs.existsSync(scenePath(request.params.id))) return response.sendStatus(404);
    const scene = JSON.parse(fs.readFileSync(scenePath(request.params.id), 'utf8'));
    const name = `${safeName(scene.name)}-${Date.now()}`;
    const directory = path.join(exportsRoot, name);
    fs.mkdirSync(path.join(directory, 'urdf'), { recursive: true });
    fs.mkdirSync(path.join(directory, 'meshes'), { recursive: true });
    exportScene(scene, readCatalog(), resourceRoot, directory);
    fs.writeFileSync(path.join(directory, 'scene.json'), JSON.stringify({ scene, assets: readCatalog().filter(asset => scene.instances.some(instance => instance.assetId === asset.id)) }, null, 2));
    const zip = new JSZip();
    for (const subdirectory of ['urdf', 'meshes']) {
      for (const file of fs.readdirSync(path.join(directory, subdirectory))) {
        zip.file(`scene_export/${subdirectory}/${file}`, fs.readFileSync(path.join(directory, subdirectory, file)));
      }
    }
    for (const file of ['package.xml', 'CMakeLists.txt', 'scene.json', 'initial_joint_states.json']) zip.file(`scene_export/${file}`, fs.readFileSync(path.join(directory, file)));
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 3 } });
    fs.writeFileSync(path.join(exportsRoot, `${name}.zip`), buffer);
    response.json({ downloadUrl: `/api/exports/${encodeURIComponent(name)}` });
  } catch (error) { next(error); }
});

app.get('/api/exports/:name', (request, response) => {
  const name = request.params.name;
  if (safeName(name) !== name) return response.sendStatus(404);
  const file = path.join(exportsRoot, `${name}.zip`);
  if (!fs.existsSync(file)) return response.sendStatus(404);
  response.download(file, `${name}.zip`);
});

app.use(express.static(path.join(appRoot, 'dist')));
app.get('/{*splat}', (_request, response) => response.sendFile(path.join(appRoot, 'dist', 'index.html')));
app.use((error, _request, response, _next) => {
  if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') return response.status(413).json({ error: '单个文件超过 2 GB 上传限制' });
  response.status(400).json({ error: error.message });
});
const port = Number(process.env.PORT || 4174);
app.listen(port, () => console.log(`Scene builder: http://localhost:${port} | library: ${resourceRoot}`));
