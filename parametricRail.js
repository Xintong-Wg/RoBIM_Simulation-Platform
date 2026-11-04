export const RAIL_ASSET_ID = 'parametric-elevated-rail';
export const RAIL_WIDTH = 1.2;
export const RAIL_HEIGHT = 0.45;
export const BASE_HEIGHT = 0.2;

export function railParameters(parameters = {}) {
  const lengthMm = Number(parameters.lengthMm);
  const baseCount = Number(parameters.baseCount);
  return {
    lengthMm: Number.isFinite(lengthMm) ? Math.min(30000, Math.max(1000, Math.round(lengthMm))) : 10000,
    baseCount: Number.isFinite(baseCount) ? Math.min(3, Math.max(1, Math.round(baseCount))) : 1,
  };
}

export function railJoints(parameters) {
  const { lengthMm, baseCount } = railParameters(parameters);
  return Array.from({ length: baseCount }, (_, index) => ({
    name: `base_${index + 1}_y_joint`,
    type: 'prismatic',
    lower: -lengthMm / 1000,
    upper: 0,
  }));
}

export function railSnapPoints(parameters) {
  return railJoints(parameters).map((_, index) => ({
    id: `base-${index + 1}-top`,
    name: `底座 ${index + 1} 顶部中心`,
    link: `base_${index + 1}`,
    position: [0, 0, BASE_HEIGHT],
    rotation: [0, 0, 0],
  }));
}

export function railUrdf(parameters) {
  const { lengthMm } = railParameters(parameters);
  const length = lengthMm / 1000;
  const visual = (name, size, position, color) => `<visual name="${name}"><origin xyz="${position.join(' ')}" rpy="0 0 0"/><geometry><box size="${size.join(' ')}"/></geometry><material name="${name}_material"><color rgba="${color}"/></material></visual>`;
  const rootVisuals = [
    visual('left_guide', [0.12, length + 1, 0.16], [-RAIL_WIDTH / 2 + 0.1, -length / 2, RAIL_HEIGHT - 0.08], '0.39 0.46 0.5 1'),
    visual('right_guide', [0.12, length + 1, 0.16], [RAIL_WIDTH / 2 - 0.1, -length / 2, RAIL_HEIGHT - 0.08], '0.39 0.46 0.5 1'),
    visual('cross_beam', [RAIL_WIDTH, length + 1, 0.12], [0, -length / 2, RAIL_HEIGHT - 0.3], '0.31 0.38 0.42 1'),
  ];
  const supportCount = Math.max(2, Math.ceil(length / 5) + 1);
  for (let index = 0; index < supportCount; index++) {
    const y = -length * index / (supportCount - 1);
    for (const side of [-1, 1]) rootVisuals.push(visual(`support_${index}_${side < 0 ? 'left' : 'right'}`, [0.16, 0.24, RAIL_HEIGHT], [side * (RAIL_WIDTH / 2 - 0.1), y, RAIL_HEIGHT / 2], '0.34 0.4 0.44 1'));
  }
  const links = railJoints(parameters).map((joint, index) => `<link name="base_${index + 1}">${visual(`platform_${index + 1}`, [RAIL_WIDTH, 1, BASE_HEIGHT], [0, 0, BASE_HEIGHT / 2], '0.85 0.44 0.12 1')}</link>`).join('');
  const joints = railJoints(parameters).map((joint, index) => `<joint name="${joint.name}" type="prismatic"><parent link="rail"/><child link="base_${index + 1}"/><origin xyz="0 0 ${RAIL_HEIGHT}" rpy="0 0 0"/><axis xyz="0 1 0"/><limit lower="${joint.lower}" upper="0" effort="1" velocity="1"/></joint>`).join('');
  return `<robot name="parametric_elevated_rail"><link name="rail">${rootVisuals.join('')}</link>${links}${joints}</robot>`;
}
