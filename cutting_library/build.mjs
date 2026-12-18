import { readFile, mkdir, writeFile } from 'node:fs/promises';
const root = new URL('./', import.meta.url);
await mkdir(new URL('dist/', root), { recursive: true });
const files = ['path_planning.js', 'solid_geometry.js'];
const sources = await Promise.all(files.map(file => readFile(new URL(`bevel_cutting/${file}`, root), 'utf8')));
await writeFile(new URL('dist/algorithms.js', root), '// Generated from bevel_cutting. Run npm run build; edit the original algorithms.\n'
  + sources.map(source => source.replace(/^if \(typeof module[^\n]+$/gm, '')).join('\n')
  + '\nexport { ProcessPlanning, buildBevelSolid };\n');
console.log('Built @robim/cutting-library (path planning + bevel solid).');
