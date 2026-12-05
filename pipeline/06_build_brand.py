#!/usr/bin/env python3
"""Build the ParlStats brand assets: picture mark (sketched plenum), wordmark, lockups.

Kontext: Teil der Strategie "Marke für v1", beschrieben in intern/marke.md.

The picture mark is a croquis of the plenary hall: three rows of seats as loose,
hand-drawn arcs, broken by two aisles and turned diagonally upwards (from 9 to
5 o'clock), with a second, searching line beside each stroke. Every stroke is a filled outline with
tapering, slightly uneven width, generated from seeded noise so the drawing is
reproducible. The wordmark is set in Source Serif 4 (OFL) and converted to outlines
with HarfBuzz shaping (kerning), so the logo files need no font.

Writes:
  web/brand/parlstats-mark.svg, -mark-negativ.svg    picture mark
  web/brand/parlstats-logo.svg, -logo-negativ.svg    mark + wordmark + claim
  web/brand/parlstats-wordmark.svg                   wordmark only
  web/brand/parlstats-logo-nachtblau.svg, -avatar-nachtblau.svg   in the project colour
  web/favicon.svg                                    small mark, follows dark mode
  web/js/brand.js                                    path data for the page and the tiles

Requires fonttools + uharfbuzz (.venv). Usage: .venv/bin/python pipeline/06_build_brand.py
"""
from __future__ import annotations

import io
import math
import random
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "fonts-src"
OUT = ROOT / "web" / "brand"

NAME = "ParlStats"
DOMAIN = "ParlStats.de"  # wordmark on the tiles
CLAIM = "Statistiken aus dem Parlamentsalltag"
INK, PAPER = "#161616", "#ffffff"
# project colour drafts (intern/marke.md): no party uses them, same depth as each other
BRAND_COLOURS = {"nachtblau": "#1e2463"}  # project colour, chosen 04.12.2026 (intern/marke.md)
SEED = 1949  # first session of the Bundestag

# --- sketched strokes ---------------------------------------------------------------------


def noise(rng: random.Random, octaves: int = 3):
    """Smooth 1-D noise on t in [0, 1]: a few sines with random phases, roughly in [-1, 1]."""
    waves = [(k + rng.random(), rng.uniform(0, 2 * math.pi), 1 / (k + 1)) for k in range(1, octaves + 1)]
    norm = sum(a for _, _, a in waves)
    return lambda t: sum(a * math.sin(2 * math.pi * f * t + ph) for f, ph, a in waves) / norm


def catmull(points: list[tuple[float, float]]) -> str:
    """Closed-free smooth path through points (Catmull-Rom as cubic Béziers), no 'M'."""
    out = []
    for i in range(len(points) - 1):
        p0 = points[max(i - 1, 0)]
        p1, p2 = points[i], points[i + 1]
        p3 = points[min(i + 2, len(points) - 1)]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6)
        out.append(f"C{c1[0]:.1f} {c1[1]:.1f} {c2[0]:.1f} {c2[1]:.1f} {p2[0]:.1f} {p2[1]:.1f}")
    return "".join(out)


def stroke(centre, width: float, rng: random.Random, tip: float = 0.08,
           wobble: float = 0.0, press_var: float = 0.12) -> str:
    """Outline of a tapered pen stroke along centre(t) -> (x, y), t in [0, 1].

    width is the full width at the thickest point; the ends taper to tip*width, the
    width breathes with noise (pressure) and the line drifts sideways by `wobble`.
    """
    press, drift = noise(rng, 2), noise(rng, 2)
    length = sum(math.dist(centre(i / 40), centre((i + 1) / 40)) for i in range(40))
    n = max(8, int(length / 4))
    pts = [centre(i / n) for i in range(n + 1)]
    left, right = [], []
    for i, (x, y) in enumerate(pts):
        t = i / n
        a, b = pts[max(i - 1, 0)], pts[min(i + 1, n)]
        dx, dy = b[0] - a[0], b[1] - a[1]
        ln = math.hypot(dx, dy) or 1
        nx, ny = -dy / ln, dx / ln
        off = wobble * drift(t)
        x, y = x + nx * off, y + ny * off
        taper = tip + (1 - tip) * math.sin(math.pi * t) ** 0.45
        h = width / 2 * taper * (1 - press_var + press_var * press(t))
        left.append((x + nx * h, y + ny * h))
        right.append((x - nx * h, y - ny * h))
    right.reverse()
    return (f"M{left[0][0]:.1f} {left[0][1]:.1f}" + catmull(left)
            + f"L{right[0][0]:.1f} {right[0][1]:.1f}" + catmull(right) + "Z")


def blob(cx: float, cy: float, rx: float, ry: float, rng: random.Random, n: int = 18) -> str:
    """A small, slightly irregular filled oval (the head)."""
    rough = noise(rng, 2)
    pts = []
    for i in range(n + 1):
        a = 2 * math.pi * i / n
        k = 1 + 0.12 * rough(i / n)
        pts.append((cx + rx * k * math.cos(a), cy + ry * k * math.sin(a)))
    return f"M{pts[0][0]:.1f} {pts[0][1]:.1f}" + catmull(pts) + "Z"


