const ProcessDiagnostics = (() => {
  const distance = (first, second) => Math.hypot(first[0]-second[0], first[1]-second[1]);
  const length = edge => edge.points.slice(1).reduce((total, point, index) => total+distance(point, edge.points[index]), 0);
  function classify(alpha) {
    if (!Number.isFinite(alpha)) return '未提供角度';
    if (alpha < 89) return '锐阳角';
    if (alpha <= 91) return '直阳角';
    if (alpha < 179) return '钝阳角';
    if (alpha <= 181) return '半开放';
    if (alpha < 269) return '钝阴角';
    if (alpha <= 271) return '直阴角';
    return '锐阴角';
  }
  function endpoint(source, cut, ending) {
    const segments = cut.segments || [];
    const contour = source.contours?.find(item => item.id === cut.contour_id);
    const edgeIndex = ending ? segments.at(-1) : segments[0];
    const edge = contour?.edges?.[edgeIndex];
    const count = contour?.edges.length || Math.max(0, ...source.cuts.flatMap(item => item.segments || []))+1;
    const index = ending ? (source.meta.closed ? (edgeIndex+1)%count : edgeIndex+1) : edgeIndex;
    const point = edge ? (ending ? edge.points.at(-1) : edge.points[0]) : null;
    const partial = !!(edge && cut.annotation?.range && (ending ? cut.annotation.range[1] < length(edge)-.01 : cut.annotation.range[0] > .01));
    const corner = partial ? null : (source.corners || []).find(item => contour ? item.point && distance(item.point, point) < .02 && (item.contour_id === undefined || item.contour_id === contour.id) : item.index === index);
    let alpha = partial ? 180 : ending ? cut.end_corner_alpha : cut.start_corner_alpha;
    if (!Number.isFinite(alpha) && corner) alpha = corner.alpha;
    if (!Number.isFinite(alpha) && edge) {
      const neighbor = contour.edges[(edgeIndex+(ending ? 1 : count-1))%count];
      const before = ending ? edge.tangents?.[1] : neighbor.tangents?.[1];
      const after = ending ? neighbor.tangents?.[0] : edge.tangents?.[0];
      if (before && after) {
        const turn = Math.atan2(before[0]*after[1]-before[1]*after[0], before[0]*after[0]+before[1]*after[1])*180/Math.PI;
        alpha = (180-turn*((contour.material_side || source.meta.material_side)==='left' ? 1 : -1)+360)%360;
      }
    }
    if (!Number.isFinite(alpha) && !corner && !source.meta.closed) alpha = 180;
    return {alpha, sub:classify(alpha), index:corner?.index ?? index, edgeIndex, edge, contour, corner, partial,
      label:partial ? `边 ${edge.handle || edgeIndex} 内部坡口端点` : `${contour ? `轮廓 #${contour.id} · ` : ''}角点 #${corner?.index ?? index}`,
      geometry:partial ? '局部坡口边界' : corner?.geometry || (edge ? `${ending ? edge.kind : contour.edges[(edgeIndex+count-1)%count].kind}+${ending ? contour.edges[(edgeIndex+1)%count].kind : edge.kind}` : '开放端')};
  }
  function arc(source, cut, feature, ending) {
    const rules = cut.endpoint_rules || {};
    const moves = cut.moves || [];
    const pierce = moves.find(move => move.cmd === 'PIERCE');
    const sever = moves.find(move => move.sever_phase === (ending ? 'exit' : 'entry'));
    let strategy = ending ? '正常收弧' : cut.pierce_strategy || '起弧策略未记录';
    let detail = ending ? '保持末段切割姿态后熄弧、抬刀' : pierce?.note || feature.corner?.pierce?.detail || '';
    if (ending && rules.exit_sever) strategy = '半开放收弧';
    else if (ending && sever) strategy = '侧面切断收弧';
    if (sever) {
      const positive = cut.annotation ? cut.annotation.angle > 0 : source.meta.slope === '正坡';
      detail = ending ? (positive ? '沿侧面由内向外反向切断后收弧' : '沿侧面由上向下切断后收弧') : (positive ? '从工件外向内平移切断侧面' : '沿侧面由下向上切断');
    }
    if (ending) {
      const extension = moves.findLast(move => move.generated_exit_extension && move.cmd === 'CUT');
      if (extension) detail += `；${extension.note}`;
    }
    return {...feature, strategy, detail};
  }
  function transition(source, cut, feature, ending) {
    const {alpha, contour, edgeIndex, edge, corner, partial} = feature;
    const segments = cut.segments || [];
    const internal = segments.some((segment, index) => index > 0 && segment === feature.index);
    const closedMerge = source.meta.closed && segments.length > 1 && segments[0] === feature.index && source.cuts.length === 1;
    if (corner?.transition?.action === '合并' && (internal || closedMerge)) {
      return {...feature, merged:true, strategy:`已合并 · ${corner.transition.mode || '连续过渡'}`, detail:corner.transition.detail || '同一刀路连续通过该转角'};
    }
    const reasons = [];
    if (partial) reasons.push('坡口端点位于边内部，未连接临边同属性坡口');
    else if (contour && edge) {
      const neighbor = contour.edges[(edgeIndex+(ending ? 1 : contour.edges.length-1))%contour.edges.length];
      const atNode = (neighbor.bevels || []).filter(bevel => !bevel.range || (ending ? bevel.range[0] <= .01 : bevel.range[1] >= length(neighbor)-.01));
      const annotation = cut.annotation;
      if (!atNode.length) reasons.push('临边无同属性坡口：临边端点未标注坡口');
      else if (!annotation || !atNode.some(bevel => Math.abs(bevel.angle-annotation.angle)<1e-6 && Math.abs(bevel.height-annotation.height)<1e-6 && (bevel.process || source.meta.process)===(annotation.process || source.meta.process))) reasons.push('临边无同属性坡口：坡向、角度、高度或切割工艺不同');
    } else if (!corner) reasons.push('开放端无相连坡口');
    const bounds = alpha < 179 ? source.meta.alpha1 || [45,180] : source.meta.alpha2 || [45,180];
    if (Number.isFinite(alpha)) {
      if (alpha < bounds[0]-1e-6) reasons.push(`角度 ${alpha.toFixed(2)}° 小于合并下阈值 ${bounds[0]}°`);
      else if (alpha > bounds[1]+1e-6) reasons.push(`角度 ${alpha.toFixed(2)}° 大于合并上阈值 ${bounds[1]}°`);
    }
    if (!reasons.length) reasons.push(corner?.transition?.detail || (contour ? '角度处于合并阈值内；当前图纸导入按坡口边分刀，未执行合并' : '当前刀路已分刀，未执行转角合并'));
    return {...feature, merged:false, strategy:'未合并', detail:reasons.join('；')};
  }
  function describe(source, cutId) {
    const cut = source.cuts.find(item => item.id === cutId);
    if (!cut) return null;
    const start = endpoint(source, cut, false), end = endpoint(source, cut, true);
    const turns = [transition(source, cut, start, false)];
    for (const index of (cut.segments || []).slice(1)) {
      const corner = (source.corners || []).find(item => item.index === index && (item.contour_id === undefined || item.contour_id === cut.contour_id));
      if (corner) turns.push(transition(source, cut, {alpha:corner.alpha,sub:classify(corner.alpha),index,corner,label:`角点 #${index}`,geometry:corner.geometry}, false));
    }
    if (end.index !== start.index || end.partial || start.partial) turns.push(transition(source, cut, end, true));
    return {cut, start:arc(source, cut, start, false), end:arc(source, cut, end, true), turns};
  }
  return {describe, classify};
})();
if (typeof module !== 'undefined') module.exports = ProcessDiagnostics;
