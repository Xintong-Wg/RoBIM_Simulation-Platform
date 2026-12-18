
import * as THREE from 'https://esm.sh/three@0.160.0';
import {OrbitControls} from 'https://esm.sh/three@0.160.0/examples/jsm/controls/OrbitControls.js';

const DATASETS = /*__DATASETS__*/null;
const TORCH_MODELS = /*__TORCH__*/null;
const ORIG = JSON.parse(JSON.stringify(DATASETS));   // 还原用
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
      const orient = move => orientation(move.axis, move.path_tangent, yGuide(move.path_tangent));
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
                anchor.quaternion=orientation(anchor.axis,tangent,yGuide(tangent));anchor.x_axis=rotate([1,0,0],anchor.quaternion);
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

/*__PROCESS_DIAGNOSTICS__*/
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

let processSettings={height:10,safeHeight:50,transitionLength:20,maxStep:5,maxRate:20,flameDiameter:2,kerfWidth:3,arcExitExtension:5};

// ---------- 渲染器 / 场景 ----------
const renderer=new THREE.WebGLRenderer({antialias:true});
const viewportWidth=()=>Math.max(1,innerWidth-(innerWidth>=1000?400:0));
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(viewportWidth(),innerHeight);
renderer.shadowMap.enabled=true;
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.05;
document.getElementById('app').appendChild(renderer.domElement);
const scene=new THREE.Scene();
scene.background=new THREE.Color(0xffffff);
const camera=new THREE.PerspectiveCamera(42, viewportWidth()/innerHeight, 1, 60000);
camera.up.set(0,0,1);
camera.position.set(420,-560,420);
const controls=new OrbitControls(camera, renderer.domElement);
controls.target.set(0,0,0);
scene.add(new THREE.AmbientLight(0xffffff,.7));
scene.add(new THREE.HemisphereLight(0xffffff,0xdde3ea,.5));
const dl=new THREE.DirectionalLight(0xffffff,1.15); dl.position.set(800,-600,1400); dl.castShadow=true; scene.add(dl);
const dl2=new THREE.DirectionalLight(0xcfe0ff,.4); dl2.position.set(-700,500,700); scene.add(dl2);
const grid=new THREE.GridHelper(4000,40,0xcfd6dd,0xe7ebef);grid.rotation.x=Math.PI/2;grid.position.z=-100;scene.add(grid);

// ---------- 割炬（STL mesh，双模型） ----------
const torchFrame=new THREE.Group();   // 原点=TCP，局部 +Z=出焰方向
const torchGroups={};                  // flame/plasma -> {group,mesh}
let curTorch='flame';
let tcpVec=new THREE.Vector3(0,0,0);
let dirVec=new THREE.Vector3(0,0,1);
let torchCalibrationQuat=new THREE.Quaternion();
let torchEulerDeg=new THREE.Vector3(0,0,180);
let tcpManual=false;   // 用户是否手动改过 TCP

function updateTorchCalibration(){
  const nominalDirection=new THREE.Vector3(...(TORCH_MODELS[curTorch].direction||[0,0,1])).normalize();
  const original=new THREE.Quaternion().setFromUnitVectors(nominalDirection,new THREE.Vector3(0,0,1));
  const euler=new THREE.Euler(...torchEulerDeg.toArray().map(THREE.MathUtils.degToRad),'ZYX');
  torchCalibrationQuat.copy(original).multiply(new THREE.Quaternion().setFromEuler(euler)).normalize();
  dirVec.set(0,0,1).applyQuaternion(torchCalibrationQuat.clone().invert()).normalize();
}

function setTorchCalib(key){
  if(tcpManual) return;   // 手动覆盖后不自动重置
  const m=TORCH_MODELS[key];
  tcpVec.set(...(m.tcp||[0,0,0]));
  torchEulerDeg.set(0,0,180);
  updateTorchCalibration();
  document.getElementById('tx').value=tcpVec.x.toFixed(1);
  document.getElementById('ty').value=tcpVec.y.toFixed(1);
  document.getElementById('tz').value=tcpVec.z.toFixed(1);
  document.getElementById('rx').value='0';
  document.getElementById('ry').value='0';
  document.getElementById('rz').value='180';
  document.getElementById('tcpstatus').textContent='';
}

function buildTorchGroup(key){
  const m=TORCH_MODELS[key];
  const g=new THREE.Group();
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(m.positions,3));
  geo.computeVertexNormals();
  const mesh=new THREE.Mesh(geo,new THREE.MeshStandardMaterial({
    color:key==='flame'?0x4a6a8a:0x7a6a9a,metalness:.35,roughness:.5}));
  g.add(mesh);
  g.add(new THREE.AxesHelper(60));
  const dot=new THREE.Mesh(new THREE.SphereGeometry(3.5,12,12),
    new THREE.MeshBasicMaterial({color:0xe03131})); g.add(dot);
  return {group:g, mesh};
}
for(const k of ['flame','plasma']) torchGroups[k]=buildTorchGroup(k);
torchFrame.add(torchGroups.flame.group, torchGroups.plasma.group);

function applyTorchTransform(){
  const q=torchCalibrationQuat.clone().normalize();
  for(const k of ['flame','plasma']){
    const tg=torchGroups[k];
    tg.group.visible=(k===curTorch);
    tg.mesh.position.copy(tcpVec).multiplyScalar(-1).applyQuaternion(q);
    tg.mesh.quaternion.copy(q);
  }
}

// ---------- 工件组 ----------
const wp=new THREE.Group();
scene.add(wp);
wp.add(torchFrame);

let curIdx=0, cur=null, frames=[], totalDur=0, center={x:0,y:0}, camFit=null, selectedFrameIndex=null;
let kerfMesh=null,kerfSteps=[],cutSegments=[],liveTrace=null;
let finishedVertices=[],rawCollider=null,finishedCollider=null,toolCollider=null;
let collisionEpoch=0,collisionReport=null,collisionNow={hit:false},lastCollisionProbe=0;
let rayLine=null,rayExtension=null,pointGroup=null;
let scrapMesh=null,scrapVisual=null,scrapDisconnected=false,uncutVisual=null,uncutSignature='',uncutInterfaceVertices=[],uncutSimulation=null,uncutError=null,uncutResult=null;
const escapeHTML=value=>String(value??'').replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));

function fitCamera(bbox){
  const dx=bbox.max.x-bbox.min.x, dy=bbox.max.y-bbox.min.y, dz=bbox.max.z-bbox.min.z;
  const r=(Math.max(dx,dy,dz)/2+120)*1.7/Math.min(1,camera.aspect);
  const cx=(bbox.max.x+bbox.min.x)/2, cy=(bbox.max.y+bbox.min.y)/2, cz=(bbox.max.z+bbox.min.z)/2;
  controls.target.set(cx,cy,cz);
  camera.position.set(cx+r*0.8, cy-r*1.1, cz+r*0.7);
  camera.near=1; camera.far=Math.max(6000,r*6); camera.updateProjectionMatrix();
}

