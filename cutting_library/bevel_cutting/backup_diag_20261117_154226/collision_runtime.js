function rebuildCollisionTool(){
  const calibrated=TORCH_MODELS[curTorch].positions.slice();
  const rotation=new THREE.Quaternion().setFromUnitVectors(dirVec.clone().normalize(),new THREE.Vector3(0,0,1));
  for(let index=0;index<calibrated.length;index+=3){
    const point=new THREE.Vector3(calibrated[index],calibrated[index+1],calibrated[index+2]).sub(tcpVec).applyQuaternion(rotation);
    calibrated[index]=point.x;calibrated[index+1]=point.y;calibrated[index+2]=point.z;
  }
  toolCollider=MeshCollision.make(calibrated);
  lastCollisionProbe=0;
}
function selectedCollider(){return document.getElementById('collisionmaterial').value==='finished'?finishedCollider:rawCollider;}
function collisionPose(pose){return {position:pose.pos.toArray(),quaternion:pose.quaternion.toArray()};}
function interpolateFrame(previous,frame,fraction){
  const quaternion=previous.quaternion.clone().slerp(frame.quaternion,fraction);
  const axis=new THREE.Vector3(0,0,1).applyQuaternion(quaternion);
  const impact=previous.impact.clone().lerp(frame.impact,fraction);
  let position=previous.pos.clone().lerp(frame.pos,fraction);
  if(ProcessPlanning.active(previous.cmd)&&ProcessPlanning.active(frame.cmd)){
    const gap=(previous.pos.z-previous.impact.z)*(1-fraction)+(frame.pos.z-frame.impact.z)*fraction;
    position=impact.clone().addScaledVector(axis,gap/axis.z);
  }
  return {pos:position,impact,quaternion,axis,cmd:frame.cmd,cutId:frame.cutId,pointType:frame.pointType,rayLength:position.distanceTo(impact)};
}
function scheduleCollisionCheck(){
  playing=false;btn.textContent='▶ 播放';
  const epoch=++collisionEpoch;
  collisionReport=null;
  document.getElementById('collisionstatus').textContent='全路径：等待校验';
  document.getElementById('collisionresults').replaceChildren();
  setTimeout(()=>{if(epoch===collisionEpoch)runCollisionCheck();},0);
}
async function runCollisionCheck(){
  const epoch=++collisionEpoch, snapshot=frames.slice(), tool=toolCollider, material=selectedCollider();
  const mode=document.getElementById('collisionmaterial').value;
  const summary={complete:false,material:mode,tool:curTorch,sample_surface_step_mm:2,sample_angle_step_deg:1,checked:0,contacts:[],segments:0};
  collisionReport=summary;
  const statusElement=document.getElementById('collisionstatus');
  let elapsed=0,lastYield=performance.now();
  try{
    for(let index=0;index<snapshot.length;index++){
      const frame=snapshot[index],previous=snapshot[Math.max(0,index-1)];
      const turn=previous.quaternion.angleTo(frame.quaternion);
      let travelBound=previous.pos.distanceTo(frame.pos)+tool.radius*turn;
      if(ProcessPlanning.active(previous.cmd)&&ProcessPlanning.active(frame.cmd)){
        const firstGap=previous.pos.z-previous.impact.z,secondGap=frame.pos.z-frame.impact.z;
        const downward=Math.max(.01,Math.min(-previous.axis.z,-frame.axis.z)-turn);
        travelBound=previous.impact.distanceTo(frame.impact)+Math.abs(secondGap-firstGap)/downward+Math.max(firstGap,secondGap)*turn/(downward*downward)+tool.radius*turn;
      }
      const steps=Math.max(1,Math.ceil(travelBound/2),Math.ceil(turn/(Math.PI/180)));
      let contact=null;
      for(let step=0;step<=steps;step++){
        if(epoch!==collisionEpoch)return;
        if(summary.checked>=300000){summary.reason='超过 300000 个采样，校验未完成';break;}
        const fraction=step/steps,pose=interpolateFrame(previous,frame,fraction);
        const hit=MeshCollision.check(tool,material,collisionPose(pose));
        summary.checked++;
        if(hit.hit&&!contact)contact={frame:index,cut:frame.cutId+1,point_type:frame.pointType,command:frame.cmd,fraction,time:elapsed+fraction*frame.dur,kind:hit.kind,point:hit.point};
        if(performance.now()-lastYield>20){
          statusElement.textContent=`全路径：${index+1}/${snapshot.length} 段，${summary.checked} 个姿态，已发现 ${summary.contacts.length+(contact?1:0)} 个干涉段`;
          await new Promise(resolve=>setTimeout(resolve,0));lastYield=performance.now();
        }
      }
      if(contact)summary.contacts.push(contact);
      summary.segments++;
      elapsed+=frame.dur;
      if(summary.reason)break;
    }
    if(epoch!==collisionEpoch)return;
    summary.complete=!summary.reason;
    const collisions=summary.contacts.length;
    statusElement.className=collisions?'err':summary.complete?'ok':'warn';
    statusElement.textContent=`全路径：${summary.complete?'校验完成':'未完成'}，${summary.checked} 个姿态 / ${summary.segments} 段，${collisions} 个干涉段${summary.reason?'；'+summary.reason:''}`;
    const results=document.getElementById('collisionresults');results.replaceChildren();
    for(const contact of summary.contacts.slice(0,30)){
      const button=document.createElement('button');button.textContent=`刀${contact.cut} ${ProcessPlanning.roles[contact.point_type]||contact.command} · 第${contact.frame+1}点`;
      button.onclick=()=>{t=contact.time;playing=false;btn.textContent='▶ 播放';};results.appendChild(button);
    }
  }catch(error){
    if(epoch!==collisionEpoch)return;
    summary.reason=error.message;statusElement.className='err';statusElement.textContent='干涉校验失败：'+error.message;
  }
}
function updateLiveCollision(pose){
  if(performance.now()-lastCollisionProbe<80)return;
  lastCollisionProbe=performance.now();
  collisionNow=MeshCollision.check(toolCollider,selectedCollider(),collisionPose(pose));
  const element=document.getElementById('collisionlive');
  element.className=collisionNow.hit?'err':'ok';
  element.textContent=collisionNow.hit?'当前姿态：割炬 mesh 与工件干涉':'当前姿态：未检测到 mesh 干涉';
  torchGroups[curTorch].mesh.material.color.set(collisionNow.hit?0xdc2626:curTorch==='flame'?0x4a6a8a:0x7a6a9a);
  if(collisionNow.hit&&playing&&document.getElementById('collisionstop').checked){playing=false;btn.textContent='▶ 播放';}
}
