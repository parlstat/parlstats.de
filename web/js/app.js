// app.js — dashboard UI: filters, rankings, charts, share dialog.
import { loadData, aggregate, fmtDate, personProfile, MIN_SPEECHES_FOR_AVG, periodTotals, typicalPeriod } from "./data.js";
import { FORMATS, renderTile, ensureFonts, canvasToBlob } from "./tiles.js";
import { markSvg } from "./brand.js";
import { SHARE_ICON, SHARE_STATUS, share, copy, reportHref } from "./share.js";

const $ = (sel) => document.querySelector(sel);
const nf = new Intl.NumberFormat("de-DE");
const n = (v) => nf.format(Math.round(v));
const pct = (v) => `${(v * 100).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

let D, A;
// default view: the current calendar year (the latest one with sessions)
const DEFAULT_TYPE = "year";
const state = { periodType: DEFAULT_TYPE, periodKey: null, faction: -1, includeGov: true, metric: "reden", mdb: null };
// the zoom level "Jahr" covers calendar and parliamentary years; the last one used is kept
let yearType = DEFAULT_TYPE;

// --- helpers -------------------------------------------------------------------
const wpm = () => D.meta.words_per_minute;
const minutes = (w) => w / wpm();
const fmtMin = (w) => (minutes(w) < 2 ? `≈ ${n(minutes(w) * 60)} Sek.` : `≈ ${n(minutes(w))} Min.`);
const fmtHours = (w) => `≈ ${n(minutes(w) / 60)} Std.`;
const fmtHM = (mins) => `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, "0")}`;
const person = (p) => D.persons.name[p];
const facName = (f) => (f >= 0 ? D.factions[f] : null);
// faction within the selected period, falling back to the person's main faction
const personFacIdx = (p) => (A?.personFaction[p] >= 0 ? A.personFaction[p] : D.persons.faction[p]);
const personFac = (p) => facName(personFacIdx(p));
const personLabel = (p) => (personFac(p) ? `${person(p)} (${personFac(p)})` : person(p));
// people without faction (government, Bundesrat) stay neutral, never a party-like colour
const facColor = (f) => (f >= 0 ? `var(--f${f})` : "var(--text-3)");
// project colour (style.css --brand, Nachtblau), for the tiles
const brandHex = () => getComputedStyle(document.documentElement).getPropertyValue("--brand").trim() || "#1e2463";
const periodLabel = () => A.period.label + (state.faction >= 0 ? ` · ${D.factions[state.faction]}` : "");  // dashboard cards
const hashtag = () => `#Bundestag #ParlStats`;

// --- self-explaining tiles: shown without any context, so every tile says where, when and what
// The band of a tile only carries the brand; period and Bundestag are part of the sentence,
// active filters go into the explanation line: "nur Abgeordnete der Fraktion SPD, ohne Regierungsmitglieder"
function filterNote({ faction = false, gov = false } = {}) {
  const parts = [];
  if (faction && state.faction >= 0) {
    const f = D.factions[state.faction];
    parts.push(f === "fraktionslos" ? "nur fraktionslose Abgeordnete" : `nur Abgeordnete der Fraktion ${f}`);
  }
  if (gov && !state.includeGov) parts.push("ohne Regierungsmitglieder");
  return parts.join(", ");
}
const withNote = (note, sub) => [note, sub].filter(Boolean).join("; ");
// "2026" | "in der 21. Wahlperiode" | "im Parlamentsjahr 2025/26" | "in der Sitzungswoche 24.–27.11.2026"
const when = () => ({ year: A.period.key, lp: `in der ${A.period.key}. Wahlperiode`, parl_year: `im Parlamentsjahr ${A.period.key}`,
  week: `in der Sitzungswoche ${A.period.short}`, day: `am ${A.period.short}`, all: `von ${A.period.short.replace("–", " bis ")}` }[A.period.type]);
// "im Bundestag 2026" | "im Bundestag der 21. Wahlperiode" | "im Bundestag im Parlamentsjahr 2025/26" | "im Bundestag in der Sitzungswoche …"
const inBT = () => ({ year: `im Bundestag ${A.period.key}`, lp: `im Bundestag der ${A.period.key}. Wahlperiode`,
  parl_year: `im Bundestag im Parlamentsjahr ${A.period.key}`, week: `im Bundestag in der Sitzungswoche ${A.period.short}`,
  day: `im Bundestag am ${A.period.short}`, all: `im Bundestag von ${A.period.short.replace("–", " bis ")}` }[A.period.type]);
// sitting week and sitting day: compact view, compared with the average week/day of the legislative period
const isCompact = () => state.periodType === "week" || state.periodType === "day";
const isDay = () => state.periodType === "day";
const mio = (v) => `${(v / 1e6).toLocaleString("de-DE", { maximumFractionDigits: 1, minimumFractionDigits: 1 })} Mio.`;
const capFirst = (t) => t.charAt(0).toUpperCase() + t.slice(1);
// share text from the tile sentence: "Die längste Rede im Bundestag 2026 hielt Lars Klingbeil (SPD): 4.525 Wörter (≈ 38 Min. …)."
// capSep: punctuation before the number when the sentence has no "who"
function captionOf(t) {
  const fact = t.who ? `${t.headline} ${t.whoCaption ?? t.who}: ${t.big} ${t.unit}` : `${t.headline}${t.capSep ?? ""} ${t.big} ${t.unit}`;
  return `${fact}${t.sub ? ` (${t.sub})` : ""}. ${hashtag()}`;
}
// foot line of every tile: which sessions were counted, and the source (a tile travels without the page)
const tileFoot = () => `Plenarprotokolle vom ${fmtDate(A.period.first)} bis ${fmtDate(A.period.last)} · Quelle: Deutscher Bundestag`;
const finish = (t) => ({ ...t, foot: tileFoot(), caption: captionOf(t) });
const facLabel = (name) => (name === "fraktionslos" ? "Fraktionslose" : `Fraktion ${name}`);

// --- stable URLs (intern/veroeffentlichung.md) ---------------------------------------
// Paths, tile IDs and query parameters are public once shared: never rename them.
const SITE = "https://parlstats.de";
// woche=2026-48 (ISO week), tag=2026-12-10, gesamt (no value)
const PERIOD_PATH = { lp: "wp", year: "jahr", parl_year: "pj", week: "woche", day: "tag", all: "gesamt" };
const urlKey = (type, key) => (type === "parl_year" ? key.replace("/", "-") : key);       // 2026/27 -> 2026-27
const fromUrlKey = (type, key) => (type === "parl_year" ? key.replace("-", "/") : type === "all" ? "gesamt" : key);
const periodPath = (type, key) => (type === "all" ? "gesamt/" : `${PERIOD_PATH[type]}/${urlKey(type, key)}/`);
const facSlug = (f) => slug(D.factions[f]);                                              // CDU/CSU -> cdu-csu
const SPEAKER_SLUG = { reden: "meiste-reden", words: "meiste-woerter", calls: "meiste-zwischenrufe",
  questions: "meiste-fragen", longest: "laengste-rede", avg: "laengste-reden-im-schnitt", shortest: "kuerzeste-rede",
  received: "am-haeufigsten-unterbrochen", applause: "meister-beifall" };
const FACTION_SLUG = { share: "redeanteil-der-fraktionen", index: "rede-sitz-index", calls: "lauteste-fraktion",
  callsPerSeat: "zwischenrufe-pro-sitz", speakers: "rednerinnen-je-fraktion" };
const PLENUM_KINDS = ["sitzungstage", "spaeteste-sitzung", "laengster-sitzungstag", "wortreichster-sitzungstag",
  "meiste-reden-an-einem-tag", "kuerzester-sitzungstag"];
const FACTION_KINDS = Object.keys(FACTION_SLUG);
// a sitting week gets fewer tiles: the week tile and what still says something about a few days
const WEEK_TILES = { plenum: ["laengster-sitzungstag", "spaeteste-sitzung"],
  speakers: ["longest", "reden", "words", "calls", "received", "applause"], factions: ["share", "calls"] };

// --- speaker metrics -------------------------------------------------------------
const METRICS = [
  { id: "reden", label: "Meiste Reden", desc: "Anzahl der Reden in Plenardebatten (ohne Fragestunde, Kurzinterventionen und Beiträge unter 50 Wörtern).",
    items: () => A.speakers.reden, fmt: (v) => n(v), unit: "Reden" },
  { id: "words", label: "Meiste Wörter", desc: "Alle gesprochenen Wörter einer Person, einschließlich Fragestunde und Kurzinterventionen.",
    items: () => A.speakers.words, fmt: (v) => n(v), unit: "Wörter", extra: (v) => fmtHours(v) },
  { id: "calls", label: "Meiste Zwischenrufe", desc: "Namentlich protokollierte Zwischenrufe (z. B. „Name [Fraktion]: …“ oder „Zuruf des Abg. …“).",
    items: () => A.speakers.calls, fmt: (v) => n(v), unit: "Zwischenrufe" },
  { id: "questions", label: "Meiste Fragen", desc: "Zwischenfragen in Debatten plus Fragen in Fragestunde und Regierungsbefragung.",
    items: () => A.speakers.questions, fmt: (v) => n(v), unit: "Fragen",
    extra: (v, it) => `davon ${n(A.speakers.zwischenfragen[it.p])} Zwischenfragen` },
  { id: "longest", label: "Längste Rede", desc: "Die längsten Einzelreden im Zeitraum, gemessen in Wörtern.",
    items: () => A.speakers.longestList.map((x) => ({ ...x, value: x.words })), fmt: (v) => n(v), unit: "Wörter",
    extra: (v, it) => `${fmtMin(v)} · ${fmtDate(it.date)}` },
  { id: "avg", label: "Längste Ø-Redezeit", chip: "Ø-Redelänge", desc: `Durchschnittliche Länge einer Rede (mind. ${MIN_SPEECHES_FOR_AVG} Reden im Zeitraum).`,
    items: () => A.speakers.avg, fmt: (v) => n(v), unit: "Wörter Ø", extra: (v) => fmtMin(v) },
  { id: "shortest", label: "Kürzeste Rede", desc: "Die kürzesten Reden ab 50 Wörtern (kürzere Beiträge zählen nicht als Rede).",
    items: () => A.speakers.shortestList.map((x) => ({ ...x, value: x.words })), fmt: (v) => n(v), unit: "Wörter",
    extra: (v, it) => `${fmtMin(v)} · ${fmtDate(it.date)}`, asc: true },
  { id: "received", label: "Meistunterbrochen", desc: "Zwischenrufe, die während der eigenen Reden protokolliert wurden.",
    items: () => A.speakers.received, fmt: (v) => n(v), unit: "Zwischenrufe erhalten" },
  { id: "applause", label: "Meister Beifall", desc: "Beifallsvermerke während der eigenen Reden (je Fraktion bzw. Person ein Vermerk).",
    items: () => A.speakers.applause, fmt: (v) => n(v), unit: "Beifallsvermerke" },
];

