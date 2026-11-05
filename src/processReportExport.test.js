import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { createProcessReportXlsx, processReportFileName } from './processReportExport.js';

test('exports a formatted, filterable report with typed counts and timestamps', async () => {
  const scene = {
    name: '小站 & 测试',
    process: {
      tasks: [{ id: 'task-2', name: '任务 2', workpieceIds: ['part-1'] }],
      workpieces: [{ id: 'part-1', name: '板材.dxf' }],
      operations: [{ id: 'op-1', taskId: 'task-2', workpieceId: 'part-1', name: '上料搬运' }],
    },
  };
  const generatedAt = Date.UTC(2026, 10, 4, 8, 0, 0);
  const entries = [
    { section: '仿真场景', level: 'info', message: '已检查 1 台机器人。' },
    { section: '可达性验证', level: 'success', operationId: 'op-1', message: '任务「任务 2」 / 工件「板材.dxf」 / 工序「上料搬运」：6 个点位通过。' },
    { section: '碰撞与干涉', level: 'error', operationId: 'op-1', message: '=未发现碰撞，实际仍需检查 <STL> & 轨迹。' },
  ];
  const zip = await JSZip.loadAsync(await createProcessReportXlsx(scene, entries, generatedAt));
  assert.ok(zip.file('xl/workbook.xml'));
  assert.ok(zip.file('xl/styles.xml'));
  const xml = await zip.file('xl/worksheets/sheet1.xml').async('string');
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  assert.equal(document.getElementsByTagName('parsererror').length, 0);
  assert.match(xml, /<autoFilter ref="A6:H9"\/>/);
  assert.match(xml, /<pane ySplit="6"/);
  assert.match(xml, /<c r="B4" s="5"><v>3<\/v><\/c>/);
  assert.match(xml, /<c r="D4" s="10"><v>1<\/v><\/c>/);
  assert.match(xml, /<c r="H4" s="12"><v>1<\/v><\/c>/);
  assert.match(xml, /<c r="F2" s="13"><v>\d+(?:\.\d+)?<\/v><\/c>/);
  assert.match(xml, /<c r="D8"[^>]*>.*任务 2.*<\/c>/);
  assert.match(xml, /<c r="G8"[^>]*>.*6 个点位通过。.*<\/c>/);
  assert.doesNotMatch(xml, /<c r="G8"[^>]*>.*任务「任务 2」/);
  assert.match(xml, /<c r="G9"[^>]*t="inlineStr".*=未发现碰撞，实际仍需检查 &lt;STL&gt; &amp; 轨迹。/);
});

test('sanitizes Excel report file names', () => {
  assert.equal(processReportFileName('场景/一:测试', Date.UTC(2026, 10, 4, 8)), '场景_一_测试_工艺仿真报告_20261104_160000.xlsx');
});
