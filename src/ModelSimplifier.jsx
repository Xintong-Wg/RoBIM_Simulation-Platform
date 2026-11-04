import { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Download, FolderOpen, Layers3, RotateCcw, ScanSearch, Upload } from 'lucide-react';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { createSimplifyViewport } from './simplifyViewport.js';
import { exportStl } from './simplifyGeometry.js';

const visibleFaces = part => {
  if (!part.hiddenFaces?.size) return null;
  const faces = [];
  for (let face = 0; face < part.indices.length / 3; face++) if (!part.hiddenFaces?.has(face)) faces.push(face);
  return faces;
};
const pickIndices = (indices, faces) => {
  if (!faces) return indices;
  const result = new Uint32Array(faces.length * 3);
  for (let index = 0; index < faces.length; index++) result.set(indices.subarray(faces[index] * 3, faces[index] * 3 + 3), index * 3);
  return result;
};

const loader = new STLLoader();
const meshFiles = asset => asset.files.filter(name => /\.stl$/i.test(name));
const formatSize = bytes => bytes < 1e6 ? `${(bytes / 1000).toFixed(1)} KB` : `${(bytes / 1e6).toFixed(2)} MB`;
const safeFilename = name => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.(stl|step|stp)$/i, '').slice(0, 80) || 'model';