// --- init ------------------------------------------------------------------------------
async function init() {
  $("#brand-mark").innerHTML = markSvg();
  try {
    D = await loadData();
  } catch (e) {
    document.querySelector("main").innerHTML = `<p class="note">${esc(e.message)}. Die Seite muss über einen Webserver geöffnet werden (siehe README).</p>`;
    return;
  }
  const exportMode = new URLSearchParams(location.search).get("export");
  if (exportMode) { await runExport(exportMode); return; }
  readUrl();
  const anchor = location.hash.slice(1);   // e.g. #speakers from a tile page: jump to that section
  history.scrollRestoration = "manual";    // scroll positions are restored in navigate()
  const showGallery = new URLSearchParams(location.search).has("gallery");
  $("#cov-end").textContent = fmtDate(D.meta.coverage.end);
  $("#cov-start").textContent = fmtDate(D.meta.coverage.start);
  $("#sources").innerHTML = D.meta.sources.map((s) => `<a href="${esc(s.url)}">${esc(s.name)}</a>`).join(" und ");
  $("#credit").textContent = D.meta.sources.map((s) => s.credit).join(" · ");
  $("#generated").textContent = `Datenstand ${fmtDate(D.meta.generated.slice(0, 10))}`;
  $("#faction").innerHTML = `<option value="-1">Alle Fraktionen</option>` +
    D.factions.map((f, i) => `<option value="${i}">${esc(f)}</option>`).join("");
  $("#speaker-metrics").innerHTML = METRICS.map((m) =>
    `<button role="tab" data-metric="${m.id}" title="${esc(m.label)}">${esc(m.chip ?? m.label)}</button>`).join("");
  bindEvents();
  render();
  countView();
  if (anchor) document.getElementById(anchor)?.scrollIntoView();
  if (showGallery) {
    const fmt = new URLSearchParams(location.search).get("gallery");
    if (FORMATS[fmt]) $("#gallery-format").value = fmt;
    $("#gallery-toggle").click();
  }
}

// Query parameters (frozen for v1, intern/veroeffentlichung.md): one of jahr=2026 | wp=21 | pj=2026-27 | woche=2026-48
// | tag=2026-12-10 | gesamt,
// f faction slug, reg=0 without government, m speaker ranking (tile ID, e.g. meiste-woerter),
// id person ID. Missing = default; unknown values fall back to the default or the latest period.
// Query instead of hash so a server or edge function could later read the state (link previews).
const URL_METRIC = Object.fromEntries(Object.entries(SPEAKER_SLUG).map(([id, s]) => [s, id]));
function readUrl() {
  const q = new URLSearchParams(location.search);
  const type = Object.keys(PERIOD_PATH).find((t) => q.has(PERIOD_PATH[t]));
  state.periodType = type ?? DEFAULT_TYPE;
  const key = type ? fromUrlKey(type, q.get(PERIOD_PATH[type])) : null;
  const list = D.periods[state.periodType];
  state.periodKey = list.some((p) => p.key === key) ? key : list[list.length - 1].key;
  if (state.periodType === "year" || state.periodType === "parl_year") yearType = state.periodType;
  const f = q.get("f");
  state.faction = f ? D.factions.findIndex((_, i) => facSlug(i) === f) : -1;
  state.includeGov = q.get("reg") !== "0";
  state.metric = URL_METRIC[q.get("m")] ?? "reden";
  state.mdb = /^\d+$/.test(q.get("id") ?? "") ? Number(q.get("id")) : null;
}

// URL (query string) of the current state, optionally with overrides (e.g. { mdb: id } for a profile link)
function urlFor(over = {}) {
  const st = { ...state, ...over };
  const q = new URLSearchParams(st.periodType === "all" ? {} : { [PERIOD_PATH[st.periodType]]: urlKey(st.periodType, st.periodKey) });
  if (st.faction >= 0) q.set("f", facSlug(st.faction));
  if (!st.includeGov) q.set("reg", 0);
  if (st.metric !== "reden") q.set("m", SPEAKER_SLUG[st.metric]);
  if (st.mdb != null) q.set("id", st.mdb);
  if (st.periodType === "all") return `?gesamt${String(q) ? `&${q}` : ""}`;   // ?gesamt&f=spd
  return `?${q}`;
}

function writeUrl() {
  const gallery = new URLSearchParams(location.search).get("gallery");   // dev view, kept on reload
  const url = urlFor() + (gallery != null ? `&gallery=${encodeURIComponent(gallery)}` : "");
  if (url !== location.search) history.replaceState(history.state, "", url);   // keep scroll/dialog info
}

// e = popstate event (browser back/forward) or undefined (link click)
function navigate(e) {
  const was = state.mdb;
  readUrl();
  render();
  countView();
  if (e?.state?.y != null) window.scrollTo({ top: e.state.y });   // back to where the reader was
  else if (state.mdb !== was) window.scrollTo({ top: 0 });
}

// visitor count (GoatCounter, see datenschutz.html): the page has no_onload set, because the
// canonical URL of the dashboard is "/" and in-page navigation does not reload the page; count
// the dashboard state instead. count.js loads async, so wait for it if needed.
function countView() {
  const path = location.pathname + location.search;
  const go = () => window.goatcounter?.count?.({ path });
  if (window.goatcounter?.count) go();
  else document.querySelector("script[data-goatcounter]")?.addEventListener("load", go, { once: true });
}

function bindEvents() {
  bindPeriodEvents();
  $("#faction").addEventListener("change", (e) => { state.faction = parseInt(e.target.value, 10); render(); });
  $("#include-gov").addEventListener("change", (e) => { state.includeGov = e.target.checked; render(); });
  $("#speaker-metrics").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-metric]");
    if (!b) return;
    state.metric = b.dataset.metric;
    writeUrl();
    renderSpeakers();
  });
  for (const id of ["#share-speakers", "#share-factions"]) $(id).innerHTML = SHARE_ICON;
  $("#share-speakers").addEventListener("click", () => openTile(speakerTile()));
  $("#share-factions").addEventListener("click", () => openTile(factionTile()));
  $("#share-week").addEventListener("click", () => openTile(weekTile()));
  let t;
  window.addEventListener("resize", () => {
    clearTimeout(t);
    t = setTimeout(() => { renderTimeline(); if (!$("#period-picker").hidden) sizePicker(); }, 120);
  });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-tile]");
    if (b && tileRegistry[b.dataset.tile]) openTile(tileRegistry[b.dataset.tile]);
  });
  // internal links (profiles, back to overview) are plain "?…" links: handled without reload,
  // browser back returns to the previous view
  document.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="?"]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    // "Zur Übersicht" from a profile opened here: go back, so the reader lands where they left
    if (a.classList.contains("back") && history.state?.fromDashboard) { history.back(); return; }
    history.replaceState({ ...history.state, y: window.scrollY }, "", location.href);
    history.pushState({ fromDashboard: true }, "", a.getAttribute("href"));
    navigate();
  });
  window.addEventListener("popstate", (e) => {
    if (dialogPop(e)) return;
    navigate(e);
  });
  $("#person-search").addEventListener("input", (e) => { personQuery = e.target.value; renderPersons(); });
  setupDialog();
  setupDialogHistory();
  $("#gallery-format").innerHTML = Object.entries(FORMATS).filter(([, f]) => !f.hidden).map(([k, f]) => `<option value="${k}">${esc(f.label)}</option>`).join("");
  $("#gallery-format").addEventListener("change", renderGallery);
  $("#gallery-toggle").addEventListener("click", () => {
    const wrap = $("#gallery-wrap");
    wrap.hidden = !wrap.hidden;
    $("#gallery-toggle").setAttribute("aria-expanded", String(!wrap.hidden));
    $("#gallery-toggle").textContent = wrap.hidden ? "Galerie anzeigen" : "Galerie ausblenden";
    renderGallery();
  });
}

// All tiles of the current selection: highlight/plenum/faction cards plus one
// tile per speaker metric and per faction metric.
function allTiles() {
  if (isCompact()) {
    return [weekTile(), ...(isDay() ? ["spaeteste-sitzung"] : WEEK_TILES.plenum).map(plenumTile), ...WEEK_TILES.speakers.map((id) => speakerTile(id)),
      ...WEEK_TILES.factions.map(factionTile)].filter(Boolean);
  }
  return [...PLENUM_KINDS.map(plenumTile), ...METRICS.map((m) => speakerTile(m.id)), ...FACTION_KINDS.map(factionTile)]
    .filter(Boolean);
}

async function renderGallery() {
  if ($("#gallery-wrap").hidden) return;
  await ensureFonts();
  const fmt = $("#gallery-format").value || "square";
  const el = $("#gallery");
  el.innerHTML = "";
  for (const tile of allTiles()) {
    const c = document.createElement("canvas");
    renderTile(c, tile, fmt, brandHex());
    c.setAttribute("role", "button");
    c.setAttribute("aria-label", captionOf(tile).replace(hashtag(), "").trim());
    c.addEventListener("click", () => { currentFormat = fmt; openTile(tile); });
    el.appendChild(c);
  }
}

