"""Local static server for previewing web/ and dist/site.

Sends Cache-Control: no-store so the browser always shows the current build
(plain `python3 -m http.server` lets browsers cache old JS/CSS).

Usage: python3 tools/devserver.py PORT ROOT [HOST]
HOST defaults to 127.0.0.1; use 0.0.0.0 to open the preview to the local network.
"""
import functools
import http.server
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    port, root = int(sys.argv[1]), sys.argv[2]
    host = sys.argv[3] if len(sys.argv) > 3 else "127.0.0.1"
    handler = functools.partial(NoCacheHandler, directory=root)
    print(f"{root} → http://{host}:{port}/", flush=True)
    http.server.ThreadingHTTPServer((host, port), handler).serve_forever()


if __name__ == "__main__":
    main()
