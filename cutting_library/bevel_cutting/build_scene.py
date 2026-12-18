# -*- coding: utf-8 -*-
"""build_scene.py — 把 features.json + torch.json 注入 HTML 模板，生成特征对照台。"""
import sys
import io
import os
import json
import argparse

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
here = os.path.dirname(os.path.abspath(__file__))


def read(name):
    with io.open(os.path.join(here, name), encoding='utf-8') as f:
        return f.read()


parser = argparse.ArgumentParser(description='构建自包含的坡口工艺可视化页面')
parser.add_argument('--drawing', help='预载 DXF 图纸；省略时使用已解析的 drawing_import.json')
args = parser.parse_args()
datasets = json.loads(read('features.json'))
if args.drawing:
    from drawing_import import read_drawing
    imported = read_drawing(args.drawing)
    with io.open(os.path.join(here, 'drawing_import.json'), 'w', encoding='utf-8') as stream:
        json.dump(imported, stream, ensure_ascii=False, indent=1)
elif os.path.exists(os.path.join(here, 'drawing_import.json')):
    imported = json.loads(read('drawing_import.json'))
else:
    imported = {'cases': [], 'report': None}
datasets = imported['cases'] + datasets
html = read('scene_template.html')
html = html.replace('/*__SOLID_GEOMETRY__*/', read('solid_geometry.js'), 1)
html = html.replace('/*__CUT_SIMULATION__*/', read('cut_simulation.js'), 1)
html = html.replace('/*__PATH_PLANNING__*/', read('path_planning.js'), 1)
html = html.replace('/*__PROCESS_DIAGNOSTICS__*/', read('process_diagnostics.js'), 1)
html = html.replace('/*__COLLISION_GEOMETRY__*/', read('collision_geometry.js'), 1)
html = html.replace('/*__COLLISION_RUNTIME__*/', read('collision_runtime.js'), 1)
html = html.replace('/*__DATASETS__*/null', json.dumps(datasets, ensure_ascii=False).replace('</', '<\\/'), 1)
html = html.replace('/*__TORCH__*/null', read('torch_models.json'), 1)
if '/*__DATASETS__*/' in html or '/*__TORCH__*/' in html:
    raise SystemExit('注入失败：占位符未替换')

out_path = os.path.join(here, 'bevel_cutting_scene.html')
with io.open(out_path, 'w', encoding='utf-8') as f:
    f.write(html)
n = len(datasets)
print('生成: %s (%.1f KB)' % (out_path, os.path.getsize(out_path) / 1024.0))
print('特征件数: %d' % n)
