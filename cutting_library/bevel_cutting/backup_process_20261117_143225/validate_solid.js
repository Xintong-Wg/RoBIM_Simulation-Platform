const assert = require('node:assert/strict');
const {buildBevelSolid} = require('./solid_geometry.js');
const fs = require('node:fs');
const subtract = (first, second) => first.map((value, axis) => value - second[axis]);
const dot = (first, second) => first.reduce((sum, value, axis) => sum + value * second[axis], 0);
const cross = (first, second) => [first[1]*second[2]-first[2]*second[1],first[2]*second[0]-first[0]*second[2],first[0]*second[1]-first[1]*second[0]];
const normalize = vector => vector.map(value => value / Math.hypot(...vector));
function area(polygon) {
  let result = 0;
  for (let index = 1; index < polygon.length - 1; index++) result += Math.hypot(...cross(subtract(polygon[index],polygon[0]),subtract(polygon[index+1],polygon[0]))) / 2;
  return result;
}
function checkConvex(contour, thickness) {
  const points = contour.points.map(point => [...point,0]);
  const triangles = points.slice(2).map((point,index) => [0,index+1,index+2]);
  const solid = buildBevelSolid([contour],thickness,triangles);
  const levels=[...new Set([0,-thickness,...contour.edges.flatMap(edge=>(edge.bevels||[]).map(bevel=>-bevel.height))])].sort((first,second)=>first-second);
  for(let level=1;level<levels.length;level++)checkSlab(levels[level-1],levels[level]);
  function checkSlab(lower,upper){
  const planes = [{normal:[0,0,1],offset:upper},{normal:[0,0,-1],offset:-lower}];
  function add(normal, point) {
    normal = normalize(normal);
    planes.push({normal,offset:dot(normal,point)});
  }
  for (const edge of contour.edges) {
    const first = [...edge.points[0],0], second = [...edge.points.at(-1),0];
    const tangent = normalize(subtract(second,first));
    const normal = contour.material_side === 'right' ? [tangent[1],-tangent[0],0] : [-tangent[1],tangent[0],0];
    for(let index=1;index<edge.points.length;index++){
      const start=[...edge.points[index-1],0],end=[...edge.points[index],0],direction=normalize(subtract(end,start));
      add(contour.material_side==='right'?[-direction[1],direction[0],0]:[direction[1],-direction[0],0],start);
    }
    for (const bevel of edge.bevels || []) {
      const slope = Math.tan(Math.abs(bevel.angle)*Math.PI/180);
      if(lower>=-bevel.height-1e-6)add([normal[0],normal[1],bevel.angle>0?-slope:slope].map(value=>-value),[first[0],first[1],bevel.angle>0?-bevel.height:0]);
      else if (bevel.angle < 0) add(normal.map(value=>-value),first.map((value,axis)=>value+normal[axis]*bevel.height*slope));
    }
  }
  const actual = planes.map(()=>0);
  for (const vertices of Object.values(solid)) for (let index=0;index<vertices.length;index+=9) {
    let triangle = [vertices.slice(index,index+3),vertices.slice(index+3,index+6),vertices.slice(index+6,index+9)];
    for(const boundary of planes.slice(0,2))triangle=clipPolygon(triangle,boundary);
    if(triangle.length<3||area(triangle)<1e-7)continue;
    for (const point of triangle) assert(planes.every(plane=>dot(point,plane.normal)<=plane.offset+1e-5),JSON.stringify({point,violations:planes.map((plane,index)=>({index,distance:dot(point,plane.normal)-plane.offset})).filter(value=>value.distance>1e-5)}));
    const face = planes.findIndex(plane=>triangle.every(point=>Math.abs(dot(point,plane.normal)-plane.offset)<1e-5));
    assert(face>=0,'unexpected internal face');
    actual[face] += area(triangle);
  }
  const span = Math.max(...points.flat().map(Math.abs),thickness)*20+100;
  for (let index=0;index<planes.length;index++) {
    const face = planes[index], basis=normalize(cross(face.normal,Math.abs(face.normal[2])<.9?[0,0,1]:[1,0,0]));
    const other=cross(face.normal,basis), center=face.normal.map(value=>value*face.offset);
    let polygon=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([along,across])=>center.map((value,axis)=>value+span*(along*basis[axis]+across*other[axis])));
    for (const plane of planes) {
      const clipped=[];
      for (let pointIndex=0;pointIndex<polygon.length;pointIndex++) {
        const first=polygon[pointIndex],second=polygon[(pointIndex+1)%polygon.length];
        const start=dot(first,plane.normal)-plane.offset,end=dot(second,plane.normal)-plane.offset;
        if(start<=1e-7)clipped.push(first);
        if((start< -1e-7&&end>1e-7)||(start>1e-7&&end< -1e-7))clipped.push(first.map((value,axis)=>value+(second[axis]-value)*start/(start-end)));
      }
      polygon=clipped;
    }
    const expected=(index===0&&upper!==0)||(index===1&&lower!==-thickness)?0:area(polygon);
    assert(Math.abs(expected-actual[index])<Math.max(.001,expected*1e-7),`face ${index}: expected ${expected}, actual ${actual[index]}`);
  }
  }
}
function clipPolygon(polygon,plane){
  const result=[];
  for(let index=0;index<polygon.length;index++){
    const first=polygon[index],second=polygon[(index+1)%polygon.length];
    const start=dot(first,plane.normal)-plane.offset,end=dot(second,plane.normal)-plane.offset;
    if(start<=1e-7)result.push(first);
    if((start< -1e-7&&end>1e-7)||(start>1e-7&&end< -1e-7))result.push(first.map((value,axis)=>value+(second[axis]-value)*start/(start-end)));
  }
  return result;
}
const source=JSON.parse(fs.readFileSync(process.argv[2]||require('node:path').join(__dirname,'solid_regression.json'),'utf8'));
for(const item of source.cases)checkConvex(item.contours[0],item.meta.thickness);
for(const angle of [-45,45])for(const height of [8,20]){
  const points=[[0,0],[0,100],[100,100],[100,0]];
  const contour={points,material_side:'right',edges:points.map((point,index)=>({points:[point,points[(index+1)%4]],bevels:index===1?[{angle,height,range:[0,100]}]:[]}))};
  checkConvex(contour,20);
}
function checkContained(contours,triangles){
  const solid=buildBevelSolid(contours,20,triangles);
  function inside(point,polygon,boundary=true){
    let result=false;
    for(let index=0,previous=polygon.length-1;index<polygon.length;previous=index++){
      const first=polygon[index],second=polygon[previous];
      const delta=[second[0]-first[0],second[1]-first[1]],length=dot(delta,delta);
      const fraction=Math.max(0,Math.min(1,dot(subtract(point.slice(0,2),first),delta)/length));
      if(Math.hypot(point[0]-first[0]-fraction*delta[0],point[1]-first[1]-fraction*delta[1])<1e-5)return boundary;
      if((first[1]>point[1])!==(second[1]>point[1])&&point[0]<(second[0]-first[0])*(point[1]-first[1])/(second[1]-first[1])+first[0])result=!result;
    }
    return result;
  }
  for(const vertices of Object.values(solid))for(let index=0;index<vertices.length;index+=9){
    const triangle=[vertices.slice(index,index+3),vertices.slice(index+3,index+6),vertices.slice(index+6,index+9)];
    for(const weights of [[1/3,1/3,1/3],[.8,.1,.1],[.1,.8,.1],[.1,.1,.8]]){
      const point=triangle[0].map((value,axis)=>triangle.reduce((sum,vertex,corner)=>sum+vertex[axis]*weights[corner],0));
      assert(inside(point,contours[0].points),'outside concave contour');
      for(const hole of contours.slice(1))assert(!inside(point,hole.points,false),'face fills hole');
    }
  }
  assert(solid.bevel.length>0);
}
function contourFor(points,hole=false){return {points,hole,material_side:'right',edges:points.map((point,index)=>({points:[point,points[(index+1)%points.length]],bevels:index===1?[{angle:-45,height:8,range:[10,30]}]:[]}))};}
checkContained([contourFor([[0,0],[0,100],[40,100],[40,40],[100,40],[100,0]])],[[0,1,2],[0,2,3],[0,3,4],[0,4,5]]);
checkContained([contourFor([[0,0],[0,100],[100,100],[100,0]]),contourFor([[30,30],[70,30],[70,70],[30,70]],true)],[[0,1,7],[0,7,4],[1,2,6],[1,6,7],[2,3,5],[2,5,6],[3,0,4],[3,4,5]]);
console.log('PASS: DXF convex solid face areas; no material overflow; short chamfer; arc junction; positive/negative bevel; remaining vertical wall');
