export const defaultTcpOffsetMm = [0, 0, 800];

export function waitingPointPosition(currentTcp, tcpOffsetMm = defaultTcpOffsetMm) {
  if (!Array.isArray(currentTcp) || currentTcp.length !== 3) throw new Error('等待点缺少当前 TCP 位置');
  if (!Array.isArray(tcpOffsetMm) || tcpOffsetMm.length !== 3 || tcpOffsetMm.some(value => !Number.isFinite(Number(value)))) throw new Error('等待点 TCP 偏移必须是三个有限数值');
  return currentTcp.map((value, axis) => value + Number(tcpOffsetMm[axis]) / 1000);
}

export function waitingAxisTarget(currentValue, offset, type, lower, upper) {
  const numeric = Number(offset ?? 0);
  if (!Number.isFinite(numeric)) throw new Error('外部轴偏移必须是有限数值');
  const target = currentValue + (type === 'prismatic' ? numeric / 1000 : numeric * Math.PI / 180);
  if (target < lower || target > upper) throw new Error('等待点外部轴偏移超出轴限位');
  return target;
}
