import math

from bevel_lib import ArcSeg, LineSeg, point_in_polygon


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
    valid = distance <= max_distance + 1e-5 and not strictly_inside(tcp[:2], outer) if tcp[2] < -1e-6 else distance <= max_distance + 1e-5
    if tcp[2] < -1e-6 and any(inside_or_boundary(tcp[:2], hole) for hole in holes):
        valid = distance <= max_distance + 1e-5
    return {'ok': valid, 'hit': valid, 'ray_len': round(distance, 5), 'impact': point,
            'detail': '射线 %.2fmm，%s' % (distance, '命中零件' if valid else '超出起弧距离或 TCP 在毛坯内')}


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


def make_edge_cut(points, cfg, previous_tangent, following_tangent, alpha=90,
                  previous_width=0, following_width=0, strategy=None, extensions=(0, 0),
                  outer=None, holes=(), closed=False, side_curve=None, exact_tangents=(None, None)):
    from bevel_lib import P_SINK, P_TANGENT, pierce_strategy
    start_tangent = exact_tangents[0] or unit((points[1][0] - points[0][0], points[1][1] - points[0][1]))
    end_tangent = exact_tangents[1] or unit((points[-1][0] - points[-2][0], points[-1][1] - points[-2][1]))
    top = edge_path(points, start_tangent, end_tangent, previous_tangent, following_tangent,
                    cfg, previous_width, following_width)
    direction = flame_direction(start_tangent, cfg.bevel_angle, cfg.slope, cfg.material_side)
    selected = strategy or pierce_strategy(alpha, cfg.slope, cfg.process, cfg.bevel_width)['strategy']
    for endpoint, tangent, extension in ((0, start_tangent, extensions[0]), (-1, end_tangent, extensions[1])):
        if extension > 0:
            sign = -1 if endpoint == 0 else 1
            top[endpoint] = [top[endpoint][index] + sign * tangent[index] * extension for index in range(2)]
    if outer is not None:
        top = clip_path_to_material(top, outer, holes)
    surface_depth = cfg.thickness - cfg.bevel_height if cfg.slope == '反坡' else 0
    start = [top[0][0], top[0][1], -surface_depth]
    low = [points[0][0], points[0][1], -cfg.bevel_height]
    if cfg.slope == '反坡':
        low_xy = offset_vertex(points[0], previous_tangent, start_tangent,
                               0, cfg.bevel_width, cfg.material_side)
        low = [low_xy[0], low_xy[1], -cfg.thickness]
    def side_at_depth(depth):
        width = (cfg.bevel_height-depth if cfg.slope == '正坡' else depth) * math.tan(math.radians(cfg.bevel_angle))
        if not side_curve:
            intersection = offset_vertex(points[0], previous_tangent, start_tangent,
                                         0, width, cfg.material_side)
            return intersection + [-depth-surface_depth]
        normal = inward(start_tangent, cfg.material_side)
        base = [points[0][index]+normal[index]*width for index in range(2)]
        candidates = []
        for first, second in zip(side_curve, side_curve[1:]):
            edge = (second[0]-first[0], second[1]-first[1])
            determinant = cross(start_tangent, edge)
            if abs(determinant) < 1e-10:
                continue
            delta = (first[0]-base[0], first[1]-base[1])
            along = cross(delta, start_tangent)/determinant
            if -1e-6 <= along <= 1+1e-6:
                intersection = [first[index]+along*edge[index] for index in range(2)]
                candidates.append(intersection)
        if not candidates:
            raise ValueError('坡口侧边弧线与切割平面没有有效交点，无法生成弧形下沉路径')
        result = min(candidates, key=lambda point: math.hypot(point[0]-points[0][0],point[1]-points[0][1]))
        return result + [-depth-surface_depth]
    if selected in (P_SINK, P_TANGENT):
        low = side_at_depth(cfg.bevel_height)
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
    if selected == P_SINK:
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
    if selected == P_TANGENT and change > 30:
        selected = P_SINK
        pierce_impact, pierce_direction = low, direction
        detail = '切线起弧与主姿态差超过 30 度，改用保持姿态的下沉起弧'
    pierce_length = cfg.cut_standoff / (-pierce_direction[2])
    if pierce_length > 15:
        selected = P_SINK
        pierce_impact, pierce_direction = low, direction
        pierce_length = min(15, cfg.cut_standoff / (-direction[2]))
        detail = '切线姿态起弧距离超过 15mm，改为下沉直线式'
    if selected == P_SINK:
        low = side_at_depth(cfg.bevel_height)
        start = side_at_depth(0)
        pierce_impact = low
    pierce = motion('PIERCE', pierce_impact, pierce_direction, cfg, detail, ray_length=pierce_length)
    pierce['dwell'] = cfg.pierce_dwell
    if outer is not None:
        pierce['ray_check'] = ray_prism(pierce['to'], pierce_direction, outer, holes, cfg.thickness, 15)
    descend = dict(pierce, cmd='DESCEND', note='熄焰下降至起弧位')
    rapid = dict(pierce, cmd='RAPID', to=[pierce['to'][0], pierce['to'][1], cfg.safe_height], note='熄焰定位及调姿态')
    moves = [rapid, descend, pierce]
    if selected == P_SINK:
        for step in range(1, 9):
            fraction = step / 8
            impact = side_at_depth(cfg.bevel_height*(1-fraction))
            moves.append(motion('LEAD', impact, direction, cfg, '下沉弧形式引入' if side_curve else '下沉直线式引入'))
    else:
        moves.append(motion('LEAD', start, direction, cfg, '进入主路径'))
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
                moves.append(motion('LEAD', impact, axis, cfg, '保持高度，移动中转切割姿态', ray_length=cfg.cut_standoff/(-axis[2])))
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
    last = moves[-1]
    moves.append(dict(last, cmd='ARC_OFF', note='关闭切割弧'))
    moves.append(dict(last, cmd='RETRACT', to=[last['to'][0], last['to'][1], cfg.safe_height], note='熄焰抬刀'))
    for move in moves:
        move.setdefault('path_tangent', list(end_tangent if move['cmd'] in ('ARC_OFF', 'RETRACT') else start_tangent))
    return {'id': 0, 'pierce_strategy': selected, 'moves': moves, 'warnings': [], 'segments': [],
            'entry_geometry_version': 2}
