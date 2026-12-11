"""03_export_web.py — Stage 3 of the parla_stats pipeline.

Context: Part of the strategy "granular stats DB instead of full corpus",
described in intern/konzept.md (section "Web-Export").

Exports the stats DB (data/parla_stats.sqlite) into one compact, columnar
JSON file (web/data/stats.json). The static dashboard aggregates this file
client-side, so every filter combination (period type, period, faction, role)
works without a backend.

Usage: python3 pipeline/03_export_web.py
"""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from pathlib import Path

import pandas as pd

from common import FACTIONS, KINDS, ROLES, ROOT

DB = ROOT / "data" / "parla_stats.sqlite"
STAMM_DB = ROOT / "data" / "src_stammdaten.sqlite"
OUT = ROOT / "web" / "data" / "stats.json"
EVENT_TYPES = ["zwischenruf", "beifall", "lachen", "heiterkeit", "widerspruch", "unruhe"]
WORDS_PER_MINUTE = 120  # speaking rate; calibration see docs/validierung.md

SOURCE_INFO = {
    "bt_xml": {"name": "Plenarprotokolle des Deutschen Bundestages (Open Data, XML)",
               "credit": "Deutscher Bundestag", "url": "https://www.bundestag.de/services/opendata"},
    # GermaParl v2.1.0, DOI 10.5281/zenodo.12794676 (Blätte & Leonhardt); license per the
    # corpus documentation (info.md: CC BY-SA 4.0; the Zenodo record says CC BY 4.0)
    "germaparl": {"name": "Plenarprotokolle aus dem GermaParl-Korpus des PolMine-Projekts (v2.1.0)",
                  "credit": "GermaParl v2.1.0 (Blätte/Leonhardt, PolMine-Projekt), CC BY-SA 4.0",
                  "url": "https://polmine.github.io/corpora/"},
}


def lp_info(con: sqlite3.Connection, sessions: pd.DataFrame) -> dict:
    """Label, dates and completeness per LP; the running LP is marked as incomplete."""
    info = pd.read_sql("SELECT * FROM lp_info", con).set_index("wp")
    out = {}
    for lp in sorted(sessions.lp.unique()):
        row = info.loc[lp]
        end = row["end"] if isinstance(row["end"], str) else None
        last = sessions[sessions.lp == lp].date.max()
        out[str(lp)] = {"label": f"{lp}. Wahlperiode", "start": row["start"], "end": end, "complete": end is not None}
        if end is None:
            out[str(lp)]["note"] = f"Laufende Wahlperiode, Stand: Sitzung vom {last[8:10]}.{last[5:7]}.{last[:4]}"
    return out


def pending_protocols(last: str) -> list[dict]:
    """Sittings announced in DIP whose XML is not published yet (pipeline/10_fetch_bt_xml.py),
    only those after the last protocol in the data: a sitting week with these is not complete."""
    path = ROOT / "data" / "raw" / "bt_xml" / "pending.json"
    if not path.exists():
        return []
    return sorted((x for x in json.loads(path.read_text(encoding="utf-8")) if x["date"] > last),
                  key=lambda x: (x["date"], x["no"]))


def nullable(series: pd.Series) -> list:
    """List with NaN/None mapped to JSON null."""
    return [None if pd.isna(v) else v for v in series]


def code(series: pd.Series, values: list[str]) -> list[int]:
    idx = {v: i for i, v in enumerate(values)}
    return [idx.get(v, -1) if isinstance(v, str) else -1 for v in series]


def mdb_profiles(persons: pd.DataFrame) -> pd.DataFrame:
    """Master data for MdB profile pages: birth year, gender, LPs, latest constituency."""
    con = sqlite3.connect(STAMM_DB)
    mdb = pd.read_sql("SELECT mdb_id, geburtsdatum, geschlecht FROM mdb", con).set_index("mdb_id")
    wp = pd.read_sql("SELECT mdb_id, wp, wkr_nummer, wkr_name, wkr_land, liste, mandatsart FROM mdb_wp", con)
    con.close()
    wp = wp[wp.mdb_id.isin(persons.mdb_id.dropna().astype(int))].sort_values(["mdb_id", "wp"])
    last = wp.groupby("mdb_id").tail(1).set_index("mdb_id")
    out = pd.DataFrame(index=persons.index)
    ids = persons.mdb_id
    out["born"] = [int(mdb.at[int(i), "geburtsdatum"][:4]) if pd.notna(i) and int(i) in mdb.index
                   and isinstance(mdb.at[int(i), "geburtsdatum"], str) else None for i in ids]
    out["gender"] = [{"männlich": "m", "weiblich": "w"}.get(mdb.at[int(i), "geschlecht"], "d")
                     if pd.notna(i) and int(i) in mdb.index else None for i in ids]
    lps = wp.groupby("mdb_id").wp.agg(lambda x: ",".join(map(str, x)))
    out["wps"] = [lps.get(int(i)) if pd.notna(i) else None for i in ids]

    def wkr(i):
        if pd.isna(i) or int(i) not in last.index:
            return None
        r = last.loc[int(i)]
        if pd.isna(r.wkr_nummer):
            return f"Landesliste {r.liste}" if isinstance(r.liste, str) else None
        how = "direkt gewählt" if r.mandatsart == "Direktwahl" else f"über die Landesliste {r.liste or r.wkr_land}"
        return f"Wahlkreis {int(r.wkr_nummer)} {r.wkr_name} ({how}, {int(r.wp)}. WP)"
    out["wkr"] = [wkr(i) for i in ids]
    return out