function makeLabel(lines,color='#111',scale=1){
  const c=document.createElement('canvas'); const ctx=c.getContext('2d');
  const fs=40,pad=16,lh=fs*1.3;
  ctx.font=`bold ${fs}px "Microsoft YaHei",sans-serif`;
  let w=0; for(const t of lines) w=Math.max(w,ctx.measureText(t).width);
  c.width=w+pad*2; c.height=lh*lines.length+pad*2;
  const g=c.getContext('2d');
  g.fillStyle='rgba(255,255,255,.92)'; g.fillRect(0,0,c.width,c.height);
  g.strokeStyle='#c5ccd6'; g.strokeRect(1,1,c.width-2,c.height-2);
  g.font=`bold ${fs}px "Microsoft YaHei",sans-serif`; g.textBaseline='top';
  lines.forEach((t,i)=>{g.fillStyle=i===0?color:'#324054'; g.fillText(t,pad,pad+i*lh);});
  const tex=new THREE.CanvasTexture(c); tex.anisotropy=4;
  const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:tex,depthTest:false,transparent:true}));
  sp.scale.set(c.width*.5*scale,c.height*.5*scale,1); sp.renderOrder=99;
  return sp;
}

function clearGroup(group){
  for(const child of [...group.children]){
    group.remove(child);
    if(child!==torchFrame) child.traverse(item=>item.geometry?.dispose?.());
  }
}

const MAT_PLATE=new THREE.MeshStandardMaterial({color:0x9aa0a6,metalness:.25,roughness:.55});
const MAT_STOCK=new THREE.MeshStandardMaterial({color:0xb9bec5,metalness:.15,roughness:.65,transparent:true,opacity:.55});
const MAT_BEVEL=new THREE.MeshStandardMaterial({color:0xff8a00,metalness:.2,roughness:.45,
  emissive:0x331400,emissiveIntensity:.35,side:THREE.DoubleSide});
const MAT_BEVEL_OPEN=new THREE.MeshStandardMaterial({color:0xff8a00,metalness:.2,roughness:.45,
  emissive:0x331400,emissiveIntensity:.4,side:THREE.DoubleSide,depthTest:false,transparent:true,opacity:.92});
const MAT_KERF=new THREE.MeshBasicMaterial({color:0xe03131,side:THREE.DoubleSide,transparent:true,opacity:.95,depthTest:false});
const MAT_OUTLINE=new THREE.LineBasicMaterial({color:0x111111,depthTest:false});

function distance2(first,second){return Math.hypot(second[0]-first[0],second[1]-first[1]);}
function tangent2(first,second){const length=distance2(first,second)||1;return [(second[0]-first[0])/length,(second[1]-first[1])/length];}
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


function demoContours(item){
  const source=(item.finished_contour||item.contour).filter((point,index,points)=>!index||distance2(point,points[index-1])>1e-5).map(point=>point.slice(0,2));
  if(distance2(source[0],source.at(-1))<1e-5)source.pop();
  const count=source.length;
  const edgeCount=item.meta.closed?count:count-1;
  const points=source.map(point=>point.slice());
  if(!item.meta.closed){
    const start=source[0],end=source.at(-1),first=tangent2(source[0],source[1]),last=tangent2(source.at(-2),end);
    const bounds=[Math.min(...item.stock.map(point=>point[0])),Math.min(...item.stock.map(point=>point[1])),Math.max(...item.stock.map(point=>point[0])),Math.max(...item.stock.map(point=>point[1]))];
    function boundary(point,direction){
      const hits=[];
      for(let axis=0;axis<2;axis++)for(const bound of [bounds[axis],bounds[axis+2]]){
        if(Math.abs(direction[axis])<1e-10)continue;
        const distance=(bound-point[axis])/direction[axis];
        const result=point.map((value,index)=>value+distance*direction[index]);
        if(distance>0&&result[0]>=bounds[0]-.001&&result[0]<=bounds[2]+.001&&result[1]>=bounds[1]-.001&&result[1]<=bounds[3]+.001)hits.push({distance,point:result});
      }
      return hits.sort((one,two)=>one.distance-two.distance)[0]?.point||point;
    }
    const before=boundary(start,first.map(value=>-value)),after=boundary(end,last);
    const rectangle=[[bounds[0],bounds[1]],[bounds[2],bounds[1]],[bounds[2],bounds[3]],[bounds[0],bounds[3]]];
    const perimeterPoint=point=>Math.abs(point[1]-bounds[1])<.01?point[0]-bounds[0]:Math.abs(point[0]-bounds[2])<.01?bounds[2]-bounds[0]+point[1]-bounds[1]:Math.abs(point[1]-bounds[3])<.01?2*(bounds[2]-bounds[0])+bounds[3]-point[0]:2*(bounds[2]-bounds[0])+bounds[3]-bounds[1]+bounds[3]-point[1];
    const perimeter=2*(bounds[2]-bounds[0]+bounds[3]-bounds[1]);
    const afterDistance=perimeterPoint(after),beforeDistance=perimeterPoint(before);
    const remaining=(beforeDistance-afterDistance+perimeter)%perimeter;
    const middle=rectangle.map(point=>({point,distance:(perimeterPoint(point)-afterDistance+perimeter)%perimeter})).filter(entry=>entry.distance>1e-4&&entry.distance<remaining-1e-4).sort((one,two)=>one.distance-two.distance).map(entry=>entry.point);
    const candidate=[...source,after,...middle,before];
    const inside=(polygon,point)=>{let value=false;for(let index=0,previous=polygon.length-1;index<polygon.length;previous=index++){const first=polygon[index],second=polygon[previous];if((first[1]>point[1])!==(second[1]>point[1])&&point[0]<(second[0]-first[0])*(point[1]-first[1])/(second[1]-first[1])+first[0])value=!value;}return value;};
    const normal=item.meta.material_side==='left'?[-first[1],first[0]]:[first[1],-first[0]];
    const test=[(start[0]+source[1][0])/2+normal[0],(start[1]+source[1][1])/2+normal[1]];
    if(inside(candidate,test))points.push(after,...middle,before);
    else{
      const reverseRemaining=perimeter-remaining;
      const reverse=rectangle.map(point=>({point,distance:(afterDistance-perimeterPoint(point)+perimeter)%perimeter})).filter(entry=>entry.distance>1e-4&&entry.distance<reverseRemaining-1e-4).sort((one,two)=>one.distance-two.distance).map(entry=>entry.point);
      points.push(after,...reverse,before);
    }
  }
  const clean=points.filter((point,index)=>!index||distance2(point,points[index-1])>1e-5);
  if(distance2(clean[0],clean.at(-1))<1e-5)clean.pop();
  return [{points:clean,hole:false,material_side:item.meta.material_side||'left',edges:clean.map((point,index)=>({points:[point,clean[(index+1)%clean.length]],bevels:index<edgeCount?[{angle:(item.meta.slope==='正坡'?1:-1)*item.meta.bevel_angle,height:item.meta.thickness,range:[0,distance2(point,clean[(index+1)%clean.length])]}]:[]}))}];
}

