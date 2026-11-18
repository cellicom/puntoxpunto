"""Local server for the game: like `python3 -m http.server`, but tells the browser not to cache,
so an updated engine is always the one that runs.   python3 serve.py [port]"""
import http.server
import os
import sys


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    os.chdir(os.path.dirname(os.path.abspath(__file__)))
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    print(f"Punto per Punto: http://localhost:{port}/")
    http.server.ThreadingHTTPServer(("", port), NoCache).serve_forever()
