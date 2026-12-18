import math

if __package__:
    from .bevel_lib import ArcSeg, LineSeg, point_in_polygon
else:
    from bevel_lib import ArcSeg, LineSeg, point_in_polygon

MAX_ENDPOINT_EXTENSION = 60.0

def unit(vector):
    length = math.sqrt(sum(value * value for value in vector))
    if length < 1e-10:
        raise ValueError('零长度方向')
    return tuple(value / length for value in vector)


def cross(first, second):
    return first[0] * second[1] - first[1] * second[0]


def inward(tangent, material_side):
    return (-tangent[1], tangent[0]) if material_side == 'left' else (tangent[1], -tangent[0])


def flame_direction(tangent, angle, slope, material_side):
    normal = inward(tangent, material_side)
    sign = -1 if slope == '正坡' else 1
    beta = math.radians(angle)
    return (sign * normal[0] * math.sin(beta), sign * normal[1] * math.sin(beta), -math.cos(beta))


def tcp_from_impact(impact, direction, ray_length):
    return [impact[index] - direction[index] * ray_length for index in range(3)]


def offset_vertex(point, previous_tangent, next_tangent, previous_width, next_width, material_side):
    previous_normal = inward(previous_tangent, material_side)
    next_normal = inward(next_tangent, material_side)
    previous = [point[index] + previous_normal[index] * previous_width for index in range(2)]
    following = [point[index] + next_normal[index] * next_width for index in range(2)]
    determinant = cross(previous_tangent, next_tangent)
    if abs(determinant) < 1e-7:
        return [(previous[index] + following[index]) / 2 for index in range(2)]
    distance = cross([following[index] - previous[index] for index in range(2)], next_tangent) / determinant
    return [previous[index] + distance * previous_tangent[index] for index in range(2)]


def sample_segments(segments, distance=0.15):
    points = []
    for segment in segments:
        if isinstance(segment, ArcSeg):
            count = max(8, min(512, int(abs(segment.sweep) * math.sqrt(segment.r / (8 * distance))) + 1))
            sampled = segment.sample(count)
        else:
            sampled = segment.sample()
        points.extend(sampled[:-1])
    points.append(segments[-1].p1)
    return [list(point) for point in points]


def ray_prism(tcp, direction, outer, holes, thickness, max_distance=15):
    candidates = []
    if abs(direction[2]) > 1e-10:
        for height in (0, -thickness):
            distance = (height - tcp[2]) / direction[2]
            if distance >= -1e-7:
                point = [tcp[index] + distance * direction[index] for index in range(3)]
                if inside_or_boundary(point[:2], outer) and not any(strictly_inside(point[:2], hole) for hole in holes):
                    candidates.append((max(0, distance), point))
    for polygon in [outer] + list(holes):
        for index, first in enumerate(polygon):
            second = polygon[(index + 1) % len(polygon)]
            edge = (second[0] - first[0], second[1] - first[1])
            determinant = cross(direction, edge)
            if abs(determinant) < 1e-10:
                continue
            delta = (first[0] - tcp[0], first[1] - tcp[1])
            distance = cross(delta, edge) / determinant
            fraction = cross(delta, direction) / determinant
            height = tcp[2] + distance * direction[2]
            if distance >= -1e-7 and -1e-7 <= fraction <= 1 + 1e-7 and -thickness - 1e-6 <= height <= 1e-6:
                candidates.append((max(0, distance), [tcp[index] + distance * direction[index] for index in range(3)]))
    if not candidates:
        return {'ok': False, 'hit': False, 'ray_len': None, 'impact': None, 'detail': '射线未命中零件'}
    distance, point = min(candidates, key=lambda candidate: candidate[0])
    distance_ok = distance <= max_distance + 1e-5
    tcp_clear = True
    if tcp[2] < -1e-6:
        tcp_clear = not strictly_inside(tcp[:2], outer)
        if any(inside_or_boundary(tcp[:2], hole) for hole in holes):
            tcp_clear = True
    valid = distance_ok and tcp_clear
    if valid:
        detail = '射线 %.2fmm，命中零件' % distance
    elif not distance_ok:
        detail = '射线 %.2fmm，超出起弧距离' % distance
    else:
        detail = '射线 %.2fmm 命中零件，但 TCP 在毛坯内' % distance
    return {'ok': valid, 'hit': True, 'tcp_clear': tcp_clear,
            'ray_len': round(distance, 5), 'impact': point, 'detail': detail}


