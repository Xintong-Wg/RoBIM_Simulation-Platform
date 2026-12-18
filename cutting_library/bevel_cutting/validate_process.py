import json
import math
from pathlib import Path
import re

import ezdxf

from bevel_lib import CutConfig, LineSeg, build_toolpath
from drawing_import import (bevel_interval, import_document, parse_bevel,
                            read_drawing, read_drawing_bytes)
from process_geometry import flame_direction, make_edge_cut


ROOT = Path(__file__).resolve().parent


def validate_case(case):
    thickness = case['meta']['thickness']
    for cut in case['cuts']:
        if cut.get('error'):
            assert not any(move['cmd'] in ('PIERCE', 'LEAD', 'CUT') for move in cut['moves'])
            continue
        for move in cut['moves']:
            assert all(math.isfinite(value) for value in move['to'])
            assert abs(sum(value*value for value in move['axis'])-1) < 1e-6
            assert move['axis'][2] < 0
            if move['cmd'] in ('PIERCE', 'LEAD', 'CUT'):
                predicted = [move['to'][index]+move['ray_length']*move['axis'][index] for index in range(3)]
                assert max(abs(predicted[index]-move['impact'][index]) for index in range(3)) < 1e-5
                if not move.get('generated_exit_extension'):
                    assert -thickness-.001 <= move['impact'][2] <= .001
            if move['cmd'] == 'PIERCE' and 'ray_check' in move:
                check = move['ray_check']
                assert check['hit'], (case['name'], check)
                assert check['ray_len'] <= 15 + 1e-5, (case['name'], check)
                if not check['ok']:
                    assert cut['pierce_strategy'] in ('下沉起弧', '切线起弧'), (case['name'], check)


