function buildBevelSolid(contours, thickness, capTriangles, options = {}) {
  const tolerance = 1e-7;
  const subtract = (first, second) => first.map((value, axis) => value - second[axis]);
  const dot = (first, second) => first.reduce((sum, value, axis) => sum + value * second[axis], 0);
  const cross = (first, second) => [first[1] * second[2] - first[2] * second[1], first[2] * second[0] - first[0] * second[2], first[0] * second[1] - first[1] * second[0]];
  const normalize = vector => {
    const length = Math.hypot(...vector);
    return vector.map(value => value / length);
  };
  const origin = contours.find(contour => !contour.hole).points[0];
  const local = point => [point[0] - origin[0], point[1] - origin[1], point[2] || 0];
  const flat = contours.flatMap(contour => contour.points.map(local));
  const extent = Math.max(thickness, ...flat.map(point => Math.hypot(...point))) * 4 + 1;
  const plane = (normal, point, kind = 'plate') => {
    const direction = normalize(normal);
    return {normal: direction, offset: dot(direction, point), kind};
  };
  const distance = (point, boundary) => dot(point, boundary.normal) - boundary.offset;
  function clean(polygon) {
    return polygon.filter((point, index) => Math.hypot(...subtract(point, polygon[(index + polygon.length - 1) % polygon.length])) > tolerance);
  }
  function clip(polygon, boundary, keepInside = true) {
    const result = [];
    for (let index = 0; index < polygon.length; index++) {
      const first = polygon[index], second = polygon[(index + 1) % polygon.length];
      const firstDistance = distance(first, boundary), secondDistance = distance(second, boundary);
      const firstInside = keepInside ? firstDistance <= tolerance : firstDistance >= -tolerance;
      const secondInside = keepInside ? secondDistance <= tolerance : secondDistance >= -tolerance;
      if (firstInside) result.push(first);
      if (firstInside !== secondInside) {
        const fraction = firstDistance / (firstDistance - secondDistance);
        result.push(first.map((value, axis) => value + fraction * (second[axis] - value)));
      }
    }
    return clean(result);
  }
  function difference(polygon, cutter) {
    let remaining = polygon;
    const outside = [];
    for (const boundary of cutter.planes) {
      if (remaining.length < 3) break;
      const distances = remaining.map(point => distance(point, boundary));
      if (distances.every(value => value <= tolerance)) continue;
      if (distances.every(value => value >= -tolerance)) return [...outside, remaining];
      const fragment = clip(remaining, boundary, false);
      if (fragment.length >= 3) outside.push(fragment);
      remaining = clip(remaining, boundary);
    }
    return outside;
  }
  const cutters = [];
  const walls = [];
  for (const contour of contours) {
    const sections = [];
    for (const edge of contour.edges) {
      const lengths = [0];
      for (let index = 1; index < edge.points.length; index++) lengths.push(lengths.at(-1) + Math.hypot(...subtract(edge.points[index], edge.points[index - 1])));
      const total = lengths.at(-1);
      const stops = [...lengths, ...(edge.bevels || []).flatMap(bevel => bevel.range || [0, total])].sort((first, second) => first - second).filter((value, index, values) => !index || value - values[index - 1] > tolerance);
      function at(location) {
        const index = lengths.findIndex(value => value >= location - tolerance);
        if (index <= 0) return local(edge.points[0]);
        const fraction = (location - lengths[index - 1]) / (lengths[index] - lengths[index - 1]);
        return local(edge.points[index - 1].map((value, axis) => value + fraction * (edge.points[index][axis] - value)));
      }
      for (let index = 1; index < stops.length; index++) {
        const first = at(stops[index - 1]), second = at(stops[index]);
        if (Math.hypot(...subtract(second, first)) <= tolerance) continue;
        const middle = (stops[index - 1] + stops[index]) / 2;
        const bevel = (edge.bevels || []).find(value => middle >= (value.range || [0, total])[0] && middle <= (value.range || [0, total])[1]);
        sections.push({first, second, tangent: normalize(subtract(second, first)), bevel, edge, start: stops[index - 1], end: stops[index], total});
      }
    }
    for (let index = 0; index < sections.length; index++) {
      const current = sections[index], previous = sections[(index + sections.length - 1) % sections.length], next = sections[(index + 1) % sections.length];
      const {first, second, tangent, bevel} = current;
      walls.push([first, second, [second[0], second[1], -thickness], [first[0], first[1], -thickness]]);
      if (!bevel) continue;
      const normal = contour.material_side === 'left' ? [-tangent[1], tangent[0], 0] : [tangent[1], -tangent[0], 0];
      const slope = Math.tan(Math.abs(bevel.angle) * Math.PI / 180), width = bevel.height * slope;
      const planes = [plane(normal.map(value => -value), first)];
      planes.push(plane([normal[0], normal[1], bevel.angle > 0 ? -slope : slope], [first[0], first[1], bevel.angle > 0 ? -bevel.height : bevel.height - thickness], 'bevel'));
      if (bevel.angle < 0) planes.push(plane([0, 0, 1], [0, 0, bevel.height - thickness]));
      else planes.push(plane([0, 0, -1], [0, 0, -bevel.height]));
      for (const [neighbor, point, start] of [[previous, first, true], [next, second, false]]) {
        const internal = neighbor.edge === current.edge;
        let direction = tangent, extension = 0;
        if (internal && neighbor.bevel === bevel) direction = normalize(tangent.map((value, axis) => value + neighbor.tangent[axis]));
        else if (!internal) {
          const turn = Math.abs(tangent[0] * neighbor.tangent[1] - tangent[1] * neighbor.tangent[0]);
          extension = turn > tolerance ? Math.min(extent, width * (1 + Math.abs(dot(tangent, neighbor.tangent)) / turn)) : 0;
          if (start && bevel.no_start_extension || !start && bevel.no_end_extension) extension = 0;
        }
        const sign = start ? -1 : 1;
        planes.push(plane(direction.map(value => sign * value), point.map((value, axis) => value + sign * tangent[axis] * extension)));
      }
      cutters.push({planes});
    }
  }
  const cells = capTriangles.map(triangle => {
    const points = triangle.map(index => flat[index]);
    const orientation = cross(subtract(points[1], points[0]), subtract(points[2], points[0]))[2];
    return points.map((point, index) => {
      const tangent = subtract(points[(index + 1) % 3], point);
      return plane(orientation > 0 ? [tangent[1], -tangent[0], 0] : [-tangent[1], tangent[0], 0], point);
    });
  });
  const result = {plate: [], bevel: []};
  if (options.includeScrap) {result.scrap = [];result.interface = [];}
  function emit(polygon, kind) {
    for (let index = 1; index < polygon.length - 1; index++) {
      const triangle = [polygon[0], polygon[index], polygon[index + 1]];
      if (Math.hypot(...cross(subtract(triangle[1], triangle[0]), subtract(triangle[2], triangle[0]))) < tolerance) continue;
      result[kind].push(...triangle.flatMap(point => [point[0] + origin[0], point[1] + origin[1], point[2]]));
    }
  }
  function remaining(polygon, excluded = -1, boundary = null) {
    let fragments = [polygon];
    for (let index = 0; index < cutters.length && fragments.length; index++) {
      if (index === excluded) continue;
      if (boundary && index > excluded && cutters[index].planes.some(other => dot(other.normal, boundary.normal) > 1 - tolerance && Math.abs(other.offset - boundary.offset) < tolerance)) continue;
      fragments = fragments.flatMap(fragment => difference(fragment, cutters[index]));
    }
    return fragments;
  }
  function emitRemoved(polygon) {
    if (!options.includeScrap) return;
    let fragments = [polygon];
    for (const cutter of cutters) {
      const outside = [];
      for (const fragment of fragments) {
        let removed = fragment;
        for (const boundary of cutter.planes) removed = clip(removed, boundary);
        if (removed.length >= 3) emit(removed, 'scrap');
        outside.push(...difference(fragment, cutter));
      }
      fragments = outside;
    }
  }
  const stockContours=options.stockContours;
  const stockFlat=stockContours?.flatMap(contour=>contour.points.map(local));
  const stockWalls=stockContours?.flatMap(contour=>contour.edges.flatMap(edge=>edge.points.slice(1).map((second,index)=>{
    const first=local(edge.points[index]),end=local(second);
    return [first,end,[end[0],end[1],-thickness],[first[0],first[1],-thickness]];
  })));
  function onStockWall(polygon){
    return stockWalls.some(wall=>{
      const direction=subtract(wall[1],wall[0]),length=dot(direction,direction);
      return polygon.every(point=>{
        const fraction=dot(subtract([point[0],point[1],0],wall[0]),direction)/length;
        return fraction>=-tolerance&&fraction<=1+tolerance&&Math.hypot(point[0]-wall[0][0]-fraction*direction[0],point[1]-wall[0][1]-fraction*direction[1])<tolerance;
      });
    });
  }
  function emitStockRemoved(polygon){
    let outside=[polygon];
    for(const cell of cells){
      outside=outside.flatMap(fragment=>difference(fragment,{planes:cell}));
      let inside=polygon;
      for(const boundary of cell)inside=clip(inside,boundary);
      if(inside.length>=3)emitRemoved(inside);
    }
    for(const fragment of outside)emit(fragment,'scrap');
  }
  for (const triangle of capTriangles) {
    for (const height of [0, -thickness]) {
      const polygon = triangle.map(index => [flat[index][0], flat[index][1], height]);
      for (const fragment of remaining(polygon)) emit(fragment, 'plate');
      if(!stockContours)emitRemoved(polygon);
    }
  }
  for (const wall of walls) {
    for (const fragment of remaining(wall)) {
      emit(fragment, 'plate');
      if(options.includeScrap&&stockContours&&!onStockWall(fragment)){
        emit(fragment.slice().reverse(),'scrap');emit(fragment,'interface');
      }
    }
    if(!stockContours)emitRemoved(wall);
  }
  if(options.includeScrap&&stockContours){
    for(const triangle of options.stockTriangles)for(const height of [0,-thickness])emitStockRemoved(triangle.map(index=>[stockFlat[index][0],stockFlat[index][1],height]));
    for(const wall of stockWalls)emitStockRemoved(wall);
  }
  const heightPlanes = [plane([0, 0, 1], [0, 0, 0]), plane([0, 0, -1], [0, 0, -thickness])];
  for (let cutterIndex = 0; cutterIndex < cutters.length; cutterIndex++) {
    const cutter = cutters[cutterIndex];
    for (let faceIndex = 1; faceIndex < cutter.planes.length; faceIndex++) {
      const boundary = cutter.planes[faceIndex];
      if (Math.abs(boundary.normal[2]) > 1 - tolerance) continue;
      const basis = normalize(cross(boundary.normal, Math.abs(boundary.normal[2]) < .9 ? [0, 0, 1] : [1, 0, 0]));
      const other = cross(boundary.normal, basis), center = boundary.normal.map(value => value * boundary.offset);
      let face = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([along, across]) => center.map((value, axis) => value + extent * (along * basis[axis] + across * other[axis])));
      for (const clipPlane of [...cutter.planes, ...heightPlanes]) face = clip(face, clipPlane);
      if (face.length < 3) continue;
      for (const cell of cells) {
        let fragment = face;
        for (const clipPlane of cell) fragment = clip(fragment, clipPlane);
        if (fragment.length < 3) continue;
        const onWall = walls.some(wall => {
          const wallNormal = normalize(cross(subtract(wall[1], wall[0]), [0, 0, -1]));
          const wallPlane = plane(wallNormal, wall[0]);
          return fragment.every(point => Math.abs(distance(point, wallPlane)) < tolerance);
        });
        if (onWall) continue;
        for (const piece of remaining(fragment, cutterIndex, boundary)) {
          emit(piece, boundary.kind);
          if (options.includeScrap) {emit(piece.slice().reverse(), 'scrap');emit(piece,'interface');}
        }
      }
    }
  }
  return result;
}

if (typeof module !== 'undefined') module.exports = {buildBevelSolid};
