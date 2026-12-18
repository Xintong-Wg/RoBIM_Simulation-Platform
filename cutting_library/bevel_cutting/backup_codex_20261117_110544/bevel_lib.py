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
    """单侧起弧策略查询，返回 dict(ok, strategy, detail, warnings, kind, sub, alpha)"""
    kind, sub = classify_corner(alpha)
    res = {'ok': True, 'strategy': None, 'detail': '', 'warnings': [],
           'kind': kind, 'sub': sub, 'alpha': alpha}

    if kind == KIND_YANG and sub == '锐阳角':
        res['strategy'] = P_NORMAL
        if slope == SLOPE_POS and bevel_width > 0 and alpha > _EPS:
            uncut = bevel_width / math.tan(math.radians(alpha))
            res['warnings'].append(
                '锐阳角正坡：存在不可切长度 L = 坡口宽度÷tan(夹角α) '
                '= %.1f÷tan(%.1f°) = %.1fmm（余料允许残留）' % (bevel_width, alpha, uncut))
            res['uncut_length'] = uncut

    elif kind == KIND_YANG and sub == '直阳角':
        res['strategy'] = P_NORMAL

    elif kind == KIND_YANG and sub == '钝阳角':
        if slope == SLOPE_POS:
            res['strategy'] = P_NORMAL
        elif process == PROC_PLASMA:
            if 130.0 < alpha < 180.0:
                res['strategy'] = P_SINK
                res['detail'] = '等离子 130°~180° → 下沉起弧(T0)'
            else:
                res['strategy'] = P_TANGENT
                res['detail'] = '等离子 90°~130° → 切线起弧'
        else:
            if 120.0 < alpha < 180.0:
                res['strategy'] = P_SINK
                res['detail'] = '火焰 120°~180° → 下沉起弧(T0)'
            else:
                res['strategy'] = P_TANGENT
                res['detail'] = '火焰 90°~120°（策略图未覆盖）→ 默认切线起弧'
                res['warnings'].append('钝阳角反坡火焰 90°~120° 区间策略图未给出，暂按切线起弧')

    elif kind == KIND_OPEN:
        res['strategy'] = P_HALF_OPEN
        res['detail'] = ('正坡口：起弧切断，从外侧往内移动至切割点' if slope == SLOPE_POS
                         else '反坡口：起弧切断，从下往上移动至切割点')

    elif kind == KIND_YIN and sub == '钝阴角':
        if alpha < 230.0:
            res['strategy'] = P_NORMAL_AT_NODE
            if slope == SLOPE_NEG:
                res['warnings'].append('钝阴角180°~230°反坡：起弧点与邻边间距很近')
        else:
            if slope == SLOPE_POS:
                res['strategy'] = P_NORMAL_AT_NODE
            else:
                res['strategy'] = P_TILT45
                res['detail'] = '倾斜45°起弧 → 转成切割姿态'

    elif kind == KIND_YIN and sub == '直阴角':
        res['strategy'] = P_NORMAL_AT_NODE if slope == SLOPE_POS else P_TILT45
        if slope == SLOPE_NEG:
            res['detail'] = '倾斜45°起弧 → 转成切割姿态'

    else:
        res['ok'] = False
        res['strategy'] = P_ERROR
        res['detail'] = '锐阴角(270°~360°)：无法起弧 → 报错'
        res['warnings'].append(res['detail'])

    return res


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
    alpha = math.radians(corner_angle(prev_seg, next_seg, 'left'))
    if alpha < math.radians(5) or alpha > math.radians(175):
        return None
    t = radius / math.tan(alpha / 2.0)
    if t * 2.0 > prev_seg.length or t * 2.0 > next_seg.length:
        t = min(prev_seg.length, next_seg.length) * 0.45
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
    pts = [(c[0] + radius * math.cos(a0 + sweep * i / 8.0),
            c[1] + radius * math.sin(a0 + sweep * i / 8.0)) for i in range(9)]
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
                 micro_arc_radius=5.0, material_side='left'):
        self.slope = slope
        self.process = process
        self.thickness = thickness
        self.bevel_angle = bevel_angle
        self.kerf = kerf
        # 切割/起弧高度由"射线到mesh=10mm"反算：Z = 10 * cos(坡口角)
        z10 = pierce_ray_max * math.cos(math.radians(bevel_angle))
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

    @property
    def bevel_width(self):
        return self.thickness * math.tan(math.radians(self.bevel_angle))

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
    """由有序轮廓段生成完整刀路（含 R1/R3 校验与圆角过渡插补）"""
    n = len(segments)
    closed = (math.hypot(*_sub(segments[-1].p1, segments[0].p0)) < 1e-3)
    ncorn = n if closed else n - 1

    # ---- 坯料多边形（R1 校验用）：默认轮廓外扩 5×坡口宽 + 引入长 ----
    if stock_poly is None:
        xs, ys = [], []
        for s in segments:
            for p in s.sample(8):
                xs.append(p[0])
                ys.append(p[1])
        m = cfg.bevel_width * 5 + cfg.lead_len
        stock_poly = [(min(xs) - m, min(ys) - m), (max(xs) + m, min(ys) - m),
                      (max(xs) + m, max(ys) + m), (min(xs) - m, max(ys) + m)]

    # ---- 逐角点分析 ----
    # 闭合轮廓：角点位于每段起点(0..n-1)；开放轮廓：首末点不是角点(1..n-1)。
    corner_ids = list(range(n)) if closed else list(range(1, n))
    corners = []
    for i in corner_ids:
        prev_seg = segments[(i - 1) % n]
        next_seg = segments[i]
        # 含圆弧时必须走等效夹角，不能直接套用直线+直线夹角。
        if isinstance(prev_seg, ArcSeg) or isinstance(next_seg, ArcSeg):
            alpha = equivalent_angle(prev_seg, next_seg, cfg.material_side)
        else:
            alpha = corner_angle(prev_seg, next_seg, cfg.material_side)
        kind, sub = classify_corner(alpha)
        pierce = pierce_strategy(alpha, cfg.slope, cfg.process, cfg.bevel_width)
        has_micro = ((isinstance(prev_seg, ArcSeg) and prev_seg.r <= cfg.micro_arc_radius) or
                     (isinstance(next_seg, ArcSeg) and next_seg.r <= cfg.micro_arc_radius))
        transition = corner_transition(alpha, kind, cfg.alpha1, cfg.alpha2,
                                       cfg.transition_mode, cfg.fillet_radius,
                                       has_micro_arc=has_micro)
        corners.append({'index': i, 'point': list(segments[i].p0),
                        'alpha': round(alpha, 2), 'kind': kind, 'sub': sub,
                        'geometry': ('直线+圆弧' if isinstance(next_seg, ArcSeg) and isinstance(prev_seg, LineSeg)
                                     else '圆弧+直线' if isinstance(prev_seg, ArcSeg) and isinstance(next_seg, LineSeg)
                                     else '圆弧+圆弧' if isinstance(prev_seg, ArcSeg)
                                     else '直线+直线'),
                        'pierce': pierce, 'transition': transition})
    corner_map = dict((c['index'], c) for c in corners)

    warnings = []
    for c in corners:
        warnings.extend(c['pierce']['warnings'])

    # ---- 分刀拆分 ----
    job_starts = [c['index'] for c in corners if c['transition']['action'] == T_SPLIT]
    jobs = []
    if closed:
        if not job_starts:
            jobs = [list(range(start_index, n)) + list(range(0, start_index))]
        else:
            job_starts = sorted(job_starts)
            for k, s in enumerate(job_starts):
                e = job_starts[(k + 1) % len(job_starts)]
                jobs.append(list(range(s, e)) if e > s
                            else list(range(s, n)) + list(range(0, e)))
    else:
        bounds = [0] + job_starts + [n]
        for k in range(len(bounds) - 1):
            if bounds[k + 1] > bounds[k]:
                jobs.append(list(range(bounds[k], bounds[k + 1])))

    # ---- 合并角点圆角过渡预计算 ----
    fillets = {}
    for c in corners:
        i = c['index']
        tr = c['transition']
        if tr['action'] == T_MERGE and tr['mode'] == M_ROUND:
            fa = fillet_arc(segments[(i - 1) % n], segments[i], segments[i].p0,
                            tr['fillet_radius'])
            if fa:
                fillets[i] = fa

    tilt = cfg.tilt_deg

    # ---- 逐刀生成 ----
    cuts = []
    for jid, seg_ids in enumerate(jobs):
        moves = []
        first_seg = segments[seg_ids[0]]
        start_ci = seg_ids[0]
        start_corner = corner_map.get(start_ci)
        p_start = first_seg.p0
        st = start_corner['pierce']['strategy'] if start_corner else P_NORMAL

        # 锐阴角等禁止起弧情形：只输出错误标记与熄焰定位，不生成带焰刀路。
        if st == P_ERROR:
            msg = start_corner['pierce']['detail']
            warnings.append('刀%d 已阻止：%s' % (jid + 1, msg))
            cuts.append({'id': jid, 'segments': seg_ids, 'pierce_strategy': st,
                         'start_corner_alpha': start_corner['alpha'], 'error': msg,
                         'moves': [{'cmd': 'RAPID', 'to': [p_start[0], p_start[1], cfg.safe_height],
                                    'tilt_deg': 0.0, 'note': '禁止起弧：' + msg}]})
            continue

        # 起弧点
        if st == P_TANGENT:
            pierce_pt = _add(p_start, _mul(first_seg.tangent_start(), -cfg.lead_len))
        elif st == P_HALF_OPEN:
            pierce_pt = _add(p_start, _mul(outward_normal(first_seg, cfg.material_side),
                                           cfg.lead_len))
        else:
            pierce_pt = p_start

        pierce_tilt = 45.0 if st == P_TILT45 else tilt
        tdir = first_seg.tangent_start()

        # R3：姿态调整放到熄焰空程（RAPID）中完成，带焰后不再原地转动
        moves.append({'cmd': 'RAPID',
                      'to': [pierce_pt[0], pierce_pt[1], cfg.safe_height],
                      'tilt_deg': pierce_tilt, 'note': '快速定位（熄焰调姿态）'})
        moves.append({'cmd': 'DESCEND',
                      'to': [pierce_pt[0], pierce_pt[1], cfg.pierce_height],
                      'tilt_deg': pierce_tilt, 'note': st})
        pierce_move = {'cmd': 'PIERCE',
                       'to': [pierce_pt[0], pierce_pt[1], cfg.pierce_height],
                       'dwell': cfg.pierce_dwell, 'tilt_deg': pierce_tilt,
                       'note': (start_corner['pierce']['detail'] or st)
                               if start_corner else st}
        # R1 校验：TCP 射线 10mm 内有肉
        ray = check_flame_ray(pierce_move['to'], pierce_tilt, tdir,
                              stock_poly, 0.0, cfg.pierce_ray_max)
        pierce_move['ray_check'] = ray
        if not ray['ok']:
            warnings.append('刀%d 起弧点 R1 校验失败：%s' % (jid + 1, ray['detail']))
        pierce_move['note'] += '｜R1: ' + ray['detail']
        moves.append(pierce_move)

        # 引入（R3：倾斜45°起弧 → 边位移边转姿态，不绕固定圆心）
        if st == P_TILT45:
            steps = 4
            for k in range(1, steps + 1):
                f = k / float(steps)
                px = pierce_pt[0] + (p_start[0] - pierce_pt[0]) * f + tdir[0] * cfg.lead_len * f
                py = pierce_pt[1] + (p_start[1] - pierce_pt[1]) * f + tdir[1] * cfg.lead_len * f
                pz = cfg.pierce_height * (1 - f) + cfg.cut_standoff * f
                moves.append({'cmd': 'LEAD', 'to': [px, py, pz],
                              'tilt_deg': pierce_tilt + (tilt - pierce_tilt) * f,
                              'note': '转切割姿态（边移动边转，避免热量集中）'})
        else:
            moves.append({'cmd': 'LEAD', 'to': [p_start[0], p_start[1], cfg.cut_standoff],
                          'tilt_deg': pierce_tilt,
                          'note': '引入' if pierce_pt != p_start else '下至切割高度'})

        # 切割（合并角点圆角过渡插补）
        for k, si in enumerate(seg_ids):
            seg = segments[si]
            nxt_ci = (si + 1) % n
            fa = fillets.get(nxt_ci)
            in_job_next = (k < len(seg_ids) - 1) or closed
            pts = seg.sample(24 if isinstance(seg, ArcSeg) else 2)
            if fa is not None and in_job_next and isinstance(seg, LineSeg):
                pts = list(pts[:-1]) + [fa[0]]          # 停在切点 t1
            for p in pts[1:]:
                moves.append({'cmd': 'CUT', 'to': [p[0], p[1], cfg.cut_standoff],
                              'tilt_deg': tilt, 'speed': cfg.cut_speed})
            if fa is not None and in_job_next:
                for p in fa[2][1:]:                      # 过渡圆弧
                    moves.append({'cmd': 'CUT', 'to': [p[0], p[1], cfg.cut_standoff],
                                  'tilt_deg': tilt, 'speed': cfg.cut_speed * 0.7,
                                  'note': '圆角过渡 r=%.0f'
                                          % corner_map[nxt_ci]['transition']['fillet_radius']})
                nsi = (si + 1) % n
                if isinstance(segments[nsi], LineSeg):   # 下一段从切点 t2 起
                    segments[nsi] = LineSeg(fa[1], segments[nsi].p1)
            elif in_job_next and nxt_ci in corner_map and \
                    corner_map[nxt_ci]['transition']['action'] == T_MERGE:
                cp = segments[nxt_ci].p0                 # 折角过渡：直接过角点
                moves.append({'cmd': 'CUT', 'to': [cp[0], cp[1], cfg.cut_standoff],
                              'tilt_deg': tilt, 'speed': cfg.cut_speed,
                              'note': '折角过渡'})

        # 收弧（起弧反向）：保持切割姿态抬刀，姿态回正在下一刀 RAPID 中完成
        end_pt = segments[seg_ids[-1]].p1
        ret = retract_strategy(start_corner['alpha'], cfg.slope, cfg.process,
                               cfg.bevel_width) if start_corner else None
        moves.append({'cmd': 'RETRACT', 'to': [end_pt[0], end_pt[1], cfg.safe_height],
                      'tilt_deg': tilt,
                      'note': ret['detail'] if ret else '收弧'})

        # R3 校验
        for prob in check_heat_concentration(moves, cfg.kerf):
            warnings.append('刀%d R3：%s' % (jid + 1, prob))

        cuts.append({'id': jid, 'segments': seg_ids, 'pierce_strategy': st,
                     'start_corner_alpha': start_corner['alpha'] if start_corner else None,
                     'moves': moves})

    # ---- TCP 实际位置偏移 ----
    # 截面工艺：TCP 沿射线方向距工件表面(坡口顶棱=轮廓点) = pierce_ray_max(10mm)
    # 射线与竖直成坡口角 α，向材料外侧倾斜(正坡)/内侧(反坡)
    # 故 TCP = 轮廓点 - offset*外侧法向(向材料内侧偏，正坡) + Z高度
    #   offset = 10*sin(α), Z = 10*cos(α) (= cut_standoff / pierce_height 已含)
    # 射线落点 impact = 轮廓点(坡口顶棱) —— 切割线即沿此切出坡口面
    beta_rad = math.radians(cfg.bevel_angle)
    sin_b = math.sin(beta_rad)
    sgn = 1.0 if cfg.slope == SLOPE_POS else -1.0
    FLAME_CMDS = ('DESCEND', 'PIERCE', 'LEAD', 'CUT')
    for cut in cuts:
        mv = cut['moves']
        nm = len(mv)
        for i, m in enumerate(mv):
            if m['cmd'] not in FLAME_CMDS:
                continue
            ox, oy, oz = m['to']
            # 切向：前后 move 的轮廓点 XY 差（用 impact 前的原始轮廓坐标）
            if nm > 1 and i < nm - 1:
                nxt = mv[i + 1]['to']
                tdx, tdy = nxt[0] - ox, nxt[1] - oy
            elif i > 0:
                prv = mv[i - 1]['to']
                tdx, tdy = ox - prv[0], oy - prv[1]
            else:
                tdx, tdy = 1.0, 0.0
            tl = math.hypot(tdx, tdy)
            if tl < 1e-6:
                tdx, tdy = 1.0, 0.0
            else:
                tdx, tdy = tdx / tl, tdy / tl
            # 外侧法向（材料侧的反方向）
            if cfg.material_side == 'left':
                nox, noy = tdy, -tdx
            else:
                nox, noy = -tdy, tdx
            offset = cfg.pierce_ray_max * sin_b * sgn
            m['impact'] = [round(ox, 3), round(oy, 3), 0.0]
            m['tangent'] = [round(tdx, 4), round(tdy, 4)]
            m['to'] = [round(ox - offset * nox, 3), round(oy - offset * noy, 3), oz]
        # 重算 PIERCE 的 R1（用偏移后的 TCP）
        for m in mv:
            if m['cmd'] == 'PIERCE' and m.get('impact'):
                ray = check_flame_ray(m['to'], m.get('tilt_deg', cfg.tilt_deg),
                                       m['tangent'], stock_poly, 0.0,
                                       cfg.pierce_ray_max)
                m['ray_check'] = ray
                base_note = m['note'].split('｜R1:')[0]
                m['note'] = base_note + '｜R1: ' + ray['detail']

    return {'corners': corners, 'cuts': cuts, 'warnings': warnings,
            'closed': closed, 'stock': [list(p) for p in stock_poly]}
