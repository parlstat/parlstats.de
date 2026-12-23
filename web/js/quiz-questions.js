// quiz-questions.js — questions and scoring of the holiday estimation quiz (web/quiz/).
// DOM-free and without imports, so tests can load it like data.js. The answers come from the
// same aggregation as the dashboard, for the latest calendar year in the data; nothing is
// stored anywhere (no browser storage, no server), see intern/quiz.md.

export const MAX_POINTS = 10;   // per question
// a guess this many times too high or too low scores 0; the right answer scores 10
const ZERO_AT = 3;

/** Points for a guess: 10 for the exact answer, falling with the factor between guess and
 *  answer (log scale), 0 from a factor of 3 on; treats "twice as much" and "half" the same.
 *  Clock times (q.tolerance in minutes) fall linearly with the distance instead. */
export function score(guess, answer, q = {}) {
  if (q.tolerance) {
    if (!Number.isFinite(guess)) return 0;
    return Math.max(0, Math.round(MAX_POINTS * (1 - Math.abs(guess - answer) / q.tolerance)));
  }
  if (!(guess > 0) || !(answer > 0)) return 0;
  const off = Math.abs(Math.log(guess / answer)) / Math.log(ZERO_AT);
  return Math.max(0, Math.round(MAX_POINTS * (1 - off)));
}

// clock times are minutes after midnight of the sitting day; after midnight counts on (01:33 = 1533)
const hm = (mins) => `${String(Math.floor(mins / 60) % 24).padStart(2, "0")}:${String(Math.round(mins) % 60).padStart(2, "0")}`;

/** A value as shown in the quiz: "3.879.385", "16,5", "01:33". */
export function formatValue(q, v) {
  if (q.time) return hm(v);
  return v.toLocaleString("de-DE", { maximumFractionDigits: q.digits ?? 0, minimumFractionDigits: q.digits ?? 0 });
}

/** Reader input -> value of question q, or null. Clock times: "1:33", "01.33", "23", "1 Uhr". */
export function parseValue(q, text) {
  if (!q.time) return parseGuess(text, q.digits);
  const m = String(text).trim().toLowerCase().replace(/\s*uhr$/, "").match(/^(\d{1,2})(?:[:.,](\d{2}))?$/);
  if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) return null;
  const mins = Number(m[1]) * 60 + Number(m[2] ?? 0);
  return mins < 12 * 60 ? mins + 1440 : mins;   // before noon = the night after the sitting day
}

/** "3,9 Mio." / "40.000" / "16,5" / "1200" -> number (German notation; "Mio"/"Tsd" accepted). */
export function parseGuess(text, digits = 0) {
  let s = String(text).trim().toLowerCase().replace(/\s/g, "");
  let mul = 1;
  if (/mio\.?$/.test(s)) { mul = 1e6; s = s.replace(/mio\.?$/, ""); }
  else if (/(tsd\.?|k)$/.test(s)) { mul = 1e3; s = s.replace(/(tsd\.?|k)$/, ""); }
  // a single dot with one or two digits after it is a decimal point (16.5 hours), else thousands
  if (!s.includes(",") && (digits > 0 || mul > 1) && /^\d+\.\d{1,2}$/.test(s)) s = s.replace(".", ",");
  s = s.replace(/\./g, "").replace(",", ".");
  const v = Number(s) * mul;
  return Number.isFinite(v) && v > 0 ? v : null;
}

// --- share code: the total in the link, as a short letter code instead of a plain number ----------
// Not a secret (anyone reading this file can decode it), just not readable or editable at a glance:
// the total is scrambled, written in letters of a shuffled alphabet and closed with a check letter,
// so "#jhyn" decodes to 52 and a hand-edited code is rejected. It sits after the "#", which
// browsers never send to a server (neither GitHub Pages nor the visitor count see it).
const CODE_ABC = "qwxkzjvbmprtgfhdlnsyceaoui";
const CODE_LEN = 3;

const checkLetter = (body) => CODE_ABC[[...body].reduce((s, c, i) => s + CODE_ABC.indexOf(c) * (i + 3), 7) % 26];

/** Total (0–999) -> letter code, e.g. 52 -> "jhyn". */
export function encodeScore(total) {
  let x = (total * 331 + 4127) % 26 ** CODE_LEN, body = "";
  for (let i = 0; i < CODE_LEN; i++) { body = CODE_ABC[x % 26] + body; x = Math.floor(x / 26); }
  return body + checkLetter(body);
}

/** Letter code -> total, or null if it is not a valid code for a total up to max. */
export function decodeScore(code, max) {
  const c = String(code ?? "").toLowerCase();
  if (!new RegExp(`^[a-z]{${CODE_LEN + 1}}$`).test(c)) return null;
  const body = c.slice(0, CODE_LEN);
  if (checkLetter(body) !== c[CODE_LEN]) return null;
  const x = [...body].reduce((v, ch) => v * 26 + CODE_ABC.indexOf(ch), 0);
  // invert x = (total * 331 + 4127) mod 26^3 (331 is coprime to 26)
  const M = 26 ** CODE_LEN;
  for (let t = 0; t <= max; t++) if ((t * 331 + 4127) % M === x) return t;
  return null;
}

