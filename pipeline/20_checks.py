"""20_checks.py — quality gates and import log for the update path (make update).

Context: Part of the strategy "Automatischer Betrieb ohne manuelle Prüfung" (Block B),
described in intern/roadmap.md. Runs after 13_merge.py and before 03_export_web.py: if a
hard check fails, the script exits with status 1, make stops and web/data/stats.json
keeps the last good state.

Checks (on data/parla_stats.sqlite, Bundestag XML sessions only):
  hard (FAIL, blocks the export)
    - every protocol in the DIP index (data/raw/bt_xml/index.json) was parsed
    - session numbers per legislative period without gaps or duplicates
    - every session: speeches, start/end time, date inside its legislative period,
      > 100 words, seat distribution on the session date between 600 and 740
    - MP speeches with a known faction code; person interjections linked >= 98 % overall
    - no person twice under different IDs (same name), no doubled names ("SvenjaSvenja")
  soft (WARN, only for new or changed protocols)
    - speeches, words, interjections, Zwischenfragen and duration of the session inside
      the 1st–99th percentile of all other sessions
    - person interjections linked >= 95 % in the session

Import log (data/import_log.sqlite, kept across rebuilds):
  runs      one row per run: time, counts, result
  protocols one row per new or changed protocol (by xml_hash): status, findings, metrics

Usage: python3 pipeline/20_checks.py [--report N]   (--report: show the last N runs only)
"""

from __future__ import annotations

import json
import re
import sqlite3
import sys
from datetime import date, datetime

import pandas as pd

from common import DATA, FACTIONS

STATS_DB = DATA / "parla_stats.sqlite"
INDEX = DATA / "raw" / "bt_xml" / "index.json"
LOG_DB = DATA / "import_log.sqlite"

SEATS_RANGE = (600, 740)  # Bundestag sizes since LP 19: 709, 736, 630 (vacancies lower it)
MIN_WORDS = 100           # election of the chancellor is a full session with ~200 words
LINKED_MIN_TOTAL = 0.98
LINKED_MIN_SESSION = 0.95
BAND = (0.01, 0.99)
BAND_METRICS = {"n_speeches": "Reden", "n_words": "Wörter", "n_interjections": "Zwischenrufe",
                "n_zwischenfragen": "Zwischenfragen", "duration_h": "Dauer (h)"}

LOG_SCHEMA = """
CREATE TABLE IF NOT EXISTS runs (
  run_id INTEGER PRIMARY KEY, started TEXT, n_protocols INTEGER, n_new INTEGER,
  n_changed INTEGER, n_fail INTEGER, n_warn INTEGER, result TEXT, global_findings TEXT);
CREATE TABLE IF NOT EXISTS protocols (
  run_id INTEGER, dokumentnummer TEXT, session_id INTEGER, datum TEXT, xml_hash TEXT,
  aktualisiert TEXT, event TEXT, status TEXT, findings TEXT, metrics TEXT);
"""


def doc_no(session_id: int) -> str:
    return f"{session_id // 1000}/{session_id % 1000}"  # DIP style, e.g. 21/7


def session_metrics(con: sqlite3.Connection) -> pd.DataFrame:
    """One row per Bundestag XML session with the figures the checks look at."""
    s = pd.read_sql("SELECT session_id, lp, session_no, date, start_time, end_time FROM sessions "
                    "WHERE source = 'bt_xml'", con).set_index("session_id")
    sp = pd.read_sql("SELECT session_id, role, faction, n_words FROM speeches", con)
    it = pd.read_sql("SELECT session_id, type, actor_kind, actor_person_id FROM interjections", con)
    zf = pd.read_sql("SELECT session_id FROM zwischenfragen", con)
    seats = pd.read_sql("SELECT date, seats FROM seats", con).groupby("date").seats.sum()
    lp = pd.read_sql("SELECT wp, start, end FROM lp_info", con).set_index("wp")

    s["n_speeches"] = sp.groupby("session_id").size()
    s["n_words"] = sp.groupby("session_id").n_words.sum()
    mp = sp[sp.role == "mp"]
    s["n_unknown_faction"] = mp[~mp.faction.isin(FACTIONS)].groupby("session_id").size()
    s["n_interjections"] = it[it.type == "zwischenruf"].groupby("session_id").size()
    persons = it[it.actor_kind == "person"]
    s["n_person_calls"] = persons.groupby("session_id").size()
    s["n_person_calls_linked"] = persons[persons.actor_person_id.notna()].groupby("session_id").size()
    s["n_zwischenfragen"] = zf.groupby("session_id").size()
    counts = [c for c in s.columns if c.startswith("n_")]
    s[counts] = s[counts].fillna(0).astype(int)
    s["seats"] = s.date.map(seats)
    s["lp_start"] = s.lp.map(lp.start)
    s["lp_end"] = s.lp.map(lp.end).fillna(date.today().isoformat())
    s["duration_h"] = [duration(a, b) for a, b in zip(s.start_time, s.end_time)]
    return s


