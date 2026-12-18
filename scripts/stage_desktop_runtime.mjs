import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stage = path.join(repo, 'packaging', 'platform-runtime');
const includeDemo = process.env.ROBIM_INCLUDE_DEMO_RESOURCES === '1';
const includeSkillArchives = process.env.ROBIM_INCLUDE_SKILL_ARCHIVES === '1';
const includePython = process.env.ROBIM_INCLUDE_PYTHON !== '0';

function rel(value) { return path.relative(repo, value).replaceAll('\\', '/'); }
function exists(name) { return fs.existsSync(path.join(repo, name)); }
function copy(sourceName, targetName = sourceName, options = {}) {
  const source = path.join(repo, sourceName);
  if (!fs.existsSync(source)) return false;
  const target = path.join(stage, targetName);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(source, target, { recursive: true, force: true, filter: options.filter || (() => true) });
  return true;
}

const expectedParent = path.resolve(repo, 'packaging');
if (path.dirname(path.resolve(stage)) !== expectedParent) throw new Error(`Refusing unexpected stage path: ${stage}`);
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });

for (const file of ['package-lock.json', 'README.md', 'PRODUCT_OVERVIEW.md']) copy(file);
const runtimeFilter = source => {
  const relative = rel(source);
  if (/\.(test|spec)\.(?:js|mjs|cjs)$/i.test(relative)) return false;
  if (relative.includes('/__pycache__/') || relative.includes('/.venv/')) return false;
  return true;
};
for (const dir of ['server', 'cutting_library', 'dist']) copy(dir, dir, { filter: runtimeFilter });
for (const file of ['assetGroups.js', 'markerZone.js', 'parametricGantry.js', 'parametricHandlingGantry.js', 'parametricRail.js']) copy(file);
copy('public/brand/robim-simulation-logo.png', 'branding/robim-simulation-logo.png');

const skillFilter = source => {
  const relative = rel(source);
  if (relative.includes('/__pycache__/') || relative.includes('/.venv/') || relative.includes('/.runtime/')) return false;
  if (!includeSkillArchives && /\.(zip|7z)$/i.test(relative)) return false;
  return true;
};
copy('skills/robim-process-platform', 'skills/robim-process-platform', { filter: skillFilter });

const seed = path.join(stage, 'resources-seed');
fs.mkdirSync(seed, { recursive: true });
if (includeDemo && exists('resources')) {
  const dataFilter = source => {
    const relative = rel(source);
    const parts = relative.split('/');
    if (parts[0] !== 'resources') return true;
    if (parts.some(part => ['.runtime', '.uploads', 'upload-smoke', 'backups', 'exports', 'sources'].includes(part))) return false;
    if (/\.log$/i.test(relative) || parts.includes('tmp')) return false;
    return true;
  };
  copy('resources', 'resources-seed', { filter: dataFilter });
} else {
  for (const file of ['asset-groups.json', 'assets.json', 'deleted-assets.json']) if (exists(`resources/${file}`)) copy(`resources/${file}`, `resources-seed/${file}`);
  for (const dir of ['scenes', 'workflows', 'packages']) if (exists(`resources/${dir}`)) copy(`resources/${dir}`, `resources-seed/${dir}`);
}

if (includePython && exists('.venv')) copy('.venv');
const packageJson = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
const manifest = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  platformVersion: packageJson.version,
  skillPath: 'skills/robim-process-platform',
  dataPath: 'resources-seed',
  bundledPython: includePython && exists('.venv'),
  demoResources: includeDemo,
  skillArchives: includeSkillArchives,
  note: 'Runtime code is read-only; mutable scenes, packages, exports and workflows live in the per-user data directory.',
};
fs.writeFileSync(path.join(stage, 'runtime-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Staged RoBIM desktop runtime at ${stage}`);
console.log(`Bundled Python: ${manifest.bundledPython ? 'yes' : 'no'}`);
console.log(`Demo resources: ${manifest.demoResources ? 'yes' : 'no'}`);
console.log(`Skill archives: ${manifest.skillArchives ? 'yes' : 'no'}`);

