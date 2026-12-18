import * as THREE from 'three';
import { getProcessStrategy, registerProcessStrategy } from './processStrategyRegistry.js';

const loadedVersions = new Map();

export async function loadInstalledProcessPackages({
  fetchImpl = fetch,
  importModule = url => import(/* @vite-ignore */ url),
  register = registerProcessStrategy,
  three = THREE,
} = {}) {
  const response = await fetchImpl('/api/packages');
  if (!response.ok) throw new Error(`读取资源包列表失败: HTTP ${response.status}`);
  const packages = await response.json();
  const loaded = [];
  const skipped = [];
  const errors = [];
  for (const item of packages.filter(entry => entry.kind === 'process-package')) {
    if (item.status !== 'compatible') {
      skipped.push({ id: item.id, status: item.status, reasons: item.reasons || [] });
      continue;
    }
    if (loadedVersions.get(item.id) === item.version) {
      loaded.push({ id: item.id, version: item.version, cached: true });
      continue;
    }
    try {
      const moduleUrl = `/api/packages/${encodeURIComponent(item.kind)}/${encodeURIComponent(item.id)}/module?v=${encodeURIComponent(item.version)}`;
      const plugin = await importModule(moduleUrl);
      if (typeof plugin.register !== 'function') throw new Error('工艺包入口必须导出 register({ registerProcessStrategy, THREE })');
      const registrations = [];
      plugin.register({
        THREE: three,
        registerProcessStrategy: definition => {
          const type = definition.type;
          const existing = getProcessStrategy(type);
          if (existing && !loadedVersions.has(item.id)) {
            throw new Error(`工艺类型 ${type} 已被内置策略或其他包占用`);
          }
          registrations.push(register(definition, { replace: loadedVersions.has(item.id) }));
        },
      });
      if (!registrations.length) throw new Error('工艺包未注册任何策略');
      loadedVersions.set(item.id, item.version);
      loaded.push({ id: item.id, version: item.version, types: registrations.map(entry => entry.type) });
    } catch (error) {
      errors.push({ id: item.id, version: item.version, error: error.message });
    }
  }
  return { loaded, skipped, errors };
}

export function resetPluginLoaderForTests() {
  loadedVersions.clear();
}
