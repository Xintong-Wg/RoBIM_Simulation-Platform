# -*- coding: utf-8 -*-
"""
feature_cases.py — 按《坡切工艺》导图生成全特征工件测试集。
每个 case 是一个独立工件（开放试板或闭合零件），跑工艺库输出刀路与决策，
供 3D 场景逐项切换对照。覆盖：锐/直/钝阳角、钝/直/锐阴角、半开放、
直线+圆弧、圆弧+圆弧、极小圆弧转角、转角分刀/圆角/折角、原始 DXF。
"""
import os
import sys
import io
import json
import math

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bevel_lib import (LineSeg, ArcSeg, CutConfig, build_toolpath,  # noqa: E402
                       SLOPE_POS, SLOPE_NEG, PROC_FLAME, PROC_PLASMA,
                       P_ERROR)

TH = 60.0
BEVEL = 45.0
KERF = 3.0
TILT = 8.0


def v_for_alpha(alpha, material_side='left'):
    """给定目标夹角 α 与材料侧，返回出边方向单位向量（入边固定 +X）。"""
    if material_side == 'left':
        theta = math.radians(180.0 - alpha)
    else:
        theta = math.radians(alpha - 180.0)
    return (math.cos(theta), math.sin(theta))


def stock_of(segments, margin=140.0):
    xs, ys = [], []
    for s in segments:
        for p in s.sample(12):
            xs.append(p[0]); ys.append(p[1])
    return [(min(xs) - margin, min(ys) - margin), (max(xs) + margin, min(ys) - margin),
            (max(xs) + margin, max(ys) + margin), (min(xs) - margin, max(ys) + margin)]


def contour_of(segments, closed=False, arc_n=24):
    pts = []
    for s in segments:
        sp = s.sample(arc_n if isinstance(s, ArcSeg) else 2)
        pts.extend(sp[:-1])
    pts.append(list(segments[-1].p1))
    if closed and math.hypot(pts[0][0]-pts[-1][0], pts[0][1]-pts[-1][1]) > 1e-6:
        pts.append(list(segments[0].p0))
    return [[round(p[0], 3), round(p[1], 3)] for p in pts]


def force_split_cfg(**kw):
    """起弧演示用：所有角点强制分刀，保证第二刀从目标角点起弧。"""
    kw.setdefault('alpha1', (200.0, 200.0))
    kw.setdefault('alpha2', (400.0, 400.0))
    return CutConfig(**kw)


def line_line(alpha, slope, process, name, group, expected, notes=''):
    c = (0.0, 0.0)
    p0 = (-220.0, 0.0)
    v = v_for_alpha(alpha)
    p2 = (c[0] + v[0] * 220.0, c[1] + v[1] * 220.0)
    segs = [LineSeg(p0, c), LineSeg(c, p2)]
    cfg = force_split_cfg(slope=slope, process=process, thickness=TH,
                          bevel_angle=BEVEL, kerf=KERF, material_side='left')
    res = build_toolpath(segs, cfg, stock_poly=stock_of(segs))
    return wrap(name, group, '直线+直线', slope, process, cfg, segs, False,
                res, expected, notes)


def arc_from_tangent(p0, tangent, radius=120.0, sweep_deg=35.0, ccw=True):
    """构造从 p0 出发、起点切线=tangent 的圆弧。"""
    tx, ty = tangent
    # ccw: tangent=(-sin a0, cos a0) → a0=atan2(-tx, ty)
    if ccw:
        a0 = math.degrees(math.atan2(-tx, ty))
        a1 = a0 + sweep_deg
        center = (p0[0] - radius * math.cos(math.radians(a0)),
                  p0[1] - radius * math.sin(math.radians(a0)))
        return ArcSeg(center, radius, a0, a1, ccw=True)
    else:
        a0 = math.degrees(math.atan2(tx, -ty))
        a1 = a0 - sweep_deg
        center = (p0[0] - radius * math.cos(math.radians(a0)),
                  p0[1] - radius * math.sin(math.radians(a0)))
        return ArcSeg(center, radius, a0, a1, ccw=False)


