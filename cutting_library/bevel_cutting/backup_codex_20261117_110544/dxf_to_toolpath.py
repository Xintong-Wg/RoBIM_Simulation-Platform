# -*- coding: utf-8 -*-
"""
dxf_to_toolpath.py
解析 DXF 切割图纸 → 坡口切割工艺库 → 刀路 JSON。

用法（需 ezdxf）:
    dxf_to_toolpath.py 输入.dxf 输出.json [--slope 正坡|反坡] [--process 火焰|等离子]
                        [--thickness 60] [--bevel 30] [--mode 圆角过渡|折角过渡]
"""
import sys
import os
import json
import math
import argparse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ezdxf  # noqa: E402
from bevel_lib import (LineSeg, ArcSeg, CutConfig, build_toolpath,  # noqa: E402
                       SLOPE_POS, PROC_FLAME)


# ------------------------------------------------------------ DXF → 线段
def extract_polylines(doc):
    """提取 modelspace 中的多段线顶点序列（含 bulge）"""
    msp = doc.modelspace()
    chains = []
    for e in msp.query('LWPOLYLINE'):
        pts = [(p[0], p[1], p[4] if len(p) > 4 else 0.0) for p in e.get_points()]
        chains.append({'closed': e.closed, 'verts': pts, 'layer': e.dxf.layer})
    for e in msp.query('POLYLINE'):
        pts = [(v.dxf.location[0], v.dxf.location[1], v.dxf.bulge)
               for v in e.vertices]
        chains.append({'closed': e.is_closed, 'verts': pts, 'layer': e.dxf.layer})
    return chains


def chains_to_segments(chains, tol=1e-3):
    """把多条多段线按端点拼接成一条有序轮廓，返回 (segments, closed)"""
    segs = []
    for ch in chains:
        v = ch['verts']
        for i in range(len(v) - 1):
            segs.append([v[i][:2], v[i + 1][:2], v[i][2]])
        if ch['closed'] and len(v) > 2:
            segs.append([v[-1][:2], v[0][:2], v[-1][2]])
    if not segs:
        raise ValueError('DXF 中未找到切割轮廓')

    # 端点拼接
    ordered = [segs.pop(0)]
    while segs:
        tail = ordered[-1][1]
        found = False
        for i, s in enumerate(segs):
            if math.hypot(s[0][0] - tail[0], s[0][1] - tail[1]) < tol:
                ordered.append(segs.pop(i)); found = True; break
            if math.hypot(s[1][0] - tail[0], s[1][1] - tail[1]) < tol:
                s[0], s[1] = s[1], s[0]
                s[2] = -s[2]
                ordered.append(segs.pop(i)); found = True; break
        if not found:
            break

    segments = []
    for p0, p1, bulge in ordered:
        if abs(bulge) > 1e-9:
            segments.append(ArcSeg.from_bulge(p0, p1, bulge))
        else:
            segments.append(LineSeg(p0, p1))

    head, tail = segments[0].p0, segments[-1].p1
    closed = math.hypot(head[0] - tail[0], head[1] - tail[1]) < tol
    return segments, closed


def signed_area(segments):
    a = 0.0
    pts = []
    for s in segments:
        pts.extend(s.sample(8)[:-1])
    for i in range(len(pts)):
        p, q = pts[i], pts[(i + 1) % len(pts)]
        a += p[0] * q[1] - q[0] * p[1]
    return a / 2.0


