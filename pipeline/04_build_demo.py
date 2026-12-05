#!/usr/bin/env python3
"""Build a single self-contained HTML file of the dashboard for sharing by email.

Kontext: Teil der Strategie "ParlStats" (bis 25.10.2026 "Plenum Rückblick") (intern/konzept.md, intern/roadmap.md):
eine reduzierte Demo, um UI und Idee vor der Veröffentlichung zu diskutieren.

Takes web/ (HTML, CSS, JS modules, fonts) and web/data/stats.json, keeps only the
sessions of one calendar year (default: the current one) or one legislative period, and inlines everything: CSS, fonts as data URIs,
the JS modules wrapped in their own scopes, and the data as gzip+base64 (decoded in
the browser via DecompressionStream, see readInline in web/js/data.js).

Usage: python3 pipeline/04_build_demo.py [--year 2026 | --lp 20] [--start "t=year&p=2026"] [--fonts embed|none]
       [--out dist/...html]
With --fonts none the page falls back to system fonts (≈ 100 KB smaller).
"""
from __future__ import annotations

import argparse
import base64
import gzip
import json
import re
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
MODULE_ORDER = ["brand", "share", "tiles", "data", "app"]  # dependency order

DEMO_CSS = """
.demo-impressum { padding-bottom: 32px; }
.demo-impressum summary { cursor: pointer; font-weight: 600; }
/* the legal texts sit in the footer, which "schlicht" fills with the project colour */
.site-foot .demo-impressum :is(summary, h3, p, li, li a, p a) { color: #ffffff; }
.site-foot .demo-impressum :is(p, li) { opacity: 0.9; }
.site-foot .demo-impressum .todo { color: #5c4400; opacity: 1; }
.demo-banner { background: #1f1f1f; color: #fff; font: 500 14px/1.4 'Inter', system-ui, sans-serif;
  padding: 10px 16px; text-align: center; }
.demo-banner strong { font-weight: 700; }
"""


def subset_data(d: dict, lp: int | None = None, year: int | None = None) -> dict:
    """Keep the sessions of one LP or one calendar year; remap session/person indices."""
    ses = d["sessions"]
    keep = [i for i in range(len(ses["date"]))
            if (lp is None or ses["lp"][i] == lp) and (year is None or ses["date"][i][:4] == str(year))]
    if not keep:
        raise SystemExit(f"Keine Sitzungen für {'LP ' + str(lp) if lp else year} in stats.json")
    s_map = {old: new for new, old in enumerate(keep)}
    out = {k: d[k] for k in ("factions", "kinds", "roles", "event_types")}
    out["sessions"] = {k: [v[i] for i in keep] for k, v in d["sessions"].items()}

    facts = {}
    for table in ("speeches", "zwischenfragen", "calls", "faction_events", "seats"):
        cols = d[table]
        rows = [i for i, s in enumerate(cols["s"]) if s in s_map]
        t = {k: [v[i] for i in rows] for k, v in cols.items()}
        t["s"] = [s_map[s] for s in t["s"]]
        facts[table] = t

    used = sorted({p for t in ("speeches", "zwischenfragen", "calls")
                   for p in facts[t]["p"] if p is not None and p >= 0})
    p_map = {old: new for new, old in enumerate(used)}
    out["persons"] = {k: [v[i] for i in used] for k, v in d["persons"].items()}
    for t in ("speeches", "zwischenfragen", "calls"):
        facts[t]["p"] = [p_map.get(p, p) if p is not None and p >= 0 else p for p in facts[t]["p"]]
    out.update(facts)

    meta = dict(d["meta"])
    dates = out["sessions"]["date"]
    meta["coverage"] = {"start": dates[0], "end": min(dates[-1], d["meta"]["coverage"]["end"])}
    meta["lps"] = {str(x): d["meta"]["lps"][str(x)] for x in sorted(set(out["sessions"]["lp"]))}
    meta["demo"] = True
    out["meta"] = meta
    return out


def bundle_js() -> str:
    """Wrap each ES module in a function scope; replace imports/exports by plain bindings."""
    parts = []
    for name in MODULE_ORDER:
        src = (WEB / "js" / f"{name}.js").read_text(encoding="utf-8")
        exports = re.findall(r"^export (?:async )?(?:function|const|let|class) (\w+)", src, re.M)
        src = re.sub(r"^export ", "", src, flags=re.M)
        src = re.sub(r'^import \{([^}]+)\} from "\./(\w+)\.js";',
                     lambda m: f"const {{{m.group(1)}}} = __{m.group(2)};", src, flags=re.M)
        if re.search(r"^import ", src, re.M):
            raise SystemExit(f"Unbehandelter import in {name}.js")
        parts.append(f"const __{name} = (() => {{\n{src}\nreturn {{ {', '.join(exports)} }};\n}})();")
    return "\n".join(parts)