def arc_to_tangent(p1, tangent, radius=120.0, sweep_deg=35.0, ccw=True):
    """构造到达 p1、终点切线=tangent 的圆弧。"""
    tx, ty = tangent
    if ccw:
        a1 = math.degrees(math.atan2(-tx, ty))
        a0 = a1 - sweep_deg
    else:
        a1 = math.degrees(math.atan2(tx, -ty))
        a0 = a1 + sweep_deg
    center = (p1[0] - radius * math.cos(math.radians(a1)),
              p1[1] - radius * math.sin(math.radians(a1)))
    return ArcSeg(center, radius, a0, a1, ccw=ccw)


def arc_cases(alpha, slope, process, name, group, expected, notes=''):
    c = (0.0, 0.0)
    v = v_for_alpha(alpha)
    if name.startswith('直线+圆弧'):
        p0 = (-220.0, 0.0)
        arc = arc_from_tangent(c, v, radius=140.0, sweep_deg=40.0, ccw=(alpha < 180))
        segs = [LineSeg(p0, c), arc]
    else:  # 圆弧+圆弧
        p0 = (-220.0, 80.0)
        u = (1.0, 0.0)
        seg0 = arc_to_tangent(c, u, radius=140.0, sweep_deg=40.0, ccw=True)
        seg1 = arc_from_tangent(c, v, radius=140.0, sweep_deg=40.0, ccw=(alpha < 180))
        segs = [seg0, seg1]
    cfg = force_split_cfg(slope=slope, process=process, thickness=TH,
                          bevel_angle=BEVEL, kerf=KERF, material_side='left')
    res = build_toolpath(segs, cfg, stock_poly=stock_of(segs))
    return wrap(name, group, name.split('（')[0], slope, process, cfg, segs, False,
                res, expected, notes)


def micro_arc_case(slope, process, name, group, expected, notes=''):
    r = 3.0
    # 入边沿 +X；微圆弧切线起点=+X，逆时针扫 30°，出边切线=(0.866,0.5)，α=150°。
    center = (0.0, r)
    arc = ArcSeg(center, r, 270.0, 300.0, ccw=True)
    p1 = arc.p1
    v = arc.tangent_end()
    p3 = (p1[0] + v[0] * 220.0, p1[1] + v[1] * 220.0)
    segs = [LineSeg((-220.0, 0.0), arc.p0), arc, LineSeg(p1, p3)]
    cfg = CutConfig(slope=slope, process=process, thickness=TH, bevel_angle=BEVEL,
                    kerf=KERF, material_side='left',
                    alpha1=(45.0, 180.0), alpha2=(45.0, 180.0),
                    transition_mode='圆角过渡', fillet_radius=20.0)
    res = build_toolpath(segs, cfg, stock_poly=stock_of(segs))
    return wrap(name, group, '直线+极小圆弧+直线', slope, process, cfg, segs, False,
                res, expected, notes)


def transition_case(alpha, mode, name, group, expected, notes=''):
    c = (0.0, 0.0)
    v = v_for_alpha(alpha)
    p0 = (-260.0, 0.0)
    p2 = (c[0] + v[0] * 260.0, c[1] + v[1] * 260.0)
    segs = [LineSeg(p0, c), LineSeg(c, p2)]
    cfg = CutConfig(slope=SLOPE_POS, process=PROC_FLAME, thickness=TH, bevel_angle=BEVEL,
                    kerf=KERF, material_side='left',
                    alpha1=(45.0, 180.0), alpha2=(45.0, 180.0),
                    transition_mode=mode, fillet_radius=24.0)
    res = build_toolpath(segs, cfg, stock_poly=stock_of(segs))
    return wrap(name, group, '直线+直线', SLOPE_POS, PROC_FLAME, cfg, segs, False,
                res, expected, notes)