def boundary_distance(point, polygon, closed=True):
    best = float('inf')
    for index, start in enumerate(polygon if closed else polygon[:-1]):
        end = polygon[(index + 1) % len(polygon)]
        delta = [end[axis] - start[axis] for axis in range(2)]
        squared = sum(value * value for value in delta)
        fraction = max(0, min(1, sum((point[axis] - start[axis]) * delta[axis] for axis in range(2)) / squared)) if squared else 0
        best = min(best, math.hypot(*(point[axis] - start[axis] - fraction * delta[axis] for axis in range(2))))
    return best


def inside_or_boundary(point, polygon):
    return boundary_distance(point, polygon) < 1e-5 or point_in_polygon(point, polygon)


def open_material_polygon(points, stock, material_side):
    first_direction = unit((points[0][0]-points[1][0], points[0][1]-points[1][1]))
    last_direction = unit((points[-1][0]-points[-2][0], points[-1][1]-points[-2][1]))

    def boundary(point, direction):
        hits = []
        for index, first in enumerate(stock):
            second = stock[(index+1) % len(stock)]
            edge = (second[0]-first[0], second[1]-first[1])
            determinant = cross(direction, edge)
            if abs(determinant) < 1e-9:
                continue
            delta = (first[0]-point[0], first[1]-point[1])
            distance = cross(delta, edge)/determinant
            along = cross(delta, direction)/determinant
            if distance > 1e-7 and -1e-7 <= along <= 1+1e-7:
                hits.append((distance, index, [point[axis]+distance*direction[axis] for axis in range(2)]))
        if not hits:
            raise ValueError('开放轮廓无法延伸到试板边界')
        return min(hits, key=lambda hit: hit[0])

    _, first_index, first_point = boundary(points[0], first_direction)
    _, last_index, last_point = boundary(points[-1], last_direction)
    ccw_chain, cw_chain = [], []
    index = (last_index+1) % len(stock)
    for _ in range(len(stock)):
        if index == (first_index+1) % len(stock):
            break
        ccw_chain.append(stock[index])
        index = (index+1) % len(stock)
    index = last_index
    for _ in range(len(stock)):
        if index == first_index:
            break
        cw_chain.append(stock[index])
        index = (index-1) % len(stock)
    candidate = list(points) + [last_point] + ccw_chain + [first_point]
    normal = inward(unit((-first_direction[0], -first_direction[1])), material_side)
    test = [(points[0][axis]+points[1][axis])/2+normal[axis] for axis in range(2)]
    return candidate if inside_or_boundary(test, candidate) else list(points) + [last_point] + cw_chain + [first_point]


def strictly_inside(point, polygon):
    return boundary_distance(point, polygon) > 1e-5 and point_in_polygon(point, polygon)


def motion(command, impact, direction, cfg, note='', ray_length=None):
    ray_length = cfg.cut_standoff / max(-direction[2], 1e-6) if ray_length is None else ray_length
    return {'cmd': command, 'to': tcp_from_impact(impact, direction, ray_length),
            'impact': list(impact), 'axis': list(direction),
            'ray_length': ray_length,
            'tilt_deg': math.degrees(math.acos(max(-1, min(1, -direction[2])))),
            'speed': cfg.cut_speed, 'note': note}


