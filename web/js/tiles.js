// tiles.js — renders shareable social-media tiles onto a <canvas>.
// A tile is described by a plain object (see renderTile) so every stat card in
// the dashboard can hand its content over without knowing about canvas.
import { MARK, DOMAIN } from "./brand.js";

export const FORMATS = {
  square: { w: 1080, h: 1080, label: "Quadrat 1:1 (Instagram, Mastodon)" },
  story: { w: 1080, h: 1920, label: "Story 9:16" },
  wide: { w: 1200, h: 675, label: "Querformat 16:9 (Bluesky, LinkedIn)" },
  // link preview (og:image) of the tile pages; not offered in the share dialog
  og: { w: 1200, h: 630, label: "Vorschaubild für Links", hidden: true },
};

// paper tinted with the project colour, a band in the project colour, ink text
const INK = "#141414", MUTED = "#5c5c5c", BAR = "#3d3d3d";
// light-mode party colours, same order as stats.json "factions" (see css --f0…--f7)
const FACTION_HEX = ["#4a4f5e", "#d71f2c", "#1f86cc", "#c79600", "#2e9446", "#b0257a", "#6a4cc7", "#8a8f98"];
// mix a hex colour with white (t = share of the colour), for tints of the project colour
function tint(hex, t) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${c.map((v) => Math.round(255 + (v - 255) * t)).join(",")})`;
}

const BODY = "'Inter', system-ui, sans-serif";
const SERIF = "'ParlStats Serif', Georgia, serif";
let markPath = null;

export async function ensureFonts() {
  if (!document.fonts) return;
  await Promise.all([
    document.fonts.load(`700 40px 'Inter'`),
    document.fonts.load(`600 40px 'Inter'`),
    document.fonts.load(`400 40px 'Inter'`),
    document.fonts.load(`700 40px 'ParlStats Serif'`),
  ]).catch(() => {});
}

function wrap(ctx, text, maxWidth) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = "";
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; }
    else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

function fitFont(ctx, text, weight, family, maxSize, maxWidth, minSize = 24) {
  let size = maxSize;
  const step = Math.max(1, maxSize / 30);
  for (;;) {
    ctx.font = `${weight} ${size}px ${family}`;
    if (ctx.measureText(text).width <= maxWidth || size - step < minSize) break;
    size -= step;
  }
  return size;
}

/**
 * tile = { headline, who, big, unit, sub, listHead, list: [{label, value, share|raw, fc, mark}], listStart, foot }
 * mark: optional reference on the bar scale (e.g. the average), drawn as a vertical line.
 * Read as one statement without any context (intern/marke.md, „Kacheltexte“): the band carries the
 * brand only; headline = sentence with Bundestag and period, who = person/faction it names,
 * big + unit (the number), sub (what exactly was counted), foot (the sessions counted and the source:
 * a tile travels without the page, so it carries its own period and date range).
 * fc = faction index, colours the bar.
 * brand = project colour (style.css --brand).
 * numbered: false drops the "1." prefix (lists that are not rankings).
 * Returns what had to be left out (truncated lines, list rows that did not fit), for the tile check.
 */
export function renderTile(canvas, tile, formatKey = "square", brand = "#1e2463") {
  const { w, h } = FORMATS[formatKey];
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  const wide = formatKey === "wide" || formatKey === "og";
  // scale unit; landscape tiles are shown small in feeds and link previews, so text runs larger
  const s = (Math.min(w, h) / 1080) * (wide ? 1.3 : 1);
  const pad = 80 * s * (wide ? 0.9 : 1);
  // tinted paper, a band in the project colour with the brand
  ctx.fillStyle = tint(brand, 0.05);
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = brand;
  ctx.fillRect(0, 0, w, pad + 58 * s);

  ctx.fillStyle = INK;
  ctx.textBaseline = "alphabetic";
  let y = pad + 34 * s;
  const maxW = w - pad * 2;

  const report = { cut: [], rows: 0 };
  // band: picture mark + "ParlStats.de", white, vertically centred in the band
  drawBrand(ctx, pad, (pad + 58 * s) / 2 + 25 * s, s, "#ffffff");
  // story: start the content block in the upper third so the tile feels balanced
  y = formatKey === "story" ? h * 0.24 : y + (wide ? 70 : 90) * s;

  // headline: a sentence, so smaller than a title; up to three lines
  const headSize = (wide ? 44 : 52) * s;
  ctx.font = `700 ${headSize}px ${BODY}`;
  ctx.fillStyle = brand;
  if (formatKey !== "story") y += (wide ? 0 : 10) * s;
  const headLines = wrap(ctx, tile.headline, maxW);
  if (headLines.length > 3) report.cut.push(`headline: ${headLines.length} Zeilen`);
  for (const line of headLines.slice(0, 3)) { ctx.fillText(line, pad, y); y += headSize * 1.2; }
  ctx.fillStyle = INK;
  // who: the person or faction the sentence is about
  if (tile.who) {
    const whoSize = fitFont(ctx, tile.who, 700, BODY, (wide ? 50 : 60) * s, maxW);
    y += whoSize * (wide ? 0.25 : 0.4);
    ctx.font = `700 ${whoSize}px ${BODY}`;
    if (ctx.measureText(tile.who).width > maxW + 1) report.cut.push("who: zu breit");
    ctx.fillText(tile.who, pad, y);
    y += whoSize * 0.3;
  }
  y += (wide ? 0 : 20) * s;

  // big number
  if (tile.big) {
    const bigMax = (formatKey === "story" ? 280 : wide ? (tile.who ? 120 : 150) : tile.who ? 190 : 220) * s;
    const size = fitFont(ctx, tile.big, 700, BODY, bigMax, maxW * (tile.unit ? 0.75 : 1));
    y += size * 0.85;
    ctx.font = `700 ${size}px ${BODY}`;
    ctx.fillStyle = brand;
    ctx.fillText(tile.big, pad, y);
    ctx.fillStyle = INK;
    if (tile.unit) {
      const bw = ctx.measureText(tile.big).width;
      const unitSize = Math.max(size * 0.28, 34 * s);
      ctx.font = `600 ${unitSize}px ${BODY}`;
      ctx.fillStyle = MUTED;
      // unit next to the number if it fits, otherwise on its own line
      if (pad + bw + 18 * s + ctx.measureText(tile.unit).width <= w - pad) {
        ctx.fillText(tile.unit, pad + bw + 18 * s, y);
      } else {
        y += unitSize * 1.2 + size * 0.12; // clear descenders like "," in the big number
        ctx.fillText(tile.unit, pad, y);
      }
      ctx.fillStyle = INK;
    }
    y += 60 * s;
  }

  // sub line: what exactly was counted
  if (tile.sub) {
    const subSize = (wide ? 28 : 32) * s;
    ctx.font = `500 ${subSize}px ${BODY}`;
    ctx.fillStyle = MUTED;
    const sub = tile.sub.charAt(0).toUpperCase() + tile.sub.slice(1);
    const subLines = wrap(ctx, sub, maxW);
    if (subLines.length > 3) report.cut.push(`sub: ${subLines.length} Zeilen`);
    for (const line of subLines.slice(0, 3)) { ctx.fillText(line, pad, y); y += subSize * 1.3; }
    y += 24 * s;
    ctx.fillStyle = INK;
  }

  // ranked list with bars
  if (tile.list && tile.list.length) {
    if (tile.listHead) {
      ctx.font = `500 ${(wide ? 26 : 28) * s}px ${BODY}`;
      ctx.fillStyle = MUTED;
      ctx.fillText(tile.listHead, pad, y);
      ctx.fillStyle = INK;
      y += 30 * s;
    }
    const footSpace = (tile.foot ? 90 : 50) * s;
    const avail = h - y - footSpace;
    const rows = tile.list.slice(0, Math.max(1, Math.min(tile.list.length, Math.floor(avail / (78 * s)))));
    const rowH = Math.min((formatKey === "story" ? 130 : 96) * s, avail / rows.length);
    report.rows = avail >= 60 * s ? rows.length : 0;
    if (!report.rows) report.cut.push("list: kein Platz");
    const maxVal = tile.maxVal ?? Math.max(...rows.map((r) => r.share ?? r.raw ?? 1));   // maxVal: fixed scale (e.g. percentiles)
    rows.forEach((r, i) => {
      const ry = y + i * rowH;
      ctx.font = `600 ${32 * s}px ${BODY}`;
      ctx.fillText(tile.numbered === false ? r.label : `${i + (tile.listStart ?? 1)}. ${r.label}`, pad, ry + 32 * s);
      ctx.textAlign = "right";
      ctx.fillText(r.value, w - pad, ry + 32 * s);
      ctx.textAlign = "left";
      const frac = Math.min(1, (r.share ?? r.raw ?? 1) / maxVal);
      // bar track + bar
      const by = ry + 46 * s, bh = 12 * s;
      ctx.fillStyle = tint(brand, 0.12);
      ctx.fillRect(pad, by, maxW, bh);
      ctx.fillStyle = FACTION_HEX[r.fc] ?? BAR;
      ctx.fillRect(pad, by, Math.max(bh, maxW * frac), bh);
      ctx.fillStyle = INK;
      if (r.mark != null) ctx.fillRect(pad + maxW * Math.min(1, r.mark / maxVal) - 2 * s, by - 7 * s, 4 * s, bh + 14 * s);
    });
  }
  if (y > h - (tile.foot ? 70 : 30) * s && !(tile.list && tile.list.length)) report.cut.push("Text läuft in die Fußzeile");

  // foot: sessions counted and source, small, at the bottom edge
  if (tile.foot) {
    const footSize = fitFont(ctx, tile.foot, 500, BODY, (wide ? 22 : 24) * s, maxW, 12);
    ctx.font = `500 ${footSize}px ${BODY}`;
    ctx.fillStyle = MUTED;
    if (ctx.measureText(tile.foot).width > maxW + 1) report.cut.push("foot: zu breit");
    ctx.fillText(tile.foot, pad, h - pad * 0.5);
    ctx.fillStyle = INK;
  }
  return report;
}

// brand lockup, left-aligned: picture mark + domain as wordmark, the mark's feet on the baseline
function drawBrand(ctx, left, base, s, colour) {
  ctx.save();
  ctx.fillStyle = colour;
  ctx.font = `700 ${40 * s}px ${SERIF}`;
  const [vx, vy, vw, vh] = MARK.viewBox;
  const mh = 58 * s, k = mh / vh;
  ctx.fillText(DOMAIN, left + vw * k + 10 * s, base);
  markPath ??= new Path2D(MARK.d);
  ctx.translate(left - vx * k, base + 4 * s - mh - vy * k);
  ctx.scale(k, k);
  ctx.fill(markPath);
  ctx.restore();
}

export function canvasToBlob(canvas) {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}