def wrap(name, group, geometry, slope, process, cfg, segs, closed, res, expected, notes):
    corner = res['corners'][0] if res['corners'] else None
    return {
        'id': name,
        'name': name,
        'group': group,
        'geometry': geometry,
        'slope': slope,
        'process': process,
        'expected': expected,
        'notes': notes,
        'meta': {
            'source_dxf': '',
            'units': 'mm',
            'closed': closed,
            'material_side': cfg.material_side,
            'slope': slope,
            'process': process,
            'thickness': cfg.thickness,
            'bevel_angle': cfg.bevel_angle,
            'bevel_width': round(cfg.bevel_width, 2),
            'kerf': cfg.kerf,
            'cut_standoff': cfg.cut_standoff,
            'workpiece_tilt_deg': TILT,
            'safe_height': cfg.safe_height,
            'pierce_height': cfg.pierce_height,
            'transition_mode': cfg.transition_mode,
            'fillet_radius': cfg.fillet_radius,
            'alpha1': list(cfg.alpha1),
            'alpha2': list(cfg.alpha2),
            'target_alpha': corner['alpha'] if corner else None,
        },
        'contour': contour_of(segs, closed),
        'finished_contour': res.get('finished_contour'),
        'stock': res['stock'],
        'corners': res['corners'],
        'cuts': res['cuts'],
        'warnings': res['warnings'],
    }


def load_original():
    with io.open(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                              'toolpath.json'), encoding='utf-8') as f:
        d = json.load(f)
    d['id'] = '尖角起弧.dxf'
    d['name'] = '原始图纸：尖角起弧.dxf'
    d['group'] = '原始图纸'
    d['geometry'] = '直线+直线'
    d['expected'] = '25°/132°/23° 三角形：两尖角分刀，钝角合并圆角过渡'
    d['notes'] = '正坡/火焰/60mm/45°坡口，锐阳角正坡存在不可切长度'
    points = d['contour']
    if math.hypot(points[0][0]-points[-1][0], points[0][1]-points[-1][1]) > 1e-6:
        points.append(points[0])
    segments = [LineSeg(first, second) for first, second in zip(points, points[1:])
                if math.hypot(first[0]-second[0], first[1]-second[1]) > 1e-6]
    cfg = CutConfig(thickness=d['meta']['thickness'], bevel_angle=d['meta']['bevel_angle'],
                    material_side=d['meta']['material_side'])
    result = build_toolpath(segments, cfg, stock_poly=d['stock'])
    for field in ('cuts', 'corners', 'warnings'):
        d[field] = result[field]
    d['finished_contour'] = result.get('finished_contour')
    d['expected'] = '按 PRD 的 15mm 起弧距离重新计算，锐角采用下沉起弧'
    d['notes'] = '原始轮廓，重新生成显式姿态刀路'
    return d


def short_chamfer_case():
    """A 5mm chamfer crossed by a 20mm reverse bevel; entry is at Z=-25, not -40."""
    import ezdxf
    from drawing_import import import_document
    document = ezdxf.new('R2010')
    document.units = 4
    model = document.modelspace()
    polygon = [(-5, 5), (0, 0), (200, 0), (205, 5), (205, 100), (-5, 100)]
    for first, second in zip(polygon, polygon[1:]+polygon[:1]):
        model.add_line(first, second)
    model.add_text('V-45/20/0,-1,0/E0,E0', dxfattribs={'insert': (100, -25)})
    model.add_leader([(100, 0), (100, -25)])
    case = import_document(document, default_thickness=40)['cases'][0]
    case.update(id='反坡短倒角跨越', name='反坡短倒角跨越', group='单侧起弧 · 阳角',
                geometry='短倒角+直线', slope=SLOPE_NEG, process=PROC_FLAME,
                expected='下沉至倒角交点 Z=-25mm 起弧，板底 Z=-40mm',
                notes='倒角在向内5mm处结束，起收弧均止于与坡口面的交点')
    return case


