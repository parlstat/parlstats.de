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
const { prepare, aggregate, personProfile, MIN_SPEECHES_FOR_AVG } =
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

test("periods exist for all three period types", { skip }, () => {
  for (const type of ["lp", "parl_year", "year"]) {
    assert.ok(D.periods[type].length > 0, type);
    for (const p of D.periods[type]) {
      assert.ok(p.sessions.length > 0, `${type} ${p.key} ohne Sitzungen`);
      assert.ok(p.label && p.short, `${type} ${p.key} ohne Beschriftung`);
    }
  }
});

test("every period aggregates without NaN and with consistent totals", { skip }, () => {
  for (const type of ["lp", "parl_year", "year"]) {
    for (const p of D.periods[type]) {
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
