import io
import math
import os
import re

import ezdxf

if __package__:
    from .bevel_lib import ArcSeg, CutConfig, classify_corner, corner_angle, LineSeg, pierce_strategy
    from .process_geometry import (boundary_distance, inside_or_boundary, make_edge_cut, sample_segments, unit)
else:
    from bevel_lib import ArcSeg, CutConfig, classify_corner, corner_angle, LineSeg, pierce_strategy
    from process_geometry import (boundary_distance, inside_or_boundary, make_edge_cut, sample_segments, unit)


NUMBER = r'[+-]?(?:\d+(?:\.\d*)?|\.\d+)'
BEVEL = re.compile(r'V\s*(' + NUMBER + r')\s*/\s*(' + NUMBER +
                   r')\s*/\s*(' + NUMBER + r')\s*,\s*(' + NUMBER + r')\s*,\s*(' + NUMBER +
                   r')(?:\s*/\s*E(' + NUMBER + r')\s*,\s*E?(' + NUMBER + r'))?', re.I)
TITLE = re.compile(r'^(.*?)\s*/\s*(' + NUMBER + r')\s*[*×xX]\s*(' + NUMBER +
                   r')\s*[*×xX]\s*(' + NUMBER + r')(?:/(.*))?')


def parse_bevel(text):
    match = BEVEL.search(text)
    if not match:
        raise ValueError('无法识别坡口标注：' + text)
    angle, height, start, length, end = map(float, match.groups()[:5])
    if not 0 < abs(angle) < 85 or height <= 0:
        raise ValueError('坡口角度应在 (0,85) 度内，高度必须为正：' + text)
    values = (start, length, end)
    if sum(value < 0 for value in values) > 1 or any(value < 0 and value != -1 for value in values):
        raise ValueError('切割位置只允许一个无效参数 -1：' + text)
    extensions = [float(value) if value is not None else 0 for value in match.groups()[5:]]
    if any(value < 0 and value != -1 for value in extensions):
        raise ValueError('延伸长度只允许 -1 或非负数：' + text)
    return {'text': match.group(0), 'angle': angle, 'height': height,
            'position': list(values), 'extensions': extensions,
            'slope': '正坡' if angle > 0 else '反坡'}


def bevel_interval(annotation, edge_length):
    start, length, end = annotation['position']
    if sum(value == 0 for value in (start, length, end)) >= 2 and min(start, length, end) >= -1:
        return 0.0, edge_length
    if start == -1:
        start = edge_length - length - end
    elif length == -1 or length == 0:
        length = edge_length - start - end
    elif end == -1:
        end = edge_length - start - length
    if min(start, length, end) < -1e-4 or abs(start + length + end - edge_length) > max(.05, edge_length * 1e-4):
        raise ValueError('标注的起始距离、长度和终点距离与边长不一致')
    return max(0, start), min(edge_length, start + length)


def length_of(points):
    return sum(math.hypot(end[0]-start[0], end[1]-start[1]) for start, end in zip(points, points[1:]))


def point_at(points, distance):
    remaining = max(0, distance)
    for start, end in zip(points, points[1:]):
        length = math.hypot(end[0]-start[0], end[1]-start[1])
        if remaining <= length:
            fraction = remaining / max(length, 1e-12)
            return [start[index] + fraction * (end[index]-start[index]) for index in range(2)]
        remaining -= length
    return list(points[-1])


def slice_points(points, start, end):
    result = [point_at(points, start)]
    travelled = 0
    for first, second in zip(points, points[1:]):
        travelled += math.hypot(second[0]-first[0], second[1]-first[1])
        if start + 1e-6 < travelled < end - 1e-6:
            result.append(list(second))
    result.append(point_at(points, end))
    return result


def ocs_points(entity, points, elevation=0):
    coordinate_system = entity.ocs()
    return [list(coordinate_system.to_wcs((point[0], point[1], elevation)))[:2] for point in points]


