// quiz.js — the holiday estimation quiz page (web/quiz/). Questions and scoring: quiz-questions.js.
// Keeps the game in memory only; sharing puts the total into the link as a letter code (#jhyn) and nothing else.
import { loadData, aggregate, fmtDate } from "./data.js";
import { buildQuestions, score, rating, formatValue, parseValue, encodeScore, decodeScore, MAX_POINTS } from "./quiz-questions.js";
import { share, SHARE_STATUS } from "./share.js";

const $ = (s) => document.querySelector(s);
const STEPS = 1000;   // slider resolution
let Q = [], at = 0, guesses = [], points = [];

// --- numbers --------------------------------------------------------------------------------

const maxTotal = () => Q.length * MAX_POINTS;

// slider position <-> value; log questions spread the decades evenly
const toValue = (q, pos) => {
  const t = pos / STEPS;
  const v = q.log ? q.min * (q.max / q.min) ** t : q.min + (q.max - q.min) * t;
  return nice(q, v);
};
const toPos = (q, v) => {
  const c = Math.min(Math.max(v, q.min), q.max);
  return Math.round(STEPS * (q.log ? Math.log(c / q.min) / Math.log(q.max / q.min) : (c - q.min) / (q.max - q.min)));
};
// slider values: two significant digits on log scales, the question's step on linear ones
function nice(q, v) {
  if (!q.log) return Math.round(v / q.step) * q.step;
  const mag = 10 ** Math.max(0, Math.floor(Math.log10(v)) - 1);
  return Math.round(v / mag) * mag;
}

// --- screens --------------------------------------------------------------------------------

function show(id) {
  for (const s of ["#quiz-loading", "#quiz-intro", "#quiz-question", "#quiz-result"]) $(s).hidden = s !== id;
}

const level = (p) => (p >= 8 ? "gold" : p >= 5 ? "red" : p >= 1 ? "green" : "coal");

function renderBaubles(el, current) {
  el.innerHTML = Q.map((q, i) => {
    const p = points[i];
    const cls = p == null ? (i === current ? "now" : "") : level(p);
    const label = p == null ? `Türchen ${i + 1}` : `Türchen ${i + 1}: ${p} Punkte`;
    return `<li class="${cls}" title="${label}"><span class="visually-hidden">${label}</span></li>`;
  }).join("");
}

function ask() {
  const q = Q[at];
  renderBaubles($("#baubles"), at);
  $("#q-door").textContent = `Türchen ${at + 1} von ${Q.length}`;
  $("#q-text").textContent = q.q;
  $("#q-unit").textContent = q.unit;
  $("#q-min").textContent = formatValue(q, q.min);
  $("#q-max").textContent = formatValue(q, q.max);
  // no preset value: the guess is the reader's own, not the middle of the slider
  const range = $("#q-range");
  range.value = STEPS / 2;
  range.classList.add("untouched");
  $("#q-input").value = "";
  $("#q-input").placeholder = "?";
  $("#q-input").removeAttribute("aria-invalid");
  $("#q-submit").disabled = true;
  $("#q-form").hidden = false;
  $("#q-reveal").hidden = true;
  $("#q-text").focus?.();
}

function submit(e) {
  e.preventDefault();
  const q = Q[at];
  const g = parseValue(q, $("#q-input").value);
  if (g == null) { $("#q-input").setAttribute("aria-invalid", "true"); $("#q-input").focus(); return; }
  guesses[at] = g;
  points[at] = score(g, q.answer, q);
  renderBaubles($("#baubles"), -1);
  $("#r-guess").textContent = formatValue(q, g);
  $("#r-answer").textContent = `${formatValue(q, q.answer)} ${q.unit}`;
  const p = points[at];
  $("#r-points").textContent = `${p} / ${MAX_POINTS}`;
  $("#r-points").className = `rv pts-${level(p)}`;
  $("#r-fact").textContent = q.fact;
  $("#q-next").textContent = at + 1 < Q.length ? "Nächstes Türchen" : "Zur Bescherung";
  $("#q-form").hidden = true;
  $("#q-reveal").hidden = false;
  $("#q-next").focus();
}

function next() {
  at += 1;
  if (at < Q.length) ask();
  else finish();
}

function touched() {
  $("#q-range").classList.remove("untouched");
  $("#q-submit").disabled = false;
}

const total = () => points.reduce((a, b) => a + b, 0);

