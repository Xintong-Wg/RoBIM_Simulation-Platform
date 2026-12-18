# -*- coding: utf-8 -*-
"""
坡口切割工艺库 (bevel_lib) v2
==============================
按《坡切工艺》策略图 + 现场工艺约束实现：

单侧起弧
  直线+直线：阳角(0~180)/阴角(180~360)/半开放(180)，按正坡/反坡、等离子/火焰定策略
  直线+圆弧 / 圆弧+圆弧：等效夹角后套用直线+直线策略
单侧收弧
  起弧反向（待现场实例补充）
转角
  阳角阈值 α1 / 阴角阈值 α2（默认 45°~180°）→ 合并(圆角/折角过渡) / 分刀
  直线+极小圆弧+直线 → 直接合并

工艺核心约束（v2 新增）
  R1 起弧位置：TCP 射线（火焰轴线）10mm 内必须有肉（命中工件 mesh/多边形）
  R2 全程保持坡口角度：TCP 的 Z 轴与工件保持坡口角（默认 45°，可调）
  R3 避免热量集中：姿态转动不得绕固定圆心，变姿态时必须伴随位移（> 焰宽/2）
  R4 焰宽（割缝）约 3mm
  R5 余料允许残留，不要求把余料全部切除

仅依赖标准库，Python 3.7+。
"""
import math

# ---------------------------------------------------------------- 常量
SLOPE_POS = '正坡'
SLOPE_NEG = '反坡'

PROC_PLASMA = '等离子'
PROC_FLAME = '火焰'

KIND_YANG = '阳角'
KIND_YIN = '阴角'
KIND_OPEN = '半开放'

P_NORMAL = '正常起弧'
P_NORMAL_AT_NODE = '正常交点位置起弧'
P_SINK = '下沉起弧'            # T0
P_TANGENT = '切线起弧'
P_TILT45 = '倾斜45度起弧'      # 起弧后转成切割姿态
P_HALF_OPEN = '半开放起弧'
P_ERROR = '无法起弧'

T_MERGE = '合并'
T_SPLIT = '分刀'
M_ROUND = '圆角过渡'
M_CHAMFER = '折角过渡'

_EPS = 1e-6


# ---------------------------------------------------------------- 几何
def _unit(v):
    n = math.hypot(v[0], v[1])
    if n < _EPS:
        raise ValueError('zero-length vector')
    return (v[0] / n, v[1] / n)


def _sub(p, q):
    return (p[0] - q[0], p[1] - q[1])


def _add(p, v):
    return (p[0] + v[0], p[1] + v[1])


def _mul(v, s):
    return (v[0] * s, v[1] * s)


class LineSeg(object):
    def __init__(self, p0, p1):
        self.p0 = (float(p0[0]), float(p0[1]))
        self.p1 = (float(p1[0]), float(p1[1]))

    def tangent_start(self):
        return _unit(_sub(self.p1, self.p0))

    def tangent_end(self):
        return self.tangent_start()

    @property
    def length(self):
        return math.hypot(self.p1[0] - self.p0[0], self.p1[1] - self.p0[1])

    def sample(self, n=2):
        return [self.p0, self.p1]


