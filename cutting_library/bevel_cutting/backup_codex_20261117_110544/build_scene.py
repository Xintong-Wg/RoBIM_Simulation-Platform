# -*- coding: utf-8 -*-
"""build_scene.py — 把 features.json + torch.json 注入 HTML 模板，生成特征对照台。"""
import sys
import io
import os
import json

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
here = os.path.dirname(os.path.abspath(__file__))


def read(name):
    with io.open(os.path.join(here, name), encoding='utf-8') as f:
        return f.read()


html = read('scene_template.html')
html = html.replace('/*__DATASETS__*/null', read('features.json'), 1)
html = html.replace('/*__TORCH__*/null', read('torch_models.json'), 1)
if '/*__DATASETS__*/' in html or '/*__TORCH__*/' in html:
    raise SystemExit('注入失败：占位符未替换')

out_path = os.path.join(here, 'bevel_cutting_scene.html')
with io.open(out_path, 'w', encoding='utf-8') as f:
    f.write(html)
n = json.loads(read('features.json')).__len__()
print('生成: %s (%.1f KB)' % (out_path, os.path.getsize(out_path) / 1024.0))
print('特征件数: %d' % n)
