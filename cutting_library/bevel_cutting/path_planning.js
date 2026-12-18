const ProcessPlanning = (() => {
  const active = command => ['PIERCE', 'LEAD', 'CUT', 'ARC_OFF'].includes(command);
  const unit = vector => {
    const length = Math.hypot(...vector);
    if (!Number.isFinite(length) || length < 1e-8) throw new Error('刀路轴线无效');
    return vector.map(value => value / length);
  };
  const angle = (first, second) => Math.acos(Math.max(-1, Math.min(1, first.reduce((sum, value, index) => sum + value * second[index], 0))));
  function axisAt(first, second, fraction) {
    const turn = angle(first, second);
    if (turn < 1e-7) return first.slice();
    if (Math.PI - turn < 1e-6) throw new Error('相邻姿态反向，需拆分刀路');
    const scale = Math.sin(turn);
    return unit(first.map((value, index) => (value * Math.sin((1 - fraction) * turn) + second[index] * Math.sin(fraction * turn)) / scale));
  }
  const cross = (first, second) => [first[1]*second[2]-first[2]*second[1],first[2]*second[0]-first[0]*second[2],first[0]*second[1]-first[1]*second[0]];
  const dot = (first, second) => first.reduce((sum,value,index)=>sum+value*second[index],0);
  function orientation(axis, tangent, desiredY = null) {
    const guide=[tangent[0],tangent[1],tangent[2]||0],projection=dot(guide,axis);
    let horizontal=unit(guide.map((value,index)=>value-projection*axis[index]));
    let lateral=unit(cross(axis,horizontal));
    if (desiredY && dot(lateral, desiredY) < 0) {
      horizontal=horizontal.map(value=>-value);
      lateral=lateral.map(value=>-value);
    }
    const matrix=[horizontal[0],lateral[0],axis[0],horizontal[1],lateral[1],axis[1],horizontal[2],lateral[2],axis[2]];
    const trace=matrix[0]+matrix[4]+matrix[8];
    let quaternion;
    if(trace>0){const scale=2*Math.sqrt(trace+1);quaternion=[(matrix[7]-matrix[5])/scale,(matrix[2]-matrix[6])/scale,(matrix[3]-matrix[1])/scale,scale/4];}
    else if(matrix[0]>matrix[4]&&matrix[0]>matrix[8]){const scale=2*Math.sqrt(1+matrix[0]-matrix[4]-matrix[8]);quaternion=[scale/4,(matrix[1]+matrix[3])/scale,(matrix[2]+matrix[6])/scale,(matrix[7]-matrix[5])/scale];}
    else if(matrix[4]>matrix[8]){const scale=2*Math.sqrt(1+matrix[4]-matrix[0]-matrix[8]);quaternion=[(matrix[1]+matrix[3])/scale,scale/4,(matrix[5]+matrix[7])/scale,(matrix[2]-matrix[6])/scale];}
    else{const scale=2*Math.sqrt(1+matrix[8]-matrix[0]-matrix[4]);quaternion=[(matrix[2]+matrix[6])/scale,(matrix[5]+matrix[7])/scale,scale/4,(matrix[3]-matrix[1])/scale];}
    return quaternion;
  }
  function rotate(point, quaternion) {
    const vector=quaternion.slice(0,3),twice=cross(vector,point).map(value=>value*2),other=cross(vector,twice);
    return point.map((value,index)=>value+quaternion[3]*twice[index]+other[index]);
  }
  const quaternionAngle=(first,second)=>2*Math.acos(Math.max(-1,Math.min(1,Math.abs(dot(first,second)))));
  function quaternionAt(first,second,fraction){
    const aligned=dot(first,second)<0?second.map(value=>-value):second;
    const turn=Math.acos(Math.max(-1,Math.min(1,dot(first,aligned))));
    if(turn<1e-7)return first.slice();
    return first.map((value,index)=>(value*Math.sin((1-fraction)*turn)+aligned[index]*Math.sin(fraction*turn))/Math.sin(turn));
  }
  const roles={safe_entry:'安全进点',safe_approach:'安全近点2',axial_retract:'安全出点1',arc_start:'起弧点',arc_entry_transition:'起弧过渡点',process:'过程点',arc_exit_transition:'收弧过渡点',arc_end:'收弧点',safe_exit:'安全出点',corner_entry_transition:'转角前过渡点',corner:'转角点',corner_exit_transition:'转角后过渡点',safe_transfer:'安全转移点'};
  function prepare(source, settings) {
    const result = structuredClone(source);
    const height = settings.height;
    if (!Number.isFinite(height) || height <= 0 || height > 100) throw new Error('切割高度需在 0～100mm 内');
    const maxStep = settings.maxStep || 5;
    const maxRate = settings.maxRate || 20;
    const transitionLength = settings.transitionLength || 20;
    result.meta.cut_standoff = height;
    result.meta.max_axis_step = maxStep;
    result.meta.max_angular_speed = maxRate;
    result.meta.kerf = Number.isFinite(settings.kerfWidth) ? settings.kerfWidth : (result.meta.kerf || 3);
    result.meta.flame_diameter = Number.isFinite(settings.flameDiameter) ? settings.flameDiameter : (result.meta.flame_diameter || 2);
    result.meta.arc_exit_extension = settings.arcExitExtension ?? result.meta.arc_exit_extension ?? 5;
    if (!(result.meta.flame_diameter > 0 && result.meta.flame_diameter <= 20) || !(result.meta.kerf > 0 && result.meta.kerf <= 30) || !(result.meta.arc_exit_extension >= 0 && result.meta.arc_exit_extension <= 100)) throw new Error('焰径、焰宽或收弧延伸超出范围');
    let prior = null;
    let durationPrior = null;
    let inserted = 0;
    function coordinate(move, gap = height) {
      move.axis = unit(move.axis || [0, 0, -1]);
      if (move.axis[2] >= -.05) throw new Error('割炬出焰方向必须朝下');
      move.ray_length = gap / -move.axis[2];
      move.to = move.impact.map((value, index) => value - move.axis[index] * move.ray_length);
      move.tilt_deg = Math.acos(-move.axis[2]) * 180 / Math.PI;
      delete move.ray_check;
      return move;
    }
    function inferEndAlpha(cut) {
      if (Number.isFinite(cut.end_corner_alpha)) return cut.end_corner_alpha;
      const contour=source.contours?.[cut.contour_id], edgeIndex=cut.segments?.at(-1);
      if (!contour||!Number.isInteger(edgeIndex)) return undefined;
      const edge=contour.edges?.[edgeIndex], next=contour.edges?.[(edgeIndex+1)%contour.edges.length];
      if (!edge||!next||edge.points.length<2||next.points.length<2) return undefined;
      const annotation=cut.annotation;
      if(annotation?.range){
        let edgeLength=0;
        for(let index=1;index<edge.points.length;index++)edgeLength+=Math.hypot(edge.points[index][0]-edge.points[index-1][0],edge.points[index][1]-edge.points[index-1][1]);
        if(annotation.range[1]<edgeLength-1e-3)return 180;
      }
      const a=edge.points.at(-2),b=edge.points.at(-1),c=next.points[0],d=next.points[1];
      const first=[b[0]-a[0],b[1]-a[1]], second=[d[0]-c[0],d[1]-c[1]];
      const turn=Math.atan2(first[0]*second[1]-first[1]*second[0],first[0]*second[0]+first[1]*second[1])*180/Math.PI;
      const alpha=(180-turn*(source.meta?.material_side==='left'?1:-1)+360)%360;
      return alpha<1e-6?360:alpha;
    }
    function desiredY(tangent, positiveSlope, materialSide) {
      const tx=tangent[0], ty=tangent[1];
      const inward=materialSide==='left' ? [-ty,tx,0] : [ty,-tx,0];
      return positiveSlope ? inward.map(value=>-value) : inward;
    }
    for (const cut of result.cuts) {
      delete cut.planning_error;
      const original = cut.moves.filter(move => !move.generated_transition && !(move.cmd==='CUT'&&move.generated_exit_extension));
      const ending = original.findLast(move => ['LEAD','CUT'].includes(move.cmd));
      if (ending) {
        const endpointExtension=cut.endpoint_rules?.extension;
        const endAlpha=inferEndAlpha(cut);
        const yinCorner=Number.isFinite(endAlpha)&&endAlpha>181;
        const extensionBlocked=yinCorner||endpointExtension?.end_reason==='yin_corner'||endpointExtension?.end_reason==='over_60mm';
        const exitExtension=extensionBlocked||(endpointExtension?.end||0)+result.meta.arc_exit_extension>60+1e-6?0:result.meta.arc_exit_extension;
        const exitTangent = unit(cut.exit_tangent || [...(ending.path_tangent || [1,0]).slice(0,2),0]);
        const exit = {...structuredClone(ending), cmd:'CUT', generated_exit_extension:true, sever_phase:'overrun', note:`切断后额外延伸 ${exitExtension}mm 收弧`};
        exit.impact = ending.impact.map((value,axis)=>value+exitTangent[axis]*exitExtension);
        const arcOff = original.findIndex(move=>move.cmd==='ARC_OFF');
        if(arcOff>=0){
          if(exitExtension>0)original.splice(arcOff,0,exit);
          const finalPoint=exitExtension>0?exit:ending;
          for(const move of original)if(['ARC_OFF','RETRACT'].includes(move.cmd)){
            move.impact=finalPoint.impact.slice();move.axis=finalPoint.axis.slice();move.path_tangent=finalPoint.path_tangent.slice();
          }
        }
      }
      const moves = [];
      const positiveSlope = cut.annotation ? cut.annotation.angle > 0 : source.meta.slope === '正坡';
      const yGuide = tangent => desiredY(tangent, positiveSlope, source.meta.material_side);
      const rollTangent = cut.vertical ? original.find(move => move.cmd === 'CUT')?.path_tangent || [1, 0, 0] : null;
      const orient = move => orientation(move.axis, rollTangent || move.path_tangent, yGuide(rollTangent || move.path_tangent));
      let ignitionGap = height;
      const entryLeadCount = original.filter(move => move.cmd === 'LEAD').length;
      let entryLeadIndex = 0;
      for (const sourceMove of original) {
        const move = structuredClone(sourceMove);
        delete move.min_duration;
        move.axis = unit(move.axis || [0, 0, -1]);
        const cutting=original.filter(item=>item.cmd==='CUT');
        const guide=sourceMove.cmd==='CUT'?sourceMove:cutting[0]||sourceMove;
        const slope=cut.annotation?cut.annotation.angle>0:source.meta.slope==='正坡';
        const sign=(slope?1:-1)*(source.meta.material_side==='left'?1:-1);
        const estimated=guide.axis&&Math.hypot(guide.axis[0],guide.axis[1])>1e-6?[-guide.axis[1]*sign,guide.axis[0]*sign,0]:[1,0,0];
        move.path_tangent=move.path_tangent||unit(estimated);
        move.quaternion=orient(move);
        move.x_axis=rotate([1,0,0],move.quaternion);
        move.point_type=({RAPID:'safe_entry',DESCEND:'safe_approach',PIERCE:'arc_start',LEAD:'arc_entry_transition',CUT:'process',ARC_OFF:'arc_end',RETRACT:'axial_retract',TRANSIT:'safe_transfer'})[move.cmd]||'process';
        if(['CUT','LEAD'].includes(move.cmd)&&(move.sever_phase==='exit'||move.sever_phase==='overrun'))move.point_type='arc_exit_transition';
        if (active(move.cmd) && move.impact) {
          if (move.cmd === 'PIERCE') ignitionGap = Math.min(height, 15 * -move.axis[2]);
          let gap = move.cmd === 'PIERCE' ? ignitionGap : height;
          if (move.cmd === 'LEAD' && cut.pierce_strategy === '切线起弧') {
            gap = ignitionGap + (height - ignitionGap) * ++entryLeadIndex / entryLeadCount;
          }
          coordinate(move, gap);
        }
        if (move.cmd === 'DESCEND') {
          const pierce = original.find(item => item.cmd === 'PIERCE');
          if (pierce) {
            move.axis = unit(pierce.axis);
            move.impact = pierce.impact.slice();
            coordinate(move, Math.min(height, 15 * -move.axis[2]));
          }
        }
        moves.push(move);
      }
      const pierceIndex = moves.findIndex(move => move.cmd === 'PIERCE');
      if (pierceIndex > 0) {
        const ignition = moves[pierceIndex];
        const approach = moves.find(move => move.cmd === 'DESCEND');
        if (approach) {
          approach.to = ignition.to.map((value, index) => value - ignition.axis[index] * 200);
          approach.axis = ignition.axis.slice();
          approach.path_tangent = ignition.path_tangent.slice();
        }
        const rapid = moves.find(move => move.cmd === 'RAPID');
        if (rapid) {
          const entry = approach || ignition;
          rapid.to = [entry.to[0], entry.to[1], Math.max(settings.safeHeight||50, entry.to[2] + 20, height + 30)];
          rapid.axis = ignition.axis.slice();
          rapid.path_tangent = ignition.path_tangent.slice();
        }
      }
      const lastActive = moves.slice().reverse().find(move => active(move.cmd));
      const retract = moves.find(move => move.cmd === 'RETRACT');
      if (lastActive && retract) {
        retract.to = lastActive.to.map((value, index) => value - lastActive.axis[index] * 200);
        retract.axis = lastActive.axis.slice();
        retract.impact = lastActive.impact.slice();
        const safeExit = {...structuredClone(retract), cmd:'TRANSIT', point_type:'safe_exit', generated_transition:true, note:'熄焰抬升至安全转移高度'};
        safeExit.to[2] = Math.max(settings.safeHeight||50, height + 30, retract.to[2] + 20);
        moves.splice(moves.indexOf(retract) + 1, 0, safeExit);
      }
      for (const move of moves) {
        move.quaternion=orient(move);
        move.x_axis=rotate([1,0,0],move.quaternion);
      }
      const ignition=moves.find(move=>move.cmd==='PIERCE');
      const leads=moves.filter(move=>move.cmd==='LEAD');
      const firstCut=moves.find(move=>move.cmd==='CUT');
      if(ignition&&leads.length&&!leads.some(move=>move.sever_phase)&&firstCut&&quaternionAngle(ignition.quaternion,leads.at(-1).quaternion)>.01){
        const delta=firstCut.impact.map((value,index)=>value-ignition.impact[index]);
        const length=Math.hypot(...delta),travel=Math.min(transitionLength,length*.45);
        for(let index=0;index<leads.length;index++){
          const fraction=(index+1)/leads.length;
          leads[index].impact=ignition.impact.map((value,axis)=>value+delta[axis]/Math.max(length,1e-8)*travel*fraction);
          leads[index].quaternion=quaternionAt(ignition.quaternion,firstCut.quaternion,fraction);
          leads[index].axis=rotate([0,0,1],leads[index].quaternion);
          leads[index].x_axis=rotate([1,0,0],leads[index].quaternion);
          const gap = cut.pierce_strategy === '切线起弧' ? ignitionGap + (height - ignitionGap) * fraction : height;
          coordinate(leads[index],gap);
        }
      }
      if(ignition&&firstCut){
        const entry=leads.at(-1)||ignition;
        if(Math.hypot(...firstCut.impact.map((value,index)=>value-entry.impact[index]))>1e-6)moves.splice(moves.indexOf(firstCut),0,{...structuredClone(entry),cmd:'CUT',point_type:'process',generated_transition:true,note:'进入正常切割姿态'});
      }
      const localized=[];
      for(let index=0;index<moves.length;index++){
        const move=moves[index],before=moves[index-1],after=moves[index+1];
        if(move.cmd==='LEAD'&&before&&Math.hypot(...move.to.map((value,axis)=>value-before.to[axis]))<1e-6&&quaternionAngle(move.quaternion,before.quaternion)<1e-6)continue;
        if(move.cmd==='CUT'&&!move.sever_phase&&!after?.sever_phase&&before&&after?.cmd==='CUT'){
          const incoming=move.impact.map((value,axis)=>value-before.impact[axis]),outgoing=after.impact.map((value,axis)=>value-move.impact[axis]);
          const incomingLength=Math.hypot(...incoming),outgoingLength=Math.hypot(...outgoing);
          if(incomingLength>1e-6&&outgoingLength>1e-6){
            const incomingUnit=unit(incoming),outgoingUnit=unit(outgoing),turn=angle(incomingUnit,outgoingUnit)*180/Math.PI;
            if(turn>5){
              const distance=Math.min(transitionLength,incomingLength*.35,outgoingLength*.35);
              const makeAnchor=(tangent,sign,role)=>{
                const anchor={...structuredClone(move),generated_transition:true,point_type:role,note:roles[role]};
                anchor.impact=move.impact.map((value,axis)=>value+sign*tangent[axis]*distance);
                const horizontal=[-move.axis[1],move.axis[0],0];
                const handed=dot(horizontal,[move.path_tangent[0],move.path_tangent[1],move.path_tangent[2]||0])>=0?1:-1;
                const tilt=Math.acos(-move.axis[2]);
                anchor.axis=[handed*tangent[1]*Math.sin(tilt),-handed*tangent[0]*Math.sin(tilt),-Math.cos(tilt)];
                anchor.path_tangent=tangent;
                anchor.quaternion=orient(anchor);anchor.x_axis=rotate([1,0,0],anchor.quaternion);
                coordinate(anchor);inserted++;return anchor;
              };
              const beforeCorner=makeAnchor(incomingUnit,-1,'corner_entry_transition'),afterCorner=makeAnchor(outgoingUnit,1,'corner_exit_transition');
              if(result.meta.process!=='等离子'){
                move.axis=afterCorner.axis.slice();move.quaternion=afterCorner.quaternion.slice();move.x_axis=afterCorner.x_axis.slice();
                coordinate(move);move.note='火焰折角：移动中提前完成调姿，再进入角点';
              }
              localized.push(beforeCorner);
              move.point_type='corner';localized.push(move,afterCorner);continue;
            }
          }
        }
        localized.push(move);
      }
      const routed = [];
      function append(move) {
        move.tilt_deg = Math.acos(Math.max(-1, Math.min(1, -move.axis[2]))) * 180 / Math.PI;
        if (prior) {
          const turn = quaternionAngle(prior.quaternion, move.quaternion) * 180 / Math.PI;
          const travel=Math.hypot(...move.to.map((value,index)=>value-prior.to[index]));
          if(active(prior.cmd)&&active(move.cmd)&&turn>.1&&travel<.1)cut.planning_error='起弧状态下缺少移动距离，无法完成姿态过渡，请拆分刀路或增大圆角';
          const steps = Math.max(1, Math.ceil(turn / maxStep));
          for (let index = 1; index < steps; index++) {
            const fraction = index / steps;
            const blend = {...structuredClone(move), generated_transition: true, cmd: active(move.cmd) ? move.cmd === 'CUT' ? 'CUT' : 'LEAD' : 'TRANSIT', note: '姿态过渡点'};
            blend.quaternion=quaternionAt(prior.quaternion,move.quaternion,fraction);
            blend.axis=rotate([0,0,1],blend.quaternion);
            blend.x_axis=rotate([1,0,0],blend.quaternion);
            blend.point_type=active(move.cmd)?move.point_type==='corner'?'corner_entry_transition':move.point_type==='process'?'corner_exit_transition':move.point_type:'safe_transfer';
            const point = prior.to.map((value, axis) => value + (move.to[axis] - value) * fraction);
            const gap = (prior.to[2] - prior.impact[2]) * (1 - fraction) + (move.to[2] - move.impact[2]) * fraction;
            blend.impact = prior.impact.map((value, axis) => value + (move.impact[axis] - value) * fraction);
            if (active(move.cmd) && active(prior.cmd)) coordinate(blend, gap);
            else {
              blend.to = point;
              blend.ray_length = move.ray_length || height / -blend.axis[2];
              blend.impact = point.map((value, axis) => value + blend.axis[axis] * blend.ray_length);
            }
            blend.min_duration = turn / steps / maxRate;
            blend.tilt_deg = Math.acos(-blend.axis[2]) * 180 / Math.PI;
            routed.push(blend);
            inserted++;
          }
          move.min_duration = turn / steps / maxRate;
        }
        routed.push(move);
        prior = move;
      }
      const first = moves[0];
      if (first && prior && quaternionAngle(prior.quaternion, first.quaternion) > 1e-6) {
        const top = Math.max(prior.to[2], first.to[2]) + 25;
        append({...structuredClone(prior), cmd: 'TRANSIT', point_type:'safe_transfer', to: [prior.to[0], prior.to[1], top], generated_transition: true, note: '熄焰上抬后调姿'});
        append({...structuredClone(first), cmd: 'TRANSIT', point_type:'safe_transfer', to: [first.to[0], first.to[1], top], generated_transition: true, note: '安全高度平移及姿态过渡'});
      }
      for (const move of localized) append(move);
      const process=routed.filter(move=>move.cmd==='CUT');
      let run=[];
      const finishCurve=()=>{
        if(run.length>1&&!run.some(move=>move.point_type==='corner')){
          run[0].point_type='corner_entry_transition';
          run[Math.floor(run.length/2)].point_type='corner';
          run.at(-1).point_type='corner_exit_transition';
        }
        run=[];
      };
      for(let index=1;index<process.length;index++){
        if(angle(unit(process[index-1].path_tangent),unit(process[index].path_tangent))>.01)run.push(process[index]);
        else finishCurve();
      }
      finishCurve();
      for(const move of routed){
        const previous=durationPrior||move;
        const travel=Math.hypot(...move.to.map((value,index)=>value-previous.to[index]));
        move.nominal_speed=move.nominal_speed||move.speed||(move.cmd==='CUT'?500:['DESCEND','LEAD'].includes(move.cmd)?600:3000);
        move.duration=move.cmd==='PIERCE'?Math.max(move.dwell||1.2,move.min_duration||0):move.cmd==='ARC_OFF'?0:Math.max(travel/move.nominal_speed*60,move.min_duration||0);
        move.speed=travel>1e-7&&move.duration>0?travel/move.duration*60:move.nominal_speed;
        durationPrior=move;
      }
      cut.moves = routed;
    }
    result.planning = {inserted, max_step_deg: maxStep, max_rate_deg_s: maxRate, height};
    return result;
  }
  return {prepare, axisAt, angle, active, orientation, rotate, quaternionAt, quaternionAngle,roles};
})();
if (typeof module !== 'undefined') module.exports = ProcessPlanning;
