# -*- coding: utf-8 -*-
"""
stp_tcp.py — flame_tool STEP 点云与 TCP 提取。

不再用整体 PCA 估计喷嘴方向。该 STEP 中喷嘴由小半径圆柱面定义：
  1. 解析 CYLINDRICAL_SURFACE -> AXIS2_PLACEMENT_3D -> 局部轴线；
  2. 选择本模型最小 X 端的小半径圆柱面（喷嘴，而非底座）；
  3. 将喷嘴附近点投影到该局部轴，取最外端平面；
  4. TCP = 轴线上与最外端平面的交点（喷嘴端面圆心）；
  5. TCP 局部 +Z = 出焰方向。
"""
import re
import os
import sys
import io
import json
import math

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
STP = r'D:/lab/for-dajie/cutting-comments2dxf/product-design/demo_model/flame_tool-20240314.stp'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'torch.json')

text = io.open(STP, encoding='utf-8', errors='ignore').read()
# STEP 实体允许跨行；先拼成 #id=...; 的形式。
entities = dict((int(m.group(1)), m.group(2))
                for m in re.finditer(r'#(\d+)\s*=\s*(.*?);', text, re.S))

def floats(s):
    return [float(x) for x in re.findall(r'[-+]?\d*\.\d+(?:[Ee][-+]?\d+)?|[-+]?\d+(?:[Ee][-+]?\d+)', s)]

points = {}
directions = {}
all_points = []
for eid, body in entities.items():
    if body.startswith('CARTESIAN_POINT'):
        v = floats(body[body.find('('):])
        if len(v) >= 3:
            points[eid] = v[-3:]
            all_points.append(v[-3:])
    elif body.startswith('DIRECTION'):
        v = floats(body[body.find('('):])
        if len(v) >= 3:
            directions[eid] = v[-3:]

# 第二遍：轴放置（此时 point/direction 引用已全部就绪）
placements = {}
for eid, body in entities.items():
    if body.startswith('AXIS2_PLACEMENT_3D'):
        refs = [int(x) for x in re.findall(r'#(\d+)', body)]
        if len(refs) >= 2 and refs[0] in points and refs[1] in directions:
            placements[eid] = (points[refs[0]], directions[refs[1]])

# 第三遍：圆柱面（STEP 中圆柱面常出现在轴放置之前，必须等 placements 全部就绪）
cylinders = []
for eid, body in entities.items():
    if body.startswith('CYLINDRICAL_SURFACE'):
        m = re.search(r'#(\d+)\s*,\s*([-+\d.Ee]+)\s*\)', body)
        if m and int(m.group(1)) in placements:
            cylinders.append({'entity': eid, 'placement': int(m.group(1)),
                              'radius': float(m.group(2))})

# 去重点云（保留所有真实几何控制/交点用于显示）。
seen = set()
uniq = []
for p in all_points:
    k = tuple(round(v, 4) for v in p)
    if k not in seen:
        seen.add(k)
        uniq.append(p)

# flame_tool 的喷嘴位于最小 X 端；底座也有小圆柱，因此不能仅按半径选。
small = [c for c in cylinders if c['radius'] <= 12.0]
if not small:
    raise RuntimeError('STEP 中未找到喷嘴小圆柱面')
nozzle = min(small, key=lambda c: placements[c['placement']][0][0])
loc, axis = placements[nozzle['placement']]
alen = math.sqrt(sum(v*v for v in axis))
axis = [v/alen for v in axis]

# 喷嘴附近点：离轴 25mm 内、位于圆柱根部前方；最外投影即喷嘴端面。
near = []
for p in uniq:
    d = [p[i] - loc[i] for i in range(3)]
    s = sum(d[i]*axis[i] for i in range(3))
    radial = math.sqrt(max(0.0, sum(v*v for v in d) - s*s))
    if radial <= 25.0 and -30.0 <= s <= 180.0:
        near.append((s, radial, p))
if not near:
    raise RuntimeError('喷嘴轴附近没有可用点')
s_tip = max(v[0] for v in near)
tcp = [loc[i] + axis[i]*s_tip for i in range(3)]

# TCP 正交坐标系：+Z=出焰，+X 位于 XZ 平面，+Y 按右手系。
x_axis = [axis[2], 0.0, -axis[0]]
xlen = math.sqrt(sum(v*v for v in x_axis))
x_axis = [v/xlen for v in x_axis]
y_axis = [axis[1]*x_axis[2]-axis[2]*x_axis[1],
          axis[2]*x_axis[0]-axis[0]*x_axis[2],
          axis[0]*x_axis[1]-axis[1]*x_axis[0]]

xs = [p[0] for p in uniq]; ys = [p[1] for p in uniq]; zs = [p[2] for p in uniq]
out = {
    'source': STP,
    'method': '喷嘴圆柱面局部轴线 + 最外端平面轴心（非整体PCA）',
    'points': [[round(v, 3) for v in p] for p in uniq],
    'tcp': [round(v, 4) for v in tcp],
    'direction': [round(v, 8) for v in axis],
    'tcp_convention': '+Z = TCP射线/出焰方向；TCP原点 = 喷嘴端面圆心',
    'x_axis': [round(v, 8) for v in x_axis],
    'y_axis': [round(v, 8) for v in y_axis],
    'nozzle_cylinder': {'entity': nozzle['entity'], 'radius': nozzle['radius'],
                        'location': [round(v, 4) for v in loc],
                        'tip_axis_distance': round(s_tip, 4)},
    'bbox': {'x': [round(min(xs), 1), round(max(xs), 1)],
             'y': [round(min(ys), 1), round(max(ys), 1)],
             'z': [round(min(zs), 1), round(max(zs), 1)]},
}
with io.open(OUT, 'w', encoding='utf-8') as f:
    f.write(json.dumps(out, ensure_ascii=False))
print('点云: %d（去重）' % len(uniq))
print('喷嘴圆柱: #%d, r=%.2fmm, 轴原点=%s' %
      (nozzle['entity'], nozzle['radius'], [round(v, 3) for v in loc]))
print('TCP: %s' % [round(v, 3) for v in tcp])
print('TCP +Z / 出焰: %s' % [round(v, 6) for v in axis])
print('输出: %s' % OUT)
