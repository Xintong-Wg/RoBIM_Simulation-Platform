import { workpiecesFromDrawing } from '@robim/cutting-library';

export async function importCuttingDrawing(file, thicknessMm) {
  const form = new FormData();
  form.append('file', file);
  form.append('thicknessMm', String(thicknessMm));
  const response = await fetch('/api/cutting/import-dxf', { method: 'POST', body: form });
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : '工艺库解析图纸失败');
  return workpiecesFromDrawing(result, file.name);
}