def entity_points(entity):
    kind = entity.dxftype()
    if kind == 'LINE':
        return [list(entity.dxf.start)[:2], list(entity.dxf.end)[:2]]
    if kind in ('LWPOLYLINE', 'POLYLINE'):
        if kind == 'LWPOLYLINE':
            vertices = [(point[0], point[1], point[4]) for point in entity.get_points()]
            closed = entity.closed
        else:
            vertices = [(vertex.dxf.location.x, vertex.dxf.location.y, vertex.dxf.bulge) for vertex in entity.vertices]
            closed = entity.is_closed
        if closed and vertices:
            vertices.append(vertices[0])
        segments = [ArcSeg.from_bulge(first[:2], second[:2], first[2])
                    if abs(first[2]) > 1e-9 else LineSeg(first[:2], second[:2])
                    for first, second in zip(vertices, vertices[1:])]
        points = sample_segments(segments) if segments else []
        if kind == 'LWPOLYLINE':
            return ocs_points(entity, points, entity.dxf.elevation)
        if entity.is_2d_polyline:
            return ocs_points(entity, points, entity.dxf.elevation.z)
        return points
    if kind == 'ARC':
        return ocs_points(entity, sample_segments([ArcSeg(entity.dxf.center, entity.dxf.radius,
                                       entity.dxf.start_angle, entity.dxf.end_angle, True)]), entity.dxf.center.z)
    if kind == 'CIRCLE':
        return ocs_points(entity, sample_segments([ArcSeg(entity.dxf.center, entity.dxf.radius, 0, 360, True)]), entity.dxf.center.z)
    if kind in ('SPLINE', 'ELLIPSE'):
        return [list(point)[:2] for point in entity.flattening(.05)]
    return []


def rectangle(points):
    if len(points) != 5 or math.hypot(points[0][0]-points[-1][0], points[0][1]-points[-1][1]) > .01:
        return None
    if any(abs(end[0]-start[0]) > .01 and abs(end[1]-start[1]) > .01 for start, end in zip(points, points[1:])):
        return None
    return [min(point[0] for point in points), min(point[1] for point in points),
            max(point[0] for point in points), max(point[1] for point in points)]


def entity_tangents(entity, points):
    kind = entity.dxftype()
    if kind == 'SPLINE':
        curve = entity.construction_tool()
        parameters = list(curve.params(1))
        return [list(unit(tuple(curve.derivative(parameter, 1)[1])[:2])) for parameter in parameters]
    if kind in ('ARC', 'CIRCLE'):
        angles = (entity.dxf.start_angle, entity.dxf.end_angle) if kind == 'ARC' else (0, 360)
        coordinate_system = entity.ocs()
        return [list(unit(tuple(coordinate_system.to_wcs((-math.sin(math.radians(angle)),
                                                        math.cos(math.radians(angle)), 0)))[:2])) for angle in angles]
    return [list(unit((points[1][0]-points[0][0], points[1][1]-points[0][1]))),
            list(unit((points[-1][0]-points[-2][0], points[-1][1]-points[-2][1])))]


def reversed_edge(edge):
    result = dict(edge, points=list(reversed(edge['points'])), reversed=not edge.get('reversed', False))
    if edge.get('tangents'):
        result['tangents'] = [[-value for value in vector] for vector in reversed(edge['tangents'])]
    return result


def in_bounds(point, bounds):
    return bounds[0]-.01 <= point[0] <= bounds[2]+.01 and bounds[1]-.01 <= point[1] <= bounds[3]+.01


def signed_area(points):
    origin = points[0]
    return sum((first[0]-origin[0])*(second[1]-origin[1]) - (second[0]-origin[0])*(first[1]-origin[1])
               for first, second in zip(points, points[1:] + points[:1])) / 2


def connect_edges(edges, tolerance=.02):
    pending = list(edges)
    loops, open_chains = [], []
    while pending:
        chain = [pending.pop(0)]
        while math.hypot(*(chain[-1]['points'][-1][index] - chain[0]['points'][0][index] for index in range(2))) > tolerance:
            tail = chain[-1]['points'][-1]
            matches = []
            for index, edge in enumerate(pending):
                for reverse, endpoint in ((False, edge['points'][0]), (True, edge['points'][-1])):
                    distance = math.hypot(tail[0]-endpoint[0], tail[1]-endpoint[1])
                    if distance < tolerance:
                        matches.append((distance, index, reverse))
            if not matches:
                break
            if len(matches) > 1:
                raise ValueError('轮廓端点存在分支或重叠，无法唯一拼接')
            _, index, reverse = matches[0]
            edge = dict(pending.pop(index))
            if reverse:
                edge = reversed_edge(edge)
            edge['points'][0] = list(tail)
            chain.append(edge)
        start, end = chain[0]['points'][0], chain[-1]['points'][-1]
        if math.hypot(start[0]-end[0], start[1]-end[1]) <= tolerance:
            chain[-1]['points'][-1] = list(start)
            loops.append(chain)
        else:
            open_chains.append(chain)
    return loops, open_chains