function renderSolid(contours,thickness,local,stockOptions={}){
  function mesh(vertices,material){if(!vertices.length)return;const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));geometry.computeVertexNormals();const result=new THREE.Mesh(geometry,material);result.castShadow=true;result.receiveShadow=true;wp.add(result);}
  const ordered=[contours.find(contour=>!contour.hole),...contours.filter(contour=>contour.hole)];
  const triangles=THREE.ShapeUtils.triangulateShape(ordered[0].points.map(point=>new THREE.Vector2(...point)),ordered.slice(1).map(contour=>contour.points.map(point=>new THREE.Vector2(...point))));
  const solid=buildBevelSolid(ordered,thickness,triangles,{...stockOptions,includeScrap:true});
  uncutInterfaceVertices=solid.interface||[];
  for(const kind of ['plate','bevel']){
    const vertices=solid[kind];
    for(let index=0;index<vertices.length;index+=3){const point=local(...vertices.slice(index,index+3));vertices[index]=point.x;vertices[index+1]=point.y;vertices[index+2]=point.z;}
    mesh(vertices,kind==='plate'?new THREE.MeshStandardMaterial({color:0x9aa0a6,metalness:.25,roughness:.55,side:THREE.DoubleSide}):MAT_BEVEL);
  }
  finishedVertices=[...solid.plate,...solid.bevel];
  if(solid.scrap?.length){
    const vertices=solid.scrap.map((value,index)=>index%3===0?value-center.x:index%3===1?value-center.y:value);
    const scrapMaterial=new THREE.MeshStandardMaterial({color:0x51a7b5,transparent:true,opacity:.35,depthWrite:false,side:THREE.DoubleSide});
    const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));geometry.computeVertexNormals();
    scrapMesh=new THREE.Mesh(geometry,scrapMaterial);scrapMesh.castShadow=true;scrapMesh.receiveShadow=true;
    scrapVisual=new THREE.Group();scrapVisual.add(scrapMesh);scrapVisual.visible=document.getElementById('showstock').checked;wp.add(scrapVisual);
    const edgeGeometry=new THREE.BufferGeometry();edgeGeometry.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
    scrapVisual.add(new THREE.LineSegments(new THREE.EdgesGeometry(edgeGeometry,20),new THREE.LineBasicMaterial({color:0x137d91,transparent:true,opacity:.7})));edgeGeometry.dispose();
  }
  const uncutGeometry=new THREE.BufferGeometry();
  uncutGeometry.setAttribute('position',new THREE.Float32BufferAttribute([],3));
  uncutVisual=new THREE.Points(uncutGeometry,new THREE.PointsMaterial({color:0xff1744,size:5,sizeAttenuation:false,depthTest:false,transparent:true,opacity:.95}));
  uncutVisual.renderOrder=25;uncutVisual.visible=false;wp.add(uncutVisual);
  const outlineGeometry=new THREE.BufferGeometry();
  outlineGeometry.setAttribute('position',new THREE.Float32BufferAttribute([...solid.plate,...solid.bevel],3));
  wp.add(new THREE.LineSegments(new THREE.EdgesGeometry(outlineGeometry,20),new THREE.LineBasicMaterial({color:0x303840})));
  outlineGeometry.dispose();
}
function rebuildCollisionTool(){
  const calibrated=TORCH_MODELS[curTorch].positions.slice();
  const rotation=torchCalibrationQuat.clone().normalize();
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


function buildCase(idx){
  const changedCase=curIdx!==idx||!cur;
  cur=ProcessPlanning.prepare(DATASETS[idx],processSettings);DATASETS[idx]=cur;curIdx=idx;
  collisionEpoch++;collisionReport=null;
  clearGroup(wp); wp.add(torchFrame);
  kerfMesh=null;kerfSteps=[];cutSegments=[];scrapMesh=null;scrapVisual=null;scrapDisconnected=false;uncutVisual=null;uncutSignature='';uncutInterfaceVertices=[];uncutSimulation=null;uncutError=null;uncutResult=null;
  const meta=cur.meta; const TH=meta.thickness, BW=meta.bevel_width;
  const KERF=Number.isFinite(processSettings.kerfWidth)?processSettings.kerfWidth:(meta.kerf||3.0);
  const FLAME_DIAMETER=Number.isFinite(processSettings.flameDiameter)?processSettings.flameDiameter:(meta.flame_diameter||2.0);
  const CUT_RADIUS=Math.max(KERF,FLAME_DIAMETER)/2;
  grid.position.z=-TH-25;
  wp.rotation.x=THREE.MathUtils.degToRad(meta.workpiece_tilt_deg||0);

  const contour=cur.contour;
  let minx=1e18,maxx=-1e18,miny=1e18,maxy=-1e18;
  for(const p of contour){minx=Math.min(minx,p[0]);maxx=Math.max(maxx,p[0]);miny=Math.min(miny,p[1]);maxy=Math.max(maxy,p[1]);}
  const stock=cur.stock;
  for(const p of stock){minx=Math.min(minx,p[0]);maxx=Math.max(maxx,p[0]);miny=Math.min(miny,p[1]);maxy=Math.max(maxy,p[1]);}
  center={x:(minx+maxx)/2, y:(miny+maxy)/2};
  const L=p=>new THREE.Vector3(p[0]-center.x, p[1]-center.y, (p.length>2?p[2]:0));
  const L2=(x,y,z=0)=>new THREE.Vector3(x-center.x, y-center.y, z);
  const closed=meta.closed;
  const sign = meta.slope==='正坡'?1:-1;
  const matSide=meta.material_side||'left';

  const visualContours=cur.contours||demoContours(cur);
  const rawContours=cur.contours||demoContours({...cur,finished_contour:null});
  const orderedRaw=[rawContours.find(contour=>!contour.hole),...rawContours.filter(contour=>contour.hole)];
  const rawTriangles=THREE.ShapeUtils.triangulateShape(orderedRaw[0].points.map(point=>new THREE.Vector2(...point)),orderedRaw.slice(1).map(contour=>contour.points.map(point=>new THREE.Vector2(...point))));
  renderSolid(visualContours,TH,L2,{stockContours:orderedRaw,stockTriangles:rawTriangles});
  finishedCollider=MeshCollision.make(finishedVertices);
  const stockContours=orderedRaw.map(contour=>({...contour,edges:contour.edges.map(edge=>({...edge,bevels:[]}))}));
  const rawSolid=buildBevelSolid(stockContours,TH,rawTriangles);
  const rawPositions=rawSolid.plate.map((value,index)=>index%3===0?value-center.x:index%3===1?value-center.y:value);
  rawCollider=MeshCollision.make(rawPositions);
  for(const cut of cur.cuts)for(const move of cut.moves)if(move.cmd==='PIERCE'){
    const hits=MeshCollision.ray(rawCollider,L(move.to).toArray(),move.axis,15);
    const distance=hits[0];
    const tcpClear=!MeshCollision.inside(rawCollider,L(move.to).toArray());
    move.ray_check={ok:distance!==undefined&&tcpClear,hit:distance!==undefined,tcp_clear:tcpClear,ray_len:distance===undefined?null:+distance.toFixed(4),impact:distance===undefined?null:move.to.map((value,index)=>value+distance*move.axis[index])};
  }
  for(const cut of cur.cuts){
    const failed=cut.moves.find(move=>move.cmd==='PIERCE'&&!move.ray_check?.ok);
    cut.blocked_reason=cut.error||cut.planning_error||(failed?failed.ray_check?.tcp_clear===false?'起弧 TCP 接触或进入毛坯':'起弧射线未在 15mm 内命中材料':null);
    if(!cut.blocked_reason){
      const entryCollision=cut.moves.find(move=>['DESCEND','PIERCE','LEAD','CUT'].includes(move.cmd)&&MeshCollision.inside(rawCollider,L(move.to).toArray()));
      if(entryCollision)cut.blocked_reason='下沉/引入 TCP 进入毛坯（'+entryCollision.cmd+'）';
    }
  }

  // ---- 割缝（焰宽） ----
  {
    const verts=[],idx=[]; let base=0;
    let motionIndex=0;
    for(const cut of cur.cuts){
      let prev=null,prevMove=null;
      for(const m of cut.moves){
        const to=L(m.impact||m.to);
        if(prev&&['PIERCE','LEAD','CUT'].includes(m.cmd)&&prevMove&&(['PIERCE','LEAD','CUT'].includes(prevMove.cmd)||(m.cmd==='PIERCE'&&prevMove.cmd==='DESCEND'))){
          cutSegments.push({frame:motionIndex,cmd:m.cmd,radius:CUT_RADIUS,unsafe:!!cut.blocked_reason,
            start:[prev.x+center.x,prev.y+center.y],end:[to.x+center.x,to.y+center.y],
            startImpact:(prevMove.impact||prevMove.to).slice(),endImpact:(m.impact||m.to).slice(),
            startAxis:(prevMove.axis||[0,0,-1]).slice(),endAxis:(m.axis||[0,0,-1]).slice(),
            startTcp:(prevMove.to||prevMove.impact).slice(),endTcp:(m.to||m.impact).slice()});
          const d=to.clone().sub(prev); d.z=0;
          if(d.lengthSq()>1e-6){
            d.normalize();
            const nx=d.y*KERF/2, ny=-d.x*KERF/2;
            verts.push(prev.x+nx,prev.y+ny,0.6, prev.x-nx,prev.y-ny,0.6, to.x-nx,to.y-ny,0.6, to.x+nx,to.y+ny,0.6);
            idx.push(base,base+1,base+2, base,base+2,base+3); base+=4;
            kerfSteps.push({frame:motionIndex,count:idx.length});
          }
        }
        prev=to;prevMove=m;
        motionIndex++;
      }
    }
    if(verts.length){
      const g=new THREE.BufferGeometry();
      g.setAttribute('position',new THREE.Float32BufferAttribute(verts,3));
      g.setIndex(idx);
      const km=new THREE.Mesh(g,MAT_KERF); km.renderOrder=7; wp.add(km);kerfMesh=km;g.setDrawRange(0,0);
    }
  }

  // ---- 引入/空程线 ----
  {
    const lead=[],rapid=[],unsafe=[];
    for(const cut of cur.cuts){
      let prev=null;
      for(const m of cut.moves){
        const to=L(m.to);
        if(prev){
          if(cut.blocked_reason)unsafe.push(prev.clone(),to.clone());
          if(m.cmd==='LEAD')lead.push(prev.clone(),to.clone());
          if(m.cmd==='RAPID'||m.cmd==='RETRACT')rapid.push(prev.clone(),to.clone());
        }
        prev=to;
      }
    }
    if(lead.length){const ll=new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lead),
      new THREE.LineBasicMaterial({color:0xf59f00,depthTest:false})); ll.renderOrder=8; wp.add(ll);}
    if(rapid.length){const rl=new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(rapid),
      new THREE.LineDashedMaterial({color:0x1c7ed6,dashSize:30,gapSize:20,depthTest:false})); rl.computeLineDistances(); rl.renderOrder=8; wp.add(rl);}
    if(unsafe.length){const lines=new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(unsafe),new THREE.LineBasicMaterial({color:0xc026d3,depthTest:false}));lines.renderOrder=10;wp.add(lines);}
  }

  // ---- R1 起弧射线 ----
  for(const cut of cur.cuts){
    for(const m of cut.moves){
      if(m.cmd==='PIERCE'&&m.ray_check){
        const from=L(m.to);
        const ok=m.ray_check.ok;
        const imp=m.ray_check.impact;
        if(imp){
          const to=L2(imp[0],imp[1],imp[2]||0);
          const rl=new THREE.Line(new THREE.BufferGeometry().setFromPoints([from,to]),
            new THREE.LineBasicMaterial({color:ok?0x2f9e44:0xd6336c,depthTest:false})); rl.renderOrder=9; wp.add(rl);
        }
      }
    }
  }

  frames=[];
  let previousPosition=null;
  for(const cut of cur.cuts){
    for(const move of cut.moves){
      const position=L(move.to);
      const axis=new THREE.Vector3(...(move.axis||[0,0,-1])).normalize();
      const impact=L(move.impact||move.to);
      const distance=previousPosition?position.distanceTo(previousPosition):0;
      const speed=move.cmd==='CUT'?(move.speed||500):(['DESCEND','LEAD'].includes(move.cmd)?600:3000);
      const duration=move.duration??Math.max(distance/speed*60,move.min_duration||0);
      frames.push({pos:position,impact,axis,quaternion:new THREE.Quaternion(...move.quaternion),rayLength:move.ray_length||10,pointType:move.point_type,tilt:move.tilt_deg||0,cmd:move.cmd,dur:duration,note:move.note||move.cmd,cutId:cut.id,moveIndex:cut.moves.indexOf(move),featureIndex:cut.segments?.[0]??cut.id,sourceAlpha:cut.start_corner_alpha,sourceStrategy:cut.pierce_strategy,unsafe:!!cut.blocked_reason,unsafeReason:cut.blocked_reason||null});
      previousPosition=position;
    }
  }
  totalDur=frames.reduce((sum,frame)=>sum+frame.dur,0);
  liveTrace=new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3()]),new THREE.LineBasicMaterial({color:0xe03131,depthTest:false}));
  liveTrace.renderOrder=12;wp.add(liveTrace);
  rayLine=new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3()]),new THREE.LineBasicMaterial({color:0xe67700,depthTest:false}));rayLine.renderOrder=20;wp.add(rayLine);
  rayExtension=new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(),new THREE.Vector3()]),new THREE.LineDashedMaterial({color:0x7c8795,dashSize:4,gapSize:3,depthTest:false}));rayExtension.renderOrder=19;wp.add(rayExtension);
  pointGroup=new THREE.Group();wp.add(pointGroup);
  const pointPositions=[],pointColors=[];
  for(const frame of frames){
    pointPositions.push(...frame.pos.toArray());
    const color=new THREE.Color(frame.pointType==='process'?0x3b82f6:frame.pointType?.includes('safe')?0x64748b:frame.pointType==='corner'?0x9333ea:0xe67700);
    pointColors.push(...color.toArray());
  }
  const pointsGeometry=new THREE.BufferGeometry();pointsGeometry.setAttribute('position',new THREE.Float32BufferAttribute(pointPositions,3));pointsGeometry.setAttribute('color',new THREE.Float32BufferAttribute(pointColors,3));
  pointGroup.add(new THREE.Points(pointsGeometry,new THREE.PointsMaterial({size:5,sizeAttenuation:false,vertexColors:true,depthTest:false})));pointGroup.visible=document.getElementById('showpoints').checked;
  selectedFrameIndex=null;
  updatePointDiagnostic();

  const pts3=stock.map(p=>L2(p[0],p[1],0)); pts3.push(L2(stock[0][0],stock[0][1],-TH));
  fitCamera(new THREE.Box3().setFromPoints(pts3));
  camFit={target:controls.target.clone(),pos:camera.position.clone()};

  if(changedCase)curTorch = (meta.process==='等离子')?'plasma':'flame';
  document.getElementById('torchsel').value=curTorch;
  setTorchCalib(curTorch);
  applyTorchTransform();

  updatePanel();
  buildEditor();
  rebuildCollisionTool();
  scheduleCollisionCheck();
}