def arc(cx: float, cy: float, r: float, a0: float, a1: float, squash: float = 1.0):
    """Centre line of an arc from angle a0 to a1 (degrees, 0 = right, 90 = up)."""
    def f(t: float):
        a = math.radians(a0 + (a1 - a0) * t)
        return cx + r * math.cos(a), cy - r * math.sin(a) * squash
    return f


def clock(hour: float) -> float:
    """Clock position -> angle in degrees (3 o'clock = 0, 12 o'clock = 90)."""
    return (90 - 30 * hour + 180) % 360 - 180


def mark(small: bool = False) -> dict:
    """Picture mark. small=True: two heavier rows for favicons (16–48 px).

    The rows of seats run clockwise from 9 to 5 o'clock, so the plenum opens towards
    the lower left (where the lectern would be) and the mark reads diagonally upwards.
    """
    rng = random.Random(SEED + (1 if small else 0))
    cx, cy = 0.0, 0.0
    rows = [64, 100] if small else [52, 74, 96]
    start, end = clock(9), clock(5)              # 180° … -60°, clockwise
    if start <= end:
        start += 360                             # clockwise = decreasing angle
    blocks = 3                                   # radial aisles split the rows into blocks
    w_main = 14.0 if small else 4.6
    paths = []
    for r in rows:
        gap = math.degrees((22 if small else 10) / r)
        step = (start - end) / blocks
        for i in range(blocks):
            a0 = start - i * step - (gap / 2 if i else 0)
            a1 = start - (i + 1) * step + (gap / 2 if i < blocks - 1 else 0)
            # a croquis line overshoots or stops short a little at both ends
            j0, j1 = rng.uniform(-1.0, 2.5), rng.uniform(-2.5, 1.0)
            dr = rng.uniform(-1.0, 1.0)
            paths.append(stroke(arc(cx, cy, r + dr, a0 + j0, a1 + j1), w_main, rng,
                                tip=0.3 if small else 0.08, wobble=0.4 if small else 0.9))
            if not small:
                # second, lighter "searching" line slightly off the first one
                k0, k1 = a0 - rng.uniform(1, 7), a1 + rng.uniform(1, 7)
                rr = r + rng.choice([-1, 1]) * rng.uniform(2.0, 2.8)
                paths.append(stroke(arc(cx, cy, rr, k0, k1), 1.3, rng, tip=0.05, wobble=1.1))
    # viewBox tight around the drawing
    R, pad = rows[-1], w_main
    x0, x1 = cx + R * math.cos(math.radians(start)) - pad, cx + R + pad
    y0, y1 = cy - R - pad, cy - R * math.sin(math.radians(end)) + pad
    return {"viewBox": [round(x0, 1), round(y0, 1), round(x1 - x0, 1), round(y1 - y0, 1)], "d": "".join(paths)}


# --- wordmark -----------------------------------------------------------------------------


def text_outline(text: str, font_file: Path, axes: dict, tracking: float = 0.0) -> dict:
    """Shape `text` with HarfBuzz and return outline path data in font units (y down)."""
    tt = TTFont(font_file)
    tt.flavor = None  # HarfBuzz reads plain sfnt, not woff2
    raw = io.BytesIO()
    tt.save(raw)
    data = raw.getvalue()
    tt = TTFont(io.BytesIO(data))
    upem = tt["head"].unitsPerEm
    face = hb.Face(data)
    font = hb.Font(face)
    font.set_variations(axes)
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(font, buf, {"kern": True, "liga": True})
    glyphs = tt.getGlyphSet(location=axes)
    order = tt.getGlyphOrder()
    pen = SVGPathPen(glyphs, ntos=lambda v: f"{v:.1f}".rstrip("0").rstrip("."))
    x = 0.0
    for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
        name = order[info.codepoint]
        glyphs[name].draw(TransformPen(pen, (1, 0, 0, -1, x + pos.x_offset, -pos.y_offset)))
        x += pos.x_advance + tracking * upem
    x -= tracking * upem
    hhea = tt["OS/2"]
    return {"d": pen.getCommands(), "width": x, "cap": hhea.sCapHeight or 0.66 * upem,
            "xheight": hhea.sxHeight, "descender": -hhea.sTypoDescender, "upem": upem}


def wordmark() -> dict:
    return text_outline(NAME, SRC / "sourceserif-latin.woff2", {"wght": 760, "opsz": 60}, tracking=-0.012)


def claim() -> dict:
    return text_outline(CLAIM, SRC / "inter-latin.woff2", {"wght": 500}, tracking=0.0)


# --- files --------------------------------------------------------------------------------