// ranks by the share of the maximum total, best first
export const RATINGS = [
  { min: 0.85, icon: "⭐", title: "Goldener Stern", text: "Sie kennen den Bundestag besser als die Saaldiener. Fast unheimlich." },
  { min: 0.65, icon: "🍪", title: "Lebkuchenherz", text: "Sehr ordentlich geschätzt. Das Plenum wäre stolz auf Sie." },
  { min: 0.45, icon: "🎅", title: "Schoko-Nikolaus", text: "Solide. Ein paar Zahlen haben Sie überrascht, oder?" },
  { min: 0.25, icon: "🍎", title: "Bratapfel", text: "Warm, aber noch nicht ganz durch. Im Dashboard steht der Rest." },
  { min: 0, icon: "🪨", title: "Ein Stück Kohle", text: "Kein Grund zur Sorge: Wer hätte das schon gewusst? Nächstes Jahr wird's besser." },
];
export const rating = (total, max) => RATINGS.find((r) => total >= r.min * max - 1e-9);

const n = (v, digits = 0) => v.toLocaleString("de-DE", { maximumFractionDigits: digits, minimumFractionDigits: digits });
const fmtDate = (iso) => iso.split("-").reverse().join(".");

/** The seven questions for aggregate A (calendar year, no filter). Slider ranges are fixed per
 *  question and chosen so that the middle of the slider is far from the answer; the slider also
 *  starts without a value (quiz.js), so clicking through scores next to nothing. */
export function buildQuestions(d, A) {
  const P = A.plenum, S = A.speakers, name = (p) => d.persons.name[p];
  const y = A.period.key;
  const wpm = d.meta.words_per_minute;
  const loudest = [...A.factions].sort((a, b) => b.calls - a.calls)[0];
  const mdb = S.reden.filter((x) => A.personFaction[x.p] >= 0);   // MdB with at least one speech
  const late = P.latest[0];
  const lateMin = late && parseValue({ time: true }, late.end);
  const nightDays = new Set(A.period.sessions.filter((i) => d.sessions.end[i] && d.sessions.end[i] < "07:00")
    .map((i) => d.sessions.date[i])).size;
  const qs = [
    { id: "sitzungstage", q: `An wie vielen Tagen hat der Bundestag ${y} im Plenum getagt?`,
      answer: P.sittingDays, unit: "Sitzungstage", min: 0, max: 250, log: false,
      fact: `Zusammen saß das Plenum an diesen Tagen ${n(P.totalMinutes / 60)} Stunden.` },
    { id: "reden", q: `Wie viele Reden wurden ${y} im Bundestag gehalten?`,
      answer: P.totals.reden, unit: "Reden", min: 100, max: 1000000, log: true,
      fact: `Das sind im Schnitt ${n(P.totals.reden / P.sittingDays)} Reden pro Sitzungstag.` },
    { id: "woerter", q: `Wie viele Wörter wurden ${y} am Rednerpult gesprochen?`,
      answer: P.totals.words, unit: "Wörter", min: 10000, max: 100000000, log: true,
      fact: `Bei ${wpm} Wörtern pro Minute wären das ${n(P.totals.words / wpm / 60)} Stunden reine Redezeit.` },
    { id: "zwischenrufe", q: `Wie viele Zwischenrufe verzeichnen die Protokolle ${y}?`,
      answer: P.totals.calls, unit: "Zwischenrufe", min: 100, max: 1000000, log: true,
      fact: `Am lautesten war die Fraktion ${loudest.name} mit ${n(loudest.calls)} Zwischenrufen.` },
    { id: "redner", q: `Wie viele Abgeordnete haben ${y} mindestens eine Rede gehalten?`,
      answer: mdb.length, unit: "Abgeordnete", min: 0, max: 735, log: false,
      fact: `Im Schnitt hielt jede und jeder von ihnen rund ${n(mdb.reduce((t, x) => t + x.value, 0) / mdb.length)} Reden.` },
    { id: "laengste-rede", q: `Wie viele Wörter hatte die längste Rede ${y}?`,
      answer: S.longest.words, unit: "Wörter", min: 200, max: 20000, log: true,
      fact: `Gehalten hat sie ${name(S.longest.p)} am ${fmtDate(S.longest.date)}, gut ${n(S.longest.words / wpm)} Minuten lang.` },
  ];
  if (late) qs.push({ id: "spaeteste-sitzung", q: `Um wie viel Uhr endete ${y} die späteste Sitzung?`,
    answer: lateMin, unit: "Uhr", min: 16 * 60, max: 29 * 60, log: false, step: 5, time: true, tolerance: 180,
    fact: (`Das war die Sitzung vom ${fmtDate(late.date)}. `
      + (nightDays > 1 ? `An ${nightDays} Sitzungstagen ${y} ging es über Mitternacht hinaus.`
        : nightDays === 1 ? "Es war der einzige Sitzungstag des Jahres, der über Mitternacht ging." : "")).trim() });
  return qs.map((x) => ({ step: 1, digits: 0, ...x }));
}
