const assert=require('node:assert/strict');
const fs=require('node:fs');
const planner=require('./path_planning.js');
const collision=require('./collision_geometry.js');
const settings={height:10,maxStep:5,maxRate:20,safeHeight:50,transitionLength:20,flameDiameter:2,kerfWidth:3,arcExitExtension:5};
const datasets=JSON.parse(fs.readFileSync('drawing_import.json','utf8')).cases.concat(JSON.parse(fs.readFileSync('features.json','utf8')));
for(const source of datasets){
  const prepared=planner.prepare(source,settings),again=planner.prepare(prepared,settings);
  assert.equal(prepared.meta.flame_diameter,2);
  assert.equal(prepared.meta.kerf,3);
  assert.equal(prepared.meta.arc_exit_extension,5);
  assert.equal(prepared.cuts.reduce((sum,cut)=>sum+cut.moves.length,0),again.cuts.reduce((sum,cut)=>sum+cut.moves.length,0),'planning accumulates points');
  let prior=null;
  for(const cut of prepared.cuts)for(const move of cut.moves){
    assert(move.point_type&&planner.roles[move.point_type]);
    assert(Math.abs(move.axis.reduce((sum,value)=>sum+value*value,0)-1)<1e-6);
    assert(Math.abs(move.x_axis.reduce((sum,value,index)=>sum+value*move.axis[index],0))<1e-6);
    assert(planner.angle(planner.rotate([0,0,1],move.quaternion),move.axis)<1e-6);
    if(planner.active(move.cmd)){
      if(move.cmd==='LEAD'&&cut.pierce_strategy==='切线起弧')assert(move.to[2]-move.impact[2]<=10+1e-5&&move.to[2]-move.impact[2]>0);
      else if(move.cmd!=='PIERCE')assert(Math.abs(move.to[2]-move.impact[2]-10)<1e-5);
      for(let axis=0;axis<3;axis++)assert(Math.abs(move.to[axis]+move.ray_length*move.axis[axis]-move.impact[axis])<1e-5);
    }
    if(move.cmd==='CUT'&&move.point_type==='process'){
      const tangent=[move.path_tangent[0],move.path_tangent[1],move.path_tangent[2]||0],length=Math.hypot(...tangent);
      assert(move.x_axis.reduce((sum,value,index)=>sum+value*tangent[index]/length,0)>1-1e-6,'normal process X must follow contour tangent');
    }
    if(prior){const turn=planner.quaternionAngle(prior.quaternion,move.quaternion)*180/Math.PI;assert(turn<=5+1e-6,source.name+' large orientation step '+turn);assert(turn<1e-5||move.min_duration>=turn/20-1e-6);}
    prior=move;
  }
  const higher=planner.prepare(source,{...settings,height:16});
  for(const cut of higher.cuts)for(const move of cut.moves)if(move.cmd==='CUT')assert(Math.abs(move.to[2]-move.impact[2]-16)<1e-5);
}
const folded=datasets.find(item=>item.name.includes('合并·折角'));
const halfOpen=datasets.find(item=>item.name.includes('半开放180° 正坡'));
assert(halfOpen.cuts[0].moves.some(move=>move.sever_phase==='entry'));
assert(halfOpen.cuts[0].moves.some(move=>move.sever_phase==='exit'));
const shortTransition=planner.prepare(folded,{...settings,transitionLength:10}),longTransition=planner.prepare(folded,{...settings,transitionLength:30});
for(const [prepared,distance] of [[shortTransition,10],[longTransition,30]]){
  const moves=prepared.cuts[0].moves,corner=moves.find(move=>move.point_type==='corner'),entry=moves.find(move=>move.note==='转角前过渡点'),exit=moves.find(move=>move.note==='转角后过渡点');
  assert(Math.abs(Math.hypot(...corner.impact.map((value,index)=>value-entry.impact[index]))-distance)<1e-5,'transition distance not applied');
  assert(moves.indexOf(entry)<moves.indexOf(corner)&&moves.indexOf(corner)<moves.indexOf(exit),'corner semantic order');
  assert(moves.find(move=>move.cmd==='PIERCE').point_type==='arc_start');
  assert(moves.find(move=>move.cmd==='ARC_OFF').point_type==='arc_end');
  for(let index=1;index<moves.length;index++)if(planner.active(moves[index].cmd)&&planner.active(moves[index-1].cmd)){
    const travel=Math.hypot(...moves[index].to.map((value,axis)=>value-moves[index-1].to[axis]));
    assert(travel>.1||planner.quaternionAngle(moves[index].quaternion,moves[index-1].quaternion)<1e-6,'hot stationary rotation');
  }
}
function box(min,max){
  const points=[[min[0],min[1],min[2]],[max[0],min[1],min[2]],[max[0],max[1],min[2]],[min[0],max[1],min[2]],[min[0],min[1],max[2]],[max[0],min[1],max[2]],[max[0],max[1],max[2]],[min[0],max[1],max[2]]];
  const faces=[[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
  return faces.flatMap(face=>face.flatMap(index=>points[index]));
}
const outer=collision.make(box([-10,-10,-10],[10,10,10])),tool=collision.make(box([-1,-1,-1],[1,1,1]));
const pose=position=>({position,quaternion:[0,0,0,1]});
assert(!collision.check(tool,outer,pose([20,0,0])).hit);
assert(collision.check(tool,outer,pose([10,0,0])).hit);
assert.equal(collision.check(tool,outer,pose([0,0,0])).kind,'tool_inside');
assert.equal(collision.check(outer,tool,pose([0,0,0])).kind,'workpiece_inside');
assert(!collision.triangleHit([[0,0,0],[1,0,0],[0,1,0]],[[2,2,0],[3,2,0],[2,3,0]]));
assert(collision.triangleHit([[0,0,0],[1,0,0],[0,1,0]],[[.1,.1,-1],[.1,.1,1],[.8,.1,0]]));
assert.deepEqual(collision.ray(outer,[0,0,20],[0,0,-1]),[10,30]);
const rotated=collision.check(tool,outer,{position:[10.5,0,0],quaternion:[0,0,Math.sin(Math.PI/8),Math.cos(Math.PI/8)]});assert(rotated.hit);
assert(!collision.check(tool,outer,{position:[12,0,0],quaternion:[0,0,Math.sin(Math.PI/8),Math.cos(Math.PI/8)]}).hit);
assert(collision.check(collision.make([...box([20,20,20],[21,21,21]),...box([-1,-1,-1],[1,1,1])]),outer,pose([0,0,0])).hit);
console.log('PASS: global height; full XYZ orientation and step/rate limits; repeat planning; mesh intersections/containment/disconnected components; coplanar separation; ray; rotated tools');