def loop_points(edges):
    return [point for edge in edges for point in edge['points'][:-1]]


def reverse_loop(edges):
    return [reversed_edge(edge) for edge in reversed(edges)]


def collect_document(document):
    titles, annotations, edges, frame_candidates, warnings = [], [], [], [], []

    def visit(entity, prefix='', depth=0):
        if depth > 16:
            raise ValueError('图块嵌套超过 16 层')
        kind = entity.dxftype()
        handle = prefix + (entity.dxf.handle or kind)
        if kind == 'INSERT':
            children = list(entity.virtual_entities())
            rectangles = [rectangle(entity_points(child)) for child in children if child.dxftype() in ('LWPOLYLINE', 'POLYLINE')]
            rectangles = [bounds for bounds in rectangles if bounds]
            largest = max(rectangles, key=lambda bounds: (bounds[2]-bounds[0])*(bounds[3]-bounds[1])) if rectangles else None
            if largest and sum(child.dxftype() in ('TEXT', 'MTEXT') for child in children) >= 3:
                frame_candidates.append(largest)
                for child in children:
                    if child.dxftype() in ('TEXT', 'MTEXT'):
                        visit(child, handle + '/', depth+1)
                return
            for index, child in enumerate(children):
                visit(child, handle + '/%d/' % index, depth+1)
        elif kind in ('TEXT', 'MTEXT'):
            text = entity.plain_text() if kind == 'MTEXT' else entity.dxf.text
            if TITLE.search(text):
                titles.append({'text': text, 'point': list(entity.dxf.insert)[:2]})
            if BEVEL.search(text):
                annotations.append(dict(parse_bevel(text), text_point=list(entity.dxf.insert)[:2], arrow=None, handle=handle))
        elif kind in ('MULTILEADER', 'MLEADER'):
            text = entity.get_mtext_content()
            if BEVEL.search(text):
                for leader in entity.context.leaders:
                    for line in leader.lines:
                        if line.vertices:
                            annotations.append(dict(parse_bevel(text), arrow=list(line.vertices[0])[:2], handle=handle))
        elif kind == 'LEADER':
            if entity.vertices:
                annotations.append({'leader_only': True, 'arrow': list(entity.vertices[0])[:2],
                                    'tail': list(entity.vertices[-1])[:2]})
        elif kind in ('LINE', 'LWPOLYLINE', 'POLYLINE', 'ARC', 'CIRCLE', 'SPLINE', 'ELLIPSE'):
            points = entity_points(entity)
            points = [point for index, point in enumerate(points) if index == 0 or math.hypot(point[0]-points[index-1][0], point[1]-points[index-1][1]) > 1e-7]
            if len(points) > 1:
                edges.append({'handle': handle, 'points': points, 'kind': kind, 'reversed': False,
                              'tangents': entity_tangents(entity, points)})

    for entity in document.modelspace():
        visit(entity)
    leaders = [annotation for annotation in annotations if annotation.get('leader_only')]
    annotations = [annotation for annotation in annotations if not annotation.get('leader_only')]
    for annotation in annotations:
        if annotation['arrow'] is None:
            if leaders:
                ranked = sorted((math.hypot(leader['tail'][0]-annotation['text_point'][0], leader['tail'][1]-annotation['text_point'][1]), index)
                                for index, leader in enumerate(leaders))
                _, index = ranked[0]
                annotation['arrow'] = leaders.pop(index)['arrow']
            else:
                warnings.append('标注 %s 缺少引线，未自动猜测绑定边' % annotation['text'])
    frames = []
    for title in titles:
        candidates = [bounds for bounds in frame_candidates if in_bounds(title['point'], bounds)]
        if not candidates:
            candidates = [bounds for bounds in (rectangle(edge['points']) for edge in edges)
                          if bounds and in_bounds(title['point'], bounds)]
        if candidates:
            bounds = min(candidates, key=lambda bound: (bound[2]-bound[0])*(bound[3]-bound[1]))
            if bounds not in frames:
                frames.append(bounds)
    if not frames:
        if len(titles) > 1:
            raise ValueError('多个工件标题但未识别到独立图框')
        points = [point for edge in edges for point in edge['points']]
        if not points:
            raise ValueError('DXF 中没有可解析的轮廓')
        frames = [[min(point[0] for point in points)-1, min(point[1] for point in points)-1,
                   max(point[0] for point in points)+1, max(point[1] for point in points)+1]]
    return titles, annotations, edges, sorted(frames), warnings