// --- render -------------------------------------------------------------------------------
function render() {
  A = aggregate(D, state);
  writeUrl();
  renderPeriodControls();
  $("#faction").value = String(state.faction);
  $("#include-gov").checked = state.includeGov;
  const note = $("#period-note");
  note.hidden = !A.period.note;
  note.textContent = A.period.note ?? "";
  tileRegistry = {};
  document.body.classList.toggle("view-compact", isCompact());
  $("#week").hidden = !isCompact();
  if (isCompact()) renderWeek();
  renderHighlights();
  renderSpeakers();
  renderPlenum();
  renderFactions();
  renderPersons();
  renderGallery();
  document.body.classList.toggle("view-profile", state.mdb != null);
  $("#profile").hidden = state.mdb == null;
  $("#faction").disabled = state.mdb != null; // a profile always compares with all factions
  if (state.mdb != null) renderProfile();
}

// --- period controls: zoom level (segment) + point in time (‹ label ›, picker) ---------------------
// Like a calendar app: the level and the point are separate; switching the level keeps the point
// (KW 50/2023 -> "Jahr" gives 2023), ‹ › step to the previous/next period with sessions.
const level = (type) => (type === "parl_year" ? "year" : type);
const MONTHS = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const MON = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const DOW = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
// label next to the arrows; the level is shown by the segment
function stepLabel(p) {
  if (p.type === "week") return weekLabel(p);
  if (p.type === "day") return `${weekday(p.key)}, ${p.short}`;
  if (p.type === "all") return p.short;
  return p.label;   // "21. Wahlperiode", "Kalenderjahr 2026", "Parlamentsjahr 2025/26"
}
const periodList = () => D.periods[state.periodType];
const periodIdx = () => periodList().findIndex((p) => p.key === state.periodKey);

// the period of a type that contains the date, else the last one before it (else the first)
function periodAt(type, date) {
  const list = D.periods[type];
  return list.find((p) => p.first <= date && date <= p.last) ?? list.filter((p) => p.first <= date).at(-1) ?? list[0];
}
function setPeriod(type, key) {
  state.periodType = type;
  state.periodKey = key;
  if (type === "year" || type === "parl_year") yearType = type;
  closePicker();
  render();
}
function switchLevel(lvl) {
  const type = lvl === "year" ? yearType : lvl;
  if (type === state.periodType) return;
  setPeriod(type, periodAt(type, A.period.last).key);
}

function bindPeriodEvents() {
  $("#period-type").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-type]");
    if (b) switchLevel(b.dataset.type);
  });
  const step = (d) => { const p = periodList()[periodIdx() + d]; if (p) setPeriod(state.periodType, p.key); };
  $("#period-prev").addEventListener("click", () => step(-1));
  $("#period-next").addEventListener("click", () => step(1));
  $("#period-latest").addEventListener("click", () => setPeriod(state.periodType, periodList().at(-1).key));
  $("#period-open").addEventListener("click", () => ($("#period-picker").hidden ? openPicker() : closePicker()));
  $("#period-picker").addEventListener("click", (e) => {
    const nav = e.target.closest("[data-month]");
    if (nav) { pickerMonth = nav.dataset.month; renderPicker(); return; }
    const b = e.target.closest("button[data-key]");
    if (b) setPeriod(b.dataset.ptype, b.dataset.key);
  });
  $("#period-picker").addEventListener("change", (e) => {
    if (e.target.id === "picker-year") {   // days: jump to the last month with sessions in that year
      pickerMonth = D.periods.day.filter((p) => p.key.startsWith(e.target.value)).at(-1).key.slice(0, 7);
      renderPicker();
    }
  });
  document.addEventListener("click", (e) => {
    // composedPath: the month buttons are re-rendered by their own click, e.target is detached then
    if (!$("#period-picker").hidden && !e.composedPath().includes($(".fg-period"))) closePicker();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("#period-picker").hidden) { closePicker(); $("#period-open").focus(); }
  });
}