def inline_fonts() -> str:
    css = (WEB / "fonts" / "fonts.css").read_text(encoding="utf-8")

    def data_uri(m: re.Match) -> str:
        b64 = base64.b64encode((WEB / "fonts" / m.group(1)).read_bytes()).decode()
        return f"url(data:font/woff2;base64,{b64})"

    return re.sub(r"url\(([\w.-]+\.woff2)\)", data_uri, css)


def build(lp: int | None, year: int | None, start_view: str, fonts: str, out: Path) -> None:
    d = json.loads((WEB / "data" / "stats.json").read_text(encoding="utf-8"))
    sub = subset_data(d, lp, year)
    raw = json.dumps(sub, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    data_b64 = base64.b64encode(gzip.compress(raw, 9)).decode()

    html = (WEB / "index.html").read_text(encoding="utf-8")
    css = ((inline_fonts() if fonts == "embed" else "")
           + (WEB / "css" / "style.css").read_text(encoding="utf-8") + DEMO_CSS)
    favicon = base64.b64encode((WEB / "favicon.svg").read_bytes()).decode()
    label = f"Kalenderjahr {year}" if year else d["meta"]["lps"][str(lp)]["label"]
    article = "das" if year else "die"
    fmt = lambda iso: ".".join(reversed(iso.split("-")))
    start, end = fmt(sub["meta"]["coverage"]["start"]), fmt(sub["meta"]["coverage"]["end"])

    # the single file cannot link to the legal pages: fold their text into the footer
    def legal(page: str, title: str) -> str:
        html = (WEB / f"{page}.html").read_text(encoding="utf-8")
        body = re.search(rf'<main class="wrap legal" id="{page}">(.*?)</main>', html, re.S).group(1)
        body = re.sub(r"<h2>.*?</h2>", "", body, count=1).replace('href="fonts/OFL.txt"', 'href="https://openfontlicense.org"')
        return f'<details class="wrap legal demo-impressum"><summary>{title}</summary>{body}</details>'

    replacements = [
        # no visitor count in the single-file demo (it is passed around as a file)
        ('  <script>window.goatcounter = { no_onload: true };  // counted in app.js (countView)</script>\n'
         '  <script data-goatcounter="https://parlstats.goatcounter.com/count" async src="https://gc.zgo.at/count.js"></script>\n', ""),
        ('· <a href="impressum.html">Impressum</a> · <a href="datenschutz.html">Datenschutz</a></div>',
         f'</div>\n    {legal("impressum", "Impressum")}\n    {legal("datenschutz", "Datenschutz")}'),
        ('  <link rel="icon" href="favicon.svg" type="image/svg+xml">',
         f'  <link rel="icon" href="data:image/svg+xml;base64,{favicon}" type="image/svg+xml">'),
        ('  <link rel="stylesheet" href="fonts/fonts.css">\n  <link rel="stylesheet" href="css/style.css">',
         f"  <style>\n{css}\n  </style>"),
        ("<title>ParlStats – Statistiken aus dem Parlamentsalltag</title>", "<title>ParlStats – Demo</title>"),
        ("<body>\n", "<body>\n  <div class=\"demo-banner\"><strong>Demo zur Diskussion</strong> · "
                     f"nur {label} ({start} bis {end}) · Zahlen vorläufig</div>\n"),
        ("neue Protokolle kommen laufend hinzu.", f"diese Demo enthält nur {article} {label}."),
        ("ParlStats · unabhängiges Projekt", "ParlStats · Demo · unabhängiges Projekt"),
        ('  <script type="module" src="js/app.js"></script>',
         f'  <script>if (!location.search) history.replaceState(null, "", "?{start_view}");</script>\n'
         f'  <script type="application/octet-stream" id="inline-data">{data_b64}</script>\n'
         f'  <script type="module">\n{bundle_js()}\n  </script>'),
    ]
    for old, new in replacements:
        if old not in html:
            raise SystemExit(f"Platzhalter nicht gefunden in index.html: {old[:60]!r}")
        html = html.replace(old, new)

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")
    n = len(sub["sessions"]["date"])
    print(f"{out}: {out.stat().st_size / 1024:.0f} KB "
          f"(Daten {len(data_b64) / 1024:.0f} KB, {n} Sitzungen, {len(sub['speeches']['s'])} Reden)")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--year", type=int, help="one calendar year (default: the current one)")
    ap.add_argument("--lp", type=int, help="one legislative period instead of a year")
    ap.add_argument("--start", help="initial filter state (query string, e.g. jahr=2026), default: the chosen period")
    ap.add_argument("--fonts", choices=["embed", "none"], default="embed")
    ap.add_argument("--out", type=Path, default=ROOT / "dist" / "parlstats-demo.html")
    args = ap.parse_args()
    if args.lp is None and args.year is None:
        args.year = date.today().year
    start = args.start or (f"jahr={args.year}" if args.year else f"wp={args.lp}")
    build(args.lp, args.year, start, args.fonts, args.out)