def duration(start: str | None, end: str | None) -> float | None:
    if not start or not end:
        return None
    h1, m1 = map(int, start.split(":"))
    h2, m2 = map(int, end.split(":"))
    minutes = (h2 * 60 + m2) - (h1 * 60 + m1)
    return round((minutes + 24 * 60 if minutes < 0 else minutes) / 60, 2)  # past midnight


def hard_findings(m: pd.Series) -> list[str]:
    f = []
    if m.n_speeches == 0:
        f.append("keine Reden")
    if not m.start_time or not m.end_time:
        f.append("Beginn/Schluss fehlt")
    if not (m.lp_start <= m.date <= m.lp_end):
        f.append(f"Datum {m.date} außerhalb der WP {m.lp}")
    if m.n_words <= MIN_WORDS:
        f.append(f"nur {m.n_words} Wörter")
    if pd.isna(m.seats) or not (SEATS_RANGE[0] <= m.seats <= SEATS_RANGE[1]):
        f.append(f"Sitzverteilung {m.seats} außerhalb {SEATS_RANGE}")
    if m.n_unknown_faction:
        f.append(f"{m.n_unknown_faction} MdB-Reden mit unbekannter Fraktion")
    return f


def soft_findings(m: pd.Series, others: pd.DataFrame) -> list[str]:
    f = []
    for col, label in BAND_METRICS.items():
        lo, hi = others[col].quantile(BAND[0]), others[col].quantile(BAND[1])
        if pd.notna(m[col]) and not (lo <= m[col] <= hi):
            f.append(f"{label} {m[col]:g} außerhalb {lo:g}–{hi:g}")
    if m.n_person_calls and m.n_person_calls_linked / m.n_person_calls < LINKED_MIN_SESSION:
        f.append(f"Zwischenrufer verknüpft nur {m.n_person_calls_linked / m.n_person_calls:.0%}")
    return f


def person_findings(persons: pd.DataFrame) -> list[str]:
    """Persons are the key of profile URLs: one person, one ID."""
    f = []
    names = persons.name.str.replace(r",.*", "", regex=True).str.strip()
    dup = names[names.duplicated(keep=False)]
    if len(dup):
        f.append(f"{dup.nunique()} Namen mit mehreren Personen-IDs: {', '.join(sorted(set(dup))[:5])}")
    doubled = names[[bool(re.search(r"\b(\w{3,})\1\b", n)) for n in names]]
    if len(doubled):
        f.append(f"doppelt geschriebene Namen: {', '.join(doubled[:5])}")
    return f


def global_findings(metrics: pd.DataFrame, index: dict, persons: pd.DataFrame | None = None) -> list[str]:
    f = [] if persons is None else person_findings(persons)
    parsed = {doc_no(i) for i in metrics.index}
    missing = sorted(set(index) - parsed)
    if missing:
        f.append(f"{len(missing)} Protokolle im Index, aber nicht in der DB: {', '.join(missing[:5])}")
    for lp, g in metrics.groupby("lp"):
        nos = sorted(g.session_no)
        gaps = sorted(set(range(1, nos[-1] + 1)) - set(nos))
        if gaps:
            f.append(f"WP {lp}: fehlende Sitzungsnummern {gaps[:10]}")
        if len(nos) != len(set(nos)):
            f.append(f"WP {lp}: doppelte Sitzungsnummern")
    calls = metrics.n_person_calls.sum()
    if calls and metrics.n_person_calls_linked.sum() / calls < LINKED_MIN_TOTAL:
        f.append(f"Zwischenrufer insgesamt nur {metrics.n_person_calls_linked.sum() / calls:.1%} verknüpft")
    return f


