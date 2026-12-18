export const HANDLING_GANTRY_ASSET_ID = 'parametric-handling-gantry';

export const handlingGantryFields = [
  { key: 'xLengthM', label: 'X 轴长度', min: 2, max: 60, default: 21 },
  { key: 'yLengthM', label: 'Y 轴长度', min: 2, max: 20, default: 7 },
  { key: 'zStrokeM', label: 'Z 有效行程', min: 0.1, max: 10, default: 1.3 },
  { key: 'columnHeightM', label: '立柱高度', min: 1.5, max: 10, default: 3.1 },
];

export function handlingGantryParameters(parameters = {}) {
  const values = Object.fromEntries(handlingGantryFields.map(field => {
    const raw = parameters?.[field.key];
    const number = raw === null || raw === '' ? NaN : Number(raw);
    return [field.key, Number.isFinite(number) ? Math.round(Math.min(field.max, Math.max(field.min, number)) * 1000) / 1000 : field.default];
  }));
  return values;
}

export function handlingGantryJoints(parameters) {
  const values = handlingGantryParameters(parameters);
  return [1, 2].flatMap(index => [
    { name: `handling_x_${index}`, type: 'prismatic', lower: 0, upper: Math.round((values.xLengthM - 1.2) * 1000) / 1000 },
    { name: `handling_y_${index}`, type: 'prismatic', lower: 0, upper: values.yLengthM - 1 },
    { name: `handling_z_${index}`, type: 'prismatic', lower: 0, upper: values.zStrokeM },
    { name: `handling_r_${index}`, type: 'revolute', lower: -Math.PI, upper: Math.PI },
  ]);
}

export function handlingGantryJointValues(parameters) {
  return Object.fromEntries(handlingGantryJoints(parameters).map(joint => [joint.name, joint.name.includes('_x_') ? joint.upper * (joint.name.endsWith('_1') ? 0.25 : 0.75) : joint.name.includes('_y_') ? joint.upper / 2 : 0]));
}

export function handlingGantryLinks() {
  return [{ name: 'handling_base', label: '桁架立柱与纵向导轨' }, ...[1, 2].flatMap(index => [
    { name: `handling_bridge_${index}`, label: `横梁 ${index}` },
    { name: `handling_trolley_${index}`, label: `横移滑台 ${index}` },
    { name: `handling_lift_${index}`, label: `升降搬运头 ${index}` },
    { name: `handling_gripper_${index}`, label: `旋转手抓 ${index}` },
  ])];
}

export function handlingGantrySnapPoints() {
  return [{ id: 'handling-base', name: '桁架地面原点', link: 'handling_base', position: [0, 0, 0], rotation: [0, 0, 0] }, ...[1, 2].map(index => ({
    id: `handling-tool-${index}`, name: `搬运头 ${index} 安装点`, link: `handling_gripper_${index}`, position: [0, 0, 0.25], rotation: [0, 0, 0],
  }))];
}

export function handlingGantryAsset() {
  return {
    id: HANDLING_GANTRY_ASSET_ID, name: '参数化上下料桁架', kind: 'parametric-handling-gantry', group: 'scene', urdf: null, files: [], unit: 'm',
    joints: handlingGantryJoints(), links: handlingGantryLinks().map(link => link.name),
    urdfSystems: { version: 1, systems: [1, 2].map(index => ({
      id: `handling_head_${index}`, name: `搬运头 ${index}`, baseLink: `handling_bridge_${index}`, tipLink: `handling_gripper_${index}`,
      jointNames: ['x', 'y', 'z', 'r'].map(axis => `handling_${axis}_${index}`), externalJointNames: [],
      linkNames: ['bridge', 'trolley', 'lift', 'gripper'].map(part => `handling_${part}_${index}`), toolLinks: [`handling_gripper_${index}`],
    })), externalAxes: [], fixedAttachments: [] },
    metadata: { defaultColor: '#287ac2', motionPolicy: 'single-axis', snapPoints: handlingGantrySnapPoints(), instanceDefaults: {
      jointValues: handlingGantryJointValues(), tcpTools: [1, 2].map(index => ({ id: `handling-tcp-${index}`, name: `搬运头 ${index} TCP`, kind: 'handling', link: `handling_gripper_${index}`, position: [0, 0, 0.25], rotation: [0, 0, 0] })),
    } },
  };
}