function updateScrapConnectivity(frameIndex,fraction){
  const status=document.getElementById('scrapstatus');
  if(!uncutVisual||!uncutInterfaceVertices.length){
    if(status)status.textContent='余料连通：没有成品 / 余料连接面';
    return;
  }
  if(!uncutSimulation&&!uncutError){
    try{
      const radius=Math.max(processSettings.flameDiameter,processSettings.kerfWidth)/2;
      uncutSimulation=CutSimulation.compile(uncutInterfaceVertices,cutSegments,{radius,thickness:cur.meta.thickness});
    }catch(error){uncutError=error.message;}
  }
  if(uncutError){
    scrapDisconnected=false;uncutVisual.visible=false;
    if(status)status.textContent='余料连通：未完成检测；'+uncutError;
    return;
  }
  const hasCut=cutSegments.some(segment=>segment.frame<frameIndex||(segment.frame===frameIndex&&fraction>0));
  const result=uncutSimulation.evaluate(frameIndex,fraction);
  scrapDisconnected=result.disconnected;
  if(scrapVisual)scrapVisual.visible=document.getElementById('showstock').checked&&!scrapDisconnected;
  const signature=result.remaining.length+':'+hasCut;
  if(signature!==uncutSignature){
    const positions=hasCut?result.remaining.flatMap(sample=>[sample.point[0]-center.x,sample.point[1]-center.y,sample.point[2]]):[];
    uncutVisual.geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
    uncutVisual.geometry.computeBoundingSphere();
    uncutSignature=signature;
  }
  uncutResult=result;
  uncutVisual.visible=document.getElementById('showuncut').checked&&hasCut&&result.remaining.length>0;
  if(status){
    const state=!hasCut?'等待切割':scrapDisconnected?'连接面已切通，余料 mesh 已隐藏':'仍有未切 / 未贯穿连接（红色）';
    status.textContent='余料连通：'+state+'；残留连接面样本 '+result.remaining.length+'/'+result.total+'；采样间距 ≤ '+result.spacing.toFixed(2)+'mm';
  }
}