def last_hashes(log: sqlite3.Connection) -> dict[str, str]:
    rows = log.execute("SELECT dokumentnummer, xml_hash FROM protocols ORDER BY rowid").fetchall()
    return dict(rows)  # later rows overwrite earlier ones


def report(log: sqlite3.Connection, n: int) -> None:
    runs = pd.read_sql(f"SELECT * FROM runs ORDER BY run_id DESC LIMIT {int(n)}", log)
    print(runs.drop(columns="global_findings").to_string(index=False) if len(runs) else "noch keine Läufe")
    if len(runs):
        p = pd.read_sql("SELECT dokumentnummer, datum, event, status, findings FROM protocols "
                        "WHERE run_id = ? AND (event != 'initial' OR status != 'ok')", log,
                        params=(int(runs.run_id.iloc[0]),))
        if len(p):
            print(f"\nLauf {runs.run_id.iloc[0]}:\n{p.to_string(index=False)}")


def main() -> int:
    log = sqlite3.connect(LOG_DB)
    log.executescript(LOG_SCHEMA)
    if "--report" in sys.argv:
        report(log, int(sys.argv[sys.argv.index("--report") + 1]) if len(sys.argv) > 2 else 10)
        return 0

    index = json.loads(INDEX.read_text(encoding="utf-8"))
    con = sqlite3.connect(STATS_DB)
    metrics = session_metrics(con)
    persons = pd.read_sql("SELECT person_id, name FROM persons", con)
    con.close()

    known = last_hashes(log)
    initial = not known
    rows, n_fail, n_warn = [], 0, 0
    for sid, m in metrics.iterrows():
        num = doc_no(sid)
        meta = index.get(num, {})
        event = "initial" if initial else ("new" if num not in known else
                                           "changed" if known[num] != meta.get("xml_hash") else None)
        hard = hard_findings(m)
        soft = soft_findings(m, metrics.drop(index=sid)) if event in ("new", "changed") else []
        status = "fail" if hard else "warn" if soft else "ok"
        n_fail += status == "fail"
        n_warn += status == "warn"
        if event or hard:  # unchanged protocols are logged only when they fail
            rows.append({"dokumentnummer": num, "session_id": int(sid), "datum": m.date,
                         "xml_hash": meta.get("xml_hash"), "aktualisiert": meta.get("aktualisiert"),
                         "event": event or "unchanged", "status": status, "findings": "; ".join(hard + soft),
                         "metrics": json.dumps({k: (None if pd.isna(m[k]) else float(m[k]))
                                                for k in BAND_METRICS}, ensure_ascii=False)})
    glob = global_findings(metrics, index, persons)
    result = "fail" if n_fail or glob else "ok"
    n_new = sum(r["event"] == "new" for r in rows)
    n_changed = sum(r["event"] == "changed" for r in rows)

    cur = log.execute("INSERT INTO runs (started, n_protocols, n_new, n_changed, n_fail, n_warn, result, "
                      "global_findings) VALUES (?,?,?,?,?,?,?,?)",
                      (datetime.now().isoformat(timespec="seconds"), len(metrics), n_new, n_changed,
                       n_fail, n_warn, result, "; ".join(glob)))
    run_id = cur.lastrowid
    log.executemany("INSERT INTO protocols VALUES (:run_id, :dokumentnummer, :session_id, :datum, :xml_hash, "
                    ":aktualisiert, :event, :status, :findings, :metrics)",
                    [{**r, "run_id": run_id} for r in rows])
    log.commit()

    print(f"Lauf {run_id}: {len(metrics)} Protokolle, neu {n_new}, geändert {n_changed}"
          f"{' (Erstaufnahme)' if initial else ''}; FAIL {n_fail}, WARN {n_warn} → {result.upper()}")
    for r in rows:
        if r["status"] != "ok" or r["event"] in ("new", "changed"):
            print(f"  {r['dokumentnummer']} {r['datum']} {r['event']:9} {r['status'].upper():4} {r['findings']}")
    for g in glob:
        print(f"  GLOBAL FAIL: {g}")
    if result == "fail":
        print("Qualitätsschranke verletzt: Export abgebrochen, web/data/stats.json bleibt unverändert.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