class ArcSeg(object):
    def __init__(self, center, radius, a0, a1, ccw):
        self.center = (float(center[0]), float(center[1]))
        self.r = float(radius)
        self.a0 = math.radians(a0)
        self.a1 = math.radians(a1)
        self.ccw = bool(ccw)

    @classmethod
    def from_bulge(cls, p0, p1, bulge):
        if abs(bulge) < _EPS:
            return LineSeg(p0, p1)
        x0, y0 = p0
        x1, y1 = p1
        chord = math.hypot(x1 - x0, y1 - y0)
        if chord < _EPS:
            return LineSeg(p0, p1)
        theta = 4.0 * math.atan(bulge)
        r = chord / (2.0 * math.sin(abs(theta) / 2.0))
        mx, my = (x0 + x1) / 2.0, (y0 + y1) / 2.0
        dx, dy = (x1 - x0) / chord, (y1 - y0) / chord
        h = r * math.cos(abs(theta) / 2.0)
        if abs(theta) > math.pi:
            h = -h
        sign = 1.0 if bulge > 0 else -1.0
        cx = mx - dy * h * sign
        cy = my + dx * h * sign
        a0 = math.degrees(math.atan2(y0 - cy, x0 - cx))
        a1 = math.degrees(math.atan2(y1 - cy, x1 - cx))
        return cls((cx, cy), r, a0, a1, ccw=(bulge > 0))

    def _pt(self, a):
        return (self.center[0] + self.r * math.cos(a),
                self.center[1] + self.r * math.sin(a))

    @property
    def p0(self):
        return self._pt(self.a0)

    @property
    def p1(self):
        return self._pt(self.a1)

    def tangent_start(self):
        d = 1.0 if self.ccw else -1.0
        return (-math.sin(self.a0) * d, math.cos(self.a0) * d)

    def tangent_end(self):
        d = 1.0 if self.ccw else -1.0
        return (-math.sin(self.a1) * d, math.cos(self.a1) * d)

    def chord_dir_start(self):
        return _unit(_sub(self.p1, self.p0))

    @property
    def sweep(self):
        s = self.a1 - self.a0
        if self.ccw:
            while s <= 0:
                s += 2 * math.pi
        else:
            while s >= 0:
                s -= 2 * math.pi
        return s

    @property
    def length(self):
        return abs(self.sweep) * self.r

    def sample(self, n=24):
        sweep = self.a1 - self.a0
        if self.ccw:
            while sweep <= 0:
                sweep += 2 * math.pi
        else:
            while sweep >= 0:
                sweep -= 2 * math.pi
        return [self._pt(self.a0 + sweep * i / n) for i in range(n + 1)]


# ---------------------------------------------------------------- 夹角
def signed_turn_deg(u, v):
    cross = u[0] * v[1] - u[1] * v[0]
    dot = u[0] * v[0] + u[1] * v[1]
    return math.degrees(math.atan2(cross, dot))


def corner_angle(prev_seg, next_seg, material_side='left'):
    """角点夹角 α ∈ (0,360)。材料在左(CCW 外轮廓)：α=180°-转角；在右：α=180°+转角"""
    u = prev_seg.tangent_end()
    v = next_seg.tangent_start()
    turn = signed_turn_deg(u, v)
    alpha = 180.0 - turn if material_side == 'left' else 180.0 + turn
    alpha %= 360.0
    if alpha < _EPS:
        alpha = 360.0
    return alpha


def equivalent_angle(prev_seg, next_seg, material_side='left'):
    """含圆弧的等效夹角：切割段为圆弧时取角点切线（非弦方向）。
    直线+圆弧、圆弧+圆弧均按角点两侧切线夹角，归并到直线+直线策略。
    """
    u = prev_seg.tangent_end()
    v = next_seg.tangent_start()
    turn = signed_turn_deg(u, v)
    alpha = 180.0 - turn if material_side == 'left' else 180.0 + turn
    alpha %= 360.0
    if alpha < _EPS:
        alpha = 360.0
    return alpha


# ---------------------------------------------------------------- 分类
def classify_corner(alpha):
    eps = 1.0
    if alpha < 90.0 - eps:
        return KIND_YANG, '锐阳角'
    if alpha <= 90.0 + eps:
        return KIND_YANG, '直阳角'
    if alpha < 180.0 - eps:
        return KIND_YANG, '钝阳角'
    if alpha <= 180.0 + eps:
        return KIND_OPEN, '半开放'
    if alpha < 270.0 - eps:
        return KIND_YIN, '钝阴角'
    if alpha <= 270.0 + eps:
        return KIND_YIN, '直阴角'
    return KIND_YIN, '锐阴角'


