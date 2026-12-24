"""07_build_site.py — build the publishable site with stable, shareable URLs.

Context: Part of the strategy "Veröffentlichung v1 mit stabilen URLs", described in
intern/veroeffentlichung.md (Paket 2/3, Block C). Link-preview crawlers do not run
JavaScript and GitHub Pages serves the same index.html for every dashboard URL (?jahr=2026…),
so every tile gets a static page with its own preview image:

  /jahr/2026/                      period overview (also /wp/21/, /pj/2026-27/, /woche/2026-48/)
  /jahr/2026/meiste-reden/         tile page, og:image = kachel.png (1200×630)
  /jahr/2026/meiste-reden/spd/     speaker ranking within one faction
  /abgeordnete/<id>/               person tile, latest legislative period with activity
  /kacheln/                        list of all periods
  /quiz/                           holiday estimation quiz (static, from web/quiz/)

The tiles are rendered by the dashboard itself (web/js/app.js, ?export=…) in headless
Chromium, so pages and the share dialog always show the same picture. Paths come from the
same function the share dialog uses (tilePath in app.js).

Start page, period overviews (vorschau.png) and the quiz have no tile; their preview images are
HTML templates (pipeline/previews/) photographed by the same browser.

Input:  web/ (incl. web/data/stats.json), pipeline/previews/
Output: dist/site/ = web/ + generated pages, CNAME, robots.txt, sitemap.xml, 404.html, og.png

Requires a headless Chromium (CHROME_BIN or Playwright's chrome-headless-shell) and Pillow.
Usage: python3 pipeline/07_build_site.py [--jobs 4] [--only-periods year:2026,lp:21] [--no-persons]
"""

from __future__ import annotations

import argparse
import base64
import functools
import glob
import html
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
OUT = ROOT / "dist" / "site"
PREVIEWS = ROOT / "pipeline" / "previews"
SITE = "https://parlstats.de"
DOMAIN = "parlstats.de"
CONTACT = "kontakt@parlstats.de"   # feedback and error reports (also web/js/share.js, impressum)
PERSON_CHUNKS = 8
TYPE_ORDER = {"all": 0, "year": 1, "lp": 2, "parl_year": 3, "week": 4}   # sitting days: dashboard only
TYPE_LABEL = {"all": "Gesamt", "week": "Sitzungswochen", "year": "Kalenderjahre", "lp": "Wahlperioden", "parl_year": "Parlamentsjahre"}
WEEK_BATCH = 25   # sitting weeks per headless export (about 200 weeks, one browser start each would be slow)
e = functools.partial(html.escape, quote=True)


# --- headless export -------------------------------------------------------------------------

def find_browser() -> str:
    if os.environ.get("CHROME_BIN"):
        return os.environ["CHROME_BIN"]
    hits = sorted(glob.glob(os.path.expanduser(
        "~/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell")))
    for name in ("chromium", "chromium-browser", "google-chrome"):
        if not hits and shutil.which(name):
            hits = [shutil.which(name)]
    if not hits:
        raise SystemExit("Kein Headless-Chromium gefunden (CHROME_BIN setzen)")
    return hits[-1]


def serve(directory: Path) -> tuple[ThreadingHTTPServer, str]:
    class Quiet(SimpleHTTPRequestHandler):
        def __init__(self, *a, **kw):
            super().__init__(*a, directory=str(directory), **kw)

        def log_message(self, *a):
            pass
    srv = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}"


def export(browser: str, base: str, query: str) -> dict:
    r = subprocess.run([browser, "--no-sandbox", "--headless", "--disable-gpu", "--virtual-time-budget=120000",
                        "--window-size=1280,1000", "--dump-dom", f"{base}/?{query}"],
                       capture_output=True, text=True, timeout=600)
    m = re.search(r'<pre id="export-out">(.*?)</pre>', r.stdout, re.S)
    if not m:
        raise RuntimeError(f"Export {query} fehlgeschlagen: {r.stderr[-800:]}")
    return json.loads(html.unescape(m.group(1)))


def write_png_job(job: tuple[str, Path]) -> None:
    write_png(*job)


