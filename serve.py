#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Serveur local de développement, limité aux ressources de www/."""
import functools
import http.server
import os
from pathlib import Path
import webbrowser

PORT = 5173
ROOT = Path(__file__).resolve().parent / "www"


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".wasm": "application/wasm",
        ".webmanifest": "application/manifest+json",
    }

    def send_head(self):
        if self.headers.get("Host") not in {f"localhost:{PORT}", f"127.0.0.1:{PORT}"}:
            self.send_error(403)
            return None
        return super().send_head()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    handler = functools.partial(Handler, directory=str(ROOT))
    with http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler) as server:
        url = f"http://localhost:{PORT}"
        print(f"Marelle · {url} (Ctrl+C pour quitter)")
        if not os.environ.get("MARELLE_NO_BROWSER"):
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