function updatePointDiagnostic(frameIndex=selectedFrameIndex){
  const body=document.getElementById('pointdiagbody');
  if(frameIndex===null||!frames[frameIndex]){body.innerHTML='<div class="muted">点击工艺点查看本刀起弧、收弧特征与策略，以及转角合并结果或未合并原因。</div>';return;}
  const frame=frames[frameIndex],info=ProcessDiagnostics.describe(cur,frame.cutId),role=ProcessPlanning.roles[frame.pointType]||frame.cmd;
  if(!info){body.textContent='未找到当前点所属刀路';return;}
  const featureBlock=(title,feature)=>`<div class="rule"><b>${title}特征</b>：${escapeHTML(feature.label)}｜${escapeHTML(feature.sub)}${Number.isFinite(feature.alpha)?` · α=${feature.alpha.toFixed(2)}°`:''}<br>`+
    `<span class="muted">${escapeHTML(feature.geometry||'—')}</span><br><b>策略</b>：${escapeHTML(feature.strategy)}<br>${escapeHTML(feature.detail)}</div>`;
  body.innerHTML=`<div class="decision">刀 ${frame.cutId+1} · ${escapeHTML(role)}</div>`+
    `<table><tr><th>路径点</th><td>第 ${frameIndex+1} 点｜${escapeHTML(role)}｜刀 ${frame.cutId+1}</td></tr>`+
    `<tr><th>工艺姿态</th><td>倾角 ${(frame.tilt||0).toFixed(2)}°｜指令 ${escapeHTML(frame.cmd)}</td></tr></table>`+
    featureBlock('起弧',info.start)+featureBlock('收弧',info.end)+info.turns.map(turn=>featureBlock('转角',turn)).join('')+
    (frame.note?`<div class="muted" style="margin-top:5px">说明：${escapeHTML(frame.note)}</div>`:'');
}
function selectNearestPoint(event){
  if(!frames.length)return;
  const rect=renderer.domElement.getBoundingClientRect(),mouse=new THREE.Vector2((event.clientX-rect.left)/rect.width*2-1,-((event.clientY-rect.top)/rect.height*2-1));
  camera.updateMatrixWorld();wp.updateMatrixWorld(true);
  let best=null,bestDistance=18;
  frames.forEach((frame,index)=>{const projected=frame.pos.clone().applyMatrix4(wp.matrixWorld).project(camera);const distance=Math.hypot((projected.x-mouse.x)*rect.width/2,(projected.y-mouse.y)*rect.height/2);if(distance<bestDistance){bestDistance=distance;best=index;}});
  if(best!==null){selectedFrameIndex=best;updatePointDiagnostic(best);}
}
renderer.domElement.addEventListener('click',selectNearestPoint);
document.getElementById('pointdiagtoggle').onclick=()=>{
  const panel=document.getElementById('pointdiag'),button=document.getElementById('pointdiagtoggle');
  const collapsed=panel.classList.toggle('collapsed');
  button.textContent=collapsed?'展开':'收起';
  button.setAttribute('aria-expanded',String(!collapsed));
};