def write_png(data_url: str, path: Path) -> None:
    """Palette PNG (128 colours): about a quarter of the canvas PNG, text stays sharp."""
    im = Image.open(io.BytesIO(base64.b64decode(data_url.split(",", 1)[1]))).convert("RGB")
    path.parent.mkdir(parents=True, exist_ok=True)
    im.quantize(colors=128, method=Image.Quantize.MEDIANCUT).save(path, optimize=True)


# --- preview images without a tile (start page, period overviews, quiz) -----------------------------

def fill(template: str, values: dict[str, str]) -> str:
    page = (PREVIEWS / template).read_text(encoding="utf-8")
    page = re.sub(r"<!--.*?-->", "", page, flags=re.S)
    return re.sub(r"\{\{(\w+)\}\}", lambda m: values[m.group(1)], page)


def compact(v: int) -> str:
    """German short form: 9.876, 12,3 Mio."""
    return f"{v / 1e6:.1f} Mio.".replace(".", ",", 1) if v >= 1e6 else f"{v:,}".replace(",", ".")


def skyline(days: list[int], columns: int = 100, width: int = 1200, height: int = 190) -> str:
    """Words per sitting day as an SVG path of bars; long periods are averaged into columns."""
    k = min(columns, len(days))
    cols = [days[i * len(days) // k:(i + 1) * len(days) // k] for i in range(k)]
    values = [sum(c) / len(c) for c in cols]
    top, step = max(values), width / k
    gap = min(3, step * 0.25)
    return "".join(f"M{i * step:.1f} {height}v{-height * v / top:.1f}h{step - gap:.1f}V{height}z" for i, v in enumerate(values))


def overview_preview(summary: dict, label: str, home: bool) -> str:
    title = "Wer redet am meisten, wer ruft dazwischen?<br>Der Bundestag in Zahlen." if home else e(label)
    figures = [("Reden", summary["reden"]), ("Zwischenrufe", summary["calls"]), ("gesprochene Wörter", summary["words"])]
    return fill("overview.html", {
        "CLASS": "home" if home else "period", "TITLE": title, "SKYLINE": skyline(summary["days"]),
        "FIGURES": "".join(f"<div><b>{compact(v)}</b><span>{name}</span></div>" for name, v in figures)})


def screenshot(browser: str, base: str, page: str, path: Path) -> None:
    """Photograph a 1200×630 page. The window is taller and the image cropped, because headless
    Chrome counts its toolbar into the window size (chrome-headless-shell does not)."""
    with tempfile.TemporaryDirectory(dir=OUT, prefix="_preview") as tmp:   # inside OUT: same server, /fonts and /brand
        (Path(tmp) / "index.html").write_text(page, encoding="utf-8")
        shot = Path(tmp) / "shot.png"
        r = subprocess.run([browser, "--no-sandbox", "--headless", "--disable-gpu", "--hide-scrollbars",
                            "--force-device-scale-factor=1", "--virtual-time-budget=10000", "--window-size=1200,900",
                            f"--screenshot={shot}", f"{base}/{Path(tmp).name}/"], capture_output=True, text=True, timeout=120)
        if not shot.exists():
            raise RuntimeError(f"Vorschaubild {path} fehlgeschlagen: {r.stderr[-800:]}")
        path.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(shot) as im:
            im.convert("RGB").crop((0, 0, 1200, 630)).quantize(colors=256, method=Image.Quantize.MEDIANCUT).save(path, optimize=True)


# --- page templates ------------------------------------------------------------------------------

def head(title: str, desc: str, url: str, image: str, alt: str) -> str:
    return f"""<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{e(title)}</title>
  <meta name="description" content="{e(desc)}">
  <link rel="canonical" href="{e(url)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="ParlStats">
  <meta property="og:locale" content="de_DE">
  <meta property="og:title" content="{e(title.removesuffix(' · ParlStats'))}">
  <meta property="og:description" content="{e(desc)}">
  <meta property="og:url" content="{e(url)}">
  <meta property="og:image" content="{e(image)}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="{e(alt)}">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/fonts/fonts.css">
  <link rel="stylesheet" href="/css/style.css">
  <link rel="stylesheet" href="/css/pages.css">
  <script data-goatcounter="https://parlstats.goatcounter.com/count" async src="https://gc.zgo.at/count.js"></script>
</head>
<body>
  <header class="hero hero-slim">
    <div class="wrap">
      <a class="home-link" href="/"><img src="/brand/parlstats-logo-negativ.svg" alt="ParlStats – zur Startseite" width="260"></a>
    </div>
  </header>
"""


def foot(meta: dict) -> str:
    credit = " · ".join(s["credit"] for s in meta["sources"])
    d = meta["generated"][:10].split("-")
    return f"""  <footer class="site-foot">
    <div class="wrap">ParlStats · unabhängiges Projekt, kein Angebot des Deutschen Bundestages · Daten: {e(credit)} ·
      Datenstand {d[2]}.{d[1]}.{d[0]} · <a href="/kacheln/">Alle Kacheln</a> · <a href="mailto:{CONTACT}">Feedback</a> · <a href="/impressum.html">Impressum</a> · <a href="/datenschutz.html">Datenschutz</a></div>
  </footer>
</body>
</html>
"""


def report_link(t: dict, period: dict, url: str) -> str:
    """mailto link for error reports, with tile, period and link already filled in."""
    subject = f"Fehler in Kachel: {t['title']} ({period['label']})"
    body = f"Kachel: {t['id']}\nZeitraum: {period['label']}\nLink: {url}\n\nWas stimmt nicht?\n"
    href = f"mailto:{CONTACT}?subject={quote(subject)}&body={quote(body)}"
    return f'<p class="tile-report">Fehler gefunden? <a href="{e(href)}">Kachel melden</a></p>'


def share_button(t: dict, label: str) -> str:
    """Icon-only share button, filled and shown by /js/share-page.js (hidden without JavaScript)."""
    return (f'<button type="button" class="btn icon" id="page-share" hidden aria-label="{e(label)}" title="Teilen" '
            f'data-text="{e(t["caption"])}"></button><script type="module" src="/js/share-page.js"></script>')


def alt_text(t: dict) -> str:
    # the tile read as one statement, like the share text (without hashtags)
    return t["caption"]


def grid(tiles: list[dict], current: str | None = None) -> str:
    items = []
    for t in tiles:
        cur = ' aria-current="page"' if t["path"] == current else ""
        label = t["title"] + (f" ({t['faction']})" if t.get("faction") else "")
        items.append(f'<li><a href="/{e(t["path"])}"{cur}><img src="/{e(t["path"])}kachel.png" width="1200" height="630" '
                     f'loading="lazy" alt=""><span>{e(label)}</span></a></li>')
    return f'<ul class="tile-grid">{"".join(items)}</ul>'


# dashboard section of a tile (web/index.html), so "Im Dashboard ansehen" lands next to it
SECTION = {"speakers": "speakers", "plenum": "plenum", "factions": "factions", "week": "week"}


def pager(group: list[dict], i: int, period: dict, label: str) -> str:
    """Previous / overview / next: leaf through the tiles of a period without the browser's back button."""
    prv, nxt = group[(i - 1) % len(group)], group[(i + 1) % len(group)]
    return (f'<nav class="pager" aria-label="Kacheln blättern">'
            f'<a class="btn" rel="prev" href="/{e(prv["path"])}">← Vorherige</a>'
            f'<a class="btn" href="/{e(period["path"])}">{e(label)}</a>'
            f'<a class="btn" rel="next" href="/{e(nxt["path"])}">Nächste →</a></nav>')


def tile_page(t: dict, group: list[dict], period: dict, meta: dict) -> str:
    url = f"{SITE}/{t['path']}"
    i = next(k for k, x in enumerate(group) if x["path"] == t["path"])
    dash = t["dash"] + (f"#{SECTION[t['scope']]}" if t.get("scope") in SECTION else "")
    crumbs = f'<a href="/">Start</a> › <a href="/{e(period["path"])}">{e(period["label"])}</a>'
    if t.get("faction"):
        crumbs += f' › {e(t["faction"])}'
    note = f'<p class="note">{e(period["note"])}</p>' if period.get("note") else ""
    more = f"Mehr aus {period['label']}" + (f" ({t['faction']})" if t.get("faction") else "")
    title = t["title"] + (f" ({t['faction']})" if t.get("faction") else "")
    return head(f"{title} – {period['label']} · ParlStats", t["caption"], url, f"{url}kachel.png", alt_text(t)) + f"""
  <main class="wrap page">
    <nav class="crumbs" aria-label="Pfad">{crumbs}</nav>
    <h1>{e(title)}</h1>
    <p class="kick">{e(period['label'])}</p>
    <figure class="tile-figure"><img src="kachel.png" width="1200" height="630" alt="{e(alt_text(t))}"></figure>
    <p class="tile-caption">{e(t['caption'])}</p>
    {note}
    <p class="actions">{share_button(t, "Diese Kachel teilen")}<a class="btn primary" href="/{e(dash)}">Im Dashboard ansehen</a></p>
    <p class="tile-status" id="page-status" role="status" aria-live="polite"></p>
    {pager(group, i, period, "Alle Kacheln")}
    {report_link(t, period, url)}
    <h2>{e(more)}</h2>
    {grid(group, t['path'])}
  </main>
""" + foot(meta)


def period_page(period: dict, base: list[dict], by_faction: dict, factions: list[dict], meta: dict) -> str:
    url = f"{SITE}/{period['path']}"
    # weeks: the week tile; everything else has its own overview image (overview_preview)
    image = f"{SITE}/{base[0]['path']}kachel.png" if period["type"] == "week" else f"{url}vorschau.png"
    note = f'<p class="note">{e(period["note"])}</p>' if period.get("note") else ""
    dash = "?" + period["path"].strip("/").replace("/", "=")          # wp/21/ -> ?wp=21
    fac = []
    for f in factions:
        tiles = by_faction.get(f["slug"], [])
        if tiles:
            links = "".join(f'<li><a href="/{e(t["path"])}">{e(t["title"])}</a></li>' for t in tiles)
            fac.append(f'<h3>{e(f["name"])}</h3><ul class="link-list">{links}</ul>')
    desc = f"Statistiken zum Bundestagsplenum, {period['label']}: Reden, Zwischenrufe, Sitzungstage und Fraktionen als teilbare Kacheln."
    by_fac = f'<h2>Ranglisten je Fraktion</h2>\n    <div class="period-groups">{"".join(fac)}</div>' if fac else ""
    return head(f"{period['label']} · ParlStats", desc, url, image,
                f"Kacheln {period['label']}") + f"""
  <main class="wrap page">
    <nav class="crumbs" aria-label="Pfad"><a href="/">Start</a> › <a href="/kacheln/">Alle Kacheln</a></nav>
    <h1>{e(period['label'])}</h1>
    <p class="kick">Alle Kacheln</p>
    {note}
    <p class="actions"><a class="btn primary" href="/{e(dash)}">Im Dashboard ansehen</a></p>
    {grid(base)}
    {by_fac}
  </main>
""" + foot(meta)


def person_page(t: dict, period: dict, meta: dict) -> str:
    url = f"{SITE}/{t['path']}"
    title = f"{t['name']} im Plenum – {period['label']} · ParlStats"
    return head(title, t["caption"], url, f"{url}kachel.png", alt_text(t)) + f"""
  <main class="wrap page">
    <nav class="crumbs" aria-label="Pfad"><a href="/">Start</a> › <a href="/{e(period['path'])}">{e(period['label'])}</a> › Abgeordnete</nav>
    <h1>{e(t['name'])}</h1>
    <p class="kick">{e(' · '.join(x for x in (t.get('factionName'), period['label']) if x))}</p>
    <figure class="tile-figure"><img src="kachel.png" width="1200" height="630" alt="{e(alt_text(t))}"></figure>
    <p class="tile-caption">{e(t['caption'])}</p>
    <p class="actions">{share_button(t, "Steckbrief teilen")}<a class="btn primary" href="/{e(t['dash'])}">Steckbrief im Dashboard</a>
      <a class="btn" href="/{e(period['path'])}">Alle Kacheln {e(period['label'])}</a></p>
    <p class="tile-status" id="page-status" role="status" aria-live="polite"></p>
  </main>
""" + foot(meta)


def overview_page(periods: list[dict], meta: dict) -> str:
    groups = []
    for typ in sorted(TYPE_LABEL, key=TYPE_ORDER.get):
        ps = sorted((p for p in periods if p["type"] == typ), key=lambda p: p["first"], reverse=True)
        link = lambda p: f'<li><a href="/{e(p["path"])}">{e(p["label"] if typ in ("lp", "all") else p["short"])}</a></li>'
        if typ == "week":   # about 200 weeks: one line per year
            years: dict[str, list[dict]] = {}
            for p in ps:
                years.setdefault(p["key"][:4], []).append(p)
            rows = "".join(f'<h4>{y}</h4><ul class="link-list">{"".join(link(p) for p in w)}</ul>' for y, w in years.items())
            groups.append(f'<h3>{TYPE_LABEL[typ]}</h3>{rows}')
        else:
            groups.append(f'<h3>{TYPE_LABEL[typ]}</h3><ul class="link-list">{"".join(link(p) for p in ps)}</ul>')
    return head("Alle Kacheln · ParlStats", "Alle Zeiträume mit teilbaren Kacheln zum Bundestagsplenum.",
                f"{SITE}/kacheln/", f"{SITE}/og.png", "ParlStats – Statistiken aus dem Parlamentsalltag") + f"""
  <main class="wrap page">
    <nav class="crumbs" aria-label="Pfad"><a href="/">Start</a></nav>
    <h1>Alle Kacheln</h1>
    <p class="kick">nach Zeitraum</p>
    <div class="period-groups">{''.join(groups)}</div>
  </main>
""" + foot(meta)


def not_found_page(meta: dict) -> str:
    return head("Seite nicht gefunden · ParlStats", "Diese Seite gibt es nicht (mehr).", f"{SITE}/", f"{SITE}/og.png",
                "ParlStats").replace('<link rel="canonical"', '<meta name="robots" content="noindex">\n  <link rel="canonical"').replace(
        '  <script data-goatcounter', '  <script>window.goatcounter = { path: () => "/404" + location.pathname };</script>\n  <script data-goatcounter') + """
  <main class="wrap page">
    <h1>Seite nicht gefunden</h1>
    <p class="tile-caption">Diese Adresse gibt es nicht. Vielleicht hilft die Übersicht weiter.</p>
    <p class="actions"><a class="btn primary" href="/">Zur Startseite</a> <a class="btn" href="/kacheln/">Alle Kacheln</a></p>
  </main>
""" + foot(meta)


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


# --- build ---------------------------------------------------------------------------------------

ASSET_REF = re.compile(r'((?:href|src)="(?:/|\./)?(?:css|js)/[\w.-]+\.(?:css|js))"')
JS_IMPORT = re.compile(r'(from "\./[\w-]+\.js)"')


def version_assets(out: Path) -> None:
    """Append ?v=<content hash> to every CSS/JS reference, including the imports between the
    modules. GitHub Pages caches files for 10 minutes; without this a browser can mix old and
    new modules right after an update."""
    import hashlib
    files = sorted([*out.glob("js/*.js"), *out.glob("css/*.css")])
    v = hashlib.sha256(b"".join(f.read_bytes() for f in files)).hexdigest()[:10]
    for f in out.glob("js/*.js"):
        f.write_text(JS_IMPORT.sub(rf'\1?v={v}"', f.read_text(encoding="utf-8")), encoding="utf-8")
    for f in out.rglob("*.html"):
        src = f.read_text(encoding="utf-8")
        new = ASSET_REF.sub(rf'\1?v={v}"', src)
        if new != src:
            f.write_text(new, encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--jobs", type=int, default=4)
    ap.add_argument("--only-periods", default="", help="e.g. year:2026,lp:21 (for quick checks)")
    ap.add_argument("--no-persons", action="store_true")
    args = ap.parse_args()

    if OUT.exists():
        shutil.rmtree(OUT)
    shutil.copytree(WEB, OUT)
    browser = find_browser()
    srv, base = serve(OUT)
    try:
        idx = export(browser, base, "export=index")
        periods = idx["periods"]
        if args.only_periods:
            wanted = {tuple(x.split(":")) for x in args.only_periods.split(",")}
            periods = [p for p in periods if (p["type"], p["key"]) in wanted]
        jobs = [f"export=period&type={p['type']}&key={p['key']}" for p in periods if p["type"] != "week"]
        weeks = [p["key"] for p in periods if p["type"] == "week"]
        jobs += [f"export=period&type=week&key={','.join(weeks[i:i + WEEK_BATCH])}" for i in range(0, len(weeks), WEEK_BATCH)]
        if not args.no_persons:
            jobs += [f"export=persons&chunk={i}&of={PERSON_CHUNKS}" for i in range(PERSON_CHUNKS)]
        with ThreadPoolExecutor(args.jobs) as pool:
            results = list(pool.map(lambda q: export(browser, base, q), jobs))
            labels = {p["path"]: p["label"] for p in periods}
            summaries = [r["summary"] for r in results if r.get("summary")]
            shots = [(overview_preview(s, labels[s["path"]], False), OUT / s["path"] / "vorschau.png") for s in summaries]
            # start page: the whole data set, also when only some periods are built
            whole = next(p for p in idx["periods"] if p["type"] == "all")
            total = next((s for s in summaries if s["path"] == whole["path"]), None) \
                or export(browser, base, f"export=period&type=all&key={whole['key']}")["summary"]
            year = max(p["key"] for p in idx["periods"] if p["type"] == "year")   # as in quiz.js: newest calendar year
            shots += [(overview_preview(total, whole["label"], True), OUT / "og.png"),
                      (fill("quiz.html", {"YEAR": year}), OUT / "quiz" / "vorschau.png")]
            list(pool.map(lambda s: screenshot(browser, base, *s), shots))
    finally:
        srv.shutdown()

    meta = idx["meta"]
    by_period = {p["path"]: p for p in idx["periods"]}
    entries = [x for r in results for x in r["entries"]]
    paths = [x["path"] for x in entries]
    dup = {p for p in paths if paths.count(p) > 1} if len(paths) != len(set(paths)) else set()
    if dup or any(p is None for p in paths):
        raise SystemExit(f"Seitenpfade fehlerhaft: doppelt {sorted(dup)[:5]}, ohne Pfad {paths.count(None)}")

    pngs = [(x["png"], OUT / x["path"] / "kachel.png") for x in entries]
    with ProcessPoolExecutor(os.cpu_count()) as pool:
        list(pool.map(write_png_job, pngs, chunksize=16))

    urls = [f"{SITE}/", f"{SITE}/kacheln/", f"{SITE}/quiz/"]   # quiz/ comes from web/ as it is
    tiles = [x for x in entries if x["scope"] != "person"]
    for p in periods:
        here = [x for x in tiles if x["period"]["path"] == p["path"]]
        base_tiles = [x for x in here if not x["factionSlug"]]
        by_faction: dict[str, list[dict]] = {}
        for x in here:
            if x["factionSlug"]:
                by_faction.setdefault(x["factionSlug"], []).append(x)
        for x in base_tiles:
            write(OUT / x["path"] / "index.html", tile_page(x, base_tiles, p, meta))
        for group in by_faction.values():
            for x in group:
                write(OUT / x["path"] / "index.html", tile_page(x, group, p, meta))
        write(OUT / p["path"] / "index.html", period_page(p, base_tiles, by_faction, idx["factions"], meta))
        urls += [f"{SITE}/{p['path']}"] + [f"{SITE}/{x['path']}" for x in here]
    for x in entries:
        if x["scope"] == "person":
            write(OUT / x["path"] / "index.html", person_page(x, by_period[x["period"]["path"]], meta))
            urls.append(f"{SITE}/{x['path']}")

    write(OUT / "kacheln" / "index.html", overview_page(idx["periods"], meta))
    write(OUT / "404.html", not_found_page(meta))
    write(OUT / "CNAME", DOMAIN + "\n")
    write(OUT / "robots.txt", f"User-agent: *\nAllow: /\nSitemap: {SITE}/sitemap.xml\n")
    lastmod = meta["generated"][:10]
    write(OUT / "sitemap.xml", '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
          + "".join(f"  <url><loc>{e(u)}</loc><lastmod>{lastmod}</lastmod></url>\n" for u in urls) + "</urlset>\n")
    version_assets(OUT)
    # the site generator only builds the publishable copy; never leave dev/test files in it
    size = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file()) / 1e6
    print(f"{len(periods)} Zeiträume, {len(tiles)} Kachelseiten, {len(entries) - len(tiles)} Abgeordnetenseiten, "
          f"{len(urls)} URLs in der Sitemap → {OUT.relative_to(ROOT)} ({size:.0f} MB)")


if __name__ == "__main__":
    main()
