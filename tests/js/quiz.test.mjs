// Tests for web/js/quiz-questions.js (holiday quiz) on the real web/data/stats.json.
// Loaded via data: URLs like data.test.mjs (browser modules, no package.json).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const load = (f) => import(`data:text/javascript;base64,${Buffer.from(readFileSync(`${root}web/js/${f}`, "utf8")).toString("base64")}`);
const { prepare, aggregate } = await load("data.js");
const { buildQuestions, score, rating, parseGuess, parseValue, formatValue, encodeScore, decodeScore, RATINGS, MAX_POINTS } = await load("quiz-questions.js");

const jsonPath = `${root}web/data/stats.json`;
const skip = !existsSync(jsonPath) && "web/data/stats.json fehlt (make export)";

function questions() {
  const d = prepare(JSON.parse(readFileSync(jsonPath, "utf8")));
  const y = d.periods.year.at(-1);
  const A = aggregate(d, { periodType: "year", periodKey: y.key, faction: -1, includeGov: true });
  return buildQuestions(d, A);
}

test("score: 10 for the answer, symmetric in the factor, 0 from a factor of 3", () => {
  assert.equal(score(500, 500), MAX_POINTS);
  assert.equal(score(1000, 500), score(250, 500));
  assert.ok(score(600, 500) > score(800, 500));
  assert.equal(score(1500, 500), 0);
  assert.equal(score(100, 500), 0);
  assert.equal(score(0, 500), 0);
  assert.equal(score(null, 500), 0);
});

test("parseGuess reads German notation", () => {
  assert.equal(parseGuess("40.000"), 40000);
  assert.equal(parseGuess("3,9 Mio."), 3.9e6);
  assert.equal(parseGuess("3.9 mio"), 3.9e6);
  assert.equal(parseGuess("12 Tsd"), 12000);
  assert.equal(parseGuess("16,5", 1), 16.5);
  assert.equal(parseGuess("16.5", 1), 16.5);
  assert.equal(parseGuess("1.200"), 1200);
  assert.equal(parseGuess(" 68 "), 68);
  for (const bad of ["", "?", "abc", "-5", "0"]) assert.equal(parseGuess(bad), null, bad);
});

test("clock times: 01:33 is the night after the sitting day, 10 points within the minute", () => {
  const q = { time: true, tolerance: 180 };
  assert.equal(parseValue(q, "1:33"), 25 * 60 + 33);
  assert.equal(parseValue(q, "01.33 Uhr"), 25 * 60 + 33);
  assert.equal(parseValue(q, "23"), 23 * 60);
  assert.equal(parseValue(q, "22:45"), 22 * 60 + 45);
  for (const bad of ["", "?", "25:00", "1:75", "abc"]) assert.equal(parseValue(q, bad), null, bad);
  assert.equal(formatValue(q, 25 * 60 + 33), "01:33");
  assert.equal(formatValue(q, 22 * 60 + 5), "22:05");
  assert.equal(score(1533, 1533, q), MAX_POINTS);
  assert.equal(score(1533 - 90, 1533, q), 5);
  assert.equal(score(1533 + 180, 1533, q), 0);
});

test("ratings cover every total", () => {
  for (let t = 0; t <= 70; t++) assert.ok(rating(t, 70), t);
  assert.equal(rating(70, 70), RATINGS[0]);
  assert.equal(rating(0, 70), RATINGS.at(-1));
});

test("seven questions with real answers inside their slider range", { skip }, () => {
  const Q = questions();
  assert.equal(Q.length, 7);
  assert.equal(new Set(Q.map((q) => q.id)).size, 7);
  for (const q of Q) {
    assert.ok(Number.isFinite(q.answer) && q.answer > 0, `${q.id}: ${q.answer}`);
    assert.ok(q.answer > q.min && q.answer < q.max, `${q.id}: ${q.answer} nicht in ${q.min}–${q.max}`);
    if (q.log) assert.ok(q.min > 0, q.id);
    assert.equal(parseValue(q, formatValue(q, q.answer)), q.answer, `${q.id}: Anzeige lässt sich nicht zurücklesen`);
    for (const text of [q.q, q.fact]) assert.doesNotMatch(text, /undefined|NaN|null|Infinity/, q.id);
  }
});

test("the middle of the slider does not give the answers away", { skip }, () => {
  const Q = questions();
  const mid = (q) => (q.log ? Math.sqrt(q.min * q.max) : (q.min + q.max) / 2);
  const total = Q.reduce((s, q) => s + score(mid(q), q.answer, q), 0);
  assert.ok(total < 25, `Reglermitte ergibt ${total} Punkte`);
});

test("share code: every total round-trips, codes are letters only, edited codes are rejected", () => {
  const codes = new Set();
  for (let t = 0; t <= 70; t++) {
    const c = encodeScore(t);
    assert.match(c, /^[a-z]{4}$/);
    assert.doesNotMatch(c, new RegExp(String(t)));
    assert.equal(decodeScore(c, 70), t);
    assert.equal(decodeScore(c.toUpperCase(), 70), t);
    codes.add(c);
  }
  assert.equal(codes.size, 71);
  assert.equal(decodeScore(encodeScore(71), 70), null, "über dem Maximum");
  for (const bad of ["", "52", "abc", "abcde", "jhy", "<b>x", null]) assert.equal(decodeScore(bad, 70), null, String(bad));
  // changing one letter breaks the check letter (almost always: at most one in 26 slips through)
  let slipped = 0;
  for (let t = 0; t <= 70; t++) {
    const c = encodeScore(t);
    for (const ch of "abcdefghijklmnopqrstuvwxyz") if (ch !== c[1] && decodeScore(c[0] + ch + c.slice(2), 70) != null) slipped++;
  }
  assert.ok(slipped < 71 * 25 / 26 / 10, `${slipped} veränderte Codes gültig`);
});
