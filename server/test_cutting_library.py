import io
import math
import json
from pathlib import Path
import unittest

import ezdxf
from cutting_library.bevel_cutting import read_drawing_bytes
from cutting_library.bevel_cutting.bevel_lib import CutConfig, pierce_strategy
from cutting_library.bevel_cutting.process_geometry import make_edge_cut


def drawing_bytes(bevel=False, title=False, holes=False):
    doc = ezdxf.new('R2010')
    doc.units = 4
    model = doc.modelspace()
    model.add_lwpolyline([(0, 0), (100, 0), (100, 60), (0, 60)], close=True)
    if holes:
        model.add_circle((30, 30), 8)
    if title:
        model.add_lwpolyline([(-30, -40), (140, -40), (140, 100), (-30, 100)], close=True)
        model.add_text('PART/12*100*60/1/Q235', dxfattribs={'insert': (10, 80)})
    if bevel:
        model.add_text('V+30/5/0,-1,0/E0,E0', dxfattribs={'insert': (50, -25)})
        model.add_leader([(50, 0), (50, -25)])
    stream = io.StringIO()
    doc.write(stream)
    return stream.getvalue().encode('utf-8')


class CuttingLibraryTests(unittest.TestCase):
    def test_reverse_obtuse_entry_uses_130_degrees_for_both_processes(self):
        for process in ('火焰', '等离子'):
            for height in (5, 60):
                for alpha in (90.01, 100, 120, 129, 129.999, 130, 130.001, 150, 179.9):
                    with self.subTest(process=process, height=height, alpha=alpha):
                        cfg = CutConfig(slope='反坡', process=process, thickness=80, bevel_height=height)
                        expected = '切线起弧' if alpha < 130 else '下沉起弧'
                        decision = pierce_strategy(alpha, cfg.slope, process, cfg.bevel_width)
                        self.assertEqual(decision['strategy'], expected)
                        turn = math.radians(180-alpha)
                        cut = make_edge_cut([(0, 0), (300, 0)], cfg,
                                            (math.cos(turn), -math.sin(turn)), (0, 1), alpha, end_alpha=90)
                        self.assertEqual(cut['pierce_strategy'], expected)
                        pierce = cut['moves'][2]
                        self.assertLessEqual(pierce['ray_length'], 15)
                        if alpha < 130:
                            self.assertAlmostEqual(pierce['impact'][2], -(80-height))
                            self.assertGreater(abs(pierce['axis'][0]), 0)
                            leads = [move for move in cut['moves'] if move['cmd'] == 'LEAD']
                            gaps = [move['to'][2]-move['impact'][2] for move in [pierce]+leads]
                            self.assertTrue(all(b >= a-1e-7 for a, b in zip(gaps, gaps[1:])))
                            self.assertAlmostEqual(gaps[-1], cfg.cut_standoff)
                        else:
                            depth = -(80-height)-pierce['impact'][2]
                            self.assertGreater(depth, 0)
                            self.assertLessEqual(depth, height)
                            self.assertLessEqual(abs(pierce['impact'][0]), 60.0001)
                            self.assertAlmostEqual(pierce['impact'][1], depth)
                            self.assertAlmostEqual(pierce['impact'][0]*-math.sin(turn)-pierce['impact'][1]*math.cos(turn), 0)

    def test_dunjiao_first_knife_ignites_at_first_valid_transition_and_exits_on_side(self):
        source = json.loads((Path(__file__).resolve().parent.parent/'test/fixtures/cutting-dunjiao.json').read_text(encoding='utf-8'))
        contour = source['contours'][0]
        edge, previous, following = [contour['edges'][index] for index in (1, 0, 2)]
        cfg = CutConfig(slope='反坡', thickness=30, bevel_height=25, material_side='right')
        cut = make_edge_cut(edge['points'], cfg, previous['tangents'][-1], following['tangents'][0],
                            159.8230071388116, end_alpha=161.01653291867527,
                            outer=contour['points'], side_boundary=previous['points'], end_side_boundary=following['points'])
        pierce = next(move for move in cut['moves'] if move['cmd'] == 'PIERCE')
        expected = [3887.102267235121, -2750.342089895164, -16.875]
        for actual, value in zip(pierce['to'], expected):
            self.assertAlmostEqual(actual, value)
        self.assertTrue(pierce['ray_check']['ok'], pierce['ray_check'])
        for neighbor, moves in ((previous, [pierce]+[move for move in cut['moves'] if move['cmd']=='LEAD']),
                                (following, [move for move in cut['moves'] if move.get('sever_phase')=='exit'])):
            a, b = neighbor['points']
            for move in moves:
                x, y = move['impact'][:2]
                self.assertAlmostEqual((x-a[0])*(b[1]-a[1])-(y-a[1])*(b[0]-a[0]), 0, places=6)
                self.assertAlmostEqual(y-edge['points'][0][1], -move['impact'][2]-5)
            heights = [move['impact'][2] for move in moves]
            if neighbor is following:
                self.assertTrue(all(b < a for a, b in zip(heights, heights[1:])))
        approach = next(move for move in cut['moves'] if move['cmd']=='DESCEND')
        arc_off = next(move for move in cut['moves'] if move['cmd']=='ARC_OFF')
        retract = next(move for move in cut['moves'] if move['cmd']=='RETRACT')
        for safe, active in ((approach, pierce), (retract, arc_off)):
            self.assertAlmostEqual(math.dist(safe['to'], active['to']), 200)
            for index in range(3):
                self.assertAlmostEqual(safe['to'][index]-active['to'][index], -200*active['axis'][index])

    def test_short_chamfer_sink_starts_at_side_junction_above_bottom(self):
        for side, mirror in (('left', 1), ('right', -1)):
            for bevel_angle in (30, 45, 60):
                for chamfer in (5, 30):
                    with self.subTest(side=side, bevel_angle=bevel_angle, chamfer=chamfer):
                        cfg = CutConfig(slope='反坡', thickness=40, bevel_height=20,
                                        bevel_angle=bevel_angle, material_side=side)
                        outer = [(-chamfer, mirror*chamfer), (0, 0), (200, 0),
                                 (200, mirror*100), (-chamfer, mirror*100)]
                        cut = make_edge_cut([(0, 0), (200, 0)], cfg,
                                            (2**-.5, -mirror*2**-.5), (0, mirror), 135,
                                            outer=outer, end_alpha=90)
                        pierce = cut['moves'][2]
                        depth = min(20, chamfer/math.tan(math.radians(bevel_angle)))
                        expected_width = depth*math.tan(math.radians(bevel_angle))
                        self.assertAlmostEqual(pierce['impact'][0], -expected_width)
                        self.assertAlmostEqual(pierce['impact'][1], mirror*expected_width)
                        self.assertAlmostEqual(pierce['impact'][2], -20-depth)
                        self.assertTrue(pierce['ray_check']['ok'], pierce['ray_check'])
                        for move in cut['moves']:
                            if move['cmd'] == 'LEAD':
                                self.assertGreaterEqual(move['impact'][2], pierce['impact'][2])
                                self.assertGreaterEqual(move['impact'][0], -chamfer-1e-7)

    def test_short_chamfer_dxf_import_limits_entry_and_exit_to_junctions(self):
        doc = ezdxf.new('R2010')
        doc.units = 4
        model = doc.modelspace()
        polygon = [(-5, 5), (0, 0), (200, 0), (205, 5), (205, 100), (-5, 100)]
        for first, second in zip(polygon, polygon[1:]+polygon[:1]):
            model.add_line(first, second)
        model.add_text('V-45/20/0,-1,0/E0,E0', dxfattribs={'insert': (100, -25)})
        model.add_leader([(100, 0), (100, -25)])
        stream = io.StringIO()
        doc.write(stream)
        result = read_drawing_bytes(stream.getvalue().encode('utf-8'), 'short-chamfer.dxf', default_thickness=40)
        cut = result['cases'][0]['cuts'][0]
        self.assertEqual(cut['pierce_strategy'], '下沉起弧')
        pierce = next(move for move in cut['moves'] if move['cmd'] == 'PIERCE')
        self.assertAlmostEqual(pierce['impact'][2], -25)
        self.assertAlmostEqual(pierce['impact'][1], 5)
        self.assertTrue(pierce['ray_check']['ok'])
        exit_moves = [move for move in cut['moves'] if move.get('sever_phase') == 'exit']
        self.assertAlmostEqual(exit_moves[-1]['impact'][2], -25)
        self.assertAlmostEqual(exit_moves[-1]['impact'][1], 5)

    def test_annotation_title_and_hole_are_parsed_by_library(self):
        result = read_drawing_bytes(drawing_bytes(bevel=True, title=True, holes=True), 'part.dxf', default_thickness=8)
        part = result['cases'][0]
        self.assertEqual(part['meta']['thickness'], 12)
        self.assertEqual(part['meta']['thickness_source'], 'drawing')
        self.assertEqual(result['report']['annotations'], 1)
        self.assertEqual(part['cuts'][0]['annotation']['angle'], 30)
        self.assertEqual(part['cuts'][0]['annotation']['height'], 5)
        self.assertTrue(any(c['hole'] for c in part['contours']))
        self.assertTrue(any(move['cmd'] == 'PIERCE' for move in part['cuts'][0]['moves']))

    def test_default_thickness_and_units(self):
        result = read_drawing_bytes(drawing_bytes(), default_thickness=8)
        self.assertEqual(result['cases'][0]['meta']['thickness'], 8)
        self.assertEqual(result['cases'][0]['meta']['thickness_source'], 'input')
        thicker = read_drawing_bytes(drawing_bytes(), default_thickness=25)
        self.assertEqual(thicker['cases'][0]['meta']['thickness'], 25)
        doc = ezdxf.new()
        doc.units = 1
        stream = io.StringIO()
        doc.write(stream)
        with self.assertRaisesRegex(ValueError, '毫米'):
            read_drawing_bytes(stream.getvalue().encode())

if __name__ == '__main__':
    unittest.main()
