// Tests for web/js/data.js (client-side aggregation) on the real web/data/stats.json.
// Run: node --test tests/js/   (built-in runner, no dependencies)
// data.js is a browser ES module without imports; it is loaded via a data: URL so the
// static site needs no package.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const src = readFileSync(`${root}web/js/data.js`, "utf8");
const { prepare, aggregate, personProfile, MIN_SPEECHES_FOR_AVG, isoWeek, fmtRange, weekTotals, typicalWeek,
  periodTotals, typicalPeriod } =
  await import(`data:text/javascript;base64,${Buffer.from(src).toString("base64")}`);

const jsonPath = `${root}web/data/stats.json`;
const skip = !existsSync(jsonPath) && "web/data/stats.json fehlt (make export)";
const D = skip ? null : prepare(JSON.parse(readFileSync(jsonPath, "utf8")));
const base = { faction: -1, includeGov: true };
const facIdx = (name) => D.factions.indexOf(name);

// recursively find NaN / Infinity in an aggregate (they would show up as "NaN" on the page)
function badNumbers(obj, path = "", out = []) {
  if (typeof obj === "number" && !Number.isFinite(obj)) out.push(path);
  else if (ArrayBuffer.isView(obj)) obj.forEach((v, i) => !Number.isFinite(v) && out.push(`${path}[${i}]`));
  else if (obj && typeof obj === "object" && !(obj instanceof Set)) {
    for (const [k, v] of Object.entries(obj)) if (k !== "period") badNumbers(v, `${path}.${k}`, out);
  }
  return out;
}

test("periods exist for all six period types", { skip }, () => {
  for (const type of ["all", "lp", "parl_year", "year", "week", "day"]) {
    assert.ok(D.periods[type].length > 0, type);
    for (const p of D.periods[type]) {
      assert.ok(p.sessions.length > 0, `${type} ${p.key} ohne Sitzungen`);
      assert.ok(p.label && p.short, `${type} ${p.key} ohne Beschriftung`);
    }
  }
});

test("every period aggregates without NaN and with consistent totals", { skip }, () => {
  for (const type of ["all", "lp", "parl_year", "year", "week", "day"]) {
    for (const p of type === "day" ? D.periods.day.slice(-40) : D.periods[type]) {
      const A = aggregate(D, { ...base, periodType: type, periodKey: p.key });
      const where = `${type} ${p.key}`;
      assert.deepEqual(badNumbers(A), [], `${where}: NaN/Infinity`);
      const P = A.plenum;
      assert.equal(P.days.reduce((s, d) => s + d.words, 0), P.totals.words, `${where}: Wörter je Tag ≠ gesamt`);
      assert.equal(P.days.reduce((s, d) => s + d.reden, 0), P.totals.reden, `${where}: Reden je Tag ≠ gesamt`);
      const share = A.factions.reduce((s, f) => s + f.speechShare, 0);
      const seats = A.factions.reduce((s, f) => s + f.seatShare, 0);
      assert.ok(Math.abs(share - 1) < 1e-9 && Math.abs(seats - 1) < 1e-9, `${where}: Anteile summieren nicht zu 1`);
      if (P.longestTime) assert.ok(P.longestTime.minutes > 0 && P.longestTime.minutes < 24 * 60, `${where}: Sitzungsdauer`);
    }
  }
});

test("rankings are sorted and respect the minimum for averages", { skip }, () => {
  const A = aggregate(D, { ...base, periodType: "lp", periodKey: "20" });
  for (const [name, list] of Object.entries(A.speakers)) {
    if (!Array.isArray(list) || !list[0] || list[0].value === undefined) continue;
    for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].value >= list[i].value, `${name} unsortiert`);
  }
  for (const { p } of A.speakers.avg) assert.ok(A.perPerson.reden[p] >= MIN_SPEECHES_FOR_AVG);
});