function updatePanel(){
  const meta=cur.meta;
  document.getElementById('annotations').innerHTML=cur.contours?'<table><tr><th>边</th><th>图纸坡口标注</th></tr>'+cur.contours.flatMap(contour=>contour.edges.flatMap(edge=>(edge.bevels||[]).map(bevel=>`<tr><td>${escapeHTML(edge.handle)}</td><td>${escapeHTML(bevel.text)}</td></tr>`))).join('')+'</table>':'';
  const sections=(cur.contours||demoContours(cur)).flatMap((contour,contourIndex)=>contour.edges.flatMap((edge,edgeIndex)=>(edge.bevels||[]).map(bevel=>({...bevel,label:`${contour.hole?'内孔':'外轮廓'}${contourIndex+1} · 边 ${edge.handle||edgeIndex+1}`}))));
  const sectionSelect=document.getElementById('sectionedge'),selected=sectionSelect.value;sectionSelect.replaceChildren();
  sections.forEach((section,index)=>{const option=document.createElement('option');option.value=index;option.textContent=`${section.label} · ${section.angle}° / ${section.height}mm`;sectionSelect.appendChild(option);});
  if(selected!==''&&sections[+selected])sectionSelect.value=selected;
  const drawSection=()=>{
    const section=sections[+sectionSelect.value],box=document.getElementById('sectionview');
    if(!section){box.textContent='本件无坡口';return;}
    const height=section.height,thickness=cur.meta.thickness,land=thickness-height,width=height*Math.tan(Math.abs(section.angle)*Math.PI/180),span=Math.max(width*1.7,thickness*1.8,18),scale=Math.min(260/span,110/thickness);
    const positive=section.angle>0;
    const kept=positive?[[width,0],[span,0],[span,thickness],[0,thickness],[0,height]]:[[0,0],[span,0],[span,thickness],[width,thickness],[0,land]];
    const scrap=positive?[[0,0],[width,0],[0,height]]:[[0,land],[width,thickness],[0,thickness]];
    const points=polygon=>polygon.map(point=>`${25+point[0]*scale},${18+point[1]*scale}`).join(' ');
    const face=positive?[[width,0],[0,height]]:[[0,land],[width,thickness]];
    box.innerHTML=`<svg viewBox="0 0 330 ${Math.max(115,thickness*scale+42)}" style="width:100%;display:block" role="img" aria-label="${positive?'正坡':'反坡'}横截面，钝边${land.toFixed(2)}毫米"><polygon points="${points(scrap)}" fill="#51a7b5" fill-opacity=".3" stroke="#137d91" stroke-dasharray="4 3"/><polygon points="${points(kept)}" fill="#c5cbd1" stroke="#424b55"/><polyline points="${points(face)}" fill="none" stroke="#ff8a00" stroke-width="3"/><text x="${25+span*scale/2}" y="${18+thickness*scale/2}" font-size="12" fill="#324054">保留工件</text></svg><div class="cfg">板厚 ${thickness}mm｜坡口高 ${height}mm｜${positive?'底部':'上部'}钝边 ${land.toFixed(2)}mm｜坡口宽 ${width.toFixed(2)}mm<br>青色为原轮廓内切下的余料，单段直边截面为直角三角形。</div>`;
  };
  sectionSelect.onchange=drawSection;drawSection();
  document.getElementById('cfgbox').innerHTML=
    `<b>${escapeHTML(cur.name)}</b><br>${escapeHTML(cur.group)}<br>`+
    `${escapeHTML(meta.slope)} / ${escapeHTML(meta.process)}｜板厚 ${meta.thickness}mm｜坡口角 ${meta.bevel_angle}°（最大坡口宽 ${Number(meta.bevel_width).toFixed(2)}mm）｜焰宽 ${meta.kerf}mm<br>`+
    `上表面 Z=0，底面 Z=-${meta.thickness}｜主路径割炬距表面 ${(meta.cut_standoff??10*Math.cos(meta.bevel_angle*Math.PI/180)).toFixed(2)}mm｜${meta.closed?'闭合件':'开放试板'}`;
  document.getElementById('planningstatus').textContent=`全局高度 ${processSettings.height}mm；姿态每步≤${processSettings.maxStep}° / ≤${processSettings.maxRate}°/s；插入 ${cur.planning?.inserted||0} 个姿态过渡点。`;
  const tm=TORCH_MODELS[curTorch];
  document.getElementById('torchbox').innerHTML=
    `<b>${tm.name}</b>（${tm.tris} 面）<br>`+
    `TCP = [${tcpVec.toArray().map(v=>v.toFixed(1)).join(', ')}] mm<br>`+
    `原始 TCP 欧拉角 [Rx, Ry, Rz] = [${torchEulerDeg.toArray().map(value=>value.toFixed(1)).join(', ')}]°${tcpManual?'<span class="warn">［手动覆盖］</span>':''}`;
  let ch='<table><tr><th>#</th><th>α</th><th>类型</th><th>图元</th><th>起弧</th><th>转角</th></tr>';
  for(const c of cur.corners){
    const split=c.transition.action==='分刀';
    const err=c.pierce.strategy==='无法起弧';
    ch+=`<tr><td>${c.index}</td><td>${c.alpha}°</td><td>${c.sub}</td><td>${c.geometry||'-'}</td>
         <td${err?' class="err"':''}>${c.pierce.strategy}</td>
         <td><span class="tag ${err?'err':split?'split':'merge'}">${c.transition.action}</span>${split?'':c.transition.mode||''}</td></tr>`;
  }
  ch+='</table>';
  document.getElementById('corners').innerHTML=ch;
  document.getElementById('cuts').innerHTML=cur.cuts.map(c=>{
    const pm=c.moves.find(m=>m.cmd==='PIERCE');
    const ray=pm&&pm.ray_check?pm.ray_check:null;
    return `<div>刀${c.id+1}：${c.moves.length} 运动，起弧 <b>${c.pierce_strategy}</b>`+
      (c.blocked_reason?` <span class="err">[异常仍可播放] ${escapeHTML(c.blocked_reason)}</span>`:'')+
      (ray?`<br>R1：射线 ${ray.ray_len??'—'}mm，${ray.ok?'<span class="ok">校验通过 ✓</span>':'<span class="err">校验失败 ✗</span>'}`:'')+`</div>`;
  }).join('');
  const exp=cur.expected?`<div class="cfg">预期：${escapeHTML(cur.expected)}</div>`:'';
  document.getElementById('warnbox').innerHTML=exp+(cur.warnings.length?
    '<h2 class="warn">⚠ 警告</h2>'+cur.warnings.map(w=>`<div class="warn">· ${escapeHTML(w)}</div>`).join(''):'');
}

// ---------- 路径点编辑 ----------
function buildEditor(){
  const box=document.getElementById('editor');
  let h='<table><tr><th>刀</th><th>#</th><th>工艺点 / 指令</th><th>x</th><th>y</th><th>z</th><th>倾角</th><th>速度</th><th></th></tr>';
  cur.cuts.forEach((cut,ci)=>{
    cut.moves.forEach((m,mi)=>{
      h+=`<tr><td>${ci+1}</td><td>${mi}</td><td>${ProcessPlanning.roles[m.point_type]||''}<br>${m.cmd}</td>`+
        `<td><input data-ci="${ci}" data-mi="${mi}" data-f="0" value="${m.to[0]}"></td>`+
        `<td><input data-ci="${ci}" data-mi="${mi}" data-f="1" value="${m.to[1]}"></td>`+
        `<td><input data-ci="${ci}" data-mi="${mi}" data-f="2" value="${m.to[2]}"></td>`+
        `<td><input data-ci="${ci}" data-mi="${mi}" data-f="tilt" value="${m.tilt_deg||0}"></td>`+
        `<td><input data-ci="${ci}" data-mi="${mi}" data-f="speed" value="${m.speed||''}"></td>`+
        `<td><button class="rowbtn" data-act="add" data-ci="${ci}" data-mi="${mi}">＋</button>`+
        `<button class="rowbtn" data-act="del" data-ci="${ci}" data-mi="${mi}">－</button></td></tr>`;
    });
  });
  h+='</table>';
  box.innerHTML=h;
  box.querySelectorAll('input').forEach(inp=>{
    inp.onchange=()=>{
      const ci=+inp.dataset.ci, mi=+inp.dataset.mi, f=inp.dataset.f;
      const m=DATASETS[curIdx].cuts[ci].moves[mi];
      delete m.generated_transition;
      const v=parseFloat(inp.value);
      if(isNaN(v)) return;
      if(f==='tilt'){
        m.tilt_deg=v;
        const axis=new THREE.Vector3(...(m.axis||[1,0,-1]));axis.z=0;
        if(axis.lengthSq()<1e-8)axis.set(1,0,0);
        axis.normalize().multiplyScalar(Math.sin(Math.abs(v)*Math.PI/180));axis.z=-Math.cos(Math.abs(v)*Math.PI/180);m.axis=axis.toArray();
      }
      else if(f==='speed') m.speed=v;
      else m.to[+f]=v;
      if(f!=='speed'){
        m.impact=m.to.map((value,index)=>value+(m.axis?.[index]||0)*(m.ray_length||10));
        delete m.ray_check;
        const warning='路径点已手动修改；已重新计算射线命中与 mesh 干涉。';
        if(!cur.warnings.includes(warning))cur.warnings.push(warning);
      }
      buildCase(curIdx);
    };
  });
  box.querySelectorAll('button.rowbtn').forEach(btn=>{
    btn.onclick=()=>{
      const ci=+btn.dataset.ci, mi=+btn.dataset.mi;
      const moves=DATASETS[curIdx].cuts[ci].moves;
      if(btn.dataset.act==='add'){
        const copy=structuredClone(moves[mi]);delete copy.generated_transition;moves.splice(mi+1,0,copy);
      }else{
        if(moves.length>2) moves.splice(mi,1);
      }
      buildCase(curIdx);
    };
  });
}

