export const GANTRY_ASSET_ID = 'parametric-gantry-rail';
export const GANTRY_MESHES = {
  base: '10_cdd8254c4fd17002a2d38821aa8cc6d9_hr_base_link.stl',
  carriage: '10_3d54df6ec0b1f75c3cd496c0db31af8f_hr_slider1_link.stl',
  slider: '10_eb48de05d8e921dfa2d9e629d1b6c7a4_hr_slider2_link.stl',
};

const clamp = (value, minimum, maximum, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, Math.round(number))) : fallback;
};

export function gantryParameters(parameters = {}) {
  return {
    axis1LengthMm: clamp(parameters.axis1LengthMm, 1000, 50000, 30000),
    axis2LengthMm: clamp(parameters.axis2LengthMm, 500, 15000, 4300),
    beamHeightMm: clamp(parameters.beamHeightMm, 500, 8000, 2208),
    baseHeightMm: clamp(parameters.baseHeightMm, 300, 5000, 1786),
    modelLengthMm: clamp(parameters.modelLengthMm, 1000, 50000, 25845),
  };
}

export function gantryJoints(parameters) {
  const values = gantryParameters(parameters);
  return [
    { name: 'gantry_axis_1', type: 'prismatic', lower: 0, upper: values.axis1LengthMm / 1000 },
    { name: 'gantry_axis_2', type: 'prismatic', lower: 0, upper: values.axis2LengthMm / 1000 },
  ];
}

export function gantrySnapPoints() {
  return [
    { id: 'gantry-base', name: '龙门底座', link: 'gantry_base', position: [0, 0, 0], rotation: [0, 0, 0] },
    { id: 'gantry-tool', name: '横向滑台安装点', link: 'gantry_slider', position: [0, 0, 0], rotation: [0, 0, 0] },
  ];
}

export function gantryUrdf(parameters) {
  const values = gantryParameters(parameters);
  const axis1 = values.axis1LengthMm / 1000;
  const axis2 = values.axis2LengthMm / 1000;
  const baseScale = `${(values.modelLengthMm / 25845 / 1000).toFixed(9)} 0.001 ${(values.baseHeightMm / 1786 / 1000).toFixed(9)}`;
  const beamScale = `0.001 ${(values.axis2LengthMm / 4300 / 1000).toFixed(9)} ${(values.beamHeightMm / 2208 / 1000).toFixed(9)}`;
  const mesh = (name, file, scale) => `<link name="${name}"><visual><geometry><mesh filename="${file}" scale="${scale}"/></geometry></visual><collision><geometry><mesh filename="${file}" scale="${scale}"/></geometry></collision></link>`;
  return `<robot name="parametric_gantry_rail">${mesh('gantry_base', GANTRY_MESHES.base, baseScale)}${mesh('gantry_carriage', GANTRY_MESHES.carriage, beamScale)}${mesh('gantry_slider', GANTRY_MESHES.slider, beamScale)}<joint name="gantry_axis_1" type="prismatic"><parent link="gantry_base"/><child link="gantry_carriage"/><origin xyz="${(22 * values.modelLengthMm / 25845).toFixed(6)} 0 0" rpy="0 0 0"/><axis xyz="-1 0 0"/><limit lower="0" upper="${axis1}" effort="1" velocity="1"/></joint><joint name="gantry_axis_2" type="prismatic"><parent link="gantry_carriage"/><child link="gantry_slider"/><axis xyz="0 -1 0"/><limit lower="0" upper="${axis2}" effort="1" velocity="1"/></joint></robot>`;
}
