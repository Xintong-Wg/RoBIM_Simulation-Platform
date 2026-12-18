import { applyProcessUpdate } from './processSimulation.js';

// A placement draft is independent of saved process data until confirmed.
export function workpiecePlacementDraft(scene, id, position) {
  const part = scene.process?.workpieces.find(item => item.id === id);
  if (!part || !Array.isArray(position) || position.length !== 3 || !position.every(Number.isFinite)) return null;
  if (position.every((value, axis) => Math.abs(value - part.position[axis]) < 1e-8)) return null;
  return { sceneId: scene.id, id, name: part.name, originalPosition: [...part.position], position: [...position] };
}

export function confirmWorkpiecePlacement(scene, draft) {
  if (!draft || scene.id !== draft.sceneId) return scene;
  const part = scene.process?.workpieces.find(item => item.id === draft.id);
  if (!part || !part.position.every((value, axis) => value === draft.originalPosition[axis])) return scene;
  return { ...scene, process: applyProcessUpdate(scene.process, { workpieces: scene.process.workpieces.map(item => item.id === draft.id ? { ...item, position: [...draft.position] } : item) }) };
}
