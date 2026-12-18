export const cycleTimeGroups = [
  { id: 'camera', label: '虚拟相机' },
  { id: 'loading', label: '上料搬运' },
  { id: 'unloading', label: '下料搬运' },
  { id: 'scan', label: '线扫模拟' },
  { id: 'cutting', label: '切割' },
  { id: 'process', label: '加工' },
  { id: 'other', label: '其他工序' },
  { id: 'parallel', label: '并行工序' },
  { id: 'idle', label: '工序间等待' },
];

function operationGroup(operation) {
  if (operation.type === 'handling') {
    if (operation.handlingType === 'unloading' || operation.destinationType === 'unloading') return 'unloading';
    if (operation.handlingType === 'loading' || operation.destinationType === 'placement') return 'loading';
    return 'other';
  }
  if (operation.type === 'camera') return 'camera';
  // Imported workflows can reuse the cutting strategy for a named scan operation.
  if (operation.type === 'cutting') return /^\s*线扫/.test(operation.name || '') ? 'scan' : 'cutting';
  return ['waiting', 'home'].includes(operation.type) ? 'other' : 'process';
}

const emptyTimes = () => Object.fromEntries(cycleTimeGroups.map(({ id }) => [id, 0]));

export function workpieceCycleTimes(workpiece) {
  const table = emptyTimes();
  const chart = emptyTimes();
  const events = [];
  for (const row of workpiece.rows) {
    const group = operationGroup(row.operation);
    const scheduled = row.startSeconds != null && row.endSeconds != null;
    table[group] += scheduled ? row.endSeconds - row.startSeconds : row.durationSeconds;
    if (scheduled && row.endSeconds > row.startSeconds) {
      events.push([row.startSeconds, group, 1], [row.endSeconds, group, -1]);
    }
  }

  // Count each interval once even when multiple operations run together.
  if (workpiece.complete && workpiece.durationSeconds != null) {
    let previous = workpiece.startSeconds;
    let count = 0;
    const active = emptyTimes();
    const sortedEvents = events.sort((first, second) => first[0] - second[0]);
    for (let index = 0; index < sortedEvents.length;) {
      const time = sortedEvents[index][0];
      const segment = count > 1 ? 'parallel' : count === 1 ? Object.keys(active).find(key => active[key] > 0) : 'idle';
      if (segment) chart[segment] += time - previous;
      while (index < sortedEvents.length && sortedEvents[index][0] === time) {
        const [, group, delta] = sortedEvents[index];
        active[group] += delta;
        count += delta;
        index += 1;
      }
      previous = time;
    }
    if (workpiece.endSeconds > previous) chart.idle += workpiece.endSeconds - previous;
    table.idle = chart.idle;
  } else {
    table.idle = null;
  }
  return { ...workpiece, table, chart, total: workpiece.complete ? workpiece.durationSeconds : null };
}

export function summarizeCycleTimes(rows) {
  const summary = { name: '任务总节拍', table: emptyTimes(), chart: emptyTimes(), total: null };
  for (const row of rows) {
    if (row.total == null) continue;
    summary.total = (summary.total ?? 0) + row.total;
    for (const { id } of cycleTimeGroups) {
      summary.table[id] += row.table[id];
      summary.chart[id] += row.chart[id];
    }
  }
  return summary;
}
