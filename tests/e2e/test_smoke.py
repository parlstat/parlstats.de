"""Browser smoke test: render the dashboard for many filter combinations in headless
Chromium and check for JavaScript errors and broken output (NaN, undefined, empty lists).

Uses the Chromium headless shell of a Playwright installation (or CHROME_BIN) via its
command line (--dump-dom), so no Python browser driver is needed. Starts its own static
server on a free port. Skipped when no browser is found.

Run: python3 -m pytest tests/e2e -q   (make test-e2e)
"""

from __future__ import annotations

import glob
import html
import json
import os
import re
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
BROWSER = os.environ.get("CHROME_BIN") or next(iter(sorted(glob.glob(os.path.expanduser(
    "~/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell")))), None)
pytestmark = pytest.mark.skipif(not BROWSER, reason="kein Headless-Chromium gefunden (CHROME_BIN setzen)")

BROKEN = re.compile(r"\bNaN\b|\bundefined\b|\bInfinity\b|\[object |\bnull\b")


@pytest.fixture(scope="module")
def base_url():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    proc = subprocess.Popen([sys.executable, "-m", "http.server", str(port), "-b", "127.0.0.1", "-d", str(ROOT / "web")],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    url = f"http://127.0.0.1:{port}/"
    for _ in range(50):
        try:
            urllib.request.urlopen(url, timeout=1)
            break
        except OSError:
            time.sleep(0.1)
    yield url
    proc.terminate()


def render(url: str, width: int = 1280) -> tuple[str, list[str]]:
    """Return (DOM after scripts ran, console messages)."""
    # the visitor count script (gc.zgo.at) is not loaded in tests: no external requests
    r = subprocess.run([BROWSER, "--no-sandbox", "--headless", "--enable-logging=stderr", "--v=0",
                        "--host-resolver-rules=MAP gc.zgo.at ~NOTFOUND",
                        "--virtual-time-budget=15000", f"--window-size={width},2000", "--dump-dom", url],
                       capture_output=True, text=True, timeout=120)
    console = [line for line in r.stderr.splitlines() if ":CONSOLE" in line]
    return r.stdout, console


def visible_text(dom: str) -> str:
    dom = re.sub(r"<(script|style)\b.*?</\1>", " ", dom, flags=re.S)
    return re.sub(r"<[^>]+>", " ", dom)


OVERVIEW = [
    "",
    "?wp=19", "?wp=20", "?wp=21",
    "?pj=2017-18", "?pj=2024-25",
    "?jahr=2017", "?jahr=2024", "?jahr=2026",
    "?jahr=2024&f=bsw",
    "?jahr=2022&f=cdu-csu&reg=0",  # CDU/CSU without government
    "?wp=21&f=fraktionslos",
    "?wp=20&m=laengste-reden-im-schnitt", "?wp=20&m=kuerzeste-rede", "?wp=20&m=unbekannt", "?wp=20&m=meister-beifall",
    "?jahr=9999",                  # unknown period falls back to the latest
    "#t=year&p=2024",              # pre-v1 hash links are ignored (latest period)
]


@pytest.mark.parametrize("query", OVERVIEW)
def test_overview_renders_without_errors(base_url, query):
    dom, console = render(base_url + query)
    assert not console, "\n".join(console)
    text = visible_text(dom)
    bad = BROKEN.findall(text)
    assert not bad, f"kaputte Werte im Text: {set(bad)}"
    assert dom.count('class="kpi"') >= 6
    assert len(re.findall(r'<ol class="ranking" id="speaker-ranking">(.*?)</ol>', dom, re.S)[0]) > 100
    assert dom.count('class="bs-row"') >= 3, "Berliner Stunde leer"
    persons = re.search(r'<ul class="person-list" id="person-list">(.*?)</ul>', dom, re.S).group(1)
    # e.g. only 3 fraktionslose MdB in LP 21; without faction filter there are hundreds
    assert persons.count("<li") >= (1 if "&f=" in query else 100)


@pytest.mark.parametrize("query, name", [
    ("?wp=21&id=11004424", "Michael Thews"),
    ("?jahr=2024&id=11003753", "Klaus Ernst"),
    ("?jahr=2018&id=11004424", "Michael Thews"),
])
def test_profile_renders(base_url, query, name):
    dom, console = render(base_url + query)
    assert not console, "\n".join(console)
    assert 'class="view-profile"' in dom or "view-profile" in re.search(r"<body[^>]*>", dom).group(0)
    profile = re.search(r'<section id="profile"[^>]*>(.*?)</section>', dom, re.S).group(1)
    assert name in profile
    assert not BROKEN.findall(visible_text(profile))
    assert profile.count('class="pm-card"') == 7


def test_unknown_profile_shows_message(base_url):
    dom, console = render(base_url + "?wp=21&id=1")
    assert not console, "\n".join(console)
    assert "nicht enthalten" in dom


@pytest.mark.parametrize("fmt", ["square", "story", "wide"])
def test_gallery_renders_all_tiles(base_url, fmt):
    dom, console = render(base_url + f"?jahr=2024&gallery={fmt}")
    assert not console, "\n".join(console)
    assert dom.count("<canvas") >= 20


def test_brand_in_header(base_url):
    dom, console = render(base_url + "?jahr=2024")
    assert not console, "\n".join(console)
    assert re.search(r'<span class="brand-mark" id="brand-mark"><svg class="mark"', dom), "Bildmarke fehlt"
    assert "ParlStats" in re.search(r"<title>(.*?)</title>", dom).group(1)


def test_single_theme_without_switches(base_url):
    """Theme fixed 04.12.2026: Schlicht in Nachtblau, no style or colour picker; "Bunt" removed."""
    dom, console = render(base_url + "?wp=21")
    assert not console, "\n".join(console)
    assert "data-style" not in dom and "theme-schlicht" not in dom
    assert "style-switch" not in dom and "brand-switch" not in dom


def test_legal_pages_reachable(base_url):
    dom, console = render(base_url)
    assert '<a href="impressum.html">Impressum</a>' in dom, "Impressum-Link fehlt in der Fußzeile"
    page = urllib.request.urlopen(base_url + "impressum.html", timeout=5).read().decode()
    assert "kontakt@parlstats.de" in page and "§ 5" in page
    assert '<a href="datenschutz.html">Datenschutz</a>' in dom, "Datenschutz-Link fehlt in der Fußzeile"
    page = urllib.request.urlopen(base_url + "datenschutz.html", timeout=5).read().decode()
    assert "kontakt@parlstats.de" in page and "Art. 77" in page


def test_legal_pages_complete():
    """Release gate: no placeholders left in Impressum and Datenschutz (marked class="todo")."""
    for name in ("impressum", "datenschutz"):
        page = (ROOT / "web" / f"{name}.html").read_text(encoding="utf-8")
        if 'class="todo"' in page:
            pytest.xfail(f"{name}.html enthält noch Platzhalter – vor dem Livegang ersetzen")


def test_mobile_width(base_url):
    dom, console = render(base_url + "?jahr=2024", width=390)
    assert not console, "\n".join(console)
    assert not BROKEN.findall(visible_text(dom))


# --- stable URLs (intern/veroeffentlichung.md) ---------------------------------------------------

@pytest.mark.parametrize("query, label", [
    ("?pj=2025-26&f=gruene&m=meiste-zwischenrufe", "Parlamentsjahr 2025/26 · GRÜNE"),
    ("?jahr=2024&f=unbekannt", "Kalenderjahr 2024"),                 # unknown faction = all
    ("?jahr=2024&f=4", "Kalenderjahr 2024"),                         # faction index (pre-v1) = all
])
def test_url_parameters(base_url, query, label):
    dom, console = render(base_url + query)
    assert not console, "\n".join(console)
    assert label in visible_text(dom)
    assert "· GRÜNE" in visible_text(dom) or "f=gruene" not in query


def test_internal_links_use_query(base_url):
    """Profile links and the share fallback use ?…, never #… (state must reach a server)."""
    dom, console = render(base_url + "?jahr=2024&f=spd&m=meiste-woerter")
    assert not console, "\n".join(console)
    links = re.findall(r'<a href="(\?[^"]*)"', dom)
    assert any("id=" in h for h in links), "keine Profil-Links"
    assert all(h.startswith("?jahr=2024&amp;f=spd&amp;m=meiste-woerter") for h in links if "id=" in h), links[:3]
    assert 'href="#t=' not in dom


def export_json(base_url, query):
    dom, console = render(f"{base_url}?{query}")
    assert not console, "\n".join(console)
    m = re.search(r'<pre id="export-out">(.*?)</pre>', dom, re.S)
    assert m, "kein Export"
    return json.loads(html.unescape(m.group(1)))


def test_export_index_lists_periods(base_url):
    idx = export_json(base_url, "export=index")
    paths = {p["path"] for p in idx["periods"]}
    assert {"wp/21/", "jahr/2026/", "pj/2025-26/"} <= paths
    assert [f["slug"] for f in idx["factions"]][:2] == ["cdu-csu", "spd"]


def test_export_period_paths(base_url):
    out = export_json(base_url, "export=period&type=year&key=2024")
    paths = [x["path"] for x in out["entries"]]
    assert len(paths) == len(set(paths)) and all(p.startswith("jahr/2024/") for p in paths)
    assert "jahr/2024/meiste-reden/" in paths and "jahr/2024/meiste-reden/spd/" in paths
    assert "jahr/2024/lauteste-fraktion/" in paths and "jahr/2024/lauteste-fraktion/spd/" not in paths
    assert all(x["png"].startswith("data:image/png") for x in out["entries"])
    # figures for the preview image of the period overview
    summary = out["summary"]
    assert summary["path"] == "jahr/2024/" and len(summary["days"]) > 50
    assert all(summary[k] > 0 for k in ("reden", "words", "calls"))


def test_feedback_links(base_url):
    dom, console = render(base_url + "?jahr=2026")
    assert not console, "\n".join(console)
    assert '<a href="mailto:kontakt@parlstats.de">Feedback</a>' in dom
    assert 'id="tile-report"' in dom
