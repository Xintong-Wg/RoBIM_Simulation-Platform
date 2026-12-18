# -*- coding: utf-8 -*-
"""解析 DXF 中各图框、零件及其坡口引线标注，输出可导入可视化窗口的 JSON。"""
import argparse
import json

from drawing_import import read_drawing


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('dxf')
    parser.add_argument('out')
    parser.add_argument('--process', default='火焰', choices=['火焰', '等离子'])
    parser.add_argument('--thickness', type=float, default=20)
    args = parser.parse_args()
    result = read_drawing(args.dxf, process=args.process, default_thickness=args.thickness)
    with open(args.out, 'w', encoding='utf-8') as stream:
        json.dump(result, stream, ensure_ascii=False, indent=1)
    print(json.dumps(result['report'], ensure_ascii=False))


if __name__ == '__main__':
    main()
