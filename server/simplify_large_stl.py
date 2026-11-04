import argparse
import gc
import os
import struct
import tempfile
from pathlib import Path

import pymeshlab


def copy_bytes(source, target, count):
    remaining = count
    while remaining:
        block = source.read(min(8 * 1024 * 1024, remaining))
        if not block:
            raise ValueError('STL 文件提前结束')
        target.write(block)
        remaining -= len(block)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('target', type=Path)
    parser.add_argument('--faces', type=int, default=4_000_000)
    parser.add_argument('--chunk-faces', type=int, default=1_000_000)
    args = parser.parse_args()

    with args.source.open('rb') as source:
        header = source.read(84)
        if len(header) != 84:
            raise ValueError('STL 文件头不完整')
        original_faces = struct.unpack_from('<I', header, 80)[0]
        if args.source.stat().st_size != 84 + original_faces * 50:
            raise ValueError('STL 文件长度与三角面数不一致')
        if original_faces <= args.faces:
            raise ValueError('输入网格已低于目标面数，无需分块减面')

        with tempfile.TemporaryDirectory(prefix='mesh-chunks-', dir=args.target.parent) as temporary:
            temporary = Path(temporary)
            chunk_source = temporary / 'source.stl'
            chunk_target = temporary / 'reduced.stl'
            combined = temporary / 'combined.stl'
            total_faces = 0
            processed = 0
            with combined.open('wb+') as output:
                output.write(bytearray(84))
                while processed < original_faces:
                    count = min(args.chunk_faces, original_faces - processed)
                    with chunk_source.open('wb') as chunk:
                        chunk_header = bytearray(84)
                        struct.pack_into('<I', chunk_header, 80, count)
                        chunk.write(chunk_header)
                        copy_bytes(source, chunk, count * 50)

                    mesh_set = pymeshlab.MeshSet()
                    mesh_set.load_new_mesh(str(chunk_source))
                    target_faces = max(4, round(count * args.faces / original_faces))
                    mesh_set.meshing_decimation_quadric_edge_collapse(
                        targetfacenum=target_faces,
                        preserveboundary=True,
                        preservetopology=True,
                    )
                    mesh_set.save_current_mesh(str(chunk_target), binary=True)
                    del mesh_set
                    gc.collect()

                    with chunk_target.open('rb') as reduced:
                        reduced_header = reduced.read(84)
                        reduced_faces = struct.unpack_from('<I', reduced_header, 80)[0]
                        if chunk_target.stat().st_size != 84 + reduced_faces * 50:
                            raise ValueError('减面后的 STL 文件长度不正确')
                        copy_bytes(reduced, output, reduced_faces * 50)
                    total_faces += reduced_faces
                    processed += count
                    chunk_source.unlink()
                    chunk_target.unlink()
                    print(f'{processed}/{original_faces} input faces, {total_faces} output faces', flush=True)

                output.seek(80)
                output.write(struct.pack('<I', total_faces))
            os.replace(combined, args.target)
            print(f'Saved {total_faces} faces to {args.target}', flush=True)


if __name__ == '__main__':
    main()