function renderPeriodControls() {
  const lvl = level(state.periodType);
  document.querySelectorAll("#period-type button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.type === lvl)));
  const list = periodList(), i = periodIdx(), single = list.length < 2;
  $("#period-current").textContent = stepLabel(A.period);
  $("#period-prev").disabled = i <= 0;
  $("#period-next").disabled = i >= list.length - 1;
  $("#period-prev").title = i > 0 ? stepLabel(list[i - 1]) : "";
  $("#period-next").title = i < list.length - 1 ? stepLabel(list[i + 1]) : "";
  $(".stepper").classList.toggle("single", single);
  $("#period-open").disabled = single;
  $("#period-latest").hidden = i === list.length - 1;
  if (!$("#period-picker").hidden) renderPicker();
}

let pickerMonth = null;   // "2026-12": month shown in the day picker
// the picker starts at the left edge of the period field and ends at the right edge of the filter row
function sizePicker() {
  const el = $("#period-picker");
  const left = $(".fg-period").getBoundingClientRect().left;
  const right = Math.max(...[...document.querySelectorAll(".filter-row > .fgroup")].map((g) => g.getBoundingClientRect().right));
  el.style.width = `${Math.round(right - left)}px`;
}
function openPicker() {
  pickerMonth = A.period.last.slice(0, 7);
  $("#period-picker").hidden = false;
  sizePicker();
  $("#period-open").setAttribute("aria-expanded", "true");
  renderPicker();
  ($("#period-picker [aria-current=true]") ?? $("#period-picker button"))?.focus({ preventScroll: true });
  $("#period-picker [aria-current=true]")?.scrollIntoView({ block: "nearest" });
}
function closePicker() {
  $("#period-picker").hidden = true;
  $("#period-open").setAttribute("aria-expanded", "false");
}

const pickBtn = (p, text, extra = "") => `<button type="button" data-ptype="${p.type}" data-key="${esc(p.key)}"`
  + `${p.type === state.periodType && p.key === state.periodKey ? ' aria-current="true"' : ""} ${extra}>${text}</button>`;

function renderPicker() {
  const el = $("#period-picker");
  const t = state.periodType;
  if (t === "week") el.innerHTML = weekPicker();
  else if (t === "day") el.innerHTML = dayPicker();
  else if (t === "year" || t === "parl_year") {
    const col = (type, head) => `<div class="pick-col"><h4>${head}</h4>${[...D.periods[type]].reverse().map((p) => pickBtn(p, esc(p.key))).join("")}</div>`;
    el.innerHTML = `<div class="pick-cols">${col("year", "Kalenderjahr")}${col("parl_year", "Parlamentsjahr")}</div>`
      + `<p class="pick-hint">Das Parlamentsjahr reicht von einer Sommerpause zur nächsten: Sitzungen ab August zählen zum neuen Parlamentsjahr.</p>`;
  } else {
    el.innerHTML = `<div class="pick-col">${[...periodList()].reverse().map((p) => pickBtn(p, esc(p.label))).join("")}</div>`;
  }
}

// sitting weeks as a calendar: one block per year (newest first), per month its calendar weeks;
// a filled cell is a sitting week, darker = more hours in the plenum
function weekPicker() {
  const T = periodTotals(D, "week");
  const byKey = new Map(D.periods.week.map((p) => [p.key, p]));
  const max = Math.max(...D.periods.week.map((p) => T[p.key].minutes), 1);
  const years = [...new Set(D.periods.week.map((p) => p.key.slice(0, 4)))].reverse();
  const html = years.map((y) => {
    const months = Array.from({ length: 12 }, () => []);
    // every Thursday of the year: its ISO week belongs to this year and to the Thursday's month
    const d = new Date(Date.UTC(+y, 0, 1));
    d.setUTCDate(1 + ((4 - d.getUTCDay() + 7) % 7));
    for (; d.getUTCFullYear() === +y; d.setUTCDate(d.getUTCDate() + 7)) {
      const week = 1 + Math.floor((d - Date.UTC(+y, 0, 1)) / 864e5 / 7);
      months[d.getUTCMonth()].push(`${y}-${String(week).padStart(2, "0")}`);
    }
    const cells = months.map((keys, m) => `<div class="pick-month"><span>${MON[m]}</span><div class="pick-weeks">${keys.map((k) => {
      const p = byKey.get(k);
      if (!p) return `<i></i>`;
      const lvl = Math.min(4, 1 + Math.floor((T[k].minutes / max) * 4));
      return pickBtn(p, "", `class="lv${lvl}" title="${esc(weekLabel(p))}" aria-label="${esc(weekLabel(p))}"`);
    }).join("")}</div></div>`).join("");
    return `<div class="pick-year"><h4>${y}</h4><div class="pick-months">${cells}</div></div>`;
  }).join("");
  return `<p class="pick-hint">Ein Kästchen je Kalenderwoche; gefüllt = Sitzungswoche, dunkler = mehr Stunden im Plenum.</p>
    <div class="pick-scroll">${html}</div>`;
}

// sitting days: month calendar, ‹ › between months with sessions
function dayPicker() {
  const days = D.periods.day;
  const months = [...new Set(days.map((p) => p.key.slice(0, 7)))];
  let mi = months.indexOf(pickerMonth);
  if (mi < 0) { mi = months.length - 1; pickerMonth = months[mi]; }
  const [y, m] = pickerMonth.split("-").map(Number);
  const byKey = new Map(days.map((p) => [p.key, p]));
  const first = new Date(Date.UTC(y, m - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7, len = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [...Array(lead).fill(`<i></i>`)];
  for (let dd = 1; dd <= len; dd++) {
    const key = `${pickerMonth}-${String(dd).padStart(2, "0")}`;
    const p = byKey.get(key);
    cells.push(p ? pickBtn(p, String(dd), `aria-label="${esc(stepLabel(p))}"`) : `<span>${dd}</span>`);
  }
  const years = [...new Set(months.map((k) => k.slice(0, 4)))].reverse();
  const nav = (k, sym, label) => (k ? `<button type="button" class="pick-nav" data-month="${k}" aria-label="${label}">${sym}</button>` : `<span class="pick-nav"></span>`);
  return `<div class="pick-head">${nav(months[mi - 1], "‹", "Früherer Monat mit Sitzungen")}
      <strong>${MONTHS[m - 1]}</strong>
      <select id="picker-year" aria-label="Jahr">${years.map((yy) => `<option${+yy === y ? " selected" : ""}>${yy}</option>`).join("")}</select>
      ${nav(months[mi + 1], "›", "Späterer Monat mit Sitzungen")}</div>
    <div class="pick-days">${DOW.map((x) => `<b>${x}</b>`).join("")}${cells.join("")}</div>`;
}

let tileRegistry = {};
// a dashboard card; its share button opens the tile with the same ID
function card(tile, { k, h, big, unit, sub }) {
  if (!tile) return "";
  tileRegistry[tile.id] = tile;
  return `<article class="card">
    <div class="k">${esc(k)}</div><div class="h">${esc(h)}</div>
    <div class="big">${esc(big)}${unit ? `<small>${esc(unit)}</small>` : ""}</div>
    <div class="sub">${esc(sub || "")}</div>
    <button class="card-share" data-tile="${tile.id}" aria-label="${esc(h)} teilen" title="Teilen">${SHARE_ICON}</button>
  </article>`;
}

function renderHighlights() {
  const P = A.plenum, S = A.speakers, T = P.longestTime;
  const kick = periodLabel();
  const top = S.reden[0], clap = S.applause[0];
  $("#highlight-cards").innerHTML = [
    S.longest && card(speakerTile("longest"), { k: kick, h: "Längste Rede", big: n(minutes(S.longest.words)), unit: "Min.",
      sub: `${personLabel(S.longest.p)}, ${fmtDate(S.longest.date)}` }),
    top && card(speakerTile("reden"), { k: kick, h: "Meiste Reden", big: n(top.value), unit: "Reden", sub: personLabel(top.p) }),
    clap && card(speakerTile("applause"), { k: kick, h: "Meister Beifall", big: n(clap.value), unit: "Beifallsvermerke", sub: personLabel(clap.p) }),
    T && !isDay() && card(plenumTile("laengster-sitzungstag"), { k: kick, h: "Längster Sitzungstag", big: fmtHM(T.minutes), unit: "Stunden",
      sub: `${fmtDate(T.date)} · ${n(T.reden)} Reden` }),
  ].filter(Boolean).join("");
}

// plenum tiles (whole Bundestag, independent of the speaker metric)
function plenumTile(kind) {
  const P = A.plenum;
  const L = P.longestDay, Sh = P.shortestDay, M = P.mostSpeechesDay, T = P.longestTime, l = P.latest[0];
  const base = { id: kind, scope: "plenum" };
  const w = when();
  switch (kind) {
    case "sitzungstage": return finish({ ...base, title: "Sitzungstage",
      headline: `Der Bundestag tagte ${w} an`, big: n(P.sittingDays), unit: "Sitzungstagen",
      sub: `Plenarsitzungen mit ${n(P.totals.reden)} Reden und ${mio(P.totals.words)} gesprochenen Wörtern` });
    case "spaeteste-sitzung": return l && finish({ ...base, title: "Die späteste Sitzung",
      headline: `Die späteste Sitzung des Bundestages ${w} endete um`, big: l.end, unit: "Uhr",
      sub: l.end < "06:00" ? `nachts, nach dem Sitzungstag vom ${fmtDate(l.date)}` : `am ${fmtDate(l.date)}`,
      listHead: "Die nächstspäteren Sitzungsenden:",
      list: P.latest.slice(1, 5).map((x) => ({ label: `Sitzung vom ${fmtDate(x.date)}`, value: `${x.end} Uhr`, raw: 1 })), numbered: false });
    case "laengster-sitzungstag": return T && finish({ ...base, title: "Der längste Sitzungstag",
      headline: `Der längste Sitzungstag des Bundestages ${w} dauerte`, big: fmtHM(T.minutes), unit: "Stunden",
      sub: `am ${fmtDate(T.date)}, von der Eröffnung bis zum Schluss der Sitzung, mit ${n(T.reden)} Reden`,
      listHead: "Die nächstlängsten Sitzungstage:",
      list: P.longestTimeList.slice(1, 5).map((x) => ({ label: fmtDate(x.date), value: `${fmtHM(x.minutes)} Std.`, raw: x.minutes })), numbered: false });
    case "wortreichster-sitzungstag": return L && finish({ ...base, title: "Der wortreichste Sitzungstag",
      headline: `Am wortreichsten Sitzungstag des Bundestages ${w} fielen`, big: n(L.words), unit: "Wörter",
      sub: `am ${fmtDate(L.date)} in ${n(L.reden)} Reden, ${fmtHours(L.words)} Redezeit`,
      listHead: "Die nächstwortreichsten Sitzungstage:",
      list: [...P.days].sort((a, b) => b.words - a.words).slice(1, 5).map((x) => ({ label: fmtDate(x.date), value: `${n(x.words)} Wörter`, raw: x.words })), numbered: false });
    case "meiste-reden-an-einem-tag": return M && finish({ ...base, title: "Die meisten Reden an einem Tag",
      headline: `Die meisten Reden an einem Tag ${inBT()} gab es am`, who: fmtDate(M.date),
      big: n(M.reden), unit: "Reden", sub: `in ${M.sessions > 1 ? `${M.sessions} Sitzungen` : "einer Sitzung"}; gezählt sind Reden in Debatten ab 50 Wörtern` });
    case "kuerzester-sitzungstag": return Sh && finish({ ...base, title: "Der kürzeste Sitzungstag",
      headline: `Am kürzesten Sitzungstag des Bundestages ${w} fielen nur`, big: n(Sh.words), unit: "Wörter",
      sub: `am ${fmtDate(Sh.date)} in ${n(Sh.reden)} Reden` });
  }
  return null;
}

function metricItems(m) {
  return m.items().slice(0, 10);
}

function renderSpeakers() {
  const m = METRICS.find((x) => x.id === state.metric);
  document.querySelectorAll("#speaker-metrics button").forEach((b) =>
    b.setAttribute("aria-selected", String(b.dataset.metric === m.id)));
  $("#speaker-desc").textContent = m.desc;
  const items = metricItems(m).slice(0, isCompact() ? 5 : 10);
  if (!items.length) { $("#speaker-ranking").innerHTML = `<li class="empty">Keine Daten für diese Auswahl.</li>`; return; }
  const max = Math.max(...items.map((x) => x.value));
  $("#speaker-ranking").innerHTML = items.map((it, i) => {
    const f = personFacIdx(it.p);
    const meta = [personFac(it.p) || D.persons.party[it.p] || "", m.extra ? m.extra(it.value, it) : ""].filter(Boolean).join(" · ");
    const frac = m.asc ? Math.min(...items.map((x) => x.value)) / it.value : it.value / max;
    return `<li style="--fc:${facColor(f)}">
      <span class="pos">${i + 1}</span>
      <span class="who"><span class="name"><i class="fdot" aria-hidden="true"></i><a href="${urlFor({ mdb: D.persons.id[it.p] })}">${esc(person(it.p))}</a></span><br><span class="meta">${esc(meta)}</span></span>
      <span class="val">${m.fmt(it.value)}<small>${esc(m.unit)}</small></span>
      <span class="track" aria-hidden="true"><i style="width:${(frac * 100).toFixed(1)}%"></i></span>
    </li>`;
  }).join("");
}

// tile sentence per speaker ranking: headline ends with the verb, the person follows ("who")
const SPEAKER_TEXT = {
  reden: { head: (bt) => `Die meisten Reden ${bt} hielt`, def: () => "gezählt sind Reden in Debatten ab 50 Wörtern, ohne Fragestunde und Kurzinterventionen" },
  words: { head: (bt) => `Die meisten Wörter ${bt} sprach`, def: (t) => `${fmtHours(t.value)} Redezeit, alle Redebeiträge zusammen` },
  calls: { head: (bt) => `Die meisten Zwischenrufe ${bt} machte`, def: () => "gezählt sind Zwischenrufe, die im Plenarprotokoll mit Namen vermerkt sind" },
  questions: { head: (bt) => `Die meisten Fragen ${bt} stellte`,
    def: (t) => `davon ${n(A.speakers.zwischenfragen[t.p])} Zwischenfragen in Debatten, die übrigen in Fragestunde und Regierungsbefragung` },
  longest: { head: (bt) => `Die längste Rede ${bt} hielt`, def: (t) => `${fmtMin(t.value)} Redezeit, am ${fmtDate(t.date)}` },
  avg: { head: (bt) => `Die im Schnitt längsten Reden ${bt} hielt`, unit: "Wörter pro Rede",
    def: (t) => `${fmtMin(t.value)} pro Rede, bei mindestens ${MIN_SPEECHES_FOR_AVG} Reden` },
  shortest: { head: (bt) => `Die kürzeste Rede ${bt} hielt`, def: (t) => `${fmtMin(t.value)}, am ${fmtDate(t.date)}; als Rede zählen Beiträge ab 50 Wörtern` },
  received: { head: (bt) => `Am häufigsten unterbrochen wurde ${bt}`, unit: "Zwischenrufe", def: () => "gezählt sind Zwischenrufe während der eigenen Reden, laut Plenarprotokoll" },
  applause: { head: (bt) => `Den meisten Beifall ${bt} bekam`, unit: "Beifallsvermerke",
    def: () => "Vermerke wie „Beifall bei der SPD“ im Plenarprotokoll, während der eigenen Reden" },
};

function speakerTile(metricId = state.metric) {
  const m = METRICS.find((x) => x.id === metricId);
  const items = metricItems(m);
  const top = items[0];
  if (!top) return null;
  const T = SPEAKER_TEXT[m.id];
  const listHead = { longest: "Die nächstlängsten Reden:", shortest: "Die nächstkürzeren Reden:" }[m.id];
  return finish({
    id: SPEAKER_SLUG[m.id], scope: "speakers", metric: m.id, listHead,
    title: m.label, headline: T.head(inBT()), who: personLabel(top.p),
    big: m.fmt(top.value), unit: T.unit ?? m.unit, sub: withNote(filterNote({ faction: true, gov: true }), T.def(top)),
    list: items.slice(1, 6).map((it) => ({ label: personLabel(it.p), value: m.fmt(it.value), raw: m.asc ? 1 / it.value : it.value, fc: personFacIdx(it.p) })),
    listStart: 2,
  });
}

// --- sitting week ---------------------------------------------------------------------------
// compared with the average week of the legislative period (median, data.js typicalWeek);
// with a faction filter the figures (except the sitting time) are the faction's
const WEEK_CARDS = [
  { id: "minutes", h: () => (state.faction >= 0 ? "Sitzungszeit (ganzes Plenum)" : "Sitzungszeit"), unit: "Stunden", fmt: (v) => (isDay() ? fmtHM(Math.round(v)) : n(v / 60)) },
  { id: "reden", h: () => (state.faction >= 0 ? "Reden der Fraktion" : "Reden"), unit: "Reden", fmt: n },
  { id: "words", h: () => (state.faction >= 0 ? "Gesprochene Wörter der Fraktion" : "Gesprochene Wörter"), unit: "Wörter", fmt: n },
  { id: "calls", h: () => (state.faction >= 0 ? "Zwischenrufe aus der Fraktion" : "Zwischenrufe während Reden"), unit: "Rufe", fmt: n },
  { id: "zwischenfragen", h: () => (state.faction >= 0 ? "Zwischenfragen ihrer Abgeordneten" : "Zwischenfragen"), unit: "Fragen", fmt: n },
  { id: "applause", h: () => (state.faction >= 0 ? "Beifall bei ihren Reden" : "Beifall"), unit: "Vermerke", fmt: n },
];
const WEEKDAY = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const weekday = (iso) => WEEKDAY[new Date(`${iso}T12:00:00Z`).getUTCDay()];
const lpLabel = (lp) => D.meta.lps[lp]?.label ?? `${lp}. Wahlperiode`;
// "KW 48 · 24.–27.11.2026"
const weekLabel = (p) => `KW ${Number(p.key.slice(5))} · ${p.short}`;
// "eine durchschnittliche Sitzungswoche" | "ein durchschnittlicher Sitzungstag"
const avgUnit = () => (isDay() ? "einem durchschnittlichen Sitzungstag" : "einer durchschnittlichen Sitzungswoche");

// totals of the week and the average week; an incomplete week is not compared (the missing days
// would look like a quiet week). filtered: with the dashboard's faction/government filter
function weekData({ filtered = true } = {}) {
  const f = filtered ? { faction: state.faction, includeGov: state.includeGov } : {};
  const type = A.period.type;
  const T = periodTotals(D, type, f)[A.period.key];
  const typ = A.period.running ? { n: 0 } : typicalPeriod(D, type, A.period.lp, f);
  const all = periodTotals(D, type)[A.period.key];
  return { T: { ...T, minutes: all.minutes }, typ: { ...typ, minutes: typicalPeriod(D, type, A.period.lp).minutes } };
}

// "▲ 27 % über dem Durchschnitt (Ø 27)" (HTML)
function vsAverage(v, avg, fmt) {
  if (!avg) return "";
  const d = Math.round((v / avg - 1) * 100);
  // the words in .long are left out on phones: "▲ 27 % (Ø 27)"
  if (d === 0) return `<span class="long">genau im Durchschnitt </span>(Ø\u00a0${esc(fmt(avg))})`;
  return `${d > 0 ? "▲" : "▼"} ${n(Math.abs(d))} %<span class="long"> ${d > 0 ? "über" : "unter"} dem Durchschnitt</span> (Ø\u00a0${esc(fmt(avg))})`;
}

function renderWeek() {
  const { T, typ } = weekData();
  $("#share-week").innerHTML = SHARE_ICON;
  $("#h-week").textContent = isDay() ? "Der Tag im Überblick" : "Die Woche im Überblick";
  $("#week-days-title").textContent = isDay() ? "Der Sitzungstag" : "Die Sitzungstage";
  $("#week-desc").textContent = A.period.running
    ? "Der Vergleich mit einer durchschnittlichen Sitzungswoche folgt, sobald alle Protokolle dieser Woche veröffentlicht sind."
    : typ.n ? `Verglichen mit ${avgUnit()} der ${lpLabel(A.period.lp)}.` : "";
  const kick = periodLabel();
  $("#week-cards").innerHTML = WEEK_CARDS.map((c) => {
    const avg = typ.n ? typ[c.id] : null;
    const dir = avg ? Math.sign(Math.round((T[c.id] / avg - 1) * 100)) : 0;
    return `<article class="card week-card">
      <div class="k">${esc(kick)}</div><div class="h">${esc(c.h())}</div>
      <div class="big">${esc(c.fmt(T[c.id]))}<small>${esc(c.unit)}</small></div>
      <div class="sub cmp-${dir > 0 ? "up" : dir < 0 ? "down" : "eq"}">${avg ? vsAverage(T[c.id], avg, c.fmt) : ""}</div>
    </article>`;
  }).join("");

  // one bar per sitting day, on a clock from 8 to 2 o'clock (late sessions run past midnight)
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const AX0 = 8 * 60, AX1 = 26 * 60;
  const days = A.plenum.days.map((day) => {
    const ses = A.period.sessions.filter((i) => D.sessions.date[i] === day.date && D.sessions.start[i] && D.sessions.end[i]);
    if (!ses.length) return { ...day };
    const start = Math.min(...ses.map((i) => toMin(D.sessions.start[i])));
    const ends = ses.map((i) => { const e = toMin(D.sessions.end[i]); return e < toMin(D.sessions.start[i]) ? e + 1440 : e; });
    const end = Math.max(...ends);
    return { ...day, start, end, from: D.sessions.start[ses[0]], to: D.sessions.end[ses[ends.indexOf(end)]] };
  });
  const pos = (m) => `${(((Math.min(Math.max(m, AX0), AX1) - AX0) / (AX1 - AX0)) * 100).toFixed(2)}%`;
  const ticks = [8, 12, 16, 20, 24].map((h) => `<span class="tick" style="left:${pos(h * 60)}">${h} Uhr</span>`).join("");
  $("#week-days").innerHTML = days.map((x) => `<div class="day-row">
      <div class="day-label"><strong>${weekday(x.date)}</strong> ${esc(fmtDate(x.date).slice(0, 6))}</div>
      <div class="day-track">${x.start != null ? `<i style="left:${pos(x.start)};width:calc(${pos(x.end)} - ${pos(x.start)})"></i>` : ""}</div>
      <div class="day-meta">${x.start != null ? `${esc(x.from)}–${esc(x.to)} Uhr · ` : ""}${n(x.reden)} Reden</div>
    </div>`).join("") + `<div class="day-row day-axis"><div></div><div class="day-ticks">${ticks}</div><div></div></div>`;

  const t = weekTile();
  tileRegistry[t.id] = t;
}

// the week tile always shows the whole Bundestag
function weekTile() {
  const { T, typ } = weekData({ filtered: false });
  const avg = (k) => (typ.n ? ` (Ø ${n(k === "minutes" ? typ[k] / 60 : typ[k])})` : "");
  const rows = [["Reden", "reden"], ["Zwischenrufe", "calls"], ["Zwischenfragen", "zwischenfragen"], ["Beifallsvermerke", "applause"]];
  const day = isDay();
  const hours = (m) => (day ? fmtHM(Math.round(m)) : n(m / 60));
  const average = typ.n ? `; ${day ? "ein durchschnittlicher Sitzungstag" : "eine durchschnittliche Sitzungswoche"} der ${lpLabel(A.period.lp)} dauert ${hours(typ.minutes)} Stunden` : "";
  return finish({
    id: day ? "der-tag" : "die-woche", scope: "week", title: day ? "Der Tag im Bundestag" : "Die Woche im Bundestag",
    headline: day ? `Am ${A.period.short} tagte der Bundestag` : `In der Sitzungswoche ${A.period.short} tagte der Bundestag`,
    big: hours(T.minutes), unit: "Stunden", capSep: "",
    sub: (day ? (typ.n ? average.slice(2) : "") : `an ${T.days > 1 ? `${n(T.days)} Sitzungstagen` : "einem Sitzungstag"}${average}`)
      + (A.period.running ? "; noch nicht alle Protokolle veröffentlicht" : ""),
    listHead: typ.n ? `Balken: ${day ? "dieser Tag" : "diese Woche"} · Strich: Durchschnitt (Ø)` : undefined, numbered: false,
    // bars: the week relative to the average week, scale up to twice the average (none while incomplete)
    maxVal: 2, list: typ.n ? rows.map(([label, k]) => ({ label, value: `${n(T[k])}${avg(k)}`, raw: T[k] / typ[k], mark: 1 })) : undefined,
  });
}

// --- plenum ----------------------------------------------------------------------------------
function renderPlenum() {
  const P = A.plenum;
  const kpis = [
    [n(P.sittingDays), "Sitzungstage"],
    [n(P.sessions), "Sitzungen"],
    [n(P.totals.reden), "Reden"],
    ...(P.totalMinutes ? [[n(Math.round(P.totalMinutes / 60)), "Stunden im Plenum"]] : []),
    [`${(P.totals.words / 1e6).toLocaleString("de-DE", { maximumFractionDigits: 1 })} Mio.`, "gesprochene Wörter"],
    [n(P.totals.calls), "Zwischenrufe während Reden"],
    [n(P.totals.befragung), "Fragen & Antworten (Fragestunde, Befragung)"],
  ];
  $("#plenum-kpis").innerHTML = kpis.map(([v, l]) => `<div class="kpi"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`).join("");
  renderTimeline();

  const kick = A.period.label;
  // "Längster Sitzungstag" is a highlight already
  const L = P.longestDay, Sh = P.shortestDay, M = P.mostSpeechesDay, l = P.latest[0];
  const out = [
    l && card(plenumTile("spaeteste-sitzung"), { k: kick, h: "Späteste Sitzung", big: l.end, unit: "Uhr", sub: `Sitzung vom ${fmtDate(l.date)}` }),
    L && card(plenumTile("wortreichster-sitzungstag"), { k: kick, h: "Wortreichster Sitzungstag", big: n(L.words), unit: "Wörter", sub: `${fmtDate(L.date)} · ${n(L.reden)} Reden` }),
    M && card(plenumTile("meiste-reden-an-einem-tag"), { k: kick, h: "Meiste Reden an einem Tag", big: n(M.reden), unit: "Reden", sub: fmtDate(M.date) }),
    Sh && card(plenumTile("kuerzester-sitzungstag"), { k: kick, h: "Kürzester Sitzungstag", big: n(Sh.words), unit: "Wörter", sub: `${fmtDate(Sh.date)} · ${n(Sh.reden)} Reden` }),
  ].filter(Boolean);
  $("#plenum-cards").innerHTML = out.join("");
}

function renderTimeline() {
  if (!A) return;
  const el = $("#timeline");
  const days = A.plenum.days;
  const W = el.clientWidth || 600, H = el.clientHeight || 220;
  const m = { l: 44, r: 8, t: 8, b: 22 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const max = Math.max(...days.map((d) => d.words), 1);
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const bw = iw / Math.max(days.length, 1);
  const gap = bw > 4 ? 1 : 0;
  const y = (v) => m.t + ih - (v / top) * ih;
  const longest = A.plenum.longestDay?.date;
  let grid = "", bars = "", ticks = "";
  for (let v = 0; v <= top; v += step) {
    grid += `<line x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`;
    ticks += `<text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${v >= 1000 ? `${v / 1000}k` : v}</text>`;
  }
  days.forEach((d, i) => {
    const x = m.l + i * bw;
    const h = Math.max(1, ih - (y(d.words) - m.t));
    bars += `<rect class="b${d.date === longest ? " hi" : ""}" x="${x + gap / 2}" y="${m.t + ih - h}" width="${Math.max(1, bw - gap)}" height="${h}" rx="${bw > 8 ? 2 : 0}"/>`;
  });
  // year labels on the x axis
  let lastYear = null;
  days.forEach((d, i) => {
    const yr = d.date.slice(0, 4);
    if (yr !== lastYear) {
      ticks += `<text x="${m.l + i * bw}" y="${H - 4}">${yr}</text>`;
      lastYear = yr;
    }
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Säulendiagramm: Wörter pro Sitzungstag, ${days.length} Tage">
    <rect class="panel" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}"/>
    <g class="grid">${grid}</g><g>${bars}</g><g class="axis">${ticks}</g></svg>`;
  const svg = el.querySelector("svg");
  const tip = $("#tooltip");
  svg.addEventListener("mousemove", (e) => {
    const r = svg.getBoundingClientRect();
    const i = Math.floor((e.clientX - r.left - m.l) / bw);
    if (i < 0 || i >= days.length) { tip.hidden = true; return; }
    const d = days[i];
    tip.innerHTML = `<strong>${fmtDate(d.date)}</strong><br>${n(d.words)} Wörter · ${n(d.reden)} Reden${d.sessions > 1 ? `<br>${d.sessions} Sitzungen` : ""}`;
    tip.hidden = false;
    tip.style.left = `${Math.min(e.clientX + 14, window.innerWidth - 200)}px`;
    tip.style.top = `${e.clientY + 14}px`;
  });
  svg.addEventListener("mouseleave", () => (tip.hidden = true));
}

function niceStep(max) {
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((s) => s >= raw);
}

// --- factions ---------------------------------------------------------------------------------
function renderFactions() {
  const F = [...A.factions].sort((a, b) => b.seats - a.seats);
  const max = Math.max(...F.map((x) => Math.max(x.speechShare, x.seatShare)), 0.01);
  $("#bs-chart").innerHTML = F.filter((x) => x.name !== "fraktionslos" || x.speechShare > 0).map((x) => `
    <div class="bs-row" style="--fc:${facColor(x.f)}">
      <div class="bs-label">${esc(x.name)}</div>
      <div class="bs-bars">
        <div class="bs-bar speech" title="Redeanteil ${pct(x.speechShare)}"><i style="width:${(x.speechShare / max * 85).toFixed(1)}%"></i><span>Rede ${pct(x.speechShare)}</span></div>
        <div class="bs-bar seat" title="Sitzanteil ${pct(x.seatShare)}"><i style="width:${(x.seatShare / max * 85).toFixed(1)}%"></i><span>Sitze ${pct(x.seatShare)}</span></div>
      </div>
    </div>`).join("");

  $("#faction-table").innerHTML = `<thead><tr><th>Fraktion</th><th>Ø Sitze</th><th>Redner:innen</th><th>Reden</th><th>Redeanteil</th><th>Sitzanteil</th><th>Rede/Sitz-Index</th><th>Zwischenrufe</th><th>pro Sitz</th><th>Beifall</th></tr></thead>
    <tbody>${F.map((x) => `<tr>
      <td><i class="fdot" style="--fc:${facColor(x.f)}"></i>${esc(x.name)}</td>
      <td>${n(x.seats)}</td><td>${n(x.speakers)}</td><td>${n(x.reden)}</td>
      <td>${pct(x.speechShare)}</td><td>${pct(x.seatShare)}</td>
      <td>${x.index != null ? x.index.toLocaleString("de-DE", { maximumFractionDigits: 2, minimumFractionDigits: 2 }) : "–"}</td>
      <td>${n(x.calls)}</td><td>${x.callsPerSeat != null ? x.callsPerSeat.toLocaleString("de-DE", { maximumFractionDigits: 1 }) : "–"}</td>
      <td>${n(x.applause)}</td></tr>`).join("")}</tbody>`;

  const kick = A.period.label;
  const out = [];
  const over = F.filter((x) => x.index != null && x.seats >= 5).sort((a, b) => b.index - a.index)[0];
  if (over) out.push(card(factionTile("index"),
    { k: kick, h: "Redet über ihrem Sitzanteil", big: pct(over.speechShare), unit: "Redeanteil", sub: `${over.name} bei ${pct(over.seatShare)} der Sitze` }));
  const speakers = [...F].sort((a, b) => b.speakers - a.speakers)[0];
  if (speakers) out.push(card(factionTile("speakers"),
    { k: kick, h: "Meiste Redner:innen", big: n(speakers.speakers), unit: "Personen", sub: speakers.name }));
  const perSeat = F.filter((x) => x.seats >= 5).sort((a, b) => b.callsPerSeat - a.callsPerSeat)[0];
  if (perSeat) out.push(card(factionTile("callsPerSeat"),
    { k: kick, h: "Zwischenrufe pro Sitz", big: perSeat.callsPerSeat.toLocaleString("de-DE", { maximumFractionDigits: 1 }), unit: "je MdB", sub: perSeat.name }));
  const loud = [...F].sort((a, b) => b.calls - a.calls)[0];
  if (loud) out.push(card(factionTile("calls"),
    { k: kick, h: "Lauteste Fraktion", big: n(loud.calls), unit: "Zwischenrufe", sub: `${loud.name} · ${n(loud.callsPerSeat)} pro Sitz` }));
  $("#faction-cards").innerHTML = out.join("");
}

function factionTile(kind = "share") {
  // faction comparisons always cover all factions, also when the dashboard filters one
  const all = state.faction >= 0 ? aggregate(D, { ...state, faction: -1 }) : A;
  const F = all.factions.filter((x) => x.seats >= 1 || x.words > 0);
  const bt = inBT();
  const dec = (d) => (v) => v.toLocaleString("de-DE", { maximumFractionDigits: d, minimumFractionDigits: d });
  const cfg = {
    share: { title: "Redeanteil der Fraktionen", head: `Den größten Anteil an der Redezeit ${bt} hatte`, art: "die", key: "speechShare", fmt: pct, unit: "der Redezeit",
      def: (x) => `bei ${pct(x.seatShare)} der Sitze; Redezeit gemessen in gesprochenen Wörtern in Debatten` },
    index: { title: "Rede-Sitz-Index", head: `Gemessen an ihren Sitzen redete ${bt} am meisten`, art: "die", key: "index",
      fmt: (v) => `${v >= 1 ? "+" : "−"}${n(Math.abs(v - 1) * 100)} %`, unit: "Redezeit über dem Sitzanteil",
      def: (x) => `${pct(x.speechShare)} der Redezeit bei ${pct(x.seatShare)} der Sitze` },
    calls: { title: "Die lauteste Fraktion", head: `Die meisten Zwischenrufe ${bt} kamen von`, art: "der", key: "calls", fmt: n, unit: "Zwischenrufe",
      def: (x) => `${dec(0)(x.callsPerSeat)} pro Sitz; Zwischenrufe ihrer Abgeordneten laut Plenarprotokoll` },
    callsPerSeat: { title: "Zwischenrufe pro Sitz", head: `Die meisten Zwischenrufe pro Sitz ${bt} kamen von`, art: "der", key: "callsPerSeat", fmt: dec(1), unit: "Zwischenrufe pro Sitz",
      def: (x) => `${n(x.calls)} Zwischenrufe bei im Schnitt ${n(x.seats)} Sitzen` },
    speakers: { title: "Redner:innen je Fraktion", head: `Die meisten Redner:innen ${bt} stellte`, art: "die", key: "speakers", fmt: n, unit: "Personen",
      def: () => "Personen mit mindestens einer Rede für die Fraktion" },
  }[kind];
  const rows = F.filter((x) => x[cfg.key] != null && (kind === "share" || kind === "calls" || kind === "speakers" || x.seats >= 5))
    .sort((a, b) => b[cfg.key] - a[cfg.key]);
  const top = rows[0];
  if (!top) return null;
  return finish({
    id: FACTION_SLUG[kind], scope: "factions",
    title: cfg.title, headline: cfg.head, who: facLabel(top.name),
    whoCaption: `${cfg.art} ${facLabel(top.name)}`,
    big: cfg.fmt(top[cfg.key]), unit: cfg.unit, sub: withNote(filterNote({ gov: true }), cfg.def(top)),
    list: rows.slice(1, 7).map((x) => ({ label: x.name, value: cfg.fmt(x[cfg.key]), raw: x[cfg.key], fc: x.f })),
    listStart: 2,
  });
}

// --- share dialog ------------------------------------------------------------------------------
let currentTile = null, currentFormat = "square", currentUrl = SITE, currentFile = null;

function setupDialog() {
  $("#tile-formats").insertAdjacentHTML("beforeend", Object.entries(FORMATS).filter(([, f]) => !f.hidden).map(([k, f]) =>
    `<label><input type="radio" name="fmt" value="${k}"${k === currentFormat ? " checked" : ""}> ${esc(f.label)}</label>`).join(""));
  $("#tile-formats").addEventListener("change", (e) => { currentFormat = e.target.value; drawTile(); });
  $("#tile-download").addEventListener("click", async () => {
    const blob = await canvasToBlob($("#tile-canvas"));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `parlstats-${currentTile.id}-${currentFormat}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  $("#tile-share").innerHTML = SHARE_ICON;
  // no await before share(): the share sheet needs the click's user gesture (Safari/iOS)
  $("#tile-share").addEventListener("click", () => {
    const file = currentFile?.tile === currentTile && currentFile.format === currentFormat ? currentFile.file : null;
    share({ title: currentTile.title, text: $("#tile-caption").value, url: currentUrl, file }).then(status);
  });
  $("#tile-copy").addEventListener("click", () => copy(shareText()).then(status));
  $("#tile-link").addEventListener("focus", (e) => e.target.select());
}

function status(result) {
  const el = $("#tile-status");
  el.textContent = SHARE_STATUS[result] ?? "";
  if (result === "failed") $("#tile-caption").select();
  clearTimeout(status.t);
  status.t = setTimeout(() => (el.textContent = ""), 4000);
}

// --- MdB list + profile ---------------------------------------------------------------------
let personQuery = "";
const fold = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const lastName = (name) => name.split(" ").pop();

function renderPersons() {
  const P = A.perPerson;
  const q = fold(personQuery.trim());
  const list = [];
  for (let p = 0; p < D.persons.name.length; p++) {
    if (!(P.words[p] > 0 || P.calls[p] > 0)) continue;
    if (state.faction >= 0 && personFacIdx(p) !== state.faction) continue;
    if (q && !fold(D.persons.name[p]).includes(q)) continue;
    list.push(p);
  }
  list.sort((a, b) => lastName(D.persons.name[a]).localeCompare(lastName(D.persons.name[b]), "de")
    || D.persons.name[a].localeCompare(D.persons.name[b], "de"));
  $("#person-count").textContent = `${n(list.length)} Personen`;
  $("#person-list").innerHTML = list.map((p) => {
    const meta = [personFac(p) || D.persons.party[p], P.reden[p] ? `${n(P.reden[p])} Reden` : null].filter(Boolean).join(" · ");
    return `<li style="--fc:${facColor(personFacIdx(p))}"><a href="${urlFor({ mdb: D.persons.id[p] })}">
      <span class="pn"><i class="fdot" aria-hidden="true"></i>${esc(person(p))}</span><span class="pm">${esc(meta)}</span></a></li>`;
  }).join("") || `<li class="empty">Keine Treffer.</li>`;
}

let personIdx = null;
let currentProfile = null;
const KIND_LABEL = { // [singular, plural]
  rede: ["Rede", "Reden"], befragung: ["Beitrag in Fragestunde/Befragung", "Beiträge in Fragestunde/Befragung"],
  kurzintervention: ["Kurzintervention", "Kurzinterventionen"], erwiderung: ["Erwiderung", "Erwiderungen"],
  kurzbeitrag: ["Kurzbeitrag", "Kurzbeiträge"] };

function renderProfile() {
  personIdx ??= new Map(D.persons.id.map((id, i) => [id, i]));
  const p = personIdx.get(state.mdb);
  const el = $("#profile");
  const back = `<a class="back" href="${urlFor({ mdb: null })}">← Zur Übersicht</a>`;
  if (p == null) { el.innerHTML = `${back}<p class="note">Diese Person ist in den Daten nicht enthalten.</p>`; return; }
  // compare against everybody, independent of the faction/role filter
  const pr = personProfile(D, aggregate(D, { ...state, faction: -1, includeGov: true }), p);
  currentProfile = pr;
  const fName = facName(pr.faction);
  const born = D.persons.born[p], wps = D.persons.wps[p], wkr = D.persons.wkr[p];
  const meta = [
    fName || D.persons.party[p],
    D.persons.party[p] && D.persons.party[p] !== fName ? `Partei: ${D.persons.party[p]}` : null,
    born ? `Jahrgang ${born}` : null,
    wps ? `MdB in der ${wps.split(",").join(", ")}. Wahlperiode` : null,
    wkr,
  ].filter(Boolean);
  const kinds = Object.entries(pr.kinds).sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${n(v)} ${KIND_LABEL[k]?.[v === 1 ? 0 : 1] ?? k}`).join(" · ");

  let body;
  if (!pr.nSpeeches && !pr.metrics.find((m) => m.id === "calls").value) {
    body = `<p class="note">Im Zeitraum ${esc(A.period.label)} gibt es keine Redebeiträge oder Zwischenrufe dieser Person.</p>`;
  } else {
    const cards = pr.metrics.map((m) => {
      if (m.value == null) return "";
      const v = m.id === "avg" ? `${n(m.value)}<small>${esc(m.unit)} · ${fmtMin(m.value)}</small>` : `${n(m.value)}<small>${esc(m.unit)}</small>`;
      if (!m.all || m.all.rank == null) {
        return `<div class="pm-card"><div class="l">${esc(m.label)}</div><div class="v">${v}</div>
          <div class="pm-rank">${m.id === "avg" ? `Vergleich erst ab ${MIN_SPEECHES_FOR_AVG} Reden` : "kein Vergleich (nicht als Abgeordnete/r im Zeitraum)"}</div></div>`;
      }
      const facRank = m.fac && m.fac.rank != null ? ` · Rang ${n(m.fac.rank)} von ${n(m.fac.n)} in der Fraktion` : "";
      const pos = (x) => `${(Math.min(Math.max(x, 0), 1) * 100).toFixed(1)}%`;
      return `<div class="pm-card"><div class="l">${esc(m.label)}</div><div class="v">${v}</div>
        <div class="pm-rank">Rang ${n(m.all.rank)} von ${n(m.all.n)}${facRank}</div>
        <div class="pstrip" role="img" aria-label="Mehr als ${Math.round(m.all.percentile * 100)} % aller Abgeordneten">
          <span class="ptrack"></span>
          <i class="pmed" style="left:${pos(m.all.medianPercentile)}" title="Median aller Abgeordneten: ${n(m.all.median)}"></i>
          ${m.facMedianPos != null ? `<i class="pfac" style="left:${pos(m.facMedianPos)}" title="Median ${esc(fName || "")}: ${n(m.fac.median)}"></i>` : ""}
          <b class="pdot" style="left:${pos(m.all.percentile)}"></b>
        </div>
        <div class="pm-legend"><span><i style="background:var(--text-3)"></i>Median alle: ${n(m.all.median)}</span>
          ${m.fac ? `<span><i style="background:var(--fc)"></i>Median ${esc(fName || "")}: ${n(m.fac.median)}</span>` : ""}</div></div>`;
    }).join("");
    const speeches = pr.longest.map((x) => `<li><span><span class="sd">${fmtDate(x.date)}</span>
      <span class="sm">· ${n(x.words)} Wörter · ${fmtMin(x.words)}</span></span>
      ${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">Plenarprotokoll ${x.lp}/${x.no} (PDF)</a>` : ""}</li>`).join("");
    body = `<p class="metric-desc">${esc(A.period.label)} · ${kinds || "keine Redebeiträge"}.
        Verglichen mit ${n(pr.population)} Abgeordneten, die im Zeitraum mindestens einmal als Abgeordnete geredet haben;
        die Skala zeigt den Rang als Perzentil (links wenig, rechts viel).</p>
      <div class="pm-grid">${cards}</div>
      ${speeches ? `<h3 class="sub-h">Längste Reden</h3><ol class="speech-list">${speeches}</ol>` : ""}`;
  }
  el.style.setProperty("--fc", facColor(pr.faction));
  el.innerHTML = `${back}
    <div class="profile-head"><h2><i class="fdot" aria-hidden="true"></i>${esc(person(p))}</h2>
      <ul class="profile-meta">${meta.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>
      <div class="profile-actions"><button class="share-btn icon" id="share-person" aria-label="Steckbrief teilen" title="Teilen">${SHARE_ICON}</button></div></div>
    ${body}`;
  $("#share-person").addEventListener("click", () => openTile(personTile(pr)));
}

function personTile(pr) {
  const name = person(pr.p);
  const get = (id) => pr.metrics.find((m) => m.id === id);
  const r = get("reden");
  return finish({
    id: "person", scope: "person", mdb: D.persons.id[pr.p], person: pr.p,
    title: `${name} im Plenum`,
    headline: `${capFirst(inBT())} hielt`, who: personLabel(pr.p), big: n(r.value), unit: "Reden",
    sub: r.all?.rank ? `Platz ${n(r.all.rank)} von ${n(r.all.n)} Abgeordneten` : "",
    numbered: false, maxVal: 1.02,
    list: ["words", "calls", "questions", "applause"].map((id) => {
      const m = get(id);
      // bar = percentile among all MdB; "Top x %" makes that readable
      const top = m.all?.percentile != null ? ` · Top ${Math.max(1, Math.round((1 - m.all.percentile) * 100))} %` : "";
      return { label: m.label, value: `${n(m.value)}${top}`, raw: (m.all?.percentile ?? 0) + 0.02, fc: pr.faction };
    }),
  });
}

const shareText = () => `${$("#tile-caption").value}\n${currentUrl}`;

// --- tile pages (static pages with link preview, built by pipeline/07_build_site.py) ---------
const lpCache = new Map();
function lpAggregate(key) {
  if (!lpCache.has(key)) lpCache.set(key, aggregate(D, { periodType: "lp", periodKey: key, faction: -1, includeGov: true, metric: "reden", mdb: null }));
  return lpCache.get(key);
}
// a person's page shows the latest legislative period with speeches or interjections
function personPageLp(p) {
  const lps = D.periods.lp;
  for (let i = lps.length - 1; i >= 0; i--) {
    const pp = lpAggregate(lps[i].key).perPerson;
    if (pp.words[p] > 0 || pp.calls[p] > 0) return lps[i].key;
  }
  return null;
}
// Path of the static page that shows exactly this tile for the given selection, else null.
// Pages exist for all factions with government included, plus speaker rankings per faction.
function tilePath(tile, st = state) {
  if (!tile) return null;
  if (tile.scope === "person") {
    return st.periodType === "lp" && personPageLp(tile.person) === st.periodKey ? `abgeordnete/${tile.mdb}/` : null;
  }
  if (st.periodType === "day") return null;   // sitting days: dashboard only, no static pages
  if (!st.includeGov || (st.faction >= 0 && (tile.scope !== "speakers" || st.periodType === "week"))) return null;
  return `${periodPath(st.periodType, st.periodKey)}${tile.id}/${st.faction >= 0 ? `${facSlug(st.faction)}/` : ""}`;
}
// share link: the tile page, otherwise the dashboard with the current selection
const tileUrl = (tile) => `${SITE}/${tilePath(tile) ?? urlFor(tile.metric ? { metric: tile.metric } : {})}`;

const slug = (s) => s.toLowerCase().replace(/[äöüß]/g, (c) => ({ ä: "ae", ö: "oe", ü: "ue", ß: "ss" }[c])).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

async function openTile(tile) {
  if (!tile) return;
  currentTile = tile;
  currentUrl = tileUrl(tile);
  $("#tile-caption").value = tile.caption || "";
  $("#tile-link").value = currentUrl;
  $("#tile-status").textContent = "";
  $("#tile-report").href = reportHref(`Fehler in Kachel: ${tile.title} (${A.period.label})`,
    `Kachel: ${tile.id}\nZeitraum: ${A.period.label}\nLink: ${currentUrl}\n\nWas stimmt nicht?\n`);
  await ensureFonts();
  drawTile();
  const dlg = $("#tile-dialog");
  if (!dlg.open) {
    // the open dialog is its own history entry: the back button (Android, browser) closes it
    // instead of leaving the dashboard
    history.pushState({ ...history.state, dialog: true, y: undefined }, "", location.href);
    dialogEntry = true;
    dlg.showModal();
  }
}

// dialog <-> history: closing (✕, Esc, backdrop) removes the dialog's entry again,
// going back closes the dialog
let dialogEntry = false, ownBack = false;
function dialogPop() {
  if (ownBack) { ownBack = false; return true; }       // our own history.back() after closing
  const dlg = $("#tile-dialog");
  if (dlg.open) { dialogEntry = false; dlg.close(); return true; }
  return false;
}
function setupDialogHistory() {
  const dlg = $("#tile-dialog");
  dlg.addEventListener("close", () => {
    if (dialogEntry) { dialogEntry = false; ownBack = true; history.back(); }
  });
  // a click on the dark backdrop closes the dialog (the click target is the dialog element itself)
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
}

// draws the tile and prepares the PNG file for sharing (ready before the share click)
function drawTile() {
  if (!currentTile) return;
  const tile = currentTile, format = currentFormat;
  renderTile($("#tile-canvas"), tile, format, brandHex());
  currentFile = null;
  canvasToBlob($("#tile-canvas")).then((blob) => {
    if (tile === currentTile && format === currentFormat) {
      currentFile = { tile, format, file: new File([blob], `parlstats-${tile.id}-${format}.png`, { type: "image/png" }) };
    }
  });
}

// --- tile check: ?export=check renders every tile of every period (all factions) and every MdB tile
// in all formats and lists what is incomplete; used by tests/e2e/test_tiles.py
const PERIOD_WORDS = { year: /\b(19|20)\d\d\b/, lp: /\d+\. Wahlperiode/, parl_year: /Parlamentsjahr \d{4}\/\d\d/,
  week: /Sitzungswoche \d\d\./, day: /\b[Aa]m \d\d\.\d\d\.\d{4}/, all: /von 20\d\d bis 20\d\d/ };
function checkTile(tile, where) {
  const issues = [];
  const text = [tile.headline, tile.who, tile.big, tile.unit, tile.sub, tile.foot, tile.caption,
    ...(tile.list ?? []).flatMap((r) => [r.label, r.value])].filter((x) => x != null).join(" | ");
  if (/undefined|NaN|null|Infinity|\[object/.test(text)) issues.push(`ungültiger Text: ${text}`);
  for (const k of ["headline", "big", "unit", "foot"]) if (!String(tile[k] ?? "").trim()) issues.push(`${k} fehlt`);
  if (!PERIOD_WORDS[A.period.type].test(tile.headline)) issues.push(`Zeitraum fehlt im Satz: ${tile.headline}`);
  if (!/\d\d\.\d\d\.\d{4} bis \d\d\.\d\d\.\d{4}/.test(tile.foot ?? "")) issues.push(`Datum fehlt: ${tile.foot}`);
  for (const fmt of Object.keys(FORMATS)) {
    const r = renderTile(document.createElement("canvas"), tile, fmt, brandHex());
    for (const c of r.cut) issues.push(`${fmt}: ${c}`);
  }
  return issues.map((msg) => ({ where, tile: tile.id, msg }));
}
function runCheck() {
  const issues = [];
  let count = 0;
  for (const [type, list] of Object.entries(D.periods)) {
    for (const p of list) {
      const latestLp = D.periods.lp.at(-1).key;
      // weeks: factions only in the latest legislative period; days: only there, without factions
      if (type === "day" && p.lp !== latestLp) continue;
      const facs = type === "day" || (type === "week" && p.lp !== latestLp) ? [-1] : [-1, ...D.factions.keys()];
      for (const f of facs) {
        Object.assign(state, { periodType: type, periodKey: p.key, faction: f, includeGov: true, metric: "reden", mdb: null });
        A = aggregate(D, state);
        const tiles = f < 0 ? allTiles() : METRICS.map((m) => speakerTile(m.id)).filter(Boolean);
        for (const t of tiles) { count++; issues.push(...checkTile(t, `${p.label}${f >= 0 ? ` · ${D.factions[f]}` : ""}`)); }
      }
    }
  }
  for (let p = 0; p < D.persons.id.length; p++) {
    const lp = personPageLp(p);
    if (!lp) continue;
    Object.assign(state, { periodType: "lp", periodKey: lp, faction: -1, includeGov: true, metric: "reden", mdb: D.persons.id[p] });
    A = lpAggregate(lp);
    count++;
    issues.push(...checkTile(personTile(personProfile(D, A, p)), `${person(p)} (${lp}. WP)`));
  }
  return { tiles: count, issues };
}

// --- export mode for the site generator: ?export=index | period&type=year&key=2026 | persons&chunk=0&of=8
// Writes JSON (tile texts, page paths, og images as data URLs) into <pre id="export-out">.
async function runExport(mode) {
  await ensureFonts();
  const q = new URLSearchParams(location.search);
  const brand = brandHex();
  const png = (tile) => {
    const c = document.createElement("canvas");
    renderTile(c, tile, "og", brand);
    return c.toDataURL("image/png");
  };
  const entry = (tile, st, extra = {}) => ({
    path: tilePath(tile, st), id: tile.id, scope: tile.scope,
    faction: st.faction >= 0 ? D.factions[st.faction] : null, factionSlug: st.faction >= 0 ? facSlug(st.faction) : null,
    period: { type: st.periodType, key: st.periodKey, label: A.period.label, path: periodPath(st.periodType, st.periodKey) },
    title: tile.title, headline: tile.headline, who: tile.who || "", big: tile.big, unit: tile.unit || "", sub: tile.sub || "",
    caption: (tile.caption || "").replace(hashtag(), "").trim(),
    dash: urlFor({ ...st, ...(tile.metric ? { metric: tile.metric } : {}) }), png: png(tile), ...extra });
  const select = (st) => { Object.assign(state, { faction: -1, includeGov: true, metric: "reden", mdb: null }, st); return { ...state }; };
  const out = { mode, entries: [] };
  if (mode === "check") {
    Object.assign(out, runCheck());
  } else if (mode === "index") {
    // sitting days have no static pages
    out.periods = Object.entries(D.periods).filter(([type]) => type !== "day").flatMap(([type, list]) => list.map((p) => ({
      type, key: p.key, label: p.label, short: p.short, path: periodPath(type, p.key), note: p.note, first: p.first, last: p.last, lp: p.lp })));
    out.factions = D.factions.map((name, i) => ({ name, slug: facSlug(i) }));
    out.meta = { generated: D.meta.generated, coverage: D.meta.coverage, sources: D.meta.sources };
    out.persons = D.persons.id.length;
  } else if (mode === "period") {
    // key=2026 or key=2026-47,2026-48,… (weeks are exported in batches)
    const type = q.get("type");
    for (const key of q.get("key").split(",")) {
      for (const f of type === "week" ? [-1] : [-1, ...D.factions.keys()]) {
        const st = select({ periodType: type, periodKey: key, faction: f });
        A = aggregate(D, state);
        const tiles = f < 0 ? allTiles() : METRICS.map((m) => speakerTile(m.id)).filter(Boolean);
        for (const t of tiles) out.entries.push(entry(t, st));
        // figures for the preview image of the period overview (weeks use their week tile)
        if (f < 0 && type !== "week") {
          const P = A.plenum;
          out.summary = { path: periodPath(type, key), reden: P.totals.reden, words: P.totals.words,
            calls: P.totals.calls, days: P.days.map((d) => d.words) };
        }
      }
    }
  } else if (mode === "persons") {
    const chunk = Number(q.get("chunk")), of = Number(q.get("of"));
    for (let p = chunk; p < D.persons.id.length; p += of) {
      const lp = personPageLp(p);
      if (!lp) continue;
      const st = select({ periodType: "lp", periodKey: lp, mdb: D.persons.id[p] });
      A = lpAggregate(lp);
      const pr = personProfile(D, A, p);
      out.entries.push(entry(personTile(pr), st, { name: person(p), mdb: D.persons.id[p], factionName: facName(pr.faction) }));
    }
  }
  const pre = document.createElement("pre");
  pre.id = "export-out";
  pre.textContent = JSON.stringify(out);
  document.body.replaceChildren(pre);
}

// Expose for headless tile export / debugging
window.plenum = { state, render, openTile, speakerTile, factionTile, renderTile };

init();
