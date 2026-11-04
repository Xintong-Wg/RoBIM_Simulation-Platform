export function triangleIntersectsRectangle(points, bounds) {
  const [first, second, third] = points;
  if (Math.max(first.x, second.x, third.x) < bounds.left || Math.min(first.x, second.x, third.x) > bounds.right ||
      Math.max(first.y, second.y, third.y) < bounds.top || Math.min(first.y, second.y, third.y) > bounds.bottom) return false;

  for (let edge = 0; edge < 3; edge++) {
    const start = edge === 0 ? first : edge === 1 ? second : third;
    const end = edge === 0 ? second : edge === 1 ? third : first;
    const axisX = start.y - end.y;
    const axisY = end.x - start.x;
    const firstValue = axisX * first.x + axisY * first.y;
    const secondValue = axisX * second.x + axisY * second.y;
    const thirdValue = axisX * third.x + axisY * third.y;
    const rectangleMinimum = Math.min(axisX * bounds.left, axisX * bounds.right) + Math.min(axisY * bounds.top, axisY * bounds.bottom);
    const rectangleMaximum = Math.max(axisX * bounds.left, axisX * bounds.right) + Math.max(axisY * bounds.top, axisY * bounds.bottom);
    if (Math.max(firstValue, secondValue, thirdValue) < rectangleMinimum ||
        Math.min(firstValue, secondValue, thirdValue) > rectangleMaximum) return false;
  }
  return true;
}
