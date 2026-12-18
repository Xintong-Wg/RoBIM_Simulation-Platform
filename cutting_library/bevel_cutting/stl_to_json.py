# -*- coding: utf-8 -*-
"""stl_to_json.py — 解析火焰/等离子割炬 STL，导出 JSON 网格供 Three.js 使用。
TCP 默认 = 模型原点(0,0,0)，出焰方向默认 = -Z（可在场景中手动校正）。"""
import struct
import os
import sys
import io
import json

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
here = os.path.dirname(os.path.abspath(__file__))

MODELS = [
    ('flame', '火焰割炬 火焰tool',
     r'D:/大界/workshop/精度验证/火焰tool.stl'),
    ('plasma', '等离子割炬 等离子tool',
     r'D:/大界/workshop/精度验证/等离子tool.stl'),
]


def read_stl(path):
    with open(path, 'rb') as f:
        data = f.read()
    if data[:5].lower() == b'solid' and b'facet' in data[:512].lower():
        verts = []
        for line in data.decode('utf-8', 'ignore').splitlines():
            s = line.strip()
            if s.startswith('vertex'):
                verts.extend(float(x) for x in s.split()[1:4])
        return verts, len(verts) // 9
    nt = struct.unpack('<I', data[80:84])[0]
    verts = []
    off = 84
    for _ in range(nt):
        v = struct.unpack('<12f', data[off:off + 48])[3:12]
        verts.extend(v)
        off += 50
    return verts, nt


# 自动识别的 TCP/方向（analyze_torch.py 产物）：枪尖端面中心 + 出焰方向
tcp_path = os.path.join(here, 'torch_tcp.json')
TCP = {}
if os.path.exists(tcp_path):
    with io.open(tcp_path, encoding='utf-8') as f:
        TCP = json.load(f)

out = {}
for key, name, path in MODELS:
    verts, nt = read_stl(path)
    xs = verts[0::3]; ys = verts[1::3]; zs = verts[2::3]
    auto = TCP.get(key, {})
    out[key] = {
        'name': name,
        'source': path,
        'tris': nt,
        'positions': [round(v, 3) for v in verts],
        'tcp': auto.get('tcp', [0.0, 0.0, 0.0]),
        'direction': auto.get('dir', [0.0, 0.0, -1.0]),
        'tcp_convention': 'TCP=枪尖端面中心(自动识别)，direction=出焰方向',
        'bbox': {'x': [round(min(xs), 1), round(max(xs), 1)],
                 'y': [round(min(ys), 1), round(max(ys), 1)],
                 'z': [round(min(zs), 1), round(max(zs), 1)]},
    }
    print('%s: tris=%d  TCP=%s dir=%s' % (name, nt, out[key]['tcp'], out[key]['direction']))

out_path = os.path.join(here, 'torch_models.json')
with io.open(out_path, 'w', encoding='utf-8') as f:
    f.write(json.dumps(out, ensure_ascii=False))
print('输出: %s (%.1f KB)' % (out_path, os.path.getsize(out_path) / 1024.0))