// ---------- 下拉 ----------
const sel=document.getElementById('case');
document.getElementById('togglepanel').onclick=()=>document.body.classList.toggle('panel-open');
function refreshCases(){
  sel.replaceChildren();
  const grouped={};
  DATASETS.forEach((item,index)=>{(grouped[item.group]??=[]).push(index);});
  for(const [name,indices] of Object.entries(grouped)){
    const group=document.createElement('optgroup');group.label=name;
    for(const index of indices){const option=document.createElement('option');option.value=index;option.textContent=DATASETS[index].name;group.appendChild(option);}
    sel.appendChild(group);
  }
}
document.getElementById('drawingfile').onchange=async event=>{
  const file=event.target.files[0];if(!file)return;
  const message=document.getElementById('importstatus');message.textContent='正在解析 '+file.name+'…';
  try{
    let result;
    if(file.name.toLowerCase().endsWith('.json'))result=JSON.parse(await file.text());
    else{
      if(!['http:','https:'].includes(location.protocol))throw new Error('请双击“启动工艺可视化.cmd”打开页面后导入 DXF；也可用命令行解析后导入 JSON。');
      const response=await fetch('/api/import-dxf',{method:'POST',headers:{'Content-Type':'application/dxf','X-Filename':encodeURIComponent(file.name)},body:await file.arrayBuffer()});
      result=await response.json();if(!response.ok)throw new Error(result.error||'导入失败');
    }
    const imported=result.cases||(result.case?[result.case]:Array.isArray(result)?result:[]);
    if(!imported.length||imported.some(item=>!item.meta||!item.contour?.length||!item.stock?.length||!Array.isArray(item.cuts)))throw new Error('JSON 中缺少有效零件/轮廓/刀路');
    const first=DATASETS.length;
    for(const item of imported){DATASETS.push(item);ORIG.push(structuredClone(item));}
    refreshCases();sel.value=first;buildCase(first);resetPlay();
    message.textContent=`导入 ${imported.length} 件，${result.report?.annotations??imported.reduce((sum,item)=>sum+(item.meta.annotation_count||0),0)} 条坡口。${(result.report?.warnings||[]).join('；')}`;
  }catch(error){message.textContent='导入失败：'+error.message;}
  finally{event.target.value='';}
};
document.getElementById('showstock').onchange=()=>{const currentTime=t;buildCase(curIdx);t=currentTime;};
document.getElementById('showuncut').onchange=()=>{if(uncutVisual)uncutVisual.visible=document.getElementById('showuncut').checked&&!!uncutResult;};
document.getElementById('showtorch').onchange=event=>torchFrame.visible=event.target.checked;
document.getElementById('showpoints').onchange=event=>{if(pointGroup)pointGroup.visible=event.target.checked;};
document.getElementById('checkcollision').onclick=()=>runCollisionCheck();
document.getElementById('collisionmaterial').onchange=()=>{lastCollisionProbe=0;scheduleCollisionCheck();};
document.getElementById('applyprocess').onclick=()=>{
  const proposed={height:+document.getElementById('cutheight').value,safeHeight:+document.getElementById('safeheight').value,transitionLength:+document.getElementById('transitionlength').value,maxStep:+document.getElementById('maxstep').value,maxRate:+document.getElementById('maxrate').value,flameDiameter:+document.getElementById('flamediameter').value,kerfWidth:+document.getElementById('kerfwidth').value,arcExitExtension:+document.getElementById('arcexitextension').value};
  if(!Object.values(proposed).every(Number.isFinite)||proposed.height<=0||proposed.height>100||proposed.safeHeight<20||proposed.safeHeight>1000||proposed.transitionLength<3||proposed.transitionLength>200||proposed.maxStep<1||proposed.maxStep>15||proposed.maxRate<1||proposed.maxRate>90||proposed.flameDiameter<=0||proposed.flameDiameter>20||proposed.kerfWidth<=0||proposed.kerfWidth>30||proposed.arcExitExtension<0||proposed.arcExitExtension>100){document.getElementById('planningstatus').textContent='参数超出范围，请检查输入。';return;}
  processSettings=proposed;buildCase(curIdx);resetPlay();
};
document.getElementById('pointdefinitions').innerHTML=Object.entries(ProcessPlanning.roles).map(([key,label])=>`<div><b>${label}</b>：${({safe_entry:'熄焰进入目标位置，完成姿态后下降',arc_start:'首次点火位置，射线命中距离不超过15mm',arc_entry_transition:'沿侧边引入或随位移变姿态，满足步长与角速度',process:'维持坡口角度，工具X轴沿轮廓切线',arc_exit_transition:'收弧前有姿态变化时插入，保持移动',arc_end:'切割终点关闭切割弧',safe_exit:'熄焰、保持末姿态抬至安全高度',corner_entry_transition:'进入连续圆弧或转角前的过程过渡',corner:'圆弧中部或连续拐角中心位置',corner_exit_transition:'离开转角，回到过程姿态',safe_transfer:'熄焰后在安全高度位移并调姿'})[key]}</div>`).join('');
document.getElementById('topview').onclick=()=>{wp.rotation.x=0;const distance=camFit.pos.distanceTo(camFit.target);controls.target.copy(camFit.target);camera.position.copy(camFit.target).add(new THREE.Vector3(0,-.001,distance));};
let groups={};
DATASETS.forEach((c,i)=>{(groups[c.group]=groups[c.group]||[]).push(i);});
for(const g in groups){
  const og=document.createElement('optgroup'); og.label=g;
  for(const i of groups[g]){const o=document.createElement('option'); o.value=i; o.textContent=DATASETS[i].name; og.appendChild(o);}
  sel.appendChild(og);
}
sel.onchange=()=>{buildCase(+sel.value); resetPlay();};
document.getElementById('prev').onclick=()=>{curIdx=(curIdx-1+DATASETS.length)%DATASETS.length; sel.value=curIdx; buildCase(curIdx); resetPlay();};
document.getElementById('next').onclick=()=>{curIdx=(curIdx+1)%DATASETS.length; sel.value=curIdx; buildCase(curIdx); resetPlay();};
document.getElementById('resetcam').onclick=()=>{if(camFit){controls.target.copy(camFit.target); camera.position.copy(camFit.pos);}};
document.getElementById('resetcase').onclick=()=>{DATASETS[curIdx]=JSON.parse(JSON.stringify(ORIG[curIdx])); buildCase(curIdx); resetPlay();};
document.getElementById('torchsel').onchange=e=>{curTorch=e.target.value; tcpManual=false; setTorchCalib(curTorch); applyTorchTransform(); updatePanel();rebuildCollisionTool();scheduleCollisionCheck();};
document.getElementById('apptcp').onclick=()=>{
  const inputs=['tx','ty','tz','rx','ry','rz'].map(id=>document.getElementById(id));
  const values=inputs.map(input=>input.value.trim()===''?NaN:Number(input.value));
  if(!values.every(Number.isFinite)){document.getElementById('tcpstatus').textContent='请输入有效的 TCP 坐标及欧拉角。';return;}
  tcpVec.set(...values.slice(0,3));
  torchEulerDeg.set(...values.slice(3));
  updateTorchCalibration();
  tcpManual=true;
  applyTorchTransform(); updatePanel();rebuildCollisionTool();scheduleCollisionCheck();
  document.getElementById('tcpstatus').textContent='已应用 TCP / 欧拉角，正在重新校验干涉。';
};
document.getElementById('export').onclick=()=>{
  const out={
    exported_at:new Date().toISOString(),
    note:'坡口切割工艺文件：分类清单(corners)+点切割路径(cuts.moves)，用户手动调整版本',
    case:{id:cur.id,name:cur.name,group:cur.group,geometry:cur.geometry,
          slope:cur.slope,process:cur.process,expected:cur.expected,notes:cur.notes,
          meta:cur.meta,contour:cur.contour,finished_contour:cur.finished_contour,contours:cur.contours,stock:cur.stock,planning:cur.planning,
          corners:cur.corners,cuts:cur.cuts,warnings:cur.warnings},
    torch:{model:curTorch,tcp:tcpVec.toArray(),euler_xyz_deg:torchEulerDeg.toArray(),euler_convention:'extrinsic XYZ; Rz * Ry * Rx; degrees; original TCP axes; mesh rotates around TCP',mesh_quaternion_xyzw:torchCalibrationQuat.toArray(),direction:dirVec.toArray()},process_settings:processSettings,point_definitions:ProcessPlanning.roles,collision:collisionReport
  };
  const blob=new Blob([JSON.stringify(out,null,1)],{type:'application/json'});
  const a=document.createElement('a'); a.href=URL.createObjectURL(blob);
  a.download=(cur.id||'case').replace(/[\\/:*?"<>|]/g,'_')+'_工艺.json';
  a.click(); URL.revokeObjectURL(a.href);
};

// ---------- 播放 ----------
let t=0, playing=false, speedMul=8;
const btn=document.getElementById('play'), prog=document.getElementById('prog'),
      status=document.getElementById('status'), speedSel=document.getElementById('speed');
btn.onclick=()=>{if(!playing&&document.getElementById('collisionstop').checked&&(!collisionReport?.complete||collisionReport?.reason)){status.textContent='请等待全路径干涉校验完成';return;}playing=!playing; btn.textContent=playing?'⏸ 暂停':'▶ 播放';};
speedSel.onchange=()=>speedMul=+speedSel.value;
prog.oninput=()=>{t=+prog.value/1000*totalDur; playing=false; btn.textContent='▶ 播放';};
function resetPlay(){t=0; playing=false; btn.textContent='▶ 播放'; prog.value=0;}

const clock=new THREE.Clock();
globalThis.bevelDebug={get current(){return cur;},get frames(){return frames;},get duration(){return totalDur;},get datasets(){return DATASETS;},get torch(){return torchFrame;},get scene(){return scene;},get wp(){return wp;},select(index){sel.value=index;buildCase(index);resetPlay();},seek(fraction){t=fraction*totalDur;playing=false;},poseAt:time=>poseAt(time)};
const PLUS_Z=new THREE.Vector3(0,0,1);
function poseAt(time){
  if(!frames.length)return null;
  let elapsed=0;
  for(let index=0;index<frames.length;index++){
    const frame=frames[index];
    if(time<=elapsed+frame.dur||index===frames.length-1){
      const fraction=THREE.MathUtils.clamp((time-elapsed)/Math.max(frame.dur,1e-9),0,1);
      const previous=frames[Math.max(0,index-1)];
      return {...interpolateFrame(previous,frame,fraction),tilt:previous.tilt+(frame.tilt-previous.tilt)*fraction,
              cmd:frame.cmd,note:frame.note,pointType:frame.pointType,idx:index,fraction,cutId:frame.cutId,unsafe:frame.unsafe,unsafeReason:frame.unsafeReason};
    }
    elapsed+=frame.dur;
  }
}
function animate(){
  requestAnimationFrame(animate);
  const dt=clock.getDelta();
  if(playing&&totalDur>0){
    const next=Math.min(totalDur,t+dt*speedMul);
    const contact=document.getElementById('collisionstop').checked?collisionReport?.contacts.find(item=>item.time>=t-1e-8&&item.time<=next):null;
    t=contact?contact.time:next;
    if(contact||t>=totalDur){playing=false;btn.textContent='▶ 播放';lastCollisionProbe=0;}
  }
  if(totalDur>0) prog.value=Math.round(t/totalDur*1000);
  if(frames.length){
    const pose=poseAt(t);
    torchFrame.quaternion.copy(pose.quaternion);
    torchFrame.position.copy(pose.pos);
    const flameOn=['CUT','PIERCE','LEAD'].includes(pose.cmd);
    torchFrame.visible=document.getElementById('showtorch').checked;
    if(kerfMesh){const completed=kerfSteps.filter(step=>step.frame<pose.idx||(step.frame===pose.idx&&pose.fraction>=1));kerfMesh.geometry.setDrawRange(0,completed.at(-1)?.count||0);}
    liveTrace.visible=pose.cmd==='CUT';
    if(liveTrace.visible){
      const previous=frames[Math.max(0,pose.idx-1)].impact;
      liveTrace.geometry.setFromPoints([new THREE.Vector3(previous.x,previous.y,.8),new THREE.Vector3(pose.impact.x,pose.impact.y,.8)]);
    }
    const showRays=document.getElementById('showrays').checked;
    rayLine.visible=showRays;rayExtension.visible=showRays;
    const direction=new THREE.Vector3(0,0,1).applyQuaternion(pose.quaternion);
    const effective=flameOn?pose.pos.distanceTo(pose.impact):processSettings.height/Math.max(.05,-direction.z);
    const end=pose.pos.clone().addScaledVector(direction,effective);
    rayLine.geometry.setFromPoints([pose.pos,end]);rayLine.material.color.set(flameOn?0xe67700:0x9aa5b1);
    rayExtension.geometry.setFromPoints([end,end.clone().addScaledVector(direction,Math.max(40,cur.meta.thickness/Math.max(.1,-direction.z)+15))]);rayExtension.computeLineDistances();
    updateLiveCollision(pose);
    updateScrapConnectivity(pose.idx,pose.fraction);
    status.textContent=`刀${pose.cutId+1} ${ProcessPlanning.roles[pose.pointType]||pose.cmd}${pose.unsafe?'｜异常路径':''}｜距离 ${effective.toFixed(1)}mm`;
  }
  controls.update();
  renderer.render(scene,camera);
}
addEventListener('resize',()=>{const width=viewportWidth();camera.aspect=width/innerHeight;camera.updateProjectionMatrix();renderer.setSize(width,innerHeight);});

applyTorchTransform();
buildCase(0);
animate();