# ---------------------------------------------------------------- 起弧
def pierce_strategy(alpha, slope=SLOPE_POS, process=PROC_FLAME, bevel_width=0.0):
    """反坡钝阳角按 130° 分界，其他角部按侧边位置和起弧距离选择策略。"""
    kind, sub = classify_corner(alpha)
    result = {'ok': True, 'strategy': P_NORMAL, 'detail': '平移式',
              'warnings': [], 'kind': kind, 'sub': sub, 'alpha': alpha}
    angle = math.radians(alpha)
    gap = abs(bevel_width / math.tan(angle)) if abs(math.sin(angle)) > 1e-6 else 0
    result['side_gap'] = gap
    if slope == SLOPE_NEG and 90 < alpha < 180:
        result['strategy'] = P_TANGENT if alpha < 130 else P_SINK
        result['detail'] = ('反坡钝阳角小于130°，沿坡口侧边三维切线起弧' if alpha < 130 else
                            '反坡钝阳角大于等于130°，在坡口侧边有效低点下沉起弧')
    elif slope == SLOPE_POS and alpha < 90:
        if gap > 15 or alpha < 45:
            result['strategy'] = P_SINK
            result['detail'] = '侧边低点起弧，沿侧边上行进入主路径（侧边间距 %.2fmm）' % gap
        else:
            result['strategy'] = P_TANGENT
            result['detail'] = '取坡口侧边的三维切线姿态起弧，移动中转入主路径'
    elif kind == KIND_OPEN:
        result['strategy'] = P_HALF_OPEN
        result['detail'] = '坡口边缘起弧'
    elif alpha > 270 + _EPS:
        result['ok'] = False
        result['strategy'] = P_ERROR
        result['detail'] = '锐阴角需要额外侧边/干涉校核，禁止自动起弧'
        result['warnings'].append(result['detail'])
    return result


def retract_strategy(alpha, slope=SLOPE_POS, process=PROC_FLAME, bevel_width=0.0):
    """单侧收弧：起弧反向（待现场实例补充）"""
    s = pierce_strategy(alpha, slope, process, bevel_width)
    s['retract'] = True
    s['detail'] = ('收弧（起弧反向）: ' + (s['detail'] or s['strategy'])
                   + ' ［待现场实例补充］')
    return s


# ---------------------------------------------------------------- 转角
def corner_transition(alpha, kind, alpha1=(45.0, 180.0), alpha2=(45.0, 180.0),
                      mode=M_ROUND, fillet_radius=20.0, has_micro_arc=False):
    """转角：阈值内合并（圆角/折角过渡），阈值外分刀"""
    if has_micro_arc:
        return {'action': T_MERGE, 'mode': mode, 'fillet_radius': fillet_radius,
                'detail': '直线+极小圆弧+直线 → 直接合并（%s）' % mode}
    lo, hi = (alpha1 if kind == KIND_YANG else alpha2)
    name = 'α1' if kind == KIND_YANG else 'α2'
    if lo - _EPS <= alpha <= hi + _EPS:
        return {'action': T_MERGE, 'mode': mode, 'fillet_radius': fillet_radius,
                'detail': '%s(%s) α=%.1f° ∈ [%g°,%g°] → 合并（%s）'
                          % (kind, name, alpha, lo, hi, mode)}
    return {'action': T_SPLIT, 'mode': None, 'fillet_radius': 0.0,
            'detail': '%s(%s) α=%.1f° ∉ [%g°,%g°] → 分刀'
                      % (kind, name, alpha, lo, hi)}


def fillet_arc(prev_seg, next_seg, corner_pt, radius):
    """
    直线+直线合并角点的圆角过渡插补。
    返回 (t1, t2, arc_pts)：两切点 + 过渡圆弧采样点（含两端）；
    任一侧为圆弧或角过锐/过平时返回 None（退化为折角）。
    """
    if not isinstance(prev_seg, LineSeg) or not isinstance(next_seg, LineSeg):
        return None
    raw_alpha = corner_angle(prev_seg, next_seg, 'left')
    alpha = math.radians(min(raw_alpha, 360-raw_alpha))
    if alpha < math.radians(5) or alpha > math.radians(175):
        return None
    t = radius / math.tan(alpha / 2.0)
    if t * 2.0 > prev_seg.length or t * 2.0 > next_seg.length:
        t = min(prev_seg.length, next_seg.length) * 0.45
        radius = t * math.tan(alpha / 2)
    u = prev_seg.tangent_end()
    v = next_seg.tangent_start()
    t1 = _add(corner_pt, _mul(u, -t))
    t2 = _add(corner_pt, _mul(v, t))
    # 圆心 = t1 ± r·n1，取使 |c→t2| ≈ r 的一侧
    n1 = (u[1], -u[0])
    c1 = _add(t1, _mul(n1, radius))
    c2 = _add(t1, _mul(n1, -radius))
    err1 = abs(math.hypot(t2[0] - c1[0], t2[1] - c1[1]) - radius)
    err2 = abs(math.hypot(t2[0] - c2[0], t2[1] - c2[1]) - radius)
    c = c1 if err1 < err2 else c2
    a0 = math.atan2(t1[1] - c[1], t1[0] - c[0])
    a1 = math.atan2(t2[1] - c[1], t2[0] - c[0])
    turn = math.radians(signed_turn_deg(u, v))
    sweep = a1 - a0
    while sweep * turn < 0:
        sweep += 2 * math.pi if turn > 0 else -2 * math.pi
    while abs(sweep) > math.pi:
        sweep -= 2 * math.pi if sweep > 0 else -2 * math.pi
    steps = max(8, int(math.ceil(abs(sweep) / min(math.radians(3), math.sqrt(.4 / radius)))))
    pts = [(c[0] + radius * math.cos(a0 + sweep * index / steps),
            c[1] + radius * math.sin(a0 + sweep * index / steps)) for index in range(steps + 1)]
    return t1, t2, pts


