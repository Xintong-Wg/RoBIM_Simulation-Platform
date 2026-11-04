import { simplifySource } from './simplifyGeometry.js';

self.onmessage = async event => {
  try {
    const { sources, percentage } = event.data;
    const results = [];
    for (const [index, source] of sources.entries()) {
      results.push(await simplifySource(source, percentage));
      self.postMessage({ progress: index + 1, total: sources.length });
    }
    self.postMessage({ results }, results.map(result => result.indices.buffer));
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