test("faction filter only keeps speeches of that faction", { skip }, () => {
  const all = aggregate(D, { ...base, periodType: "year", periodKey: "2022" });
  const spd = aggregate(D, { ...base, periodType: "year", periodKey: "2022", faction: facIdx("SPD") });
  const total = (A) => A.perPerson.reden.reduce((s, x) => s + x, 0);
  assert.ok(total(spd) > 0 && total(spd) < total(all));
  // MdB of the faction, or SPD government members (counted for their party's faction with
  // "Regierung mitzählen"; they have no MdB faction in the period: personFaction = -1)
  const S = D.speeches;
  for (const { p } of spd.speakers.reden) {
    const f = spd.personFaction[p];
    assert.ok(f === facIdx("SPD") || f === -1, `${D.persons.name[p]}: Fraktion ${f}`);
    if (f === -1) {
      let gov = false;
      for (let i = 0; i < S.s.length && !gov; i++) gov = S.p[i] === p && !S.mp[i] && S.f[i] === facIdx("SPD");
      assert.ok(gov, `${D.persons.name[p]} ohne Fraktion und ohne Regierungsrede`);
    }
  }
});

test("excluding the government removes government speeches", { skip }, () => {
  const scholz = D.persons.name.indexOf("Olaf Scholz");
  const withGov = aggregate(D, { ...base, periodType: "year", periodKey: "2022" });
  const without = aggregate(D, { ...base, periodType: "year", periodKey: "2022", includeGov: false });
  assert.ok(withGov.perPerson.words[scholz] > 0, "Kanzlerreden fehlen");
  assert.equal(without.perPerson.words[scholz], 0);
});

test("person faction follows the period (LINKE -> BSW)", { skip }, () => {
  const ernst = D.persons.name.indexOf("Klaus Ernst");
  const y2022 = aggregate(D, { ...base, periodType: "year", periodKey: "2022" });
  const y2024 = aggregate(D, { ...base, periodType: "year", periodKey: "2024" });
  assert.equal(y2022.personFaction[ernst], facIdx("LINKE"));
  assert.equal(y2024.personFaction[ernst], facIdx("BSW"));
});

test("person profiles have valid ranks and percentiles", { skip }, () => {
  const A = aggregate(D, { ...base, periodType: "lp", periodKey: "20" });
  const sample = A.speakers.reden.slice(0, 20).map((x) => x.p)
    .concat(A.speakers.reden.slice(-5).map((x) => x.p));
  for (const p of sample) {
    const pr = personProfile(D, A, p);
    assert.ok(pr.nSpeeches > 0);
    for (const m of pr.metrics) {
      if (!m.all || m.all.rank == null) continue;
      assert.ok(m.all.rank >= 1 && m.all.rank <= m.all.n, `${m.id} Rang`);
      assert.ok(m.all.percentile >= 0 && m.all.percentile <= 1, `${m.id} Perzentil`);
      if (m.fac?.rank != null) assert.ok(m.fac.rank <= m.fac.n && m.fac.n <= m.all.n, `${m.id} Fraktionsrang`);
    }
    assert.deepEqual(badNumbers(pr.metrics), [], "NaN im Profil");
  }
});

test("profile of a person without activity in the period does not crash", { skip }, () => {
  const A = aggregate(D, { ...base, periodType: "year", periodKey: "2018" });
  const newcomer = D.persons.name.findIndex((_, p) => A.perPerson.words[p] === 0 && A.perPerson.calls[p] === 0);
  const pr = personProfile(D, A, newcomer);
  assert.equal(pr.nSpeeches, 0);
  assert.equal(pr.isMember, false);
});

// --- sitting weeks ----------------------------------------------------------------------------

test("ISO weeks, also around New Year", () => {
  // reference: Python date.isocalendar()
  for (const [d, w] of [["2026-11-24", "2026-48"], ["2026-01-01", "2026-01"], ["2020-12-31", "2020-53"],
    ["2021-01-03", "2020-53"], ["2021-01-04", "2021-01"], ["2027-01-01", "2026-53"], ["2019-12-30", "2020-01"]]) {
    assert.equal(isoWeek(d), w, d);
  }
});

test("date ranges of weeks", () => {
  assert.equal(fmtRange("2026-11-24", "2026-11-27"), "24.–27.11.2026");
  assert.equal(fmtRange("2026-11-30", "2026-12-02"), "30.11.–02.12.2026");
  assert.equal(fmtRange("2020-12-30", "2021-01-02"), "30.12.2020–02.01.2021");
  assert.equal(fmtRange("2026-12-09", "2026-12-09"), "09.12.2026");
});