# ---------------------------------------------------------------- 配置
class CutConfig(object):
    def __init__(self, slope=SLOPE_POS, process=PROC_FLAME,
                 thickness=60.0, bevel_angle=45.0,      # R2: 坡口角默认45°可调
                 kerf=3.0,                              # R4: 焰宽≈3mm
                 pierce_height=None, cut_standoff=None, safe_height=50.0,
                 pierce_ray_max=10.0,                   # R1/R3: TCP射线到mesh=10mm
                 lead_len=15.0, cut_speed=500.0, pierce_dwell=1.2,
                 alpha1=(45.0, 180.0), alpha2=(45.0, 180.0),
                 transition_mode=M_ROUND, fillet_radius=20.0,
                 micro_arc_radius=5.0, material_side='left', bevel_height=None,
                 arc_exit_extension=5.0):
        self.slope = slope
        self.process = process
        self.thickness = thickness
        self.bevel_angle = bevel_angle
        self.kerf = kerf
        # 切割/起弧高度由"射线到mesh=10mm"反算：Z = 10 * cos(坡口角)
        z10 = 10.0
        self.pierce_height = z10 if pierce_height is None else pierce_height
        self.cut_standoff = z10 if cut_standoff is None else cut_standoff
        self.safe_height = safe_height
        self.pierce_ray_max = pierce_ray_max
        self.lead_len = lead_len
        self.cut_speed = cut_speed
        self.pierce_dwell = pierce_dwell
        self.alpha1 = alpha1
        self.alpha2 = alpha2
        self.transition_mode = transition_mode
        self.fillet_radius = fillet_radius
        self.micro_arc_radius = micro_arc_radius
        self.material_side = material_side
        self.arc_exit_extension = max(0.0, float(arc_exit_extension))
        self.bevel_height = thickness if bevel_height is None else bevel_height
        if not 0 <= self.bevel_height <= thickness or not 0 <= bevel_angle < 85:
            raise ValueError('坡口高度必须在板厚内，坡口角度必须在 [0,85) 度内')

    @property
    def bevel_width(self):
        return self.bevel_height * math.tan(math.radians(self.bevel_angle))

    @property
    def tilt_deg(self):
        """割炬侧倾角（正坡向外 +，反坡向内 -）"""
        return self.bevel_angle if self.slope == SLOPE_POS else -self.bevel_angle


# ---------------------------------------------------------------- 工艺约束校验
def point_in_polygon(pt, poly):
    """射线法判断点是否在多边形内"""
    x, y = pt
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 > y) != (y2 > y):
            xin = (x2 - x1) * (y - y1) / (y2 - y1 + 1e-30) + x1
            if x < xin:
                inside = not inside
    return inside