# ------------------------------------------------------------ 主流程
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('dxf')
    ap.add_argument('out')
    ap.add_argument('--slope', default=SLOPE_POS, choices=[SLOPE_POS, '反坡'])
    ap.add_argument('--process', default=PROC_FLAME, choices=[PROC_FLAME, '等离子'])
    ap.add_argument('--thickness', type=float, default=60.0)
    ap.add_argument('--bevel', type=float, default=45.0, help='坡口角度(°)，默认45°可调')
    ap.add_argument('--mode', default='圆角过渡', choices=['圆角过渡', '折角过渡'])
    ap.add_argument('--fillet', type=float, default=20.0)
    ap.add_argument('--kerf', type=float, default=3.0, help='焰宽/割缝(mm)')
    ap.add_argument('--margin', type=float, default=260.0, help='坯料相对轮廓外扩(mm)')
    ap.add_argument('--workpiece-tilt', type=float, default=8.0, help='斜工件倾角(°)')
    args = ap.parse_args()

    doc = ezdxf.readfile(args.dxf)
    chains = extract_polylines(doc)
    segments, closed = chains_to_segments(chains)

    area = signed_area(segments)
    material_side = 'left' if area > 0 else 'right'

    cfg = CutConfig(slope=args.slope, process=args.process,
                    thickness=args.thickness, bevel_angle=args.bevel,
                    kerf=args.kerf,
                    transition_mode=args.mode, fillet_radius=args.fillet,
                    material_side=material_side)

    # 坯料（stock）：轮廓外扩 margin，R1 校验与场景显示共用
    xs, ys = [], []
    for s in segments:
        for p in s.sample(8):
            xs.append(p[0])
            ys.append(p[1])
    mg = args.margin
    stock_poly = [(min(xs) - mg, min(ys) - mg), (max(xs) + mg, min(ys) - mg),
                  (max(xs) + mg, max(ys) + mg), (min(xs) - mg, max(ys) + mg)]

    result = build_toolpath(segments, cfg, stock_poly=stock_poly)

    # 起点：最小夹角（尖角）
    sharpest = min(result['corners'], key=lambda c: c['alpha'])

    out = {
        'meta': {
            'source_dxf': os.path.abspath(args.dxf),
            'units': 'mm',
            'closed': closed,
            'signed_area': round(area, 1),
            'material_side': material_side,
            'slope': args.slope,
            'process': args.process,
            'thickness': args.thickness,
            'bevel_angle': args.bevel,
            'bevel_width': round(cfg.bevel_width, 2),
            'transition_mode': args.mode,
            'fillet_radius': args.fillet,
            'kerf': args.kerf,
            'cut_standoff': cfg.cut_standoff,
            'workpiece_tilt_deg': args.workpiece_tilt,
            'start_corner_index': sharpest['index'],
            'safe_height': cfg.safe_height,
            'pierce_height': cfg.pierce_height,
        },
        'contour': [[round(s.p0[0], 3), round(s.p0[1], 3)] for s in segments]
                   + [[round(segments[-1].p1[0], 3), round(segments[-1].p1[1], 3)]],
        'stock': result['stock'],
        'corners': result['corners'],
        'cuts': result['cuts'],
        'warnings': result['warnings'],
    }
    with open(args.out, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)

    # ---- 控制台报告 ----
    print('=' * 60)
    print('DXF: %s' % args.dxf)
    print('轮廓: %d 段, %s, 走向 %s' % (len(segments),
          '闭合' if closed else '开放',
          'CCW(材料在左)' if area > 0 else 'CW(材料在右)'))
    print('配置: %s / %s, 板厚 %.0fmm, 坡口角 %.0f°, 坡口宽 %.1fmm'
          % (args.slope, args.process, args.thickness, args.bevel, cfg.bevel_width))
    print('-' * 60)
    for c in result['corners']:
        p = c['pierce']
        print('角点%d (%.0f, %.0f)  α=%.1f°  %s-%s' % (
            c['index'], c['point'][0], c['point'][1], c['alpha'], c['kind'], c['sub']))
        print('   起弧: %s  %s' % (p['strategy'], p['detail']))
        print('   转角: %s' % c['transition']['detail'])
        for w in p['warnings']:
            print('   ! %s' % w)
    print('-' * 60)
    print('共 %d 刀:' % len(result['cuts']))
    for cut in result['cuts']:
        print('  刀%d: 段 %s, 起弧=%s, %d 个运动' % (
            cut['id'], cut['segments'], cut['pierce_strategy'], len(cut['moves'])))
    if result['warnings']:
        print('警告:')
        for w in result['warnings']:
            print('  ! %s' % w)
    print('输出: %s' % args.out)


if __name__ == '__main__':
    main()
