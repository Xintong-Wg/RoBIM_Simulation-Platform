import JSZip from 'jszip';
import { operationLogContext } from './processReport.js';

const xmlText = value => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const textCell = (ref, value, style = 0) => `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
const numberCell = (ref, value, style = 0) => `<c r="${ref}" s="${style}"><v>${Number(value) || 0}</v></c>`;
const excelDate = timestamp => (Number(timestamp) + 8 * 3600000) / 86400000 + 25569;
const row = (index, cells, height) => `<row r="${index}"${height ? ` ht="${height}" customHeight="1"` : ''}>${cells.join('')}</row>`;
const sheetColumns = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const statusName = { info: '信息', success: '通过', warning: '警告', error: '异常' };
const statusStyle = { info: 9, success: 10, warning: 11, error: 12 };

function entryContext(scene, entry) {
  const operation = scene.process?.operations?.find(item => item.id === entry.operationId);
  if (operation) {
    const context = operationLogContext(scene.process, operation);
    const names = context.label.match(/^任务「(.+?)」 \/ 工件「(.+?)」 \/ 工序「(.+?)」$/);
    if (names) return { names: names.slice(1), label: context.label };
  }
  const task = scene.process?.tasks?.find(item => item.id === entry.taskId);
  const workpiece = scene.process?.workpieces?.find(item => item.id === entry.workpieceId);
  return { names: [task?.name || '', workpiece?.name || '', operation?.name || ''], label: '' };
}

export function processReportFileName(sceneName, timestamp = Date.now()) {
  const date = new Date(timestamp + 8 * 3600000).toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
  const safeName = String(sceneName || '未命名项目').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim().slice(0, 60) || '未命名项目';
  return `${safeName}_工艺仿真报告_${date}.xlsx`;
}

export async function createProcessReportXlsx(scene, entries, generatedAt = Date.now()) {
  const counts = { success: 0, warning: 0, error: 0 };
  entries.forEach(entry => { if (entry.level in counts) counts[entry.level]++; });
  const rows = [
    row(1, sheetColumns.map((column, index) => textCell(`${column}1`, index ? '' : '工艺仿真报告', 1)), 31),
    row(2, [textCell('A2', '项目', 2), textCell('B2', scene.name || '未命名项目', 3), textCell('E2', '生成时间（北京时间）', 2), numberCell('F2', excelDate(generatedAt), 13)], 25),
    row(3, [], 9),
    row(4, [textCell('A4', '检查项', 4), numberCell('B4', entries.length, 5), textCell('C4', '通过', 4), numberCell('D4', counts.success, 10), textCell('E4', '警告', 4), numberCell('F4', counts.warning, 11), textCell('G4', '异常', 4), numberCell('H4', counts.error, 12)], 28),
    row(5, [], 10),
    row(6, ['序号', '检查模块', '结果', '任务', '工件', '工序', '检查结论', '记录时间'].map((label, index) => textCell(`${sheetColumns[index]}6`, label, 6)), 26),
  ];
  entries.forEach((entry, index) => {
    const rowNumber = index + 7;
    const { names: [task, workpiece, operation], label } = entryContext(scene, entry);
    const fullMessage = String(entry.message || '');
    const message = label && fullMessage.startsWith(`${label}：`) ? fullMessage.slice(label.length + 1) : fullMessage;
    const lineCount = Math.max(
      Math.ceil([...message].reduce((width, character) => width + (character.charCodeAt(0) > 255 ? 2 : 1), 0) / 75),
      Math.ceil([...workpiece].reduce((width, character) => width + (character.charCodeAt(0) > 255 ? 2 : 1), 0) / 25),
      Math.ceil([...task].reduce((width, character) => width + (character.charCodeAt(0) > 255 ? 2 : 1), 0) / 18),
      Math.ceil([...operation].reduce((width, character) => width + (character.charCodeAt(0) > 255 ? 2 : 1), 0) / 18),
    );
    const height = Math.min(240, Math.max(24, lineCount * 15 + 7));
    rows.push(row(rowNumber, [
      numberCell(`A${rowNumber}`, index + 1, 7),
      textCell(`B${rowNumber}`, entry.section, 7),
      textCell(`C${rowNumber}`, statusName[entry.level] || entry.level || '信息', statusStyle[entry.level] || 9),
      textCell(`D${rowNumber}`, task, 8),
      textCell(`E${rowNumber}`, workpiece, 8),
      textCell(`F${rowNumber}`, operation, 8),
      textCell(`G${rowNumber}`, message, 8),
      numberCell(`H${rowNumber}`, excelDate(entry.timestamp || generatedAt), 13),
    ], height));
  });
  const lastRow = Math.max(7, entries.length + 6);
  const worksheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0"><pane ySplit="6" topLeftCell="A7" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>${[7, 16, 11, 19, 27, 19, 86, 21].map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')}</cols><sheetData>${rows.join('')}</sheetData><mergeCells count="3"><mergeCell ref="A1:H1"/><mergeCell ref="B2:D2"/><mergeCell ref="F2:H2"/></mergeCells><autoFilter ref="A6:H${lastRow}"/><pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts><fonts count="5"><font><sz val="10"/><name val="Aptos"/><color rgb="FF243442"/></font><font><b/><sz val="16"/><name val="Aptos"/><color rgb="FFFFFFFF"/></font><font><b/><sz val="10"/><name val="Aptos"/><color rgb="FF334155"/></font><font><b/><sz val="10"/><name val="Aptos"/><color rgb="FFFFFFFF"/></font><font><b/><sz val="10"/><name val="Aptos"/><color rgb="FF172554"/></font></fonts><fills count="7"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF17324D"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEFF4F8"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8F5EE"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF3D9"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFDE8E7"/></patternFill></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="hair"><color rgb="FFDCE5EC"/></bottom><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="14"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" indent="1"/></xf><xf numFmtId="0" fontId="2" fillId="0" borderId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="2" fillId="3" borderId="0" applyFont="1" applyFill="1"/><xf numFmtId="0" fontId="4" fillId="3" borderId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center"/></xf><xf numFmtId="0" fontId="3" fillId="2" borderId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="2" fillId="3" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="center"/></xf><xf numFmtId="0" fontId="2" fillId="4" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="center"/></xf><xf numFmtId="0" fontId="2" fillId="5" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="center"/></xf><xf numFmtId="0" fontId="2" fillId="6" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="center"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="1" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  zip.file('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="仿真报告" sheetId="1" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
  zip.file('xl/styles.xml', styles);
  zip.file('xl/worksheets/sheet1.xml', worksheet);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