def check_flame_ray(tcp, tilt_deg, tilt_axis, stock_poly, z_top=0.0,
                    max_ray=10.0):
    """
    R1 校验：从 TCP 沿火焰轴线发出的射线，在 max_ray(10mm) 内是否命中工件。
    tilt_axis 为行进方向单位向量 (x,y)；约定 tilt>0 时火焰水平分量指向行进方向
    右法向（材料外侧）。
    返回 dict(ok, hit, ray_len, impact, detail)
    """
    beta = math.radians(abs(tilt_deg))
    t = tilt_axis
    n_out = (t[1], -t[0])
    sgn = 1.0 if tilt_deg >= 0 else -1.0
    dxy = (n_out[0] * sgn * math.sin(beta), n_out[1] * sgn * math.sin(beta))
    dz = -math.cos(beta)
    if dz >= -_EPS:
        return {'ok': False, 'hit': False, 'ray_len': None, 'impact': None,
                'detail': '火焰未指向工件'}
    t_ray = (tcp[2] - z_top) / (-dz)
    impact = (tcp[0] + dxy[0] * t_ray, tcp[1] + dxy[1] * t_ray)
    ray_len = t_ray
    hit = ray_len <= max_ray + _EPS
    has_material = point_in_polygon(impact, stock_poly)
    ok = hit and has_material
    detail = '射线长 %.1fmm %s；落点%s' % (
        ray_len, '≤10mm' if hit else '>10mm（悬空）',
        '有肉' if has_material else '无肉（在坯料外）')
    return {'ok': ok, 'hit': hit and has_material, 'ray_len': round(ray_len, 2),
            'impact': [round(impact[0], 2), round(impact[1], 2)], 'detail': detail}


def check_heat_concentration(moves, kerf=3.0):
    """
    R3 校验：带焰状态（DESCEND/PIERCE/LEAD/CUT）下姿态变化（tilt 改变）时，
    TCP 水平位移必须 > 焰宽/2，否则射线基于同一圆心转动 → 热量集中。
    RAPID/RETRACT 为熄焰空程，不参与判定。
    """
    FLAME_ON = ('DESCEND', 'PIERCE', 'LEAD', 'CUT')
    problems = []
    prev = None
    for m in moves:
        if m['cmd'] not in FLAME_ON:
            continue
        if prev is not None:
            d_tilt = abs((m.get('tilt_deg') or 0) - (prev.get('tilt_deg') or 0))
            d_xy = math.hypot(m['to'][0] - prev['to'][0], m['to'][1] - prev['to'][1])
            if d_tilt > 1.0 and d_xy < kerf / 2.0:
                problems.append(
                    '姿态变化 %.0f°→%.0f° 时位移仅 %.2fmm（< 焰宽一半 %.1fmm），热量集中'
                    % (prev.get('tilt_deg') or 0, m.get('tilt_deg') or 0, d_xy, kerf / 2.0))
        prev = m
    return problems


def outward_normal(seg, material_side='left'):
    t = seg.tangent_start()
    return (t[1], -t[0]) if material_side == 'left' else (-t[1], t[0])


