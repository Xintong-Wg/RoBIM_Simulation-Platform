const MeshCollision = (() => {
  const epsilon = 1e-6;
  const sub = (first, second) => first.map((value, axis) => value - second[axis]);
  const dot = (first, second) => first.reduce((sum, value, axis) => sum + value * second[axis], 0);
  const cross = (first, second) => [first[1]*second[2]-first[2]*second[1], first[2]*second[0]-first[0]*second[2], first[0]*second[1]-first[1]*second[0]];
  const unit = vector => vector.map(value => value / Math.hypot(...vector));
  function bounds(points) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const point of points) for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
    return {min, max};
  }
  const overlaps = (first, second) => first.min.every((value, axis) => value <= second.max[axis] + epsilon && first.max[axis] >= second.min[axis] - epsilon);
  function triangleHit(first, second) {
    const firstEdges = first.map((point, index) => sub(first[(index+1)%3], point));
    const secondEdges = second.map((point, index) => sub(second[(index+1)%3], point));
    const firstNormal = cross(firstEdges[0], firstEdges[1]), secondNormal = cross(secondEdges[0], secondEdges[1]);
    const axes = [firstNormal, secondNormal, ...firstEdges.flatMap(edge => secondEdges.map(other => cross(edge, other))), ...firstEdges.map(edge => cross(firstNormal, edge)), ...secondEdges.map(edge => cross(secondNormal, edge))];
    for (const vector of axes) {
      const length = Math.hypot(...vector);
      if (length < 1e-10) continue;
      const direction = vector.map(value => value / length);
      const firstProjection = first.map(point => dot(point, direction)), secondProjection = second.map(point => dot(point, direction));
      if (Math.max(...firstProjection) < Math.min(...secondProjection) - epsilon || Math.max(...secondProjection) < Math.min(...firstProjection) - epsilon) return false;
    }
    return true;
  }
  function make(vertices) {
    if (!vertices.length || vertices.length % 9 || !Array.from(vertices).every(Number.isFinite)) throw new Error('碰撞网格三角形无效');
    const triangles = [];
    const parent = [], pointIds = new Map(), seeds = [];
    const root = index => {
      while (parent[index] !== index) {parent[index] = parent[parent[index]]; index = parent[index];}
      return index;
    };
    for (let offset = 0; offset < vertices.length; offset += 9) {
      const points = [Array.from(vertices.slice(offset, offset+3)), Array.from(vertices.slice(offset+3, offset+6)), Array.from(vertices.slice(offset+6, offset+9))];
      if (Math.hypot(...cross(sub(points[1], points[0]), sub(points[2], points[0]))) < 1e-10) continue;
      const ids = points.map(point => {
        const key = point.map(value => Math.round(value*1e5)).join(',');
        if (!pointIds.has(key)) {pointIds.set(key, parent.length); parent.push(parent.length); seeds.push(point);}
        return pointIds.get(key);
      });
      parent[root(ids[1])] = root(ids[0]); parent[root(ids[2])] = root(ids[0]);
      triangles.push({points, ...bounds(points)});
    }
    function branch(indices) {
      const box = bounds(indices.flatMap(index => [triangles[index].min, triangles[index].max]));
      if (indices.length <= 8) return {...box, indices, count: indices.length};
      const spans = box.max.map((value, axis) => value - box.min[axis]), axis = spans.indexOf(Math.max(...spans));
      indices.sort((first, second) => triangles[first].min[axis]+triangles[first].max[axis]-triangles[second].min[axis]-triangles[second].max[axis]);
      const middle = Math.floor(indices.length / 2);
      return {...box, left: branch(indices.slice(0, middle)), right: branch(indices.slice(middle)), count: indices.length};
    }
    if (!triangles.length) throw new Error('碰撞网格为空');
    const components = new Map();
    seeds.forEach((point, index) => {if (!components.has(root(index))) components.set(root(index), point);});
    return {triangles, tree: branch(triangles.map((triangle, index) => index)), seeds: [...components.values()], radius: Math.max(...vertices.filter((value,index)=>index%3===0).map((value,index)=>Math.hypot(vertices[index*3],vertices[index*3+1],vertices[index*3+2])))};
  }
  function rotate(point, quaternion) {
    const vector = quaternion.slice(0,3), twice = cross(vector, point).map(value => value*2);
    const other = cross(vector, twice);
    return point.map((value, axis) => value + quaternion[3]*twice[axis] + other[axis]);
  }
  function transform(point, pose) {return rotate(point, pose.quaternion).map((value, axis) => value + pose.position[axis]);}
  function inverse(point, pose) {return rotate(sub(point, pose.position), [...pose.quaternion.slice(0,3).map(value => -value), pose.quaternion[3]]);}
  function axisQuaternion(axis) {
    if (axis[2] < -1 + 1e-10) return [0,1,0,0];
    const quaternion = [-axis[1], axis[0], 0, 1+axis[2]], length = Math.hypot(...quaternion);
    return quaternion.map(value => value / length);
  }
  function rayBox(origin, direction, box, limit = Infinity) {
    let lower = 0, upper = limit;
    for (let axis=0;axis<3;axis++) {
      if (Math.abs(direction[axis]) < 1e-12) {if (origin[axis] < box.min[axis]-epsilon || origin[axis] > box.max[axis]+epsilon) return false; continue;}
      const first=(box.min[axis]-origin[axis])/direction[axis], second=(box.max[axis]-origin[axis])/direction[axis];
      lower=Math.max(lower,Math.min(first,second)); upper=Math.min(upper,Math.max(first,second));
      if (lower>upper+epsilon) return false;
    }
    return true;
  }
  function rayTriangle(origin, direction, points) {
    const first=sub(points[1],points[0]),second=sub(points[2],points[0]),perpendicular=cross(direction,second),determinant=dot(first,perpendicular);
    if(Math.abs(determinant)<1e-12)return null;
    const delta=sub(origin,points[0]),along=dot(delta,perpendicular)/determinant;
    if(along< -epsilon||along>1+epsilon)return null;
    const other=cross(delta,first),across=dot(direction,other)/determinant;
    if(across< -epsilon||along+across>1+epsilon)return null;
    const distance=dot(second,other)/determinant;
    return distance>=-epsilon?Math.max(0,distance):null;
  }
  function ray(mesh, origin, direction, limit = Infinity) {
    const hits=[];
    function visit(node) {
      if(!rayBox(origin,direction,node,limit))return;
      if(node.indices)for(const index of node.indices){const distance=rayTriangle(origin,direction,mesh.triangles[index].points);if(distance!==null&&distance<=limit+epsilon)hits.push(distance);}
      else {visit(node.left);visit(node.right);}
    }
    visit(mesh.tree);
    return hits.sort((first,second)=>first-second).filter((value,index,values)=>!index||Math.abs(value-values[index-1])>epsilon*10);
  }
  function inside(mesh, point) {
    if(!point.every((value,axis)=>value>=mesh.tree.min[axis]-epsilon&&value<=mesh.tree.max[axis]+epsilon))return false;
    const distances=ray(mesh,point,unit([1,.3713907,.5291173]));
    return distances[0]<epsilon||distances.length%2===1;
  }
  function check(tool, workpiece, pose) {
    const transformed = new Map(), boxes = new Map();
    function box(node) {
      if(!boxes.has(node)){
        const corners=[];
        for(const first of [node.min[0],node.max[0]])for(const second of [node.min[1],node.max[1]])for(const third of [node.min[2],node.max[2]])corners.push(transform([first,second,third],pose));
        boxes.set(node,bounds(corners));
      }
      return boxes.get(node);
    }
    function triangle(index) {
      if(!transformed.has(index))transformed.set(index,tool.triangles[index].points.map(point=>transform(point,pose)));
      return transformed.get(index);
    }
    function visit(first, second) {
      if(!overlaps(box(first),second))return null;
      if(first.indices&&second.indices){
        for(const toolIndex of first.indices)for(const materialIndex of second.indices){
          const points=triangle(toolIndex),material=workpiece.triangles[materialIndex];
          if(overlaps(bounds(points),material)&&triangleHit(points,material.points))return {hit:true,kind:'surface',tool_triangle:toolIndex,workpiece_triangle:materialIndex,point:points[0]};
        }
        return null;
      }
      if(!first.indices&&(second.indices||first.count>second.count))return visit(first.left,second)||visit(first.right,second);
      return visit(first,second.left)||visit(first,second.right);
    }
    if(!overlaps(box(tool.tree),workpiece.tree))return {hit:false};
    const contact=visit(tool.tree,workpiece.tree);
    if(contact)return contact;
    for(const point of tool.seeds){const world=transform(point,pose);if(inside(workpiece,world))return {hit:true,kind:'tool_inside',point:world};}
    for(const point of workpiece.seeds)if(inside(tool,inverse(point,pose)))return {hit:true,kind:'workpiece_inside',point};
    return {hit:false};
  }
  return {make, check, ray, inside, rotate, transform, inverse, axisQuaternion, triangleHit};
})();
if(typeof module !== 'undefined')module.exports=MeshCollision;