def clip_path_to_material(points, outer, holes):
    def material(point):
        return inside_or_boundary(point, outer) and not any(strictly_inside(point, hole) for hole in holes)
    result = []
    for start, end in zip(points, points[1:]):
        direction = (end[0]-start[0], end[1]-start[1])
        fractions = [0.0, 1.0]
        for polygon in [outer] + list(holes):
            for index, first in enumerate(polygon):
                second = polygon[(index+1) % len(polygon)]
                edge = (second[0]-first[0], second[1]-first[1])
                determinant = cross(direction, edge)
                if abs(determinant) < 1e-10:
                    continue
                delta = (first[0]-start[0], first[1]-start[1])
                fraction = cross(delta, edge) / determinant
                along = cross(delta, direction) / determinant
                if 0 < fraction < 1 and -1e-6 <= along <= 1+1e-6:
                    fractions.append(fraction)
        fractions = sorted(set(round(value, 12) for value in fractions))
        for lower, upper in zip(fractions, fractions[1:]):
            middle = [(start[index] + direction[index]*(lower+upper)/2) for index in range(2)]
            if material(middle):
                first = [start[index]+direction[index]*lower for index in range(2)]
                second = [start[index]+direction[index]*upper for index in range(2)]
                if result and math.hypot(result[-1][0]-first[0], result[-1][1]-first[1]) > .02:
                    return result
                if not result:
                    result.append(first)
                if math.hypot(result[-1][0]-second[0], result[-1][1]-second[1]) > 1e-7:
                    result.append(second)
    if len(result) < 2:
        raise ValueError('坡口偏移后没有落在材料内的有效路径')
    return result


def edge_path(points, tangent_start, tangent_end, previous_tangent, following_tangent,
              cfg, previous_width=0, following_width=0):
    width = cfg.bevel_width if cfg.slope == '正坡' else 0
    top_start = offset_vertex(points[0], previous_tangent, tangent_start, previous_width, width, cfg.material_side)
    top_end = offset_vertex(points[-1], tangent_end, following_tangent, width, following_width, cfg.material_side)
    shifted = []
    for index, point in enumerate(points):
        if index == 0:
            shifted.append(top_start)
        elif index == len(points) - 1:
            shifted.append(top_end)
        else:
            previous = unit((point[0]-points[index-1][0], point[1]-points[index-1][1]))
            following = unit((points[index+1][0]-point[0], points[index+1][1]-point[1]))
            shifted.append(offset_vertex(point, previous, following, width, width, cfg.material_side))
    return shifted


def reverse_sink_depth(vertex, tangent, neighbor, cfg, endpoint=0, boundary=None,
                       outer=None, holes=()):
    """Stop at a finite chamfer's junction with the next side, above the plate bottom.

    A reverse bevel has inward offset depth*tan(beta). Once that offset reaches
    the far end of the adjacent chamfer, extrapolating the chamfer is invalid.
    """
    if cfg.slope != '反坡' or cfg.bevel_width <= 1e-7:
        return cfg.bevel_height
    sign = -1 if endpoint == 0 else 1
    candidates = []
    if boundary:
        if any(abs(cross((point[0]-vertex[0], point[1]-vertex[1]), neighbor)) > .02
               for point in boundary):
            return cfg.bevel_height  # Curved side profiles use their existing intersections.
        candidates = [boundary[0] if endpoint == 0 else boundary[-1]]
    elif outer is not None:
        for polygon in [outer] + list(holes):
            for index, first in enumerate(polygon):
                second = polygon[(index+1) % len(polygon)]
                if boundary_distance(vertex, [first, second], closed=False) > 1e-5:
                    continue
                edge = (second[0]-first[0], second[1]-first[1])
                if abs(cross(edge, neighbor)) > 1e-5 * max(1, math.hypot(*edge)):
                    continue
                candidates.extend(point for point in (first, second)
                                  if sign * sum((point[i]-vertex[i])*neighbor[i] for i in range(2)) > 1e-5)
    normal = inward(tangent, cfg.material_side)
    depths = [sum((point[i]-vertex[i])*normal[i] for i in range(2)) /
              math.tan(math.radians(cfg.bevel_angle)) for point in candidates]
    return min([cfg.bevel_height] + [depth for depth in depths if depth > 1e-6])


