import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCycleTimes, workpieceCycleTimes } from './cycleTimeDisplay.js';

test('合并并行工序的图表时间，表格保留工序各自耗时', () => {
  const result = workpieceCycleTimes({
    id: 'part-1',
    name: '工件 A',
    complete: true,
    startSeconds: 0,
    endSeconds: 12,
    durationSeconds: 12,
    rows: [
      { operation: { type: 'handling', handlingType: 'loading' }, startSeconds: 0, endSeconds: 4, durationSeconds: 4 },
      { operation: { type: 'cutting' }, startSeconds: 3, endSeconds: 8, durationSeconds: 5 },
      { operation: { type: 'handling', handlingType: 'unloading' }, startSeconds: 8, endSeconds: 12, durationSeconds: 4 },
    ],
  });

  assert.equal(result.table.loading, 4);
  assert.equal(result.table.cutting, 5);
  assert.equal(result.table.unloading, 4);
  assert.equal(result.chart.loading, 3);
  assert.equal(result.chart.parallel, 1);
  assert.equal(result.chart.cutting, 4);
  assert.equal(result.chart.unloading, 4);
  assert.equal(Object.values(result.chart).reduce((sum, value) => sum + value, 0), 12);
});

test('未完成工件保留可统计工序并隐藏总等待', () => {
  const result = workpieceCycleTimes({
    id: 'part-2',
    name: '工件 B',
    complete: false,
    durationSeconds: null,
    rows: [{ operation: { type: 'camera' }, durationSeconds: 2, startSeconds: null, endSeconds: null }],
  });

  assert.equal(result.table.camera, 2);
  assert.equal(result.table.idle, null);
  assert.equal(result.total, null);
});

test('任务总节拍逐件求和，保持线扫模拟独立并略过未完整排程工件', () => {
  const complete = (name, startSeconds, endSeconds) => workpieceCycleTimes({
    complete: true, startSeconds, endSeconds, durationSeconds: endSeconds - startSeconds,
    rows: [{ operation: { type: 'cutting', name }, startSeconds, endSeconds }],
  });
  const incomplete = workpieceCycleTimes({ complete: false, rows: [{ operation: { type: 'cutting' }, durationSeconds: 60 }] });
  const summary = summarizeCycleTimes([complete('线扫（切割路径模拟）', 0, 10), complete('切割', 5, 25), incomplete]);
  assert.equal(summary.total, 30);
  assert.equal(summary.table.scan, 10);
  assert.equal(summary.table.cutting, 20);
  assert.equal(Object.values(summary.chart).reduce((sum, current) => sum + current, 0), 30);
  assert.equal(summarizeCycleTimes([incomplete]).total, null);
});