def main() -> None:
    con = sqlite3.connect(DB)
    sessions = pd.read_sql("SELECT * FROM sessions ORDER BY date, session_id", con)
    sess_idx = {sid: i for i, sid in enumerate(sessions.session_id)}
    persons = pd.read_sql("SELECT * FROM persons ORDER BY person_id", con)
    pers_idx = {pid: i for i, pid in enumerate(persons.person_id)}
    prof = mdb_profiles(persons)

    sp = pd.read_sql("SELECT * FROM speeches ORDER BY speech_id", con)
    zf = pd.read_sql("SELECT * FROM zwischenfragen", con)
    inter = pd.read_sql("""SELECT session_id, type, actor_kind, actor_person_id, actor_faction, partial,
                                  target_person_id FROM interjections
                           WHERE type IN ({})""".format(",".join("?" * len(EVENT_TYPES))), con,
                        params=EVENT_TYPES)
    seats = pd.read_sql("SELECT * FROM seats", con)
    lps = lp_info(con, sessions)
    con.close()

    # Person-level interjections, aggregated per session (Zwischenrufe made)
    pz = inter[(inter.type == "zwischenruf") & inter.actor_person_id.notna()]
    pz = pz.groupby(["session_id", "actor_person_id"]).size().reset_index(name="n")

    # Faction-level events per session: person calls count for their faction,
    # faction-wide events ("Zurufe von der SPD", "Beifall bei der SPD") count once
    fe = inter[inter.actor_faction.isin(FACTIONS)]
    fe = fe.groupby(["session_id", "actor_faction", "type"]).size().reset_index(name="n")

    date_to_sessions = sessions.groupby("date").session_id.apply(list).to_dict()
    seat_rows = []
    for d, g in seats.groupby("date"):
        for sid in date_to_sessions.get(d, []):
            for fac, n in zip(g.faction, g.seats):
                if fac in FACTIONS:
                    seat_rows.append((sess_idx[sid], FACTIONS.index(fac), int(n)))

    data = {
        "meta": {
            "generated": datetime.now().isoformat(timespec="seconds"),
            "sources": [SOURCE_INFO[s] for s in SOURCE_INFO if s in set(sessions.source)],
            "coverage": {"start": sessions.date.min(), "end": sessions.date.max()},
            "pending": pending_protocols(sessions.date.max()),
            "lps": lps,
            "words_per_minute": WORDS_PER_MINUTE,
        },
        "factions": FACTIONS,
        "kinds": KINDS,
        "roles": ROLES,
        "event_types": EVENT_TYPES,
        "sessions": {
            "date": sessions.date.tolist(),
            "lp": sessions.lp.astype(int).tolist(),
            "no": sessions.session_no.tolist(),
            "parl_year": sessions.parl_year.tolist(),
            "start": nullable(sessions.start_time),
            "end": nullable(sessions.end_time),
            "url": nullable(sessions.url),
        },
        "persons": {
            "id": persons.person_id.astype(int).tolist(),
            "name": persons.name.tolist(),
            "born": [None if pd.isna(v) else int(v) for v in prof.born],
            "gender": nullable(prof.gender),
            "wps": nullable(prof.wps),
            "wkr": nullable(prof.wkr),
            "faction": code(persons.faction, FACTIONS),
            "party": nullable(persons.party),
        },
        "speeches": {
            "s": [sess_idx[x] for x in sp.session_id],
            "p": [pers_idx[x] for x in sp.person_id],
            "k": code(sp.kind, KINDS),
            "r": code(sp.role, ROLES),
            "f": code(sp.faction_incl_gov, FACTIONS),
            "mp": [int(r == "mp") for r in sp.role],
            "w": sp.n_words.astype(int).tolist(),
            "q": sp.n_questions.astype(int).tolist(),
            "zr": sp.n_interj_received.astype(int).tolist(),
            "ap": sp.n_applause_received.astype(int).tolist(),
            "zq": sp.n_zwischenfragen_received.astype(int).tolist(),
        },
        "zwischenfragen": {
            "s": [sess_idx[x] for x in zf.session_id],
            "p": [pers_idx[x] for x in zf.person_id],
        },
        "calls": {  # Zwischenrufe by person per session
            "s": [sess_idx[x] for x in pz.session_id],
            "p": [pers_idx[int(x)] for x in pz.actor_person_id],
            "n": pz.n.astype(int).tolist(),
        },
        "faction_events": {
            "s": [sess_idx[x] for x in fe.session_id],
            "f": code(fe.actor_faction, FACTIONS),
            "t": code(fe.type, EVENT_TYPES),
            "n": fe.n.astype(int).tolist(),
        },
        "seats": {
            "s": [r[0] for r in seat_rows],
            "f": [r[1] for r in seat_rows],
            "n": [r[2] for r in seat_rows],
        },
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
    print(f"Written {OUT.relative_to(ROOT)}: {OUT.stat().st_size / 1e6:.1f} MB "
          f"({len(sp)} speeches, {len(pz)} call rows, {len(fe)} faction-event rows)")


if __name__ == "__main__":
    main()