function readMesh(buffer, name, unit, color) {
  const geometry = loader.parse(buffer);
  const position = geometry.getAttribute('position');
  if (!position?.count || position.count % 3 !== 0) throw new Error(`${name} 没有有效三角网格`);
  const scale = unit === 'mm' ? 0.001 : 1;
  const positions = Float32Array.from(position.array, value => value * scale);
  const indices = geometry.getIndex() ? Uint32Array.from(geometry.getIndex().array) : Uint32Array.from({ length: position.count }, (_, index) => index);
  geometry.dispose();
  return { id: crypto.randomUUID(), name: name.replace(/\.(stl|step|stp)$/i, ''), positions, indices, color, originalTriangles: indices.length / 3 };
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function ModelSimplifier({ active, assets, onAssetsCreated }) {
  const [sourceParts, setSourceParts] = useState([]);
  const [includedIds, setIncludedIds] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [selectedPartIds, setSelectedPartIds] = useState([]);
  const [selectedFaces, setSelectedFaces] = useState({});
  const [selectionMode, setSelectionMode] = useState('part');
  const [contextMenu, setContextMenu] = useState(null);
  const [measureMode, setMeasureMode] = useState(null);
  const [measureDistance, setMeasureDistance] = useState(null);
  const [assetId, setAssetId] = useState('');
  const [unit, setUnit] = useState('mm');
  const [retention, setRetention] = useState(100);
  const [simplifiedIndices, setSimplifiedIndices] = useState([]);
  const [readyPercentage, setReadyPercentage] = useState(100);
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [isSimplifying, setIsSimplifying] = useState(false);
  const [status, setStatus] = useState('选择本地 STL / STEP，或从设备资源库载入网格副本。');
  const viewportElement = useRef(null);
  const viewport = useRef(null);
  const selectedPart = sourceParts.find(part => part.id === selectedId);
  const selectableAssets = assets.filter(asset => meshFiles(asset).length);
  const previewParts = useMemo(() => sourceParts.map((part, index) => {
    const indices = pickIndices(part.indices, visibleFaces(part));
    return { ...part, indices, simplifiedIndices: simplifiedIndices[index] || indices };
  }), [sourceParts, simplifiedIndices]);
  const includedParts = previewParts.filter(part => includedIds.includes(part.id));
  const originalTriangles = includedParts.reduce((count, part) => count + part.originalTriangles, 0);
  const outputTriangles = includedParts.reduce((count, part) => count + part.simplifiedIndices.length / 3, 0);
  const resultReady = sourceParts.length > 0 && readyPercentage === retention && !busy && !isSimplifying;
  const selectedFaceCount = Object.values(selectedFaces).reduce((count, faces) => count + faces.size, 0);
  const hasHiddenContent = includedIds.length < sourceParts.length || sourceParts.some(part => part.hiddenFaces?.size);

  useEffect(() => {
    const instance = createSimplifyViewport(viewportElement.current, {
      selectPart: (id, additive) => {
        setSelectedId(id);
        setSelectedPartIds(current => additive ? current.includes(id) ? current.filter(item => item !== id) : [...current, id] : [id]);
        setSelectedFaces({});
      },
      selectFace: (id, face, additive) => {
        setSelectedId(id);
        setSelectedFaces(current => {
          const next = additive ? Object.fromEntries(Object.entries(current).map(([key, faces]) => [key, new Set(faces)])) : {};
          const faces = next[id] || new Set();
          if (faces.has(face)) faces.delete(face); else faces.add(face);
          next[id] = faces;
          return next;
        });
      },
      boxSelect: (mode, values, additive) => {
        if (mode === 'part') setSelectedPartIds(current => additive ? [...new Set([...current, ...values])] : values);
        else setSelectedFaces(current => {
          const next = additive ? Object.fromEntries(Object.entries(current).map(([key, faces]) => [key, new Set(faces)])) : {};
          for (const entry of values) next[entry.partId] = new Set([...(next[entry.partId] || []), ...entry.faces]);
          return next;
        });
      },
      openMenu: (clientX, clientY) => {
        const rect = viewportElement.current.getBoundingClientRect();
        setContextMenu({ x: Math.max(0, Math.min(clientX - rect.left, rect.width - 190)), y: Math.max(0, Math.min(clientY - rect.top, rect.height - 170)) });
      },
      closeMenu: () => setContextMenu(null),
      measure: setMeasureDistance,
    });
    viewport.current = instance;
    return () => { instance.dispose(); viewport.current = null; };
  }, []);

  useEffect(() => {
    viewport.current?.setModel(previewParts, includedIds, selectedPartIds, compareOriginal, selectedFaces);
  }, [previewParts, includedIds, compareOriginal]);
  useEffect(() => { viewport.current?.setSelection(selectedPartIds, selectedFaces); }, [selectedPartIds, selectedFaces]);

  useEffect(() => { viewport.current?.setSelectionMode(selectionMode); setContextMenu(null); }, [selectionMode]);
  useEffect(() => { viewport.current?.setMeasureMode(measureMode); }, [measureMode]);
  useEffect(() => {
    if (!contextMenu) return;
    const closeOutside = event => { if (!event.target.closest('.simplify-context-menu')) setContextMenu(null); };
    const closeOnEscape = event => { if (event.key === 'Escape') setContextMenu(null); };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => { document.removeEventListener('pointerdown', closeOutside); document.removeEventListener('keydown', closeOnEscape); };
  }, [contextMenu]);

  useEffect(() => {
    if (!sourceParts.length) return;
    if (retention === 100) {
      setSimplifiedIndices(sourceParts.map(part => pickIndices(part.indices, visibleFaces(part))));
      setReadyPercentage(100);
      setIsSimplifying(false);
      setStatus('原始网格已就绪。拖动滑块开始简化。');
      return;
    }
    let cancelled = false;
    let worker;
    const timer = setTimeout(() => {
      setIsSimplifying(true);
      setReadyPercentage(null);
      setStatus(`正在简化 · 目标细节 ${retention}%`);
      worker = new Worker(new URL('./simplifyWorker.js', import.meta.url), { type: 'module' });
      worker.onmessage = event => {
        if (cancelled) return;
        if (event.data.error) {
          setIsSimplifying(false);
          setStatus(`简化失败：${event.data.error}`);
          worker.terminate();
        } else if (event.data.results) {
          setSimplifiedIndices(event.data.results.map(result => result.indices));
          setReadyPercentage(retention);
          setIsSimplifying(false);
          setStatus(`简化完成 · 细节保留目标 ${retention}%`);
          worker.terminate();
        } else {
          setStatus(`正在简化 · ${event.data.progress} / ${event.data.total} 个零部件`);
        }
      };
      worker.onerror = event => {
        if (!cancelled) { setIsSimplifying(false); setStatus(`简化失败：${event.message}`); }
        worker.terminate();
      };
      const sources = sourceParts.map(part => ({ positions: part.positions.slice(), indices: pickIndices(part.indices, visibleFaces(part)) }));
      worker.postMessage({ sources, percentage: retention }, sources.flatMap(source => [source.positions.buffer, source.indices.buffer]));
    }, 180);
    return () => { cancelled = true; clearTimeout(timer); worker?.terminate(); };
  }, [sourceParts, retention]);

  const setLoadedParts = (parts, label, previewSimplified = false) => {
    viewport.current?.setModel([], [], null, false);
    setSourceParts(parts);
    setIncludedIds(parts.map(part => part.id));
    setSelectedId(parts[0]?.id || null);
    setSelectedPartIds(parts[0] ? [parts[0].id] : []);
    setSelectedFaces({});
    setRetention(100);
    setSimplifiedIndices(parts.map(part => part.indices));
    setReadyPercentage(100);
    setCompareOriginal(false);
    setStatus(`已载入 ${label} · ${parts.length} 个网格。${previewSimplified ? '大模型已预先减面以便预览，原始 STEP 保持不变。' : '原文件保持不变。'}`);
  };

  const loadLocal = async files => {
    if (!files.length) return;
    setBusy(true);
    try {
      const parts = [];
      let previewSimplified = false;
      for (const file of files) {
        if (!/\.(stl|step|stp)$/i.test(file.name)) throw new Error(`不支持的文件：${file.name}`);
        setStatus(`正在读取 ${file.name}…`);
        let buffer;
        let meshUnit = unit;
        if (/\.(step|stp)$/i.test(file.name)) {
          const form = new FormData();
          form.append('file', file);
          setStatus(`正在上传并转换 ${file.name}（${formatSize(file.size)}）…大模型可能需要数分钟`);
          const response = await fetch('/api/simplify/convert-step', { method: 'POST', body: form });
          if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `STEP 转换失败：${file.name}`);
          previewSimplified ||= response.headers.get('X-Preview-Simplified') === '1';
          buffer = await response.arrayBuffer();
          meshUnit = 'mm';
        } else buffer = await file.arrayBuffer();
        parts.push(readMesh(buffer, file.name, meshUnit));
      }
      setLoadedParts(parts, files.map(file => file.name).join('、'), previewSimplified);
    } catch (error) { setStatus(error.message); }
    finally { setBusy(false); }
  };

  const loadAsset = async () => {
    const asset = assets.find(item => item.id === assetId);
    if (!asset) return;
    setBusy(true);
    try {
      const parts = [];
      for (const name of meshFiles(asset)) {
        setStatus(`正在读取 ${name}…`);
        const response = await fetch(`/api/assets/${asset.id}/files/${encodeURIComponent(name)}`);
        if (!response.ok) throw new Error(`无法读取 ${name}`);
        parts.push(readMesh(await response.arrayBuffer(), name, asset.unit, asset.metadata?.defaultColor));
      }
      setLoadedParts(parts, asset.name, asset.previewSimplified);
    } catch (error) { setStatus(error.message); }
    finally { setBusy(false); }
  };

  const outputParts = ids => previewParts.filter(part => ids.includes(part.id)).map(part => ({ positions: part.positions, indices: part.simplifiedIndices }));
  const exportSelected = async () => {
    setBusy(true);
    try {
      setStatus('正在生成 STL…');
      const result = await exportStl(outputParts(includedIds), (done, total) => setStatus(`正在生成 STL · ${Math.round(done / total * 100)}%`));
      downloadBlob(result.blob, `${safeFilename(selectedPart?.name || '模型')}-简化${retention}-mm.stl`);
      setStatus(`已导出 ${result.triangles.toLocaleString()} 面 · ${formatSize(result.bytes)} · 毫米，Z 轴向上。`);
    } catch (error) { setStatus(`导出失败：${error.message}`); }
    finally { setBusy(false); }
  };

  const addToLibrary = async ids => {
    setBusy(true);
    const created = [];
    try {
      for (const part of previewParts.filter(item => ids.includes(item.id))) {
        setStatus(`正在加入设备资源库：${part.name}…`);
        const result = await exportStl([{ positions: part.positions, indices: part.simplifiedIndices }]);
        if (result.bytes > 2 * 1024 * 1024 * 1024) throw new Error(`${part.name} 超过单资源 2 GB 限制，请提高简化程度`);
        const form = new FormData();
        form.append('files', new File([result.blob], `${safeFilename(part.name)}-简化.stl`, { type: 'model/stl' }));
        if (part.color) form.append('files', new File([JSON.stringify({ defaultColor: part.color })], 'appearance.json', { type: 'application/json' }));
        form.append('name', `${part.name} · 简化 ${retention}%`);
        form.append('unit', 'mm');
        const response = await fetch('/api/assets', { method: 'POST', body: form });
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `${part.name} 导入失败`);
        created.push(await response.json());
      }
      setStatus(`已将 ${created.length} 个简化零部件加入设备资源库。`);
    } catch (error) { setStatus(`已加入 ${created.length} 个零部件，其余导入失败：${error.message}`); }
    finally {
      if (created.length) onAssetsCreated(created);
      setBusy(false);
    }
  };

  const togglePart = id => setIncludedIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);

  const restoreHidden = () => {
    setIncludedIds(sourceParts.map(part => part.id));
    setSourceParts(current => current.map(part => ({ ...part, hiddenFaces: new Set() })));
    setSelectedFaces({});
  };

  const editSelected = action => {
    if (selectionMode === 'part') {
      if (!selectedPartIds.length || action === 'merge' && selectedPartIds.length < 2) return;
      setSimplifiedIndices([]);
      if (action === 'hide') setIncludedIds(current => current.filter(id => !selectedPartIds.includes(id)));
      if (action === 'delete') {
        setSourceParts(current => current.filter(part => !selectedPartIds.includes(part.id)));
        setSelectedPartIds([]);
        setSelectedId(null);
      }
      if (action === 'merge' && selectedPartIds.length > 1) {
        const selected = previewParts.filter(part => selectedPartIds.includes(part.id));
        const totalVertices = selected.reduce((count, part) => count + part.positions.length / 3, 0);
        const totalIndices = selected.reduce((count, part) => count + part.indices.length, 0);
        const positions = new Float32Array(totalVertices * 3);
        const indices = new Uint32Array(totalIndices);
        let vertexOffset = 0;
        let indexOffset = 0;
        for (const part of selected) {
          positions.set(part.positions, vertexOffset * 3);
          indices.set(Uint32Array.from(part.indices, index => index + vertexOffset), indexOffset);
          vertexOffset += part.positions.length / 3;
          indexOffset += part.indices.length;
        }
        const merged = { id: crypto.randomUUID(), name: `合并零部件 ${selected.length}`, positions, indices, color: selected[0].color, originalTriangles: indices.length / 3 };
        setSourceParts(current => [...current.filter(part => !selectedPartIds.includes(part.id)), merged]);
        setIncludedIds(current => [...current.filter(id => !selectedPartIds.includes(id)), merged.id]);
        setSelectedPartIds([merged.id]);
        setSelectedId(merged.id);
      }
    } else {
      const selectedCount = Object.values(selectedFaces).reduce((count, faces) => count + faces.size, 0);
      if (!selectedCount) return;
      setSimplifiedIndices([]);
      if (action === 'hide') setSourceParts(current => current.map(part => {
        const selection = selectedFaces[part.id];
        if (!selection?.size) return part;
        const faceIds = visibleFaces(part);
        return { ...part, hiddenFaces: new Set([...(part.hiddenFaces || []), ...[...selection].map(face => faceIds?.[face] ?? face)]) };
      }));
      if (action === 'delete') setSourceParts(current => current.map(part => {
        const selection = selectedFaces[part.id];
        if (!selection?.size) return part;
        const faceIds = visibleFaces(part);
        const excluded = new Set([...selection].map(face => faceIds?.[face] ?? face));
        const remaining = [];
        const hiddenFaces = new Set();
        for (let face = 0; face < part.indices.length / 3; face++) if (!excluded.has(face)) {
          if (part.hiddenFaces?.has(face)) hiddenFaces.add(remaining.length);
          remaining.push(face);
        }
        return { ...part, indices: pickIndices(part.indices, remaining), hiddenFaces, originalTriangles: remaining.length };
      }));
      if (action === 'merge') {
        const parts = previewParts.filter(part => selectedFaces[part.id]?.size);
        const total = parts.reduce((count, part) => count + selectedFaces[part.id].size, 0);
        const positions = new Float32Array(total * 9);
        let offset = 0;
        for (const part of parts) for (const face of selectedFaces[part.id]) for (let corner = 0; corner < 3; corner++) {
          const index = part.indices[face * 3 + corner];
          positions.set(part.positions.subarray(index * 3, index * 3 + 3), offset);
          offset += 3;
        }
        const indices = Uint32Array.from({ length: total * 3 }, (_, index) => index);
        const extracted = { id: crypto.randomUUID(), name: `选中面零部件 ${total} 面`, positions, indices, originalTriangles: total };
        setSourceParts(current => [...current.map(part => {
          const selection = selectedFaces[part.id];
          if (!selection?.size) return part;
          const faceIds = visibleFaces(part);
          const excluded = new Set([...selection].map(face => faceIds?.[face] ?? face));
          const remaining = [];
          const hiddenFaces = new Set();
          for (let face = 0; face < part.indices.length / 3; face++) if (!excluded.has(face)) {
            if (part.hiddenFaces?.has(face)) hiddenFaces.add(remaining.length);
            remaining.push(face);
          }
          return { ...part, indices: pickIndices(part.indices, remaining), hiddenFaces, originalTriangles: remaining.length };
        }), extracted]);
        setIncludedIds(current => [...current, extracted.id]);
        setSelectedPartIds([extracted.id]);
        setSelectedId(extracted.id);
        setSelectionMode('part');
      }
      setSelectedFaces({});
    }
    setRetention(100);
    setStatus(`${action === 'delete' ? '已删除' : action === 'hide' ? '已隐藏' : '已生成'}选中${selectionMode === 'face' ? '面' : '零部件'}，原始文件保持不变。`);
  };

  return <div className="simplify-workspace" hidden={!active}>
    <aside className="simplify-sidebar">
      <div className="simplify-panel-heading"><FolderOpen size={17} /><span>模型来源</span></div>
      <div className="simplify-sidebar-scroll">
        <div className="simplify-card">
          <h2>导入本地模型</h2>
          <p>选择 STL 或 STEP/STP；STEP 会先转换为可简化网格。</p>
          <label className="simplify-file-picker"><Upload size={18} /><span>选择模型文件</span><input type="file" multiple accept=".stl,.step,.stp" disabled={busy || isSimplifying} onChange={event => { loadLocal([...event.target.files]); event.target.value = ''; }} /></label>
          <label className="simplify-field">STL 原始单位<select value={unit} onChange={event => setUnit(event.target.value)} disabled={busy}><option value="mm">毫米 mm</option><option value="m">米 m</option></select></label>
        </div>
        <div className="simplify-card">
          <h2>从设备资源库载入</h2>
          <p>读取资源中的 STL 网格作为编辑副本。</p>
          <label className="simplify-field">设备资源<select value={assetId} onChange={event => setAssetId(event.target.value)} disabled={busy}>{<option value="">选择资源</option>}{selectableAssets.map(asset => <option key={asset.id} value={asset.id}>{asset.name} · {meshFiles(asset).length} 个网格</option>)}</select></label>
          <button className="simplify-secondary full" onClick={loadAsset} disabled={!assetId || busy || isSimplifying}>载入资源网格</button>
        </div>
        <div className="simplify-parts-heading"><Layers3 size={16} /> 零部件 <span>{sourceParts.length}</span></div>
        <div className="simplify-card simplify-edit-tools"><h2>选择与编辑</h2><p>左键点击点选，按住左键拖动框选；Shift / Ctrl 追加选择，右键打开操作菜单。右键拖动旋转视图，中键拖动平移视图。</p><div className="simplify-tool-row"><button className={selectionMode === 'part' ? 'active' : ''} onClick={() => { setSelectionMode('part'); setSelectedFaces({}); }}>零部件</button><button className={selectionMode === 'face' ? 'active' : ''} onClick={() => { setSelectionMode('face'); setRetention(100); setCompareOriginal(false); setSelectedPartIds([]); }}>网格面</button></div><small>已选 {selectionMode === 'part' ? selectedPartIds.length : selectedFaceCount} {selectionMode === 'part' ? '个零部件' : '个面'}</small></div>
        <div className="simplify-parts">{sourceParts.length ? sourceParts.map(part => <div className={`simplify-part ${selectedPartIds.includes(part.id) ? 'selected' : ''}`} key={part.id}><input type="checkbox" checked={includedIds.includes(part.id)} onChange={() => togglePart(part.id)} aria-label={`包含 ${part.name}`} /><button onClick={event => { setSelectedId(part.id); setSelectedPartIds(current => event.shiftKey || event.ctrlKey ? current.includes(part.id) ? current.filter(id => id !== part.id) : [...current, part.id] : [part.id]); setSelectionMode('part'); }} title={part.name}><Box size={16} /><span>{part.name}</span></button><small>{part.originalTriangles.toLocaleString()} 面</small></div>) : <p className="simplify-empty-parts">载入模型后在这里选择要导出的零部件。</p>}</div>
      </div>
    </aside>
    <main className="simplify-main">
      <div className="simplify-toolbar"><div><span className="status-dot" /> 3D 模型预览 <span className="separator">/</span> <strong>{selectedPart?.name || '待载入'}</strong></div><div className="measure-tools"><button className={measureMode === 'point' ? 'active' : ''} onClick={() => setMeasureMode(mode => mode === 'point' ? null : 'point')}>点距</button><button className={measureMode === 'face' ? 'active' : ''} onClick={() => setMeasureMode(mode => mode === 'face' ? null : 'face')}>面距</button>{measureDistance !== null && <span className="measure-result">{(measureDistance * 1000).toFixed(2)} mm</span>}</div><button className="simplify-secondary" onClick={() => viewport.current?.fit()}><ScanSearch size={16} /> 适应视图</button></div>
      <div className="simplify-viewport" ref={viewportElement}>{!sourceParts.length && <div className="simplify-empty"><Box size={44} /><strong>载入模型后开始简化</strong><span>原始文件与场景资源不会被修改</span></div>}{contextMenu && <div className="simplify-context-menu" style={{ left: contextMenu.x, top: contextMenu.y }} role="menu" onContextMenu={event => event.preventDefault()}><button role="menuitem" disabled={busy || isSimplifying || !(selectionMode === 'part' ? selectedPartIds.length : selectedFaceCount)} onClick={() => { editSelected('delete'); setContextMenu(null); }}>删除选中</button><button role="menuitem" disabled={busy || isSimplifying || !(selectionMode === 'part' ? selectedPartIds.length : selectedFaceCount)} onClick={() => { editSelected('hide'); setContextMenu(null); }}>隐藏选中</button><button role="menuitem" disabled={busy || isSimplifying || !(selectionMode === 'part' ? selectedPartIds.length > 1 : selectedFaceCount)} onClick={() => { editSelected('merge'); setContextMenu(null); }}>{selectionMode === 'face' ? '生成零部件' : '合并零部件'}</button><div className="simplify-context-divider" /><button role="menuitem" disabled={!hasHiddenContent} onClick={() => { restoreHidden(); setContextMenu(null); }}>全部恢复显示</button></div>}</div>
      <div className="simplify-status" role="status">{status}</div>
    </main>
    <aside className="simplify-inspector">
      <div className="simplify-panel-heading"><span>简化与导出</span><small>INSPECTOR</small></div>
      <div className="simplify-inspector-scroll">
        <div className="simplify-section"><h2>细节保留目标 <output>{retention}%</output></h2><p>滑块实时生成预览。100% 恢复原始网格；算法优先锁定开放边界。</p><input className="simplify-slider" type="range" min="5" max="100" step="5" value={retention} onChange={event => setRetention(Number(event.target.value))} disabled={!sourceParts.length || busy} /><div className="simplify-range-labels"><span>更小体积</span><span>更多细节</span></div><div className="simplify-inline-actions"><button className="simplify-secondary" onClick={() => setRetention(100)} disabled={!sourceParts.length || busy}><RotateCcw size={14} /> 恢复 100%</button><label><input type="checkbox" checked={compareOriginal} onChange={event => setCompareOriginal(event.target.checked)} disabled={!sourceParts.length} /> 对比原始</label></div></div>
        <div className="simplify-section"><h2>导出范围</h2><p>勾选左侧零部件决定导出范围。未勾选的零部件保留在编辑副本中。</p><div className="simplify-metric"><span>包含零部件</span><strong>{includedIds.length} / {sourceParts.length}</strong></div><div className="simplify-metric"><span>原始三角面</span><strong>{originalTriangles.toLocaleString()}</strong></div><div className="simplify-metric"><span>当前三角面</span><strong>{outputTriangles.toLocaleString()}</strong></div><div className="simplify-metric"><span>STL 预计大小</span><strong>{formatSize(outputTriangles ? 84 + outputTriangles * 50 : 0)}</strong></div>{!!originalTriangles && <div className="simplify-reduction">面数减少 {Math.max(0, (1 - outputTriangles / originalTriangles) * 100).toFixed(1)}%</div>}</div>
        <div className="simplify-section"><h2>输出</h2><p>STL 采用毫米和 Z 轴向上坐标；资源库中的每个零部件保存为独立网格资源。</p><button className="simplify-primary full" onClick={exportSelected} disabled={!resultReady || !includedIds.length}><Download size={16} /> 导出选中 STL</button><button className="simplify-secondary full" onClick={() => addToLibrary(includedIds)} disabled={!resultReady || !includedIds.length}><FolderOpen size={16} /> {includedIds.length > 1 ? `将 ${includedIds.length} 个零部件加入资源库` : '加入场景设备资源库'}</button>{selectedPart && includedIds.length > 1 && <button className="simplify-text-button" onClick={() => addToLibrary([selectedPart.id])} disabled={!resultReady}>仅将「{selectedPart.name}」加入资源库</button>}</div>
      </div>
    </aside>
  </div>;
}
