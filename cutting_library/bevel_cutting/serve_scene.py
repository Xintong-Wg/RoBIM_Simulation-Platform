import argparse
import json
import os
import threading
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

from drawing_import import read_drawing_bytes


ROOT = os.path.dirname(os.path.abspath(__file__))


class SceneHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def do_POST(self):
        if urlparse(self.path).path != '/api/import-dxf':
            self.send_error(404)
            return
        origin = self.headers.get('Origin')
        if origin and origin != 'http://' + self.headers.get('Host', ''):
            self.send_error(403)
            return
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if size <= 0 or size > 25 * 1024 * 1024:
                raise ValueError('图纸不能为空且不得大于 25MB')
            name = os.path.basename(unquote(self.headers.get('X-Filename', 'uploaded.dxf')).replace('\\', '/'))
            if not name.lower().endswith('.dxf'):
                raise ValueError('请选择 DXF 图纸')
            data = self.rfile.read(size)
            result = read_drawing_bytes(data, name)
            payload = json.dumps(result, ensure_ascii=False).encode('utf-8')
            self.send_response(200)
        except Exception as error:
            payload = json.dumps({'error': str(error)}, ensure_ascii=False).encode('utf-8')
            self.send_response(400)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(payload)


def main():
    parser = argparse.ArgumentParser(description='本机坡口工艺查看器与 DXF 导入服务')
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--no-browser', action='store_true')
    args = parser.parse_args()
    server = ThreadingHTTPServer(('127.0.0.1', args.port), SceneHandler)
    address = 'http://127.0.0.1:%d/bevel_cutting_scene.html' % server.server_address[1]
    print(address, flush=True)
    if not args.no_browser:
        threading.Timer(.5, lambda: webbrowser.open(address)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