def make_edge_cut(points, cfg, previous_tangent, following_tangent, alpha=90,
                  previous_width=0, following_width=0, strategy=None, extensions=(0, 0),
                  outer=None, holes=(), closed=False, side_curve=None, exact_tangents=(None, None),
                  end_side_curve=None, end_alpha=None, smooth_start=False, smooth_end=False,
                  side_boundary=None, end_side_boundary=None):
    if __package__:
        from .bevel_lib import (P_HALF_OPEN, P_SINK, P_TANGENT, pierce_strategy,
                                signed_turn_deg, classify_corner, KIND_YIN)
    else:
        from bevel_lib import (P_HALF_OPEN, P_SINK, P_TANGENT, pierce_strategy,
                               signed_turn_deg, classify_corner, KIND_YIN)
    start_tangent = exact_tangents[0] or unit((points[1][0] - points[0][0], points[1][1] - points[0][1]))
    end_tangent = exact_tangents[1] or unit((points[-1][0] - points[-2][0], points[-1][1] - points[-2][1]))
    top = edge_path(points, start_tangent, end_tangent, previous_tangent, following_tangent,
                    cfg, previous_width, following_width)
    direction = flame_direction(start_tangent, cfg.bevel_angle, cfg.slope, cfg.material_side)
    if end_alpha is None:
        end_alpha = (180 - signed_turn_deg(end_tangent, following_tangent) *
                     (1 if cfg.material_side == 'left' else -1)) % 360
    selected = strategy or pierce_strategy(alpha, cfg.slope, cfg.process, cfg.bevel_width)['strategy']
    endpoint_extension = {'start': 0.0, 'end': 0.0, 'start_reason': 'not_applicable',
                          'end_reason': 'not_applicable', 'limit': MAX_ENDPOINT_EXTENSION}
    def limited_endpoint(candidate, endpoint, width, record=True):
        tangent = start_tangent if endpoint == 0 else end_tangent
        normal = inward(tangent, cfg.material_side)
        base = [points[endpoint][index]+normal[index]*width for index in range(2)]
        smooth = smooth_start if endpoint == 0 else smooth_end
        sign = -1 if endpoint == 0 else 1
        distance = sign * sum((candidate[index]-base[index])*tangent[index] for index in range(2))
        key = 'start' if endpoint == 0 else 'end'
        angle = alpha if endpoint == 0 else end_alpha
        reason = ('smooth_transition' if smooth else
                  'yin_corner' if classify_corner(angle)[0] == KIND_YIN else
                  'over_60mm' if distance > MAX_ENDPOINT_EXTENSION+1e-6 else None)
        if reason:
            if record:
                endpoint_extension[key] = 0.0
                endpoint_extension[key+'_reason'] = reason
            return base
        if record:
            endpoint_extension[key] = max(0.0, distance)
            endpoint_extension[key+'_reason'] = 'applied'
        return candidate
    width = cfg.bevel_width if cfg.slope == '正坡' else 0
    for endpoint, tangent, extension in ((0, start_tangent, extensions[0]), (-1, end_tangent, extensions[1])):
        if extension > 0:
            sign = -1 if endpoint == 0 else 1
            top[endpoint] = [top[endpoint][index] + sign * tangent[index] * extension for index in range(2)]
        top[endpoint] = limited_endpoint(top[endpoint], endpoint, width)
    if outer is not None:
        top = clip_path_to_material(top, outer, holes)
    surface_depth = cfg.thickness - cfg.bevel_height if cfg.slope == '反坡' else 0
    entry_depth = reverse_sink_depth(points[0], start_tangent, previous_tangent, cfg,
                                     boundary=side_boundary, outer=outer if previous_width == 0 else None,
                                     holes=holes) if 90 < alpha < 180 and not closed else cfg.bevel_height
    start = [top[0][0], top[0][1], -surface_depth]
    low = [points[0][0], points[0][1], -cfg.bevel_height]
    if cfg.slope == '反坡':
        low_xy = offset_vertex(points[0], previous_tangent, start_tangent,
                               0, cfg.bevel_width, cfg.material_side)
        low = [low_xy[0], low_xy[1], -cfg.thickness]
    def profile_at_depth(depth, endpoint=0):
        tangent = start_tangent if endpoint == 0 else end_tangent
        neighbor = previous_tangent if endpoint == 0 else following_tangent
        curve = side_curve if endpoint == 0 else end_side_curve
        vertex = points[endpoint]
        width = (cfg.bevel_height-depth if cfg.slope == '正坡' else depth) * math.tan(math.radians(cfg.bevel_angle))
        if not curve:
            intersection = (offset_vertex(vertex, neighbor, tangent, 0, width, cfg.material_side)
                            if endpoint == 0 else offset_vertex(vertex, tangent, neighbor, width, 0, cfg.material_side))
            return intersection + [-depth-surface_depth]
        normal = inward(tangent, cfg.material_side)
        base = [vertex[index]+normal[index]*width for index in range(2)]
        candidates = []
        for first, second in zip(curve, curve[1:]):
            edge = (second[0]-first[0], second[1]-first[1])
            determinant = cross(tangent, edge)
            if abs(determinant) < 1e-10:
                continue
            delta = (first[0]-base[0], first[1]-base[1])
            along = cross(delta, tangent)/determinant
            if -1e-6 <= along <= 1+1e-6:
                intersection = [first[index]+along*edge[index] for index in range(2)]
                candidates.append(intersection)
        if not candidates:
            raise ValueError('坡口侧边弧线与切割平面没有有效交点，无法生成弧形下沉路径')
        result = min(candidates, key=lambda point: math.hypot(point[0]-vertex[0],point[1]-vertex[1]))
        return result + [-depth-surface_depth]
    def side_at_depth(depth):
        profile = profile_at_depth(depth)
        width = (cfg.bevel_height-depth if cfg.slope == '正坡' else depth) * math.tan(math.radians(cfg.bevel_angle))
        return limited_endpoint(profile[:2], 0, width, record=False) + [profile[2]]
    def side_profile(depth, endpoint):
        angle = alpha if endpoint == 0 else end_alpha
        profile = []
        for step in range(9):
            sample_depth = depth * step / 8
            point = profile_at_depth(sample_depth, endpoint)
            sample_width = (cfg.bevel_height-sample_depth if cfg.slope == '正坡' else sample_depth) * math.tan(math.radians(cfg.bevel_angle))
            limited = limited_endpoint(point[:2], endpoint, sample_width, record=False)
            if cfg.slope == '反坡' and 90 < angle < 180:
                if math.dist(point[:2], limited) > 1e-5:
                    break
            else:
                point = limited + [point[2]]
            profile.append(point)
        if len(profile) < 2:
            # Very shallow corners can exceed the limit before the first sample.
            lower, upper = 0.0, depth / 8
            for _ in range(40):
                middle = (lower + upper) / 2
                point = profile_at_depth(middle, endpoint)
                sample_width = middle * math.tan(math.radians(cfg.bevel_angle))
                limited = limited_endpoint(point[:2], endpoint, sample_width, record=False)
                if math.dist(point[:2], limited) > 1e-5:
                    upper = middle
                else:
                    lower = middle
            profile = [profile_at_depth(lower * step / 8, endpoint) for step in range(9)]
        return profile
    def outer_endpoint(angle):
        if classify_corner(angle)[0] == KIND_YIN:
            return False
        return (cfg.slope == '正坡' and 90 <= angle < 179) or (cfg.slope == '反坡' and 0 < angle <= 90)
    def full_endpoint(endpoint, angle):
        if not outer_endpoint(angle) or closed:
            return
        if endpoint_extension['start_reason' if endpoint == 0 else 'end_reason'] in ('yin_corner', 'over_60mm', 'smooth_transition'):
            return
        tangent = start_tangent if endpoint == 0 else end_tangent
        profiles = []
        for step in range(17):
            try:
                point = profile_at_depth(cfg.bevel_height * step / 16, endpoint)
                if outer is None or inside_or_boundary(point[:2], outer):
                    profiles.append(point)
            except ValueError:
                continue
        if not profiles:
            endpoint_extension['start_reason' if endpoint == 0 else 'end_reason'] = 'no_profile'
            return
        projections = [sum((point[index]-top[endpoint][index])*tangent[index] for index in range(2)) for point in profiles]
        distance = min(0, min(projections)) if endpoint == 0 else max(0, max(projections))
        candidate = [top[endpoint][index]+distance*tangent[index] for index in range(2)]
        top[endpoint] = limited_endpoint(candidate, endpoint, width)
    full_endpoint(0, alpha)
    full_endpoint(-1, end_alpha)
    start = top[0] + [-surface_depth]
    if selected in (P_SINK, P_TANGENT):
        low = side_at_depth(entry_depth)
        start = side_at_depth(0)
    if outer is not None and not side_curve and not inside_or_boundary(low[:2], outer):
        candidates = []
        for polygon in [outer] + list(holes):
            for index, first in enumerate(polygon):
                second = polygon[(index+1) % len(polygon)]
                edge = (second[0]-first[0], second[1]-first[1])
                determinant = cross(start_tangent, edge)
                if abs(determinant) < 1e-10:
                    continue
                delta = (first[0]-low[0], first[1]-low[1])
                along, fraction = cross(delta, edge)/determinant, cross(delta, start_tangent)/determinant
                if along >= -1e-6 and -1e-6 <= fraction <= 1+1e-6:
                    point = [low[axis]+along*start_tangent[axis] for axis in range(2)]
                    probe = [point[axis]+.001*start_tangent[axis] for axis in range(2)]
                    if inside_or_boundary(probe, outer) and not any(strictly_inside(probe, hole) for hole in holes):
                        candidates.append((along, point))
        if candidates:
            low = min(candidates, key=lambda candidate:candidate[0])[1] + [low[2]]
    if closed:
        selected = '非开放式'
    if selected == P_SINK and not closed and not outer_endpoint(alpha):
        pierce_impact = low
        pierce_direction = direction
        detail = '下沉至坡口侧边低点，熄焰下降，起弧后沿侧边上行至主路径'
    elif selected == P_TANGENT:
        side_sample = side_at_depth(min(.1,cfg.bevel_height))
        side_axis = [side_sample[index] - start[index] for index in range(3)]
        pierce_direction = unit(side_axis) if abs(side_axis[2]) > 1e-7 else direction
        if pierce_direction[2] > 0:
            pierce_direction = tuple(-value for value in pierce_direction)
        if -pierce_direction[2] < math.cos(math.radians(75)):
            selected = P_SINK
            pierce_direction = direction
            pierce_impact = low
            detail = '侧边切线姿态过低，改为下沉直线式'
        else:
            pierce_impact = start
            detail = '沿坡口侧边的三维切线起弧，保持主路径高度，移动中转入切割姿态'
    else:
        pierce_impact = start
        pierce_direction = direction
        detail = '沿坡口边缘起弧' if closed else '平移式：保持切割姿态及高度'
    change = math.degrees(math.acos(max(-1, min(1, sum(pierce_direction[index]*direction[index] for index in range(3))))))
    reverse_tangent = cfg.slope == '反坡' and 90 < alpha < 130 and selected == P_TANGENT
    if selected == P_TANGENT and change > 30 and not reverse_tangent:
        selected = P_SINK
        pierce_impact, pierce_direction = low, direction
        detail = '切线起弧与主姿态差超过 30 度，改用保持姿态的下沉起弧'
    pierce_length = cfg.cut_standoff / (-pierce_direction[2])
    if reverse_tangent and pierce_length > 15:
        detail = '沿坡口侧边三维切线起弧，降低起弧高度使轴向距离不超过15mm，移动中恢复切高及姿态'
    if pierce_length > 15 and not reverse_tangent:
        selected = P_SINK
        pierce_impact, pierce_direction = low, direction
        pierce_length = min(15, cfg.cut_standoff / (-direction[2]))
        detail = '切线姿态起弧距离超过 15mm，改为下沉直线式'
    if selected == P_SINK:
        entry_profile = side_profile(entry_depth, 0)
        low, start = entry_profile[-1], entry_profile[0]
        entry_depth = -low[2] - surface_depth
        pierce_impact = low
        if entry_depth < cfg.bevel_height - 1e-6:
            detail = '下沉至短倒角与坡口面的上方交点起弧，沿有效侧边上行至主路径'
    # Reverse obtuse corners retain the 130..180 sink rule right up to 180°.
    open_tolerance = 1e-4 if cfg.slope == '反坡' else 1
    entry_sever = not closed and abs(alpha - 180) <= open_tolerance
    exit_sever = not closed and abs(end_alpha - 180) <= open_tolerance
    if entry_sever:
        selected = P_HALF_OPEN
        pierce_direction = direction
        pierce_impact = ([points[0][0], points[0][1], 0] if cfg.slope == '正坡'
                         else [top[0][0], top[0][1], -cfg.thickness])
        start = top[0] + [-surface_depth]
        detail = '半开放正坡：由外向内平移切断侧面' if cfg.slope == '正坡' else '半开放反坡：由下向上竖直切断侧面'
    elif outer_endpoint(alpha) and not closed:
        selected = '正常起弧'
        pierce_direction = direction
        start = top[0] + [-surface_depth]
        pierce_impact = start
        detail = '取坡口上下边投影的最外延伸端起弧'
        if outer is not None:
            probe = motion('PIERCE', start, direction, cfg)
            hit = ray_prism(probe['to'], direction, outer, holes, cfg.thickness, float('inf'))
            if hit['impact'] is None:
                for clearance in (.001, .01, .05, .1, .5, 1):
                    trial = [start[index]+(start_tangent[index]*clearance if index < 2 else 0) for index in range(3)]
                    probe = motion('PIERCE', trial, direction, cfg)
                    hit = ray_prism(probe['to'], direction, outer, holes, cfg.thickness, float('inf'))
                    if hit['impact'] is not None:
                        break
            if hit['impact'] is not None:
                pierce_impact = hit['impact']
    def safe_motion(command, impact, axis, note='', tangent=start_tangent, ray_length=None):
        candidate = motion(command, impact, axis, cfg, note, ray_length)
        if outer is None or candidate['to'][2] >= 0 or candidate['to'][2] < -cfg.thickness:
            return candidate
        def clear(move):
            return not (inside_or_boundary(move['to'][:2], outer) and
                        not any(strictly_inside(move['to'][:2], hole) for hole in holes))
        if clear(candidate):
            return candidate
        for offset in (.1, -.1, .25, -.25, .5, -.5, 1, -1, 2, -2, 4, -4):
            adjusted = unit((axis[0]+offset*tangent[0], axis[1]+offset*tangent[1], axis[2]))
            if -adjusted[2] < math.cos(math.radians(75)):
                continue
            move = motion(command, impact, adjusted, cfg, note, min(15, cfg.cut_standoff/-adjusted[2]))
            if clear(move):
                return move
        return candidate
    pierce_length = min(15, cfg.cut_standoff / -pierce_direction[2])
    pierce = safe_motion('PIERCE', pierce_impact, pierce_direction, detail, ray_length=pierce_length)
    pierce_direction = tuple(pierce['axis'])
    pierce['dwell'] = cfg.pierce_dwell
    if outer is not None:
        pierce['ray_check'] = ray_prism(pierce['to'], pierce_direction, outer, holes, cfg.thickness, 15)
    approach = [pierce['to'][index] - pierce['axis'][index] * 200 for index in range(3)]
    descend = dict(pierce, cmd='DESCEND', to=approach, note='沿 TCP Z 轴进刀前的安全近点，距起弧点 200mm')
    rapid = dict(pierce, cmd='RAPID', to=[approach[0], approach[1], max(cfg.safe_height, approach[2] + 20)], note='熄焰定位及调姿态')
    moves = [rapid, descend, pierce]
    if entry_sever:
        for step in range(1, 9):
            impact = [pierce_impact[index]+(start[index]-pierce_impact[index])*step/8 for index in range(3)]
            move = safe_motion('LEAD', impact, direction, detail)
            move.update(sever_phase='entry', path_tangent=list(start_tangent))
            moves.append(move)
    elif selected == P_SINK:
        for impact in reversed(entry_profile[:-1]):
            moves.append(safe_motion('LEAD', impact, direction, '下沉弧形式引入' if side_curve else '下沉直线式引入'))
    else:
        moves.append(safe_motion('LEAD', start, direction, '进入主路径'))
        if selected == P_TANGENT:
            moves.pop()
            target = top[1]
            delta = (target[0] - start[0], target[1] - start[1])
            length = math.hypot(*delta)
            travel = min(cfg.lead_len, length * .5)
            for step in range(1, 9):
                fraction = step / 8
                impact = [start[0] + delta[0] / max(length, 1e-9) * travel * fraction,
                          start[1] + delta[1] / max(length, 1e-9) * travel * fraction, -surface_depth]
                axis = unit(tuple(pierce_direction[index] * (1 - fraction) + direction[index] * fraction for index in range(3)))
                ignition_height = pierce_length * -pierce_direction[2]
                height = ignition_height + (cfg.cut_standoff-ignition_height)*fraction
                moves.append(motion('LEAD', impact, axis, cfg, '移动中转切割姿态并恢复切割高度', ray_length=height/(-axis[2])))
    for index in range(1, len(top)):
        if index == len(top) - 1:
            tangent = end_tangent
        else:
            before = unit((top[index][0]-top[index-1][0], top[index][1]-top[index-1][1]))
            after = unit((top[index+1][0]-top[index][0], top[index+1][1]-top[index][1]))
            tangent = unit((before[0]+after[0], before[1]+after[1]))
        axis = flame_direction(tangent, cfg.bevel_angle, cfg.slope, cfg.material_side)
        cutting = motion('CUT', [top[index][0], top[index][1], -surface_depth], axis, cfg)
        cutting['path_tangent'] = list(tangent)
        moves.append(cutting)
    exit_side = (not closed and not exit_sever and not outer_endpoint(end_alpha) and
                 pierce_strategy(end_alpha, cfg.slope, cfg.process, cfg.bevel_width)['strategy'] in (P_SINK, P_TANGENT))
    if exit_sever or exit_side:
        last_impact = moves[-1]['impact']
        exit_depth = reverse_sink_depth(points[-1], end_tangent, following_tangent, cfg, -1,
                                        end_side_boundary, outer if following_width == 0 else None, holes)
        exit_profile = side_profile(exit_depth, -1) if exit_side else None
        exit_impact = (exit_profile[-1] if exit_side else
                       ([points[-1][0], points[-1][1], 0] if cfg.slope == '正坡' else
                        [top[-1][0], top[-1][1], -cfg.thickness]))
        exit_axis = flame_direction(end_tangent, cfg.bevel_angle, cfg.slope, cfg.material_side)
        exit_impacts = exit_profile[1:] if exit_side else [[last_impact[index]+(exit_impact[index]-last_impact[index])*step/8 for index in range(3)] for step in range(1, 9)]
        for impact in exit_impacts:
            move = safe_motion('CUT', impact, exit_axis, '半开放侧面反向切断后收弧', tangent=end_tangent)
            move.update(sever_phase='exit', path_tangent=list(end_tangent))
            moves.append(move)
    exit_tangent = list(end_tangent) + [0]
    if (exit_sever or exit_side) and len(moves) > 1:
        delta = [moves[-1]['impact'][index]-moves[-2]['impact'][index] for index in range(3)]
        if sum(value * value for value in delta) > 1e-14:
            exit_tangent = list(unit(delta))
    exit_extension = cfg.arc_exit_extension
    if (classify_corner(end_alpha)[0] == KIND_YIN or
            endpoint_extension['end_reason'] == 'over_60mm' or
            endpoint_extension['end'] + exit_extension > MAX_ENDPOINT_EXTENSION+1e-6):
        exit_extension = 0.0
    if exit_extension > 0:
        last = moves[-1]
        impact = [last['impact'][index]+exit_tangent[index]*exit_extension for index in range(3)]
        overrun = motion('CUT', impact, last['axis'], cfg, '切断后额外延伸 %.1fmm 收弧' % exit_extension)
        overrun.update(generated_exit_extension=True, path_tangent=list(end_tangent), sever_phase='overrun')
        moves.append(overrun)
    last = moves[-1]
    moves.append(dict(last, cmd='ARC_OFF', generated_exit_extension=False, sever_phase=None, note='关闭切割弧'))
    retract = [last['to'][index] - last['axis'][index] * 200 for index in range(3)]
    moves.append(dict(last, cmd='RETRACT', generated_exit_extension=False, sever_phase=None, to=retract, note='熄焰后沿 TCP Z 轴退出 200mm'))
    for move in moves:
        move.setdefault('path_tangent', list(end_tangent if move['cmd'] in ('ARC_OFF', 'RETRACT') else start_tangent))
    return {'id': 0, 'pierce_strategy': selected, 'moves': moves, 'warnings': [], 'segments': [],
            'entry_geometry_version': 5, 'end_corner_alpha': end_alpha, 'exit_tangent': exit_tangent,
            'endpoint_rules': {'entry_sever': entry_sever, 'exit_sever': exit_sever,
                               'entry_depth': entry_depth if selected == P_SINK else None,
                               'entry_outer': outer_endpoint(alpha), 'exit_outer': outer_endpoint(end_alpha),
                               'extension': endpoint_extension, 'exit_extension': exit_extension}}
