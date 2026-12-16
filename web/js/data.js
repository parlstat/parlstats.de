// data.js — loads web/data/stats.json and aggregates it for a filter state.
// All statistics are computed client-side from the columnar export
// (see pipeline/03_export_web.py and intern/konzept.md).

export const MIN_SPEECHES_FOR_AVG = 5;

export async function loadData(url = "data/stats.json") {
  const inline = document.getElementById("inline-data");
  return prepare(inline ? await readInline(inline) : await fetchJson(url));
}

/** Add lookup indexes and the period lists to raw export data (DOM-free, used by tests). */
export function prepare(d) {
  d.kindIdx = Object.fromEntries(d.kinds.map((k, i) => [k, i]));
  d.eventIdx = Object.fromEntries(d.event_types.map((k, i) => [k, i]));
  d.periods = buildPeriods(d);
  return d;
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: "no-cache" }); // revalidate (ETag) after each data update
  if (!res.ok) throw new Error(`Daten konnten nicht geladen werden (${res.status})`);
  return res.json();
}

// Single-file demo build (pipeline/04_build_demo.py) embeds the JSON gzip+base64.
async function readInline(el) {
  const bytes = Uint8Array.from(atob(el.textContent.trim()), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return JSON.parse(await new Response(stream).text());
}

// ISO week of a date: "2026-48" (the ISO year can differ from the calendar year around New Year)
export function isoWeek(iso) {
  const t = new Date(`${iso}T12:00:00Z`);
  const day = (t.getUTCDay() + 6) % 7;                 // Monday = 0
  t.setUTCDate(t.getUTCDate() - day + 3);              // Thursday of this week decides the year
  const y = t.getUTCFullYear();
  const week = 1 + Math.floor((t - Date.UTC(y, 0, 1)) / 864e5 / 7);   // the Thursday's week of its year
  return `${y}-${String(week).padStart(2, "0")}`;
}

// "24.–27.11.2026", "30.11.–02.12.2026", "09.12.2026"
export function fmtRange(a, b) {
  if (a === b) return fmtDate(a);
  const [ya, ma, da] = a.split("-"), [yb, mb, db] = b.split("-");
  if (ya !== yb) return `${fmtDate(a)}–${fmtDate(b)}`;
  return ma === mb ? `${da}.–${db}.${mb}.${yb}` : `${da}.${ma}.–${db}.${mb}.${yb}`;
}

function buildPeriods(d) {
  const { date, lp, parl_year } = d.sessions;
  const cov = d.meta.coverage;
  const pending = d.meta.pending ?? [];
  // zoom levels: all > lp > year | parl_year > week > day
  const groups = { all: new Map(), lp: new Map(), parl_year: new Map(), year: new Map(), week: new Map(), day: new Map() };
  date.forEach((dt, i) => {
    const keys = { all: "gesamt", lp: String(lp[i]), parl_year: parl_year[i], year: dt.slice(0, 4), week: isoWeek(dt), day: dt };
    for (const [type, key] of Object.entries(keys)) {
      if (!groups[type].has(key)) groups[type].set(key, []);
      groups[type].get(key).push(i);
    }
  });
  const periods = {};
  for (const [type, map] of Object.entries(groups)) {
    periods[type] = [...map.entries()].map(([key, sessions]) => {
      const first = date[sessions[0]], last = date[sessions[sessions.length - 1]];
      let label = key, note = null, running = false;
      if (type === "lp") {
        const info = d.meta.lps[key];
        label = info ? info.label : `${key}. Wahlperiode`;
        running = info ? !info.complete : false;
      } else if (type === "week") {
        label = `Sitzungswoche ${fmtRange(first, last)}`;
        // protocols announced for this week but not published yet: the week is not complete
        const open = pending.filter((x) => isoWeek(x.date) === key);
        if (open.length) {
          running = true;
          note = `Die Protokolle ${open.length > 1 ? "der Sitzungen" : "der Sitzung"} vom ${open.map((x) => fmtDate(x.date)).join(" und ")} `
            + `${open.length > 1 ? "sind" : "ist"} noch nicht veröffentlicht; die Zahlen dieser Woche sind unvollständig.`;
        }
      } else if (type === "all") {
        label = `Gesamt ${first.slice(0, 4)}–${last.slice(0, 4)}`;
        running = Object.values(d.meta.lps).some((x) => !x.complete);
        note = `Gesamt umfasst alle Plenarprotokolle im Korpus, von der Sitzung am ${fmtDate(first)} bis zur Sitzung am ${fmtDate(last)}.`;
      } else if (type === "day") {
        label = `Sitzungstag ${fmtDate(key)}`;
      } else if (type === "parl_year") {
        label = `Parlamentsjahr ${key}`;
        running = last === cov.end;
      } else {
        label = `Kalenderjahr ${key}`;
        running = last === cov.end && cov.end < `${key}-12-31`;
      }
      // the numbers are complete for the protocols in the corpus; a running period is just
      // not over yet, so the note says how far the corpus reaches (and where it starts)
      const art = type === "lp" || type === "week" ? "die" : "das";
      if (type === "week" || type === "all" || type === "day") { /* note set above */ }
      else if (running) note = `Für ${art} ${label} sind die Protokolle bis zur Sitzung vom ${fmtDate(last)} im Korpus.`;
      else if (type === "year" && first === cov.start && first > `${key}-01-31`)
        note = `Für ${art} ${label} sind die Protokolle ab der Sitzung vom ${fmtDate(first)} im Korpus.`;
      // short = option text in the period select; the type is already chosen next to it
      const short = type === "lp" ? label : type === "week" ? fmtRange(first, last) : type === "day" ? fmtDate(key)
        : type === "all" ? `${first.slice(0, 4)}–${last.slice(0, 4)}` : key;
      return { type, key, label, short, note, first, last, sessions, running, lp: String(lp[sessions[0]]) };
    });
  }
  return periods;
}

export function fmtDate(iso) {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

// --- aggregation -------------------------------------------------------------

export function aggregate(d, state) {
  const period = d.periods[state.periodType].find((p) => p.key === state.periodKey);
  const inPeriod = new Uint8Array(d.sessions.date.length);
  period.sessions.forEach((i) => (inPeriod[i] = 1));
  const fac = state.faction; // -1 = all
  const S = d.speeches;
  const K = d.kindIdx;
  const nPersons = d.persons.name.length;

  const speechOk = (i) =>
    inPeriod[S.s[i]] && (state.includeGov || S.mp[i]) && (fac < 0 || S.f[i] === fac);

  // per person accumulators
  const reden = new Int32Array(nPersons), words = new Float64Array(nPersons),
    redeWords = new Float64Array(nPersons), received = new Int32Array(nPersons),
    applause = new Int32Array(nPersons), questions = new Int32Array(nPersons),
    calls = new Int32Array(nPersons), zwf = new Int32Array(nPersons);
  let longest = null, shortest = null;
  // faction of each person within the period (latest MP speech; people switch,
  // e.g. LINKE -> BSW in 2023); -1 = no MP speech in the period
  const personFaction = new Int8Array(nPersons).fill(-1);

  // plenum accumulators (period only, independent of faction/role filters)
  const day = new Map(); // date -> {words, reden}
  const tot = { reden: 0, words: 0, calls: 0, applause: 0, befragung: 0 };

  // faction accumulators
  const nf = d.factions.length;
  const facWords = new Float64Array(nf), facReden = new Int32Array(nf);
  const facSpeakers = Array.from({ length: nf }, () => new Set());

  for (let i = 0; i < S.s.length; i++) {
    if (!inPeriod[S.s[i]]) continue;
    const k = S.k[i], w = S.w[i];
    if (S.mp[i] && S.f[i] >= 0) personFaction[S.p[i]] = S.f[i];
    // plenum
    const dt = d.sessions.date[S.s[i]];
    if (!day.has(dt)) day.set(dt, { date: dt, words: 0, reden: 0, sessions: new Set() });
    const dd = day.get(dt);
    dd.words += w; dd.sessions.add(S.s[i]);
    tot.words += w; tot.calls += S.zr[i]; tot.applause += S.ap[i];
    if (k === K.rede) { dd.reden++; tot.reden++; }
    if (k === K.befragung) tot.befragung++;

    if (!speechOk(i)) continue;
    const p = S.p[i];
    words[p] += w;
    received[p] += S.zr[i];
    applause[p] += S.ap[i];
    if (k === K.befragung && S.mp[i]) questions[p]++;
    if (k === K.rede) {
      reden[p]++; redeWords[p] += w;
      if (!longest || w > S.w[longest]) longest = i;
      if (!shortest || w < S.w[shortest]) shortest = i;
    }
    if (S.f[i] >= 0 && k !== K.befragung) {
      facWords[S.f[i]] += w;
      if (k === K.rede) { facReden[S.f[i]]++; facSpeakers[S.f[i]].add(p); }
    }
  }

  const facOf = (p) => (personFaction[p] >= 0 ? personFaction[p] : d.persons.faction[p]);
  const personOk = (p) => fac < 0 || facOf(p) === fac;
  const ZF = d.zwischenfragen;
  for (let i = 0; i < ZF.s.length; i++) {
    if (inPeriod[ZF.s[i]] && personOk(ZF.p[i])) { zwf[ZF.p[i]]++; questions[ZF.p[i]]++; }
  }
  const C = d.calls;
  for (let i = 0; i < C.s.length; i++) {
    if (inPeriod[C.s[i]] && personOk(C.p[i])) calls[C.p[i]] += C.n[i];
  }

  // faction events (Zwischenrufe, Beifall) and seats
  const facCalls = new Int32Array(nf), facApplause = new Int32Array(nf);
  const FE = d.faction_events, E = d.eventIdx;
  for (let i = 0; i < FE.s.length; i++) {
    if (!inPeriod[FE.s[i]]) continue;
    if (FE.t[i] === E.zwischenruf) facCalls[FE.f[i]] += FE.n[i];
    if (FE.t[i] === E.beifall) facApplause[FE.f[i]] += FE.n[i];
  }
  const seatSum = new Float64Array(nf);
  const seatSessions = new Set();
  const ST = d.seats;
  for (let i = 0; i < ST.s.length; i++) {
    if (!inPeriod[ST.s[i]]) continue;
    seatSum[ST.f[i]] += ST.n[i];
    seatSessions.add(ST.s[i]);
  }
  const nSeatSessions = Math.max(seatSessions.size, 1);

  // --- assemble rankings ---
  const rank = (arr, { min = 1, value = (p) => arr[p], filter = () => true, asc = false } = {}) => {
    const out = [];
    for (let p = 0; p < nPersons; p++) if (arr[p] >= min && filter(p)) out.push({ p, value: value(p) });
    out.sort((a, b) => (asc ? a.value - b.value : b.value - a.value));
    return out;
  };
  const speechRef = (i) => i == null ? null : ({
    p: S.p[i], words: S.w[i], date: d.sessions.date[S.s[i]], session: S.s[i],
  });

  const days = [...day.values()].map((x) => ({ ...x, sessions: x.sessions.size }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const sessionsInPeriod = period.sessions;
  const endTimes = sessionsInPeriod
    .filter((i) => d.sessions.end[i])
    .map((i) => ({ session: i, date: d.sessions.date[i], end: d.sessions.end[i] }));
  // closing times after midnight belong to the same sitting day
  const lateKey = (t) => (t < "07:00" ? "1" : "0") + t;
  endTimes.sort((a, b) => lateKey(b.end).localeCompare(lateKey(a.end)));

  // real sitting time from "Beginn"/"Schluss" (Bundestag XML); sessions past midnight wrap
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const minutesByDay = new Map();
  for (const i of sessionsInPeriod) {
    const a = d.sessions.start?.[i], b = d.sessions.end[i];
    if (!a || !b) continue;
    const dt = d.sessions.date[i];
    minutesByDay.set(dt, (minutesByDay.get(dt) || 0) + ((toMin(b) - toMin(a) + 1440) % 1440));
  }
  days.forEach((x) => (x.minutes = minutesByDay.get(x.date) ?? null));
  const timedDays = days.filter((x) => x.minutes != null);

  const totalWordsFac = facWords.reduce((a, b) => a + b, 0) || 1;
  const totalSeats = seatSum.reduce((a, b) => a + b, 0) || 1;
  const factions = d.factions.map((name, f) => ({
    f, name,
    words: facWords[f], reden: facReden[f], speakers: facSpeakers[f].size,
    speechShare: facWords[f] / totalWordsFac,
    seats: seatSum[f] / nSeatSessions,
    seatShare: seatSum[f] / totalSeats,
    calls: facCalls[f], applause: facApplause[f],
  })).filter((x) => x.seats >= 0.5 || x.words > 0);
  factions.forEach((x) => {
    x.index = x.seatShare > 0 ? x.speechShare / x.seatShare : null;
    x.callsPerSeat = x.seats > 0 ? x.calls / x.seats : null;
  });

  return {
    period,
    personFaction,
    perPerson: { reden, words, redeWords, received, applause, questions, calls, zwf },
    speakers: {
      reden: rank(reden),
      words: rank(words),
      calls: rank(calls),
      questions: rank(questions),
      zwischenfragen: zwf,
      avg: rank(reden, { min: MIN_SPEECHES_FOR_AVG, value: (p) => redeWords[p] / reden[p] }),
      received: rank(received),
      applause: rank(applause),
      longest: speechRef(longest),
      shortest: speechRef(shortest),
      longestList: topSpeeches(d, speechOk, K.rede, false),
      shortestList: topSpeeches(d, speechOk, K.rede, true),
    },
    plenum: {
      sittingDays: days.length,
      sessions: sessionsInPeriod.length,
      totals: tot,
      days,
      longestDay: [...days].sort((a, b) => b.words - a.words)[0],
      shortestDay: [...days].sort((a, b) => a.words - b.words)[0],
      mostSpeechesDay: [...days].sort((a, b) => b.reden - a.reden)[0],
      latest: endTimes.slice(0, 5),
      totalMinutes: timedDays.reduce((s, x) => s + x.minutes, 0),
      longestTime: [...timedDays].sort((a, b) => b.minutes - a.minutes)[0],
      longestTimeList: [...timedDays].sort((a, b) => b.minutes - a.minutes).slice(0, 5),
    },
    factions,
  };
}

// --- sitting weeks: totals per week and the typical week of a legislative period ---------------

// the figures compared between weeks (labels and units live in app.js)
export const WEEK_FIGURES = ["minutes", "reden", "words", "calls", "zwischenfragen", "applause"];

/** Totals of every sitting week for a filter: { [weekKey]: { minutes, reden, words, calls, zwischenfragen, applause, days } }
 *  minutes is always the whole plenum. Without faction: reden/words/applause of all (filtered) speeches,
 *  calls = interjections during speeches, zwischenfragen = all. With faction f: reden/words/applause of
 *  the faction's speeches, calls = interjections made by the faction, zwischenfragen asked by its MPs. */
export const weekTotals = (d, filter) => periodTotals(d, "week", filter);

/** Figures (WEEK_FIGURES) per period of a type ("week" or "day"), keyed by period key, for a filter. */
export function periodTotals(d, type, { faction = -1, includeGov = true } = {}) {
  const ck = `${type}|${faction}|${includeGov}`;
  d._weekTotals ??= {};
  if (d._weekTotals[ck]) return d._weekTotals[ck];
  const ses = d.sessions, S = d.speeches, K = d.kindIdx;
  const per = Array.from(ses.date, () => ({ reden: 0, words: 0, calls: 0, zwischenfragen: 0, applause: 0 }));
  for (let i = 0; i < S.s.length; i++) {
    if (!(includeGov || S.mp[i]) || (faction >= 0 && S.f[i] !== faction)) continue;
    const x = per[S.s[i]];
    x.words += S.w[i]; x.applause += S.ap[i];
    if (faction < 0) x.calls += S.zr[i];
    if (S.k[i] === K.rede) x.reden++;
  }
  if (faction >= 0) {
    const FE = d.faction_events, zr = d.event_types.indexOf("zwischenruf");
    for (let i = 0; i < FE.s.length; i++) if (FE.f[i] === faction && FE.t[i] === zr) per[FE.s[i]].calls += FE.n[i];
  }
  const ZF = d.zwischenfragen;
  for (let i = 0; i < ZF.s.length; i++) if (faction < 0 || d.persons.faction[ZF.p[i]] === faction) per[ZF.s[i]].zwischenfragen++;
  const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  const out = {};
  for (const p of d.periods[type]) {
    const t = { minutes: 0, reden: 0, words: 0, calls: 0, zwischenfragen: 0, applause: 0 };
    for (const i of p.sessions) {
      for (const k of WEEK_FIGURES) if (k !== "minutes") t[k] += per[i][k];
      if (ses.start?.[i] && ses.end[i]) t.minutes += (toMin(ses.end[i]) - toMin(ses.start[i]) + 1440) % 1440;
    }
    t.days = new Set(p.sessions.map((i) => ses.date[i])).size;
    out[p.key] = t;
  }
  return (d._weekTotals[ck] = out);
}

const median = (v) => {
  const s = [...v].sort((a, b) => a - b), n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null;
};

/** The average sitting week of a legislative period ("durchschnittliche Sitzungswoche"): median of
 *  every figure over its complete weeks with at least two sitting days (single days are special
 *  sessions), for the same filter. Recomputed from the data on every load, so it moves with each week. */
export const typicalWeek = (d, lp, filter = {}) => typicalPeriod(d, "week", lp, filter);

/** Same for a sitting day: median over all sitting days of the legislative period. */
export function typicalPeriod(d, type, lp, filter = {}) {
  const T = periodTotals(d, type, filter);
  const weeks = d.periods[type].filter((p) => p.lp === lp && !p.running && (type !== "week" || T[p.key].days >= 2));
  const out = { n: weeks.length, lp };
  for (const k of [...WEEK_FIGURES, "days"]) out[k] = median(weeks.map((p) => T[p.key][k]));
  return out;
}

function topSpeeches(d, ok, kind, asc, n = 10) {
  const S = d.speeches;
  const idx = [];
  for (let i = 0; i < S.s.length; i++) if (S.k[i] === kind && ok(i)) idx.push(i);
  idx.sort((a, b) => (asc ? S.w[a] - S.w[b] : S.w[b] - S.w[a]));
  return idx.slice(0, n).map((i) => ({ p: S.p[i], words: S.w[i], date: d.sessions.date[S.s[i]] }));
}

// --- MdB profile ("Steckbrief") ---------------------------------------------------------------

// Metrics of the profile page; compared against all MdB with at least one speech as MdB in
// the period (personFaction >= 0) and against the MdB of the same faction.
export const PROFILE_METRICS = [
  { id: "reden", label: "Reden", unit: "Reden", get: (P, p) => P.reden[p] },
  { id: "words", label: "Gesprochene Wörter", unit: "Wörter", get: (P, p) => P.words[p] },
  { id: "avg", label: "Wörter pro Rede", unit: "Wörter Ø", get: (P, p) => (P.reden[p] ? P.redeWords[p] / P.reden[p] : null),
    inPop: (P, p) => P.reden[p] >= MIN_SPEECHES_FOR_AVG },
  { id: "questions", label: "Fragen gestellt", unit: "Fragen", get: (P, p) => P.questions[p] },
  { id: "calls", label: "Zwischenrufe", unit: "Rufe", get: (P, p) => P.calls[p] },
  { id: "received", label: "Zwischenrufe erhalten", unit: "Rufe", get: (P, p) => P.received[p] },
  { id: "applause", label: "Beifall erhalten", unit: "Vermerke", get: (P, p) => P.applause[p] },
];

function distribution(vals, v) {
  const sorted = Float64Array.from(vals).sort();
  const n = sorted.length;
  if (!n) return null;
  const median = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const pct = (x) => sorted.filter((y) => y < x).length / n;
  return {
    n, median, max: sorted[n - 1],
    rank: v == null ? null : 1 + sorted.filter((y) => y > v).length,
    percentile: v == null ? null : pct(v),
    medianPercentile: pct(median),
  };
}

/** Profile of person p for an aggregate computed without faction/role filter. */
export function personProfile(d, A, p) {
  const P = A.perPerson, pf = A.personFaction;
  const own = pf[p] >= 0 ? pf[p] : d.persons.faction[p];
  const pop = [];
  for (let q = 0; q < pf.length; q++) if (pf[q] >= 0) pop.push(q);
  const metrics = PROFILE_METRICS.map((m) => {
    const inPop = (q) => (m.inPop ? m.inPop(P, q) : true);
    const value = m.get(P, p);
    const all = pop.filter(inPop).map((q) => m.get(P, q));
    const facPop = pop.filter((q) => pf[q] === own && inPop(q)).map((q) => m.get(P, q));
    const counted = pf[p] >= 0 && inPop(p);
    const fac = distribution(facPop, counted ? value : null);
    // position of the faction median on the scale of all MdB (for the strip chart)
    const facMedianPos = fac && all.length ? all.filter((y) => y < fac.median).length / all.length : null;
    return { ...m, value, all: distribution(all, counted ? value : null), fac, facMedianPos };
  });
  const inPeriod = new Set(A.period.sessions);
  const S = d.speeches;
  const speeches = [];
  for (let i = 0; i < S.s.length; i++) if (S.p[i] === p && inPeriod.has(S.s[i])) speeches.push(i);
  const kinds = {};
  speeches.forEach((i) => (kinds[d.kinds[S.k[i]]] = (kinds[d.kinds[S.k[i]]] || 0) + 1));
  const ref = (i) => ({ words: S.w[i], kind: d.kinds[S.k[i]], date: d.sessions.date[S.s[i]],
    url: d.sessions.url[S.s[i]], no: d.sessions.no[S.s[i]], lp: d.sessions.lp[S.s[i]] });
  const longest = speeches.filter((i) => d.kinds[S.k[i]] === "rede").sort((a, b) => S.w[b] - S.w[a]).slice(0, 5).map(ref);
  const dates = speeches.map((i) => d.sessions.date[S.s[i]]).sort();
  return {
    p, faction: own, isMember: pf[p] >= 0, metrics, kinds, longest,
    nSpeeches: speeches.length, first: dates[0], last: dates[dates.length - 1], population: pop.length,
  };
}