# ---------------------------------------------------------------- 刀路
def build_toolpath(segments, cfg, stock_poly=None, start_index=0):
    """生成带显式出焰轴线的工艺仿真刀路，不修改传入轮廓。"""
    from process_geometry import make_edge_cut, open_material_polygon, sample_segments
    count = len(segments)
    if not count:
        raise ValueError('轮廓为空')
    closed = math.hypot(*_sub(segments[-1].p1, segments[0].p0)) < 1e-3
    contour = sample_segments(segments)
    if stock_poly is None:
        margin = max(cfg.bevel_width, cfg.lead_len, 20)
        xs, ys = zip(*contour)
        stock_poly = [(min(xs)-margin, min(ys)-margin), (max(xs)+margin, min(ys)-margin),
                      (max(xs)+margin, max(ys)+margin), (min(xs)-margin, max(ys)+margin)]
    corners = []
    for index in (range(count) if closed else range(1, count)):
        previous, following = segments[index-1], segments[index]
        alpha = equivalent_angle(previous, following, cfg.material_side)
        kind, sub = classify_corner(alpha)
        transition = corner_transition(alpha, kind, cfg.alpha1, cfg.alpha2,
                                       cfg.transition_mode, cfg.fillet_radius,
                                       (isinstance(previous, ArcSeg) and previous.r <= cfg.micro_arc_radius) or
                                       (isinstance(following, ArcSeg) and following.r <= cfg.micro_arc_radius))
        corners.append({'index': index, 'point': list(following.p0), 'alpha': round(alpha, 3),
                        'kind': kind, 'sub': sub,
                        'geometry': ('圆弧' if isinstance(previous, ArcSeg) else '直线') + '+' +
                                    ('圆弧' if isinstance(following, ArcSeg) else '直线'),
                        'pierce': pierce_strategy(alpha, cfg.slope, cfg.process, cfg.bevel_width),
                        'transition': transition})
    corner_map = {corner['index']: corner for corner in corners}
    material = contour[:-1] if closed else open_material_polygon(contour, stock_poly, cfg.material_side)
    splits = [corner['index'] for corner in corners if corner['transition']['action'] == T_SPLIT]
    if closed:
        starts = sorted(splits) if splits else [start_index % count]
        jobs = []
        for position, first in enumerate(starts):
            last = starts[(position+1) % len(starts)]
            jobs.append(list(range(first, last)) if last > first else list(range(first, count)) + list(range(last)))
    else:
        bounds = [0] + splits + [count]
        jobs = [list(range(bounds[index], bounds[index+1])) for index in range(len(bounds)-1)
                if bounds[index+1] > bounds[index]]
    cuts, warnings = [], []
    rounded = {}
    width = cfg.bevel_width if cfg.slope == SLOPE_POS else 0
    for indices in jobs:
        first, last = indices[0], indices[-1]
        corner = corner_map.get(first)
        strategy = corner['pierce']['strategy'] if corner else P_NORMAL
        if strategy == P_ERROR:
            cuts.append({'id': len(cuts), 'segments': indices, 'pierce_strategy': strategy,
                         'error': corner['pierce']['detail'], 'moves': []})
            warnings.append(corner['pierce']['detail'])
            continue
        fillets = {}
        for position in range(1, len(indices)):
            index = indices[position]
            transition = corner_map.get(index, {}).get('transition', {})
            if transition.get('action') == T_MERGE and transition.get('mode') == M_ROUND:
                prior = segments[indices[position-1]]
                turn = signed_turn_deg(prior.tangent_end(), segments[index].tangent_start())
                convex = turn * (1 if cfg.material_side == 'left' else -1) > 0
                radius = transition['fillet_radius'] + (width if convex else -width)
                fillet = fillet_arc(prior, segments[index], segments[index].p0, radius) if radius > .1 else None
                if fillet:
                    fillets[position] = fillet
                    rounded[index] = fillet
        points = []
        for position, index in enumerate(indices):
            sampled = sample_segments([segments[index]])
            if position in fillets:
                sampled[0] = fillets[position][1]
            if position+1 in fillets:
                sampled[-1] = fillets[position+1][0]
            if points and math.hypot(points[-1][0]-sampled[0][0], points[-1][1]-sampled[0][1]) < 1e-6:
                points.extend(sampled[1:])
            else:
                points.extend(sampled)
            if position+1 in fillets:
                points.extend(fillets[position+1][2][1:])
        previous = segments[(first-1) % count].tangent_end() if closed or first else segments[first].tangent_start()
        following = segments[(last+1) % count].tangent_start() if closed or last+1 < count else segments[last].tangent_end()
        try:
            cut = make_edge_cut(points, cfg, previous, following,
                                corner['alpha'] if corner else 180, width, width,
                                strategy=strategy, outer=material,
                                side_curve=sample_segments([segments[(first-1) % count]]) if (closed or first) and isinstance(segments[(first-1) % count], ArcSeg) else None,
                                end_side_curve=sample_segments([segments[(last+1) % count]]) if (closed or last+1 < count) and isinstance(segments[(last+1) % count], ArcSeg) else None,
                                closed=closed and len(indices) == count)
        except ValueError as error:
            warnings.append(str(error))
            cuts.append({'id': len(cuts), 'segments': indices, 'pierce_strategy': P_ERROR,
                         'error': str(error), 'moves': []})
            continue
        cut.update(id=len(cuts), segments=indices, start_corner_alpha=corner['alpha'] if corner else None)
        if corner:
            corner['pierce']['strategy'] = cut['pierce_strategy']
        cuts.append(cut)
    finished_contour = []
    for index, segment in enumerate(segments):
        sampled = sample_segments([segment])
        if index in rounded:
            sampled[0] = rounded[index][1]
        following_index = (index + 1) % count
        if following_index in rounded:
            sampled[-1] = rounded[following_index][0]
        if finished_contour:
            finished_contour.extend(sampled[1:])
        else:
            finished_contour.extend(sampled)
        if following_index in rounded:
            finished_contour.extend(rounded[following_index][2][1:])
    return {'corners': corners, 'cuts': cuts, 'warnings': warnings,
            'finished_contour': [list(point) for point in finished_contour] if rounded else None,
            'closed': closed, 'stock': [list(point) for point in stock_poly]}
