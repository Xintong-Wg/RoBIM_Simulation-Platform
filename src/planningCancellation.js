export function throwIfPlanningAborted(signal) {
  if (signal?.aborted) throw new DOMException('已取消路径仿真', 'AbortError');
}

// Yield to the browser so button clicks and Esc can abort CPU-bound planning.
export function planningCheckpoint(signal, intervalMs = 32) {
  let lastYield = performance.now();
  return async () => {
    throwIfPlanningAborted(signal);
    if (performance.now() - lastYield >= intervalMs) {
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYield = performance.now();
      throwIfPlanningAborted(signal);
    }
  };
}