def main():
    drawing = ROOT/'drawing_import.json'
    imported = json.loads(drawing.read_text(encoding='utf-8'))
    source = imported['report']['source']
    direct = read_drawing(source)
    uploaded = read_drawing_bytes(Path(source).read_bytes(), source)
    assert direct['report']['parts'] == uploaded['report']['parts'] == 11
    assert direct['report']['annotations'] == uploaded['report']['annotations'] == 17
    assert not direct['report']['warnings'] and not uploaded['report']['warnings']
    assert all(not case['warnings'] for case in direct['cases'])
    for case in direct['cases']:
        assert case['meta']['thickness'] == 11
        validate_case(case)
        assert all(not cut.get('error') for cut in case['cuts'])
    synthetic = ezdxf.new('R2010')
    synthetic.header['$INSUNITS'] = 4
    space = synthetic.modelspace()
    space.add_lwpolyline([(0,0),(200,0),(200,150),(0,150)],close=True)
    space.add_circle((80,70),20)
    space.add_text('TEST/20*150*200/0/Q235B',dxfattribs={'insert':(0,180)})
    space.add_mtext('V+30/8/0,0,-1/E0,E0',dxfattribs={'insert':(120,70)})
    space.add_leader([(100,70),(120,70)])
    nested = import_document(synthetic)
    assert len(nested['cases']) == 1
    assert len(nested['cases'][0]['contours']) == 2
    assert nested['cases'][0]['contours'][1]['hole']
    assert nested['cases'][0]['cuts'][0]['hole']
    validate_case(nested['cases'][0])
    for position in ('0,0,-1','0,-1,0','-1,0,0'):
        assert bevel_interval(parse_bevel('[V+30/8/'+position+'/E0,E10]'),100) == (0,100)
    assert bevel_interval(parse_bevel('V-45/8/10,50,-1/E-1,E0'),100) == (10,60)
    for side in ('left','right'):
        first = flame_direction((1,0),45,'正坡',side)
        second = flame_direction((-1,0),45,'正坡','right' if side=='left' else 'left')
        assert max(abs(first[index]-second[index]) for index in range(3)) < 1e-8
    cfg = CutConfig(thickness=60,bevel_angle=45)
    sinking = make_edge_cut([(0,0),(-190,110)],cfg,(1,0),(-.866,.5),30,60,60,strategy='下沉起弧')
    pierce = sinking['moves'][2]
    assert pierce['impact'][2] == -60
    assert all(move['impact'][2] <= 0 for move in sinking['moves'] if move['cmd']=='LEAD')
    assert sinking['moves'][3]['impact'][2] > pierce['impact'][2]
    tangent = make_edge_cut([(0,0),(200,0)],CutConfig(slope='反坡',thickness=20,bevel_height=8),(.173648,-.984808),(0,1),100,strategy='切线起弧')
    assert abs(tangent['moves'][2]['axis'][0]) > .01
    assert all(abs(move['to'][2]-tangent['moves'][2]['to'][2]) < 1e-5 for move in tangent['moves'] if move['cmd']=='LEAD')
    extended = make_edge_cut([(0,0),(200,0)],CutConfig(slope='反坡',thickness=20,bevel_height=8,arc_exit_extension=5),(1,0),(0,1),90,end_alpha=90)
    cut_points = [move['impact'] for move in extended['moves'] if move['cmd']=='CUT']
    assert abs(cut_points[-1][0] - 205) < 1e-6
    assert extended['moves'][-2]['cmd'] == 'ARC_OFF'
    assert extended['moves'][-2]['impact'][0] == cut_points[-1][0]
    excessive = make_edge_cut([(0,0),(200,0)],CutConfig(slope='反坡',thickness=20,bevel_height=8),(.5,-.866),(0,1),120,strategy='切线起弧')
    assert excessive['pierce_strategy'] == '切线起弧'
    assert excessive['moves'][2]['ray_length'] <= 15
    reverse_land = make_edge_cut([(0,0),(200,0)],CutConfig(slope='反坡',thickness=20,bevel_height=8),(1,0),(1,0),90)
    assert all(move['impact'][2] == -12 for move in reverse_land['moves'] if move['cmd']=='CUT' and not move.get('sever_phase'))
    reverse_sink = make_edge_cut([(0,0),(200,0)],CutConfig(slope='反坡',thickness=20,bevel_height=8),(.5,-.866),(0,1),150,strategy='下沉起弧')
    assert reverse_sink['moves'][2]['impact'][2] == -20
    yin_endpoint = make_edge_cut([(0,0),(200,0)],CutConfig(slope='正坡',thickness=20,bevel_height=8),
                                  (0,-1),(0,1),250,outer=[(-500,-500),(500,-500),(500,500),(-500,500)],end_alpha=250)
    assert yin_endpoint['endpoint_rules']['extension']['start_reason'] == 'yin_corner'
    assert yin_endpoint['endpoint_rules']['extension']['end_reason'] == 'yin_corner'
    assert yin_endpoint['endpoint_rules']['exit_extension'] == 0
    half_open = make_edge_cut([(0,0),(200,0)],CutConfig(slope='正坡',thickness=20,bevel_height=8),(1,0),(1,0),180)
    assert any(move.get('sever_phase') == 'entry' for move in half_open['moves'])
    assert any(move.get('sever_phase') == 'exit' for move in half_open['moves'])
    segments = [LineSeg((-200,0),(0,0)),LineSeg((0,0),(-190,110))]
    before = [(segment.p0,segment.p1) for segment in segments]
    build_toolpath(segments,cfg)
    assert before == [(segment.p0,segment.p1) for segment in segments]
    for case in json.loads((ROOT/'features.json').read_text(encoding='utf-8')):
        validate_case(case)
    corner_regression = json.loads((ROOT/'solid_regression.json').read_text(encoding='utf-8'))['cases'][0]
    assert len(corner_regression['cuts']) == 4
    assert not any(cut.get('error') for cut in corner_regression['cuts'])
    validate_case(corner_regression)
    script = re.search(r'<script type="module">(.*?)</script>',(ROOT/'scene_template.html').read_text(encoding='utf-8'),re.S).group(1)
    script = script.replace('/*__SOLID_GEOMETRY__*/', (ROOT/'solid_geometry.js').read_text(encoding='utf-8'))
    script = script.replace('/*__CUT_SIMULATION__*/', (ROOT/'cut_simulation.js').read_text(encoding='utf-8'))
    for marker, filename in [('PATH_PLANNING', 'path_planning.js'), ('COLLISION_GEOMETRY', 'collision_geometry.js'), ('COLLISION_RUNTIME', 'collision_runtime.js')]:
        script = script.replace('/*__' + marker + '__*/', (ROOT/filename).read_text(encoding='utf-8'))
    (ROOT/'scene_check.mjs').write_text(script,encoding='utf-8')
    print('PASS: 11 frames / 11 parts / 17 annotations; upload parity; holes; bevel signs; sink/tangent; immutable geometry; explicit axis rays')


if __name__ == '__main__':
    main()
