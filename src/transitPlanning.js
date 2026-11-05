export function jointInterpolation(start, goal, axes) {
  const count = Math.max(1, ...goal.map((value, index) => Math.ceil(Math.abs(value - start[index]) / (axes[index].type === 'prismatic' ? 0.04 : 0.12))));
  return Array.from({ length: count }, (_, step) => start.map((value, index) => value + (goal[index] - value) * (step + 1) / count));
}

export function worldLiftTargets(start, goal, lift) {
  const height = Math.max(start[2], goal[2]) + lift;
  return [[start[0], start[1], height], [goal[0], goal[1], height]];
}

export function sixthAxisUnwind(values, axes) {
  const index = axes.findIndex(axis => /(?:joint[_-]?6|axis[_-]?6|j6)$/i.test(axis.name));
  if (index < 0 || axes[index].type === 'prismatic') return null;
  const value = values[index];
  if (Math.abs(value) < Math.PI) return null;
  const alternative = value - Math.sign(value) * Math.PI * 2;
  if (alternative < axes[index].lower || alternative > axes[index].upper || Math.abs(alternative) >= Math.abs(value)) return null;
  return values.map((current, axisIndex) => axisIndex === index ? alternative : current);
}

export function kinematicJointDistance(firstLink, secondLink, parents) {
  const ancestors = new Map();
  let current = firstLink;
  let distance = 0;
  while (current && !ancestors.has(current)) {
    ancestors.set(current, distance);
    const parent = parents.get(current);
    distance += parent?.moving ? 1 : 0;
    current = parent?.name;
  }
  current = secondLink;
  distance = 0;
  const visited = new Set();
  while (current && !visited.has(current)) {
    if (ancestors.has(current)) return ancestors.get(current) + distance;
    visited.add(current);
    const parent = parents.get(current);
    distance += parent?.moving ? 1 : 0;
    current = parent?.name;
  }
  return Infinity;
}
