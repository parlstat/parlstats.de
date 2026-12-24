"""Checks on the built site (dist/site, make site): stable URLs, link previews, no dead links.

Skipped when the site has not been built. Run with `make test-site` after `make site`.
"""

from __future__ import annotations

import re
from functools import lru_cache

import pytest
from PIL import Image

from conftest import ROOT

SITE_DIR = ROOT / "dist" / "site"
SITE = "https://parlstats.de"

pytestmark = pytest.mark.skipif(not (SITE_DIR / "sitemap.xml").exists(), reason="dist/site fehlt (make site)")


@lru_cache
def pages() -> dict[str, str]:
    """URL path ('jahr/2026/meiste-reden/') -> HTML of every generated page."""
    out = {}
    for f in SITE_DIR.rglob("index.html"):
        rel = f.parent.relative_to(SITE_DIR).as_posix()
        out["" if rel == "." else rel + "/"] = f.read_text(encoding="utf-8")
    return out


def meta(page: str, prop: str) -> str | None:
    m = re.search(rf'<meta (?:property|name)="{re.escape(prop)}" content="([^"]*)"', page)
    return m.group(1) if m else None


def test_site_files():
    for name in ("index.html", "404.html", "robots.txt", "sitemap.xml", "og.png", "kacheln/index.html",
                 "impressum.html", "datenschutz.html", "data/stats.json", "css/pages.css"):
        assert (SITE_DIR / name).exists(), name
    assert (SITE_DIR / "CNAME").read_text().strip() == "parlstats.de"
    assert "Sitemap: https://parlstats.de/sitemap.xml" in (SITE_DIR / "robots.txt").read_text()


def test_sitemap_urls_exist():
    urls = re.findall(r"<loc>([^<]+)</loc>", (SITE_DIR / "sitemap.xml").read_text(encoding="utf-8"))
    assert len(urls) == len(set(urls)) > 1000
    missing = [u for u in urls if u.removeprefix(SITE + "/") not in pages()]
    assert not missing, missing[:5]


def test_expected_paths():
    for path in ("jahr/2026/", "jahr/2026/meiste-reden/", "jahr/2026/meiste-reden/spd/", "wp/21/sitzungstage/",
                 "pj/2025-26/lauteste-fraktion/", "abgeordnete/11003231/",
                 "woche/2026-48/", "woche/2026-48/die-woche/", "woche/2026-48/meiste-reden/", "woche/2021-02/",
                 "gesamt/", "gesamt/laengste-rede/", "gesamt/meiste-reden/spd/", "quiz/"):
        assert path in pages(), path


@pytest.mark.parametrize("kind", ["jahr/", "wp/", "pj/", "woche/", "abgeordnete/"])
def test_link_preview_tags(kind):
    checked = 0
    for path, page in pages().items():
        if not path.startswith(kind) or (kind != "abgeordnete/" and path.count("/") < 3):  # skip period overviews
            continue
        url = f"{SITE}/{path}"
        assert f'<link rel="canonical" href="{url}">' in page, path
        assert meta(page, "og:url") == url
        assert meta(page, "og:image") == f"{url}kachel.png"
        assert meta(page, "twitter:card") == "summary_large_image"
        assert meta(page, "og:title") and meta(page, "og:description"), path
        assert (SITE_DIR / path / "kachel.png").exists(), path
        checked += 1
    assert checked > 50


def test_preview_images_have_og_size():
    for path in ("og.png", "quiz/vorschau.png", "jahr/2026/vorschau.png", "wp/21/vorschau.png", "gesamt/vorschau.png",
                 "jahr/2026/meiste-reden/kachel.png", "abgeordnete/11003231/kachel.png"):
        with Image.open(SITE_DIR / path) as im:
            assert im.size == (1200, 630), path


def test_every_preview_image_exists():
    """og:image of every page points to a file; overviews and the quiz do not share the start page's image."""
    for path, page in pages().items():
        image = meta(page, "og:image")
        assert image and (SITE_DIR / image.removeprefix(SITE + "/")).is_file(), f"/{path}: {image}"
        if path not in ("", "kacheln/"):
            assert image != f"{SITE}/og.png", path
    assert meta(pages()["jahr/2026/"], "og:image") == f"{SITE}/jahr/2026/vorschau.png"
    assert not list(SITE_DIR.glob("_preview*")), "Reste der Vorschaubild-Erzeugung"


def test_no_dead_internal_links():
    dead = set()
    for path, page in pages().items():
        for href in re.findall(r'(?:href|src)="(/[^"#]*)', page):
            target = href.split("?")[0].lstrip("/")          # /?wp=21 = dashboard (index.html)
            if target == "" or target in pages():
                continue
            if not (SITE_DIR / target).is_file():
                dead.add(f"{path} -> {href}")
    assert not dead, sorted(dead)[:10]


