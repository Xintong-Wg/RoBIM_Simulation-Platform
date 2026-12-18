import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { loadInstalledProcessPackages, resetPluginLoaderForTests } from './pluginLoader.js';
import { getProcessStrategy } from './processStrategyRegistry.js';

const PLUGIN = {
  register({ registerProcessStrategy, THREE: injected }) {
    assert.equal(injected, THREE);
    registerProcessStrategy({
      type: 'welding',
      label: '焊接',
      defaults: { zone: '焊接区', pointSpeedMmS: 15 },
      parameters: [{ key: 'wireMm', label: '干伸长度', default: 12 }],
      generate: (operation, workpiece) => [{ kind: 'weld', position: [...workpiece.position] }],
    });
  },
};

test('pluginLoader dynamically registers compatible ESM process packages without rebuilding master', async () => {
  resetPluginLoaderForTests();
  const packages = [
    { id: 'team.welding', kind: 'process-package', version: '1.0.0', status: 'compatible' },
    { id: 'team.future', kind: 'process-package', version: '2.0.0', status: 'incompatible', reasons: ['需要平台契约 v2'] },
  ];
  const requestedUrls = [];
  const result = await loadInstalledProcessPackages({
    fetchImpl: async url => ({ ok: true, json: async () => packages }),
    importModule: async url => { requestedUrls.push(url); return PLUGIN; },
  });
  assert.equal(result.loaded.length, 1);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.errors.length, 0);
  assert.ok(requestedUrls[0].includes('/api/packages/process-package/team.welding/module'));
  const strategy = getProcessStrategy('welding');
  assert.equal(strategy.label, '焊接');
  assert.deepEqual(strategy.generate({}, { position: [0.1, 0.2, 0.3] }), [{ kind: 'weld', position: [0.1, 0.2, 0.3] }]);

  const cached = await loadInstalledProcessPackages({
    fetchImpl: async () => ({ ok: true, json: async () => packages }),
    importModule: async () => { throw new Error('should use cache'); },
  });
  assert.equal(cached.loaded[0].cached, true);
});

test('pluginLoader isolates broken packages and reports errors without throwing', async () => {
  resetPluginLoaderForTests();
  const packages = [{ id: 'team.broken', kind: 'process-package', version: '1.0.0', status: 'compatible' }];
  const result = await loadInstalledProcessPackages({
    fetchImpl: async () => ({ ok: true, json: async () => packages }),
    importModule: async () => ({ register: () => { throw new Error('bad syntax'); } }),
  });
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].error, /bad syntax/);
});
