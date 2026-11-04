export const materialTypes = [
  { value: 'original', label: '原始材质' },
  { value: 'metal', label: '金属' },
  { value: 'matte', label: '哑光' },
  { value: 'transparent-plastic', label: '透明塑料' },
];

export function materialAppearance(override, original) {
  const type = materialTypes.some(item => item.value === override?.type) ? override.type : 'original';
  const opacity = Number.isFinite(Number(override?.opacity)) ? Math.max(0, Math.min(1, Number(override.opacity))) : type === 'transparent-plastic' ? 0.45 : 1;
  const finish = type === 'metal' ? { metalness: 0.55, roughness: 0.2 }
    : type === 'matte' ? { metalness: 0, roughness: 0.9 }
      : type === 'transparent-plastic' ? { metalness: 0, roughness: 0.18 }
        : { metalness: original.metalness, roughness: original.roughness };
  return { ...finish, opacity, transparent: opacity < 1, depthWrite: opacity >= 1 };
}

export function applyMaterialAppearance(material, override, original) {
  const appearance = materialAppearance(override, original);
  const transparencyChanged = material.transparent !== appearance.transparent;
  material.metalness = appearance.metalness;
  material.roughness = appearance.roughness;
  material.opacity = appearance.opacity;
  material.transparent = appearance.transparent;
  material.depthWrite = appearance.depthWrite;
  if (transparencyChanged) material.needsUpdate = true;
}