def test_dashboard_links_use_query():
    page = (SITE_DIR / "jahr" / "2026" / "meiste-woerter" / "spd" / "index.html").read_text(encoding="utf-8")
    assert 'href="/?jahr=2026&amp;f=spd&amp;m=meiste-woerter#speakers"' in page
    assert not any('href="/#' in p for p in pages().values())


def test_404_is_not_indexed():
    assert 'name="robots" content="noindex"' in (SITE_DIR / "404.html").read_text(encoding="utf-8")


def test_assets_are_versioned():
    """CSS/JS carry ?v=<hash> (cache busting after updates), also the imports between modules."""
    index = (SITE_DIR / "index.html").read_text(encoding="utf-8")
    m = re.search(r'src="js/app\.js\?v=(\w+)"', index)
    assert m, "app.js ohne Versionskennung"
    app = (SITE_DIR / "js" / "app.js").read_text(encoding="utf-8")
    assert f'from "./tiles.js?v={m.group(1)}"' in app
    page = (SITE_DIR / "jahr" / "2026" / "meiste-reden" / "index.html").read_text(encoding="utf-8")
    assert f'href="/css/pages.css?v={m.group(1)}"' in page and f'src="/js/share-page.js?v={m.group(1)}"' in page


GOATCOUNTER = '<script data-goatcounter="https://parlstats.goatcounter.com/count" async src="https://gc.zgo.at/count.js">'


def test_visitor_count_on_every_page():
    """GoatCounter on all pages (datenschutz.html, section 5); the dashboard counts itself."""
    for path, page in pages().items():
        assert GOATCOUNTER in page, f"Zählskript fehlt: /{path}"
    index = (SITE_DIR / "index.html").read_text(encoding="utf-8")
    assert "window.goatcounter = { no_onload: true }" in index
    for name in ("impressum.html", "datenschutz.html", "404.html"):
        assert GOATCOUNTER in (SITE_DIR / name).read_text(encoding="utf-8"), name


def test_feedback_and_error_report():
    page = pages()["jahr/2026/meiste-reden/"]
    assert 'href="mailto:kontakt@parlstats.de">Feedback</a>' in page
    m = re.search(r'<p class="tile-report">Fehler gefunden\? <a href="(mailto:[^"]+)">', page)
    assert m, "Link „Kachel melden“ fehlt"
    assert m.group(1).startswith("mailto:kontakt@parlstats.de?subject=Fehler%20in%20Kachel")
    assert "meiste-reden" in m.group(1)


TILE_PAGE = re.compile(r"^(jahr|wp|pj)/[^/]+/[a-z0-9-]+/([a-z0-9-]+/)?$")


def test_tile_pages_lead_back_and_on():
    """Every tile page: way back to the period overview, previous/next, dashboard at the right section."""
    tile_pages = {p: h for p, h in pages().items() if TILE_PAGE.match(p) and 'class="tile-figure"' in h}
    assert len(tile_pages) > 1000
    for path, page in tile_pages.items():
        pager = re.search(r'<nav class="pager"[^>]*>(.*?)</nav>', page, re.S)
        assert pager, f"{path}: keine Blätter-Navigation"
        links = re.findall(r'<a class="btn"(?: rel="(prev|next)")? href="/([^"]*)"', pager.group(1))
        assert [rel for rel, _ in links] == ["prev", "", "next"], f"{path}: {links}"
        period = "/".join(path.split("/")[:2]) + "/"
        assert links[1][1] == period, f"{path}: Übersicht führt nach {links[1][1]}"
        for _, target in links:
            assert target in pages(), f"{path}: {target} fehlt"
        assert re.search(r'<nav class="crumbs"[^>]*><a href="/">Start</a>', page), f"{path}: Pfad fehlt"
        dash = re.search(r'<a class="btn primary" href="/(\?[^"]*)">Im Dashboard ansehen</a>', page)
        assert dash and re.search(r"#(speakers|plenum|factions)$", dash.group(1)), f"{path}: {dash and dash.group(1)}"


def test_week_pages():
    """Sitting weeks: one page per week with the week tile, no per-faction pages, listed in the overview."""
    weeks = [p for p in pages() if re.fullmatch(r"woche/\d{4}-\d\d/", p)]
    assert len(weeks) > 150
    for w in weeks:
        assert f"{w}die-woche/" in pages(), w
    assert not [p for p in pages() if re.fullmatch(r"woche/[^/]+/[^/]+/[^/]+/", p)], "Fraktionsseiten für Wochen"
    page = pages()["woche/2026-48/die-woche/"]
    assert "Sitzungswoche 24.–27.11.2026" in page
    assert 'href="/?woche=2026-48#week"' in page, "Dashboard-Link zur Wochenübersicht"
    overview = pages()["kacheln/"]
    assert "Sitzungswochen" in overview and 'href="/woche/2026-48/"' in overview


def test_no_day_pages():
    """Sitting days exist only in the dashboard (too many for static pages)."""
    assert not [p for p in pages() if p.startswith("tag/")]
    assert 'href="/gesamt/"' in pages()["kacheln/"]