export function handlingGantryUrdf(parameters) {
  const { xLengthM: length, yLengthM: width, zStrokeM: stroke, columnHeightM: height } = handlingGantryParameters(parameters);
  const colors = { blue: '0.12 0.39 0.68 1', steel: '0.56 0.61 0.65 1', dark: '0.18 0.22 0.26 1', yellow: '0.94 0.73 0.16 1', green: '0.18 0.57 0.38 1' };
  const links = new Map(handlingGantryLinks().map(link => [link.name, []]));
  const box = (link, name, size, position, color, rotation = [0, 0, 0]) => {
    const geometry = `<origin xyz="${position.join(' ')}" rpy="${rotation.join(' ')}"/><geometry><box size="${size.join(' ')}"/></geometry>`;
    links.get(link).push(`<visual name="${name}">${geometry}<material name="${name}_material"><color rgba="${colors[color]}"/></material></visual><collision name="${name}_collision">${geometry}</collision>`);
  };
  const supportCount = Math.ceil(length / 7) + 1;
  for (const side of [0, 1]) {
    const across = side * width;
    box('handling_base', `beam_${side}`, [length, 0.22, 0.24], [length / 2, across, height + 0.12], 'blue');
    box('handling_base', `guide_${side}`, [length, 0.09, 0.05], [length / 2, across, height + 0.265], 'steel');
    box('handling_base', `rack_${side}`, [length, 0.05, 0.04], [length / 2, across + (side ? 0.14 : -0.14), height + 0.21], 'yellow');
    for (let index = 0; index < supportCount; index++) {
      const along = 0.3 + (length - 0.6) * index / (supportCount - 1);
      const prefix = `column_${side}_${index}`;
      box('handling_base', `${prefix}_foot`, [0.6, 0.6, 0.06], [along, across, 0.03], 'steel');
      box('handling_base', `${prefix}_web`, [0.07, 0.24, height - 0.06], [along, across, (height + 0.06) / 2], 'blue');
      for (const direction of [-1, 1]) {
        box('handling_base', `${prefix}_flange_${direction}`, [0.26, 0.045, height - 0.06], [along, across + direction * 0.12, (height + 0.06) / 2], 'blue');
        box('handling_base', `${prefix}_brace_${direction}`, [0.07, 0.07, 0.65], [along + direction * 0.17, across, 0.34], 'blue', [0, -direction * 0.48, 0]);
        for (const offset of [-1, 1]) box('handling_base', `${prefix}_bolt_${direction}_${offset}`, [0.055, 0.055, 0.035], [along + direction * 0.23, across + offset * 0.23, 0.0775], 'dark');
      }
    }
  }
  for (const index of [1, 2]) {
    const bridge = `handling_bridge_${index}`;
    const trolley = `handling_trolley_${index}`;
    const lift = `handling_lift_${index}`;
    const gripper = `handling_gripper_${index}`;
    for (const direction of [-1, 1]) {
      box(bridge, `cross_beam_${index}_${direction}`, [0.16, width + 0.4, 0.22], [direction * 0.22, 0, 0], 'steel');
      box(bridge, `cross_guide_${index}_${direction}`, [0.07, width + 0.3, 0.035], [direction * 0.22, 0, 0.1275], 'yellow');
      box(bridge, `end_carriage_${index}_${direction}`, [1, 0.42, 0.12], [0, direction * width / 2, -0.055], 'dark');
      box(gripper, `grip_bar_${index}_${direction}`, [0.16, 0.95, 0.08], [direction * 0.32, 0, 0.1], 'steel');
      for (const offset of [-1, 1]) box(gripper, `grip_pad_${index}_${direction}_${offset}`, [0.18, 0.2, 0.11], [direction * 0.32, offset * 0.36, 0.195], 'dark');
    }
    box(bridge, `drive_${index}`, [0.3, 0.28, 0.32], [0.48, -width / 2, 0.08], 'green');
    box(trolley, `trolley_${index}`, [0.78, 0.62, 0.16], [0, 0, 0.08], 'dark');
    box(trolley, `lift_guide_${index}`, [0.34, 0.32, 0.48], [0, 0, 0.27], 'blue');
    box(trolley, `lift_motor_${index}`, [0.22, 0.24, 0.3], [0.31, 0, 0.29], 'green');
    box(lift, `mast_${index}`, [0.18, 0.18, stroke + 0.64], [0, 0, stroke / 2 + 0.12], 'steel');
    box(gripper, `grip_mount_${index}`, [0.8, 0.34, 0.12], [0, 0, 0], 'steel');
  }
  const joints = handlingGantryJoints(parameters).map((joint, order) => {
    const index = Math.floor(order / 4) + 1;
    const axis = order % 4;
    const parents = ['handling_base', `handling_bridge_${index}`, `handling_trolley_${index}`, `handling_lift_${index}`];
    const children = [`handling_bridge_${index}`, `handling_trolley_${index}`, `handling_lift_${index}`, `handling_gripper_${index}`];
    const origins = [[0.6, width / 2, height + 0.38], [0, -width / 2 + 0.5, 0.25], [0, 0, -0.25], [0, 0, -0.25]];
    return `<joint name="${joint.name}" type="${joint.type}"><parent link="${parents[axis]}"/><child link="${children[axis]}"/><origin xyz="${origins[axis].join(' ')}" rpy="${axis === 3 ? `${Math.PI} 0 0` : '0 0 0'}"/><axis xyz="${['1 0 0', '0 1 0', '0 0 -1', '0 0 1'][axis]}"/><limit lower="${joint.lower}" upper="${joint.upper}" effort="10000" velocity="1"/></joint>`;
  }).join('');
  return `<robot name="parametric_handling_gantry">${[...links].map(([name, shapes]) => `<link name="${name}">${shapes.join('')}</link>`).join('')}${joints}</robot>`;
}
