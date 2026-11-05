import { useMemo, useState } from 'react';
import { Box, ChevronDown, ChevronLeft, ChevronRight, Copy, Crosshair, Layers, Magnet, MapPin, Trash2 } from 'lucide-react';
import { MARKER_ASSET_ID } from '../markerZone.js';

export function SceneHierarchy({ instances, assets = [], selectedId, selectedPart, onSelect, onSelectPart, onRemove, onRemovePart, onDuplicate, onContextMenu }) {
  const [open, setOpen] = useState(true);
  const [collapsed, setCollapsed] = useState(new Set());
  const assetById = useMemo(() => new Map(assets.map(asset => [asset.id, asset])), [assets]);
  const { roots, children } = useMemo(() => {
    const knownIds = new Set(instances.map(instance => instance.id));
    const byParent = new Map();
    const rootItems = [];
    for (const instance of instances) {
      if (!instance.parentId || !knownIds.has(instance.parentId)) {
        rootItems.push(instance);
      } else {
        const siblings = byParent.get(instance.parentId) || [];
        siblings.push(instance);
        byParent.set(instance.parentId, siblings);
      }
    }
    return { roots: rootItems, children: byParent };
  }, [instances]);

  const toggle = id => setCollapsed(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const renderInstance = (instance, depth, ancestors) => {
    if (ancestors.has(instance.id)) return null;
    const descendants = children.get(instance.id) || [];
    const structure = assetById.get(instance.assetId)?.urdfSystems;
    const systems = structure?.systems || [];
    const externalAxes = structure?.externalAxes || [];
    const systemLinks = new Set(systems.flatMap(system => [system.baseLink, ...system.linkNames]));
    const attachments = (structure?.fixedAttachments || []).filter(attachment => !systemLinks.has(attachment.name));
    const removedLinks = new Set(instance.removedLinks || []);
    const partRow = (key, label, link, links, indent, icon = Box) => {
      if (removedLinks.has(link)) return null;
      const Icon = icon;
      const selection = { instanceId: instance.id, link, links, label };
      const isSelected = selectedPart?.instanceId === instance.id && selectedPart.link === link;
      return <div className={`hierarchy-structure-item hierarchy-part-row ${isSelected ? 'selected' : ''}`} style={{ paddingLeft: `${indent}px` }} key={key} role="treeitem" aria-selected={isSelected}>
        <button className="hierarchy-part-label" onClick={() => onSelectPart(selection)} title={`${label} · ${link}`}><Icon size={12} /><span>{instance.linkLabels?.[link] || label}</span></button>
        <button className="hierarchy-delete" onClick={() => onRemovePart(selection)} title={`删除层级 ${label}`} aria-label={`删除层级 ${label}`}><Trash2 size={13} /></button>
      </div>;
    };
    const hasChildren = descendants.length || systems.length || externalAxes.length || attachments.length;
    const expanded = !collapsed.has(instance.id);
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(instance.id);
    const renderGroup = (key, label, items, renderItem) => items.length > 0 && <div className="hierarchy-structure-group" role="group" key={key}>
      <button className="hierarchy-structure-heading" style={{ paddingLeft: `${28 + (depth + 1) * 17}px` }} onClick={() => toggle(`${instance.id}:${key}`)}><span>{collapsed.has(`${instance.id}:${key}`) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}</span>{label}<small>{items.length}</small></button>
      {!collapsed.has(`${instance.id}:${key}`) && items.map(renderItem)}
    </div>;
    return <div className="hierarchy-node" key={instance.id}>
      <div className={`hierarchy-row ${selectedId === instance.id && selectedPart?.instanceId !== instance.id ? 'selected' : ''}`} style={{ paddingLeft: `${11 + depth * 17}px` }} role="treeitem" aria-selected={selectedId === instance.id && selectedPart?.instanceId !== instance.id} aria-expanded={hasChildren ? expanded : undefined} onContextMenu={event => { event.preventDefault(); onSelect(instance.id); onContextMenu({ instanceId: instance.id, x: event.clientX, y: event.clientY }); }}>
        {hasChildren ? <button className="hierarchy-caret" onClick={() => toggle(instance.id)} aria-label={`${expanded ? '收起' : '展开'} ${instance.name}`}>{expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button> : <span className="hierarchy-caret-spacer" />}
        <button className="hierarchy-label" onClick={() => onSelect(instance.id)} title={instance.name}>{instance.assetId === MARKER_ASSET_ID ? <MapPin size={15} /> : <Box size={15} />}<span>{instance.name}</span>{instance.parentId && <Magnet size={12} className="hierarchy-magnet" />}</button>
        <button className="hierarchy-copy" onClick={() => onDuplicate(instance.id)} title={`复制组件 ${instance.name}`} aria-label={`复制组件 ${instance.name}`}><Copy size={13} /></button>
        <button className="hierarchy-delete" onClick={() => onRemove(instance.id)} title={`删除组件 ${instance.name}`} aria-label={`删除组件 ${instance.name}`}><Trash2 size={13} /></button>
      </div>
      {expanded && <div role="group">
        {renderGroup('systems', '机器人系统', systems.filter(system => !removedLinks.has(system.baseLink)), system => <div key={system.id}><div className={`hierarchy-structure-item hierarchy-part-row ${selectedPart?.instanceId === instance.id && selectedPart.link === system.baseLink ? 'selected' : ''}`} style={{ paddingLeft: `${47 + (depth + 1) * 17}px` }} role="treeitem" aria-selected={selectedPart?.instanceId === instance.id && selectedPart.link === system.baseLink}><button className="hierarchy-caret" onClick={() => toggle(`${instance.id}:${system.id}`)} aria-label={`${collapsed.has(`${instance.id}:${system.id}`) ? '展开' : '收起'} ${system.name}`}>{collapsed.has(`${instance.id}:${system.id}`) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}</button><button className="hierarchy-part-label" onClick={() => onSelectPart({ instanceId: instance.id, link: system.baseLink, links: [system.baseLink, ...system.linkNames], label: system.name })} title={`${system.baseLink} → ${system.tipLink}`}><Box size={12} /><span>{instance.linkLabels?.[system.baseLink] || system.name}</span><small>{system.jointNames.length} 轴</small></button><button className="hierarchy-delete" onClick={() => onRemovePart({ instanceId: instance.id, link: system.baseLink, links: [system.baseLink, ...system.linkNames], label: system.name })} title={`删除机器人系统 ${system.name}`} aria-label={`删除机器人系统 ${system.name}`}><Trash2 size={13} /></button></div>{!collapsed.has(`${instance.id}:${system.id}`) && system.linkNames.filter(link => link !== system.baseLink).map(link => partRow(`${system.id}:${link}`, link, link, [link], 81 + (depth + 1) * 17, system.toolAttachments?.some(item => item.name === link) ? Magnet : Box))}</div>)}
        {renderGroup('axes', '外部轴', externalAxes.filter(axis => !removedLinks.has(axis.childLink)), axis => partRow(axis.name, axis.name, axis.childLink, [axis.childLink], 51 + (depth + 1) * 17))}
        {renderGroup('attachments', '固定连接 / 吸附层级', attachments.filter(attachment => !removedLinks.has(attachment.name)), attachment => partRow(attachment.jointName, attachment.name, attachment.name, [attachment.name], 51 + (depth + 1) * 17, Magnet))}
        {descendants.map(child => renderInstance(child, depth + 1, nextAncestors))}
      </div>}
    </div>;
  };

  return <aside className={`scene-hierarchy ${open ? '' : 'is-collapsed'}`} aria-label="场景层级">
    {open ? <>
      <div className="hierarchy-header"><span className="hierarchy-heading"><Layers size={17} /> 场景层级 <small>{instances.length}</small></span><button className="hierarchy-toggle" onClick={() => setOpen(false)} title="收起场景层级" aria-label="收起场景层级"><ChevronLeft size={17} /></button></div>
      <div className="hierarchy-tree" role="tree" aria-label="场景组件">
        <div className="hierarchy-world"><button className="hierarchy-caret" onClick={() => toggle('world')} aria-label={`${collapsed.has('world') ? '展开' : '收起'}世界坐标`}>{collapsed.has('world') ? <ChevronRight size={14} /> : <ChevronDown size={14} />}</button><Crosshair size={15} /><strong>世界坐标</strong><small>WORLD</small></div>
        {!collapsed.has('world') && (roots.length ? roots.map(instance => renderInstance(instance, 0, new Set())) : <div className="hierarchy-empty">从设备资源库添加模型</div>)}
      </div>
    </> : <button className="hierarchy-reopen" onClick={() => setOpen(true)} title="展开场景层级" aria-label="展开场景层级"><Layers size={18} /><span>{instances.length}</span><ChevronRight size={15} /></button>}
  </aside>;
}