function finish() {
  const t = total(), r = rating(t, maxTotal());
  renderBaubles($("#baubles-end"), -1);
  $("#res-icon").textContent = r.icon;
  $("#res-total").textContent = t;
  $("#res-max").textContent = maxTotal();
  $("#res-title").textContent = r.title;
  const ch = challenge();
  $("#res-text").textContent = r.text + (ch == null ? "" : t > ch ? ` Und Sie haben die ${ch} Punkte geschlagen!`
    : t === ch ? ` Gleichstand mit den ${ch} Punkten. Ehrenhaft.` : ` Die ${ch} Punkte bleiben diesmal vorn.`);
  $("#res-rows").innerHTML = Q.map((q, i) => `<tr><td>${q.q}</td><td>${formatValue(q, guesses[i])}</td>
    <td>${formatValue(q, q.answer)}</td><td class="pts-${level(points[i])}">${points[i]}</td></tr>`).join("");
  $("#res-status").textContent = "";
  $("#res-link").value = shareUrl();
  show("#quiz-result");
  $("#res-total").closest("h2").focus?.();
}

function start() {
  at = 0; guesses = []; points = [];
  show("#quiz-question");
  ask();
}

// shared result in the link: /quiz/#jhyn (the total as a letter code, see quiz-questions.js)
const challenge = () => decodeScore(location.hash.slice(1), maxTotal());
const shareUrl = () => `${location.origin}/quiz/#${encodeScore(total())}`;

async function shareResult() {
  const t = total();
  const text = `Ich habe beim ParlStats-Weihnachtsquiz ${t} von ${maxTotal()} Punkten geholt (${rating(t, maxTotal()).title}). Wie gut kennen Sie den Bundestag?`;
  const res = await share({ title: "Das ParlStats-Weihnachtsquiz", text, url: shareUrl() });
  $("#res-status").textContent = SHARE_STATUS[res] ?? "";
}

// --- snow -----------------------------------------------------------------------------------

function snow() {
  const el = $(".snow");
  const flakes = [];
  for (let i = 0; i < 46; i++) {
    const size = 2 + Math.random() * 5;
    flakes.push(`<i style="left:${(Math.random() * 100).toFixed(1)}%;width:${size.toFixed(1)}px;height:${size.toFixed(1)}px;`
      + `animation-duration:${(9 + Math.random() * 12).toFixed(1)}s,${(3 + Math.random() * 4).toFixed(1)}s;`
      + `animation-delay:-${(Math.random() * 20).toFixed(1)}s,-${(Math.random() * 4).toFixed(1)}s;opacity:${(0.35 + Math.random() * 0.55).toFixed(2)}"></i>`);
  }
  el.innerHTML = flakes.join("");
}

// --- start ----------------------------------------------------------------------------------

async function main() {
  snow();
  const d = await loadData("/data/stats.json");
  const year = d.periods.year.at(-1);
  const A = aggregate(d, { periodType: "year", periodKey: year.key, faction: -1, includeGov: true });
  Q = buildQuestions(d, A);
  $("#intro-year").textContent = `des Jahres ${year.key}`;
  $("#quiz-lede").textContent = `Sieben Schätzfragen zum Jahr ${year.key} im Bundestag, berechnet aus den Plenarprotokollen`
    + `${year.running ? ` bis zur Sitzung vom ${fmtDate(year.last)}` : ""}.`;
  const ch = challenge();
  if (ch != null) {
    $("#challenge").hidden = false;
    $("#challenge").textContent = `Jemand hat Ihnen dieses Quiz geschickt und ${ch} von ${maxTotal()} Punkten geholt. Schaffen Sie mehr?`;
  }

  $("#quiz-start").addEventListener("click", start);
  $("#q-form").addEventListener("submit", submit);
  $("#q-next").addEventListener("click", next);
  $("#res-again").addEventListener("click", start);
  $("#res-share").addEventListener("click", shareResult);
  $("#res-link").addEventListener("focus", (e) => e.target.select());
  $("#q-range").addEventListener("input", (e) => {
    const q = Q[at];
    $("#q-input").value = formatValue(q, toValue(q, Number(e.target.value)));
    $("#q-input").removeAttribute("aria-invalid");
    touched();
  });
  $("#q-input").addEventListener("input", (e) => {
    const q = Q[at], v = parseValue(q, e.target.value);
    if (v != null) { $("#q-range").value = toPos(q, v); touched(); }
    else $("#q-submit").disabled = true;
  });
  show("#quiz-intro");
}

if (typeof document !== "undefined") {
  main().catch((err) => {
    $("#quiz-loading").textContent = `Das Quiz konnte nicht geladen werden: ${err.message}`;
  });
}