def import_document(document, source='DXF', process='火焰', default_thickness=20):
    units = document.header.get('$INSUNITS', 0)
    if units not in (0, 4):
        raise ValueError('目前导入仅支持毫米单位，图纸 INSUNITS=%s' % units)
    titles, annotations, edges, frames, report_warnings = collect_document(document)
    cases = []
    bound_annotations = 0
    for frame_index, frame in enumerate(frames):
        frame_titles = [title for title in titles if in_bounds(title['point'], frame)]
        title = max(frame_titles, key=lambda value: value['point'][1])['text'] if frame_titles else '工件 %d' % (frame_index+1)
        title_match = TITLE.search(title)
        thickness = float(title_match.group(2)) if title_match else default_thickness
        if thickness <= 0:
            raise ValueError('工件板厚必须大于零')
        local_edges = [edge for edge in edges if all(in_bounds(point, frame) for point in edge['points'])]
        local_edges = [edge for edge in local_edges if not (rectangle(edge['points']) and frame_titles and
                       any(inside_or_boundary(title_data['point'], edge['points']) for title_data in frame_titles))]
        loops, open_chains = connect_edges(local_edges)
        warnings = []
        if open_chains:
            warnings.append('忽略 %d 条未闭合的辅助线；未将其作为零件切割' % len(open_chains))
        if not loops:
            raise ValueError('%s：图框内未识别到闭合零件' % title)
        polygons = [loop_points(loop) for loop in loops]
        outer_indices = [index for index, polygon in enumerate(polygons)
                         if not any(other != index and inside_or_boundary(polygon[0], candidate)
                                    for other, candidate in enumerate(polygons))]
        if len(outer_indices) != 1:
            raise ValueError('%s：图框内有 %d 个独立外轮廓，需拆分图框' % (title, len(outer_indices)))
        outer_index = outer_indices[0]
        ordered = [(loops[outer_index], False)] + [(loop, True) for index, loop in enumerate(loops) if index != outer_index]
        contours = []
        for loop_index, (loop, hole) in enumerate(ordered):
            polygon = loop_points(loop)
            if (signed_area(polygon) > 0) != hole:
                loop = reverse_loop(loop)
            contours.append({'id': loop_index, 'hole': hole, 'edges': loop, 'points': loop_points(loop), 'material_side': 'right'})
        local_annotations = [annotation for annotation in annotations if annotation.get('arrow') and in_bounds(annotation['arrow'], frame)]
        for annotation in local_annotations:
            if annotation['height'] > thickness:
                raise ValueError('%s：坡口高度 %s 超过板厚 %s' % (title, annotation['height'], thickness))
            candidates = []
            for contour in contours:
                for edge in contour['edges']:
                    distance = boundary_distance(annotation['arrow'], edge['points'], closed=False)
                    candidates.append((distance, contour['id'], edge['handle'], edge))
            candidates.sort(key=lambda value: value[:3])
            if not candidates or candidates[0][0] > .5:
                raise ValueError('%s：标注引线未落在轮廓上：%s' % (title, annotation['text']))
            if len(candidates) > 1 and candidates[1][0] - candidates[0][0] < .01:
                raise ValueError('%s：标注箭头位于多条边交点，无法唯一绑定：%s' % (title, annotation['text']))
            edge = candidates[0][3]
            annotation = dict(annotation)
            annotation['range'] = list(bevel_interval(annotation, length_of(edge['points'])))
            if edge['reversed']:
                length = length_of(edge['points'])
                annotation['range'] = [length-annotation['range'][1], length-annotation['range'][0]]
                annotation['extensions'] = list(reversed(annotation['extensions']))
            for other in edge.get('bevels', []):
                if min(other['range'][1], annotation['range'][1])-max(other['range'][0], annotation['range'][0]) > 1e-5:
                    raise ValueError('同一条边的坡口标注区间重叠：' + title)
            edge.setdefault('bevels', []).append(annotation)
            bound_annotations += 1
        outer = contours[0]['points']
        holes = [contour['points'] for contour in contours[1:]]
        cuts, corners = [], []
        for contour in sorted(contours, key=lambda value: not value['hole']):
            contour_edges = contour['edges']
            for edge_index, edge in enumerate(contour_edges):
                previous = contour_edges[edge_index-1]
                following = contour_edges[(edge_index+1) % len(contour_edges)]
                previous_tangent = previous['tangents'][1]
                start_tangent, end_tangent = edge['tangents']
                following_tangent = following['tangents'][0]
                alpha = corner_angle(LineSeg((0, 0), previous_tangent), LineSeg((0, 0), start_tangent), 'right')
                for annotation in edge.get('bevels', []):
                    cfg = CutConfig(slope=annotation['slope'], process=process, thickness=thickness,
                                    bevel_height=annotation['height'], bevel_angle=abs(annotation['angle']),
                                    material_side='right')
                    points = slice_points(edge['points'], *annotation['range'])
                    if annotation['range'][1]-annotation['range'][0] < .01:
                        raise ValueError('坡口有效切割长度不足 0.01mm')
                    partial_start = annotation['range'][0] > .01
                    partial_end = annotation['range'][1] < length_of(edge['points'])-.01
                    previous_width = width_at_end(previous, False)
                    following_width = width_at_end(following, True)
                    decision = pierce_strategy(alpha, cfg.slope, process, cfg.bevel_width)
                    if not decision['ok']:
                        warnings.extend(decision['warnings'])
                        cuts.append({'id': len(cuts), 'segments': [edge_index], 'contour_id': contour['id'],
                                     'pierce_strategy': decision['strategy'], 'error': decision['detail'], 'moves': []})
                        continue
                    cut = make_edge_cut(points, cfg, start_tangent if partial_start else previous_tangent,
                                        end_tangent if partial_end else following_tangent,
                                        180 if partial_start else alpha,
                                        0 if partial_start else previous_width,
                                        0 if partial_end else following_width,
                                        extensions=annotation['extensions'], outer=outer, holes=holes,
                                        side_curve=previous['points'] if not partial_start and previous['kind'] in ('SPLINE','ARC','ELLIPSE') and not previous.get('bevels') else None,
                                        end_side_curve=following['points'] if not partial_end and following['kind'] in ('SPLINE','ARC','ELLIPSE') and not following.get('bevels') else None,
                                        exact_tangents=(None if partial_start else start_tangent, None if partial_end else end_tangent),
                                        end_alpha=180 if partial_end else corner_angle(LineSeg((0,0), end_tangent), LineSeg((0,0), following_tangent), 'right'),
                                         side_boundary=previous['points'] if not partial_start and not previous.get('bevels') else None,
                                         end_side_boundary=following['points'] if not partial_end and not following.get('bevels') else None,
                                         closed=math.hypot(points[0][0]-points[-1][0], points[0][1]-points[-1][1]) < .02,
                                         smooth_start=(not partial_start and previous['kind'] in ('SPLINE','ARC','ELLIPSE') and not previous.get('bevels')),
                                         smooth_end=(not partial_end and edge['kind'] in ('SPLINE','ARC','ELLIPSE')))
                    cut.update(id=len(cuts), segments=[edge_index], contour_id=contour['id'], annotation=annotation,
                               start_corner_alpha=180 if partial_start else alpha, hole=contour['hole'])
                    extension_rules = cut.get('endpoint_rules', {}).get('extension', {})
                    annotation['no_start_extension'] = extension_rules.get('start_reason') in ('yin_corner', 'over_60mm', 'smooth_transition')
                    annotation['no_end_extension'] = extension_rules.get('end_reason') in ('yin_corner', 'over_60mm', 'smooth_transition')
                    decision = dict(decision, strategy=cut['pierce_strategy'])
                    if not cut['moves'][2]['ray_check']['ok']:
                        cut['ray_warning'] = cut['moves'][2]['ray_check']['detail']
                        cut['abnormal_path'] = True
                        warnings.append('刀 %d 起弧校验未通过，保留异常刀路供显示/播放：%s'
                                         % (len(cuts)+1, cut['ray_warning']))
                    cuts.append(cut)
                    kind, sub = classify_corner(alpha)
                    corners.append({'index': len(corners), 'point': points[0], 'alpha': round(alpha, 2),
                                    'kind': kind, 'sub': sub, 'geometry': previous['kind']+'+'+edge['kind'],
                                    'pierce': decision, 'transition': {'action': '分刀', 'mode': None}})
        xs, ys = zip(*outer)
        margin = max(10, thickness)
        stock = [[min(xs)-margin, min(ys)-margin], [max(xs)+margin, min(ys)-margin],
                 [max(xs)+margin, max(ys)+margin], [min(xs)-margin, max(ys)+margin]]
        angles = [annotation['angle'] for contour in contours for edge in contour['edges'] for annotation in edge.get('bevels', [])]
        cases.append({'id': 'drawing-%d' % frame_index, 'name': title, 'group': '导入图纸 · '+os.path.basename(source),
                      'geometry': 'DXF', 'contours': contours, 'contour': outer+[outer[0]], 'stock': stock,
                      'corners': corners, 'cuts': cuts, 'warnings': warnings,
                      'meta': {'source_dxf': source, 'closed': True, 'units': 'mm', 'frame': frame,
                               'thickness': thickness, 'thickness_source': 'drawing' if title_match else 'input',
                               'material_side': 'right', 'process': process,
                               'slope': '混合坡口' if len(set(angle > 0 for angle in angles)) > 1 else ('正坡' if angles and angles[0] > 0 else '反坡'),
                               'bevel_angle': abs(angles[0]) if angles else 0,
                               'bevel_width': max([annotation['height'] * math.tan(math.radians(abs(annotation['angle'])))
                                                   for contour in contours for edge in contour['edges'] for annotation in edge.get('bevels', [])] or [0]),
                               'kerf': 3, 'workpiece_tilt_deg': 0, 'annotation_count': len(local_annotations)},
                      'expected': '按引线绑定坡口；内孔优先；上表面 Z=0，下表面 Z=-板厚。',
                      'notes': '未标注边保留直壁；橙色表示图纸标注的坡口。'})
    if bound_annotations != len(annotations):
        report_warnings.append('%d 条标注未绑定到图框或缺少引线' % (len(annotations)-bound_annotations))
    return {'cases': cases, 'report': {'frames': len(frames), 'parts': len(cases), 'annotations': bound_annotations,
                                     'warnings': report_warnings, 'source': source}}


def width_at_end(edge, start):
    location = 0 if start else length_of(edge['points'])
    for annotation in edge.get('bevels', []):
        if annotation['angle'] > 0 and annotation['range'][0]-.01 <= location <= annotation['range'][1]+.01:
            return annotation['height'] * math.tan(math.radians(annotation['angle']))
    return 0


def read_drawing(path, **kwargs):
    return import_document(ezdxf.readfile(path), str(path), **kwargs)


def read_drawing_bytes(data, source='uploaded.dxf', **kwargs):
    if data.startswith(b'AutoCAD Binary DXF'):
        raise ValueError('请将二进制 DXF 另存为 ASCII DXF 后导入')
    from ezdxf.filemanagement import dxf_stream_info
    header = dxf_stream_info(io.StringIO(data.decode('utf-8', errors='ignore')))
    encoding = 'utf-8' if header.version >= 'AC1021' else header.encoding
    try:
        decoded = data.decode(encoding)
    except UnicodeDecodeError:
        decoded = data.decode('gb18030', errors='replace')
    document = ezdxf.read(io.StringIO(decoded, newline=None))
    return import_document(document, source, **kwargs)
