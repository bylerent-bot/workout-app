#!/usr/bin/env python3
"""Local-only preview. Never exposes private coaching files or directory listings."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlsplit, unquote
import argparse
import os

ROOT = Path(__file__).resolve().parent.parent
ALLOWED = {'/', '/index.html', '/app.js', '/boot.js', '/legacy.css', '/styles.css',
           '/manifest.json', '/sw.js', '/icon.png', '/icon-180.png', '/icon-512.png'}

class PreviewHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        if '..' in path or not (path in ALLOWED or path.startswith(('/game/', '/assets/', '/data/'))):
            self.send_error(404)
            return
        super().do_GET()

    def list_directory(self, path):
        self.send_error(404)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    args = parser.parse_args()
    os.chdir(ROOT)
    print(f'Preview: http://127.0.0.1:{args.port}', flush=True)
    ThreadingHTTPServer(('127.0.0.1', args.port), PreviewHandler).serve_forever()
