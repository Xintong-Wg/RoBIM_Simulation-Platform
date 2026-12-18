import math
import sys
from pathlib import Path

import ezdxf

from drawing_import import entity_points, entity_tangents, import_document, read_drawing, read_drawing_bytes


def close(first, second):
    return math.hypot(first[0]-second[0], first[1]-second[1]) < 1e-6


def main():
    document = ezdxf.new('R2010')
    document.header['$INSUNITS'] = 4
    space = document.modelspace()
    arc = space.add_arc((-100, 50), 25, 0, 180, dxfattribs={'extrusion': (0, 0, -1)})
    space.add_line((125, 50), (75, 50))
    space.add_circle((-100, 60), 3, dxfattribs={'extrusion': (0, 0, -1)})
    space.add_mtext('V+30/8/0,0,-1/E0,E0', dxfattribs={'insert': (140, 90)})
    space.add_leader([(100, 75), (140, 90)])
    points = entity_points(arc)
    assert close(points[0], list(arc.start_point)[:2])
    assert close(points[-1], list(arc.end_point)[:2])
    assert close(entity_tangents(arc, points)[0], [0, 1])
    assert close(entity_tangents(arc, points)[1], [0, -1])
    result = import_document(document)
    assert result['report']['parts'] == result['report']['annotations'] == 1
    assert len(result['cases'][0]['contours']) == 2
    assert not result['cases'][0]['warnings']
    assert not result['cases'][0]['cuts'][0].get('error')
    for kind in ('LWPOLYLINE', 'POLYLINE'):
        outline = [(0, 0, 1), (100, 0, 0), (100, 100, 0), (0, 100, 0)]
        if kind == 'LWPOLYLINE':
            entity = space.add_lwpolyline(outline, format='xyb', close=True,
                                         dxfattribs={'extrusion': (0, 0, -1)})
        else:
            entity = space.add_polyline2d([point[:2] for point in outline], close=True,
                                         dxfattribs={'extrusion': (0, 0, -1)})
            entity.vertices[0].dxf.bulge = 1
        sampled = entity_points(entity)
        assert close(sampled[0], [0, 0]) and close(sampled[-1], [0, 0])
        assert min(point[0] for point in sampled) >= -100.000001
        assert max(point[0] for point in sampled) <= .000001
        assert min(point[1] for point in sampled) < -49.8
    if len(sys.argv) > 1:
        path = Path(sys.argv[1])
        direct = read_drawing(path)
        uploaded = read_drawing_bytes(path.read_bytes(), str(path))
        assert direct == uploaded
        assert direct['report']['parts'] == 1
        assert direct['report']['annotations'] == 2
        case = direct['cases'][0]
        assert len(case['contours']) == 1
        assert len(case['contours'][0]['edges']) == 13
        assert len(case['cuts']) == 2 and not case['warnings']
        assert not any(cut.get('error') for cut in case['cuts'])
        assert {cut['annotation']['angle'] for cut in case['cuts']} == {-45, 45}
        assert all(point[0] > 15000 for point in case['contour'])
    print('PASS: OCS arcs, tangents, circles, bulged polylines, closed contour and bevel binding; file/upload parity')


if __name__ == '__main__':
    main()
