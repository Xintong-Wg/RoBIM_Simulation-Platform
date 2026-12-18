const CutSimulation = (() => {
  const subtract=(first,second)=>first.map((value,axis)=>value-second[axis]);
  const dot=(first,second)=>first.reduce((sum,value,axis)=>sum+value*second[axis],0);
  const mix=(first,second,fraction)=>first.map((value,axis)=>value+(second[axis]-value)*fraction);
  const length=vector=>Math.hypot(...vector);
  const unit=vector=>vector.map(value=>value/(length(vector)||1));
  function subdivide(vertices,spacing,limit=200000){
    const samples=[],pending=[];
    for(let offset=0;offset<vertices.length;offset+=9)pending.push([vertices.slice(offset,offset+3),vertices.slice(offset+3,offset+6),vertices.slice(offset+6,offset+9)]);
    while(pending.length){
      if(samples.length+pending.length>limit)throw new Error('连接面采样超过上限，请缩小零件或增大焰径；未判定切断');
      const triangle=pending.pop();
      const edges=triangle.map((point,index)=>length(subtract(point,triangle[(index+1)%3])));
      const longest=edges.indexOf(Math.max(...edges));
      if(edges[longest]>spacing){
        const first=triangle[longest],second=triangle[(longest+1)%3],third=triangle[(longest+2)%3],middle=mix(first,second,.5);
        pending.push([first,middle,third],[middle,second,third]);
      }else samples.push({triangle,point:triangle[0].map((value,axis)=>(value+triangle[1][axis]+triangle[2][axis])/3)});
    }
    return samples;
  }
  function compile(interfaceVertices,segments,{radius,thickness,maxSamples=200000}={}){
    if(!(radius>0&&thickness>0))throw new Error('焰径或板厚无效');
    const spacing=Math.max(.1,Math.min(1,radius/2));
    const samples=subdivide(interfaceVertices,spacing,maxSamples);
    const cellSize=Math.max(radius*2,thickness/3),buckets=new Map(),beams=[];
    const key=point=>point.map(value=>Math.floor(value/cellSize)).join(',');
    const indices=point=>point.map(value=>Math.floor(value/cellSize));
    for(const segment of segments){
      const travel=length(subtract(segment.endTcp,segment.startTcp));
      const turn=Math.acos(Math.max(-1,Math.min(1,dot(unit(segment.startAxis),unit(segment.endAxis)))));
      const reach=thickness/Math.max(.05,-segment.startAxis[2])+thickness/Math.max(.05,-segment.endAxis[2])+radius*2;
      const count=Math.max(1,Math.ceil((travel+turn*reach)/(spacing/2)));
      if(count>100000||beams.length+count>200000)throw new Error('火焰扫掠采样超过上限；未判定切断');
      for(let step=0;step<=count;step++){
        const fraction=step/count,origin=mix(segment.startTcp,segment.endTcp,fraction),axis=unit(mix(segment.startAxis,segment.endAxis,fraction));
        if(axis[2]>=-.01)continue;
        const start=Math.max(0,(radius-origin[2])/axis[2]),end=(-thickness-radius-origin[2])/axis[2];
        if(end<start)continue;
        const from=origin.map((value,index)=>value+axis[index]*start),to=origin.map((value,index)=>value+axis[index]*end);
        const min=indices(from.map((value,index)=>Math.min(value,to[index])-radius));
        const max=indices(from.map((value,index)=>Math.max(value,to[index])+radius));
        const beam={origin,axis,start,end,time:segment.frame+fraction};
        const beamIndex=beams.length;beams.push(beam);
        for(let column=min[0];column<=max[0];column++)for(let row=min[1];row<=max[1];row++)for(let layer=min[2];layer<=max[2];layer++){
          const bucketKey=[column,row,layer].join(',');
          if(!buckets.has(bucketKey))buckets.set(bucketKey,[]);
          buckets.get(bucketKey).push(beamIndex);
        }
      }
    }
    function firstHit(point){
      let earliest=Infinity;
      const center=indices(point),candidates=new Set();
      for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(let dz=-1;dz<=1;dz++){
        for(const index of buckets.get([center[0]+dx,center[1]+dy,center[2]+dz].join(','))||[])candidates.add(index);
      }
      for(const index of candidates){
        const beam=beams[index];
        if(beam.time>=earliest)continue;
        const delta=subtract(point,beam.origin),along=dot(delta,beam.axis);
        if(along<beam.start||along>beam.end)continue;
        const perpendicular=delta.map((value,axis)=>value-along*beam.axis[axis]);
        if(dot(perpendicular,perpendicular)<=radius*radius+1e-9)earliest=beam.time;
      }
      return earliest;
    }
    for(const sample of samples)sample.time=Math.max(...sample.triangle.map(firstHit),firstHit(sample.point));
    return {samples,spacing,radius,beamCount:beams.length,evaluate(frame,fraction){
      const time=frame+fraction,remaining=samples.filter(sample=>sample.time>time);
      return {remaining,disconnected:samples.length>0&&remaining.length===0,total:samples.length,spacing};
    }};
  }
  return {compile};
})();
if(typeof module!=='undefined')module.exports=CutSimulation;