def main():
    cases = []
    g = '单侧起弧 · 阳角'
    cases.append(line_line(30, SLOPE_POS, PROC_FLAME, '锐阳角30° 正坡', g,
                           '正常起弧（不可切长度 L=坡口宽÷tan30°）'))
    cases.append(line_line(90, SLOPE_POS, PROC_FLAME, '直阳角90° 正坡', g, '正常起弧'))
    cases.append(line_line(150, SLOPE_POS, PROC_FLAME, '钝阳角150° 正坡', g, '正常起弧'))
    cases.append(line_line(110, SLOPE_NEG, PROC_PLASMA, '钝阳角110° 反坡·等离子', g,
                           '切线起弧（90°~130°）'))
    cases.append(line_line(150, SLOPE_NEG, PROC_PLASMA, '钝阳角150° 反坡·等离子', g,
                           '下沉起弧 T0（130°~180°）'))
    cases.append(line_line(150, SLOPE_NEG, PROC_FLAME, '钝阳角150° 反坡·火焰', g,
                           '下沉起弧（130°≤α＜180°）'))
    cases.append(line_line(110, SLOPE_NEG, PROC_FLAME, '钝阳角110° 反坡·火焰', g,
                           '切线起弧（90°＜α＜130°）'))
    for alpha in (120, 129, 130, 179.9):
        cases.append(line_line(alpha, SLOPE_NEG, PROC_FLAME, '反坡起弧分界%s°' % alpha, g,
                               '切线起弧' if alpha < 130 else '下沉起弧'))
    cases.append(short_chamfer_case())

    g = '单侧起弧 · 阴角与半开放'
    cases.append(line_line(210, SLOPE_POS, PROC_FLAME, '钝阴角210° 正坡', g, '正常交点起弧'))
    cases.append(line_line(210, SLOPE_NEG, PROC_FLAME, '钝阴角210° 反坡', g,
                           '正常交点起弧（与邻边间距很近）'))
    cases.append(line_line(250, SLOPE_NEG, PROC_PLASMA, '钝阴角250° 反坡·等离子', g,
                           '倾斜45°起弧→转切割姿态'))
    cases.append(line_line(270, SLOPE_NEG, PROC_FLAME, '直阴角270° 反坡·火焰', g,
                           '倾斜45°起弧→转切割姿态'))
    cases.append(line_line(330, SLOPE_POS, PROC_FLAME, '锐阴角330° 正坡', g,
                           '无法起弧→报错（应阻止带焰刀路）'))
    cases.append(line_line(180, SLOPE_POS, PROC_FLAME, '半开放180° 正坡', g,
                           '半开放起弧：外侧往内切断至切割点'))
    cases.append(line_line(180, SLOPE_NEG, PROC_FLAME, '半开放180° 反坡', g,
                           '半开放起弧：下往上切断至切割点'))

    g = '圆弧等效与极小圆弧'
    cases.append(arc_cases(135, SLOPE_POS, PROC_FLAME, '直线+圆弧 135°（等效夹角）', g,
                           '切割段为圆弧→取角点切线，等效135°阳角，正常起弧'))
    cases.append(arc_cases(150, SLOPE_POS, PROC_FLAME, '圆弧+圆弧 150°（等效夹角）', g,
                           '两侧圆弧→取切线/拐点连线，等效150°阳角，正常起弧'))
    cases.append(micro_arc_case(SLOPE_POS, PROC_FLAME, '直线+极小圆弧+直线 150°', g,
                                '极小圆弧→直接合并，不分刀'))

    g = '转角合并/分刀'
    cases.append(transition_case(30, '圆角过渡', '转角30° 分刀', g,
                                 'α=30° ∉ [45°,180°] → 分刀'))
    cases.append(transition_case(150, '圆角过渡', '转角150° 合并·圆角过渡', g,
                                 'α=150° ∈ [45°,180°] → 合并，r=24 圆角插补'))
    cases.append(transition_case(150, '折角过渡', '转角150° 合并·折角过渡', g,
                                 'α=150° ∈ [45°,180°] → 合并，折角过角点'))

    cases.append(load_original())

    for case in cases:
        if case['group'] != '原始图纸':
            case['expected'] = 'PRD 起弧：' + ' / '.join(dict.fromkeys(cut['pierce_strategy'] for cut in case['cuts']))
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'features.json')
    with io.open(out, 'w', encoding='utf-8') as f:
        json.dump(cases, f, ensure_ascii=False, indent=1)
    print('共 %d 个特征工件，输出 %s' % (len(cases), out))
    for c in cases:
        st = c['cuts'][0]['pierce_strategy'] if c['cuts'] else '-'
        if len(c['cuts']) > 1:
            st = c['cuts'][1]['pierce_strategy'] if len(c['cuts']) > 1 else st
        err = any('error' in cut for cut in c['cuts'])
        print('  %-34s α=%s 起弧=%s%s 警告=%d' % (
            c['id'], c['meta'].get('target_alpha'), st,
            ' [ERROR]' if err else '', len(c['warnings'])))


if __name__ == '__main__':
    main()