def svg(viewbox, body: str, title: str, extra: str = "") -> str:
    vb = " ".join(f"{v:g}" for v in viewbox)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}" role="img" aria-label="{title}">'
            f"<title>{title}</title>{extra}{body}</svg>\n")


def lockup(m: dict, wm: dict, cl: dict, colour: str) -> str:
    """Mark left, wordmark right on the mark's baseline, claim below the wordmark."""
    mvx, mvy, mvw, mvh = m["viewBox"]
    cap = wm["cap"]
    mark_h = cap * 1.55                 # the mark is a bit taller than the capitals
    sm = mark_h / mvh
    gap = cap * 0.38
    x_text = mvw * sm + gap
    base = mark_h - cap * 0.17          # wordmark baseline near the speaker's feet
    sc = cap * 0.30 / cl["cap"]         # claim cap height ~30 % of the wordmark's
    cl_w = cl["width"] * sc
    # claim never wider than the wordmark: shrink if needed
    if cl_w > wm["width"] * 1.0:
        sc *= wm["width"] / cl_w
        cl_w = cl["width"] * sc
    claim_base = base + cap * 0.62
    h = claim_base + cl["descender"] * sc + cap * 0.05
    w = x_text + max(wm["width"], cl_w)
    body = (f'<g fill="{colour}">'
            f'<path transform="translate(0 0) scale({sm:.5f}) translate({-mvx:g} {-mvy:g})" d="{m["d"]}"/>'
            f'<path transform="translate({x_text:.1f} {base:.1f})" d="{wm["d"]}"/>'
            f'<path transform="translate({x_text:.1f} {claim_base:.1f}) scale({sc:.5f})" d="{cl["d"]}" fill-opacity="0.72"/>'
            "</g>")
    return svg((0, 0, round(w), round(h)), body, f"{NAME} – {CLAIM}")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    big, small = mark(), mark(small=True)
    wm, cl = wordmark(), claim()

    for suffix, colour in (("", INK), ("-negativ", PAPER)):
        (OUT / f"parlstats-mark{suffix}.svg").write_text(
            svg(big["viewBox"], f'<path fill="{colour}" d="{big["d"]}"/>', NAME), encoding="utf-8")
        (OUT / f"parlstats-logo{suffix}.svg").write_text(lockup(big, wm, cl, colour), encoding="utf-8")
    desc = wm["descender"] * 0.4
    (OUT / "parlstats-wordmark.svg").write_text(
        svg((0, -wm["cap"] * 1.08, round(wm["width"]), round(wm["cap"] * 1.08 + desc)),
            f'<path fill="{INK}" d="{wm["d"]}"/>', NAME), encoding="utf-8")
    # square avatars for social media profiles: white mark on ink or on a project colour
    vx, vy, vw, vh = big["viewBox"]
    side = vw * 1.25
    box = (round(vx - (side - vw) / 2, 1), round(vy - (side - vh) / 2, 1), round(side, 1), round(side, 1))
    for suffix, bg in [("", INK)] + [(f"-{k}", v) for k, v in BRAND_COLOURS.items()]:
        av = (f'<rect x="{box[0]}" y="{box[1]}" width="{box[2]}" height="{box[3]}" fill="{bg}"/>'
              f'<path fill="{PAPER}" d="{big["d"]}"/>')
        (OUT / f"parlstats-avatar{suffix}.svg").write_text(svg(box, av, NAME), encoding="utf-8")
    for key, colour in BRAND_COLOURS.items():
        (OUT / f"parlstats-logo-{key}.svg").write_text(lockup(big, wm, cl, colour), encoding="utf-8")
    style = ("<style>path{fill:#161616}@media (prefers-color-scheme:dark){path{fill:#f2f2f0}}</style>")
    (ROOT / "web" / "favicon.svg").write_text(svg(small["viewBox"], f'<path d="{small["d"]}"/>', NAME, style),
                                             encoding="utf-8")

    js = ["// brand.js — ParlStats picture mark as path data, for the page header and the tiles.",
          "// Generated by pipeline/06_build_brand.py — do not edit.",
          f'export const NAME = "{NAME}";',
          f'export const DOMAIN = "{DOMAIN}";',
          f'export const CLAIM = "{CLAIM}";',
          f'export const MARK = {{ viewBox: {big["viewBox"]}, d: "{big["d"]}" }};',
          "// inline SVG that inherits the text colour (currentColor)",
          "export function markSvg(cls = \"mark\") {",
          "  return `<svg class=\"${cls}\" viewBox=\"${MARK.viewBox.join(\" \")}\" aria-hidden=\"true\" focusable=\"false\"><path fill=\"currentColor\" d=\"${MARK.d}\"/></svg>`;",
          "}"]
    (ROOT / "web" / "js" / "brand.js").write_text("\n".join(js) + "\n", encoding="utf-8")
    for p in sorted(OUT.glob("*.svg")) + [ROOT / "web" / "favicon.svg", ROOT / "web" / "js" / "brand.js"]:
        print(f"{p.relative_to(ROOT)}: {p.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()