test("every session belongs to exactly one week, within one legislative period", { skip }, () => {
  const seen = new Int32Array(D.sessions.date.length);
  for (const p of D.periods.week) {
    for (const i of p.sessions) {
      seen[i]++;
      assert.equal(isoWeek(D.sessions.date[i]), p.key);
      assert.equal(String(D.sessions.lp[i]), p.lp, `${p.key}: Woche über zwei Wahlperioden`);
    }
  }
  assert.ok(seen.every((x) => x === 1));
});

test("week totals match the aggregate of the week", { skip }, () => {
  const T = weekTotals(D);
  for (const p of D.periods.week.slice(-20)) {
    const A = aggregate(D, { ...base, periodType: "week", periodKey: p.key });
    assert.equal(T[p.key].reden, A.plenum.totals.reden, p.key);
    assert.equal(T[p.key].words, A.plenum.totals.words, p.key);
    assert.equal(T[p.key].calls, A.plenum.totals.calls, p.key);
    assert.equal(T[p.key].minutes, A.plenum.totalMinutes, p.key);
    assert.equal(T[p.key].days, A.plenum.sittingDays, p.key);
  }
});

test("typical week: median of the complete weeks with two or more days", { skip }, () => {
  const T = weekTotals(D);
  for (const lp of D.periods.lp.map((p) => p.key).filter((k) => D.periods.week.some((w) => w.lp === k))) {
    const typ = typicalWeek(D, lp);
    const weeks = D.periods.week.filter((p) => p.lp === lp && !p.running && T[p.key].days >= 2);
    assert.equal(typ.n, weeks.length, lp);
    assert.ok(typ.n > 10, `${lp}: zu wenige Wochen`);
    const reden = weeks.map((p) => T[p.key].reden);
    // median: at most half below and at most half above (weeks with equal counts tie at the median)
    assert.ok(reden.filter((v) => v < typ.reden).length <= reden.length / 2 && reden.filter((v) => v > typ.reden).length <= reden.length / 2, `${lp}: kein Median`);
  }
});

test("a week with announced but unpublished protocols is marked incomplete", { skip }, () => {
  const d = prepare({ ...JSON.parse(readFileSync(jsonPath, "utf8")) });
  const last = D.periods.week.at(-1);
  const day = last.last;
  d.meta.pending = [{ lp: Number(last.lp), no: 999, date: day }];
  const P = prepare(d).periods.week.at(-1);
  assert.ok(P.running);
  assert.match(P.note, /noch nicht veröffentlicht/);
  assert.equal(typicalWeek(d, last.lp).n, typicalWeek(D, last.lp).n - (last.running ? 0 : 1));
});

test("Gesamt covers every session, each sitting day is one date", { skip }, () => {
  assert.equal(D.periods.all.length, 1);
  assert.equal(D.periods.all[0].sessions.length, D.sessions.date.length);
  assert.match(D.periods.all[0].label, /^Gesamt \d{4}–\d{4}$/);
  const dates = new Set(D.sessions.date);
  assert.equal(D.periods.day.length, dates.size);
  for (const p of D.periods.day) {
    assert.ok(p.sessions.every((i) => D.sessions.date[i] === p.key), p.key);
    assert.equal(p.short, `${p.key.slice(8)}.${p.key.slice(5, 7)}.${p.key.slice(0, 4)}`);
  }
});

test("day totals match the aggregate, the average day is the median of all days", { skip }, () => {
  const T = periodTotals(D, "day");
  for (const p of D.periods.day.slice(-20)) {
    const A = aggregate(D, { ...base, periodType: "day", periodKey: p.key });
    assert.equal(T[p.key].reden, A.plenum.totals.reden, p.key);
    assert.equal(T[p.key].minutes, A.plenum.totalMinutes, p.key);
  }
  const lp = D.periods.lp.at(-1).key;
  const typ = typicalPeriod(D, "day", lp);
  assert.equal(typ.n, D.periods.day.filter((p) => p.lp === lp).length);
  const reden = D.periods.day.filter((p) => p.lp === lp).map((p) => T[p.key].reden);
  // median: at most half below and at most half above (days with equal counts tie at the median)
  assert.ok(reden.filter((v) => v < typ.reden).length <= reden.length / 2 && reden.filter((v) => v > typ.reden).length <= reden.length / 2, "kein Median");
});
