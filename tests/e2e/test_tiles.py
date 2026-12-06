"""Tile check: every tile of every period (all factions) and every MdB tile, in all formats.

Runs the dashboard's check mode (?export=check, web/js/app.js runCheck) in headless Chromium.
A tile has to read as a complete statement without the page (intern/marke.md, „Kacheltexte“):
period in the sentence, the counted sessions with dates and the source in the foot line,
no invalid values, and nothing cut off (headline/explanation over three lines, list without room).

Run: python3 -m pytest tests/e2e -q   (make test-e2e)
"""

from __future__ import annotations

import html
import json
import re
import subprocess

from test_smoke import BROWSER, base_url, pytestmark  # noqa: F401  (fixture and skip marker)


def test_all_tiles_complete(base_url):
    r = subprocess.run([BROWSER, "--no-sandbox", "--headless", "--disable-gpu", "--host-resolver-rules=MAP gc.zgo.at ~NOTFOUND",
                        "--virtual-time-budget=600000", "--dump-dom", base_url + "?export=check"],
                       capture_output=True, text=True, timeout=600)
    m = re.search(r'<pre id="export-out">(.*?)</pre>', r.stdout, re.S)
    assert m, "Prüfmodus lieferte keine Ausgabe"
    out = json.loads(html.unescape(m.group(1)))
    assert out["tiles"] > 1000, out["tiles"]
    issues = [f'{i["where"]} · {i["tile"]}: {i["msg"]}' for i in out["issues"]]
    assert not issues, f"{len(issues)} unvollständige Kacheln:\n" + "\n".join(issues[:40])
