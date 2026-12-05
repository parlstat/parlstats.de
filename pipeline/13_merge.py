"""13_merge.py — combine the per-source databases into data/parla_stats.sqlite.

Context: Part of the strategy "Quellenschnitt an der Grenze zur LP 19", described in
intern/roadmap.md (Zielarchitektur, Kernentscheidung 1): every legislative period comes
from exactly one source — GermaParl for LP 1–18, Bundestag XML from LP 19 on. LP 19 is
in both sources and is compared separately (92_compare_sources.py).

Inputs:  data/src_germaparl.sqlite, data/src_bt_xml.sqlite (shared schema, common.SCHEMA),
         data/src_stammdaten.sqlite (seats per day, LP dates, person IDs)
Output:  data/parla_stats.sqlite (sessions.source names the source) plus the tables
         seats (date × faction) and lp_info.

IDs: persons use the MdB master data ID wherever known (Bundestag XML always; GermaParl
names are linked by name). Speech/interjection IDs get a per-source offset.

Usage: python3 pipeline/13_merge.py
"""

from __future__ import annotations

import sqlite3

import pandas as pd

from common import DATA, SCHEMA, norm_name, write_tables

FIRST_XML_LP = 19
SOURCES = {  # name -> (db file, predicate on LP, ID offset)
    "germaparl": (DATA / "src_germaparl.sqlite", lambda lp: lp < FIRST_XML_LP, 0),
    "bt_xml": (DATA / "src_bt_xml.sqlite", lambda lp: lp >= FIRST_XML_LP, 50_000_000),
}
STAMM_DB = DATA / "src_stammdaten.sqlite"
UNLINKED_PERSON_BASE = 800_000_000  # GermaParl speakers without master data match


def load(db, lps) -> dict[str, pd.DataFrame] | None:
    if not db.exists():
        return None
    con = sqlite3.connect(db)
    t = {name: pd.read_sql(f"SELECT * FROM {name}", con) for name in SCHEMA}
    con.close()
    keep = t["sessions"].lp.map(lps)
    t["sessions"] = t["sessions"][keep]
    sids = set(t["sessions"].session_id)
    for name in ("speeches", "zwischenfragen", "interjections"):
        t[name] = t[name][t[name].session_id.isin(sids)]
    return t


def germaparl_person_ids(persons: pd.DataFrame, stamm: sqlite3.Connection) -> dict[int, int]:
    """Map GermaParl person IDs (name based) to master data IDs where the name is unique."""
    names = pd.read_sql("SELECT mdb_id, name FROM mdb_names", stamm)
    by_name = names.assign(n=names.name.map(norm_name)).groupby("n").mdb_id.agg(set)
    out = {}
    for pid, name in zip(persons.person_id, persons.name):
        cand = by_name.get(norm_name(name), set())
        out[pid] = next(iter(cand)) if len(cand) == 1 else UNLINKED_PERSON_BASE + int(pid)
    return out


def seats_per_day(days: pd.DataFrame, stamm: sqlite3.Connection) -> pd.DataFrame:
    """Seats per faction on each session day (columns date, lp). Only mandates of the
    session's own LP count: on the constituent day the old mandates end on the same date."""
    wp = pd.read_sql("SELECT mdb_id, wp, von, bis FROM mdb_wp", stamm).fillna({"von": "0000", "bis": "9999"})
    fr = pd.read_sql("SELECT mdb_id, faction, von, bis FROM mdb_fraktion", stamm).fillna(
        {"von": "0000", "bis": "9999"})
    rows = []
    for d, lp in days.itertuples(index=False):
        active = set(wp[(wp.wp == lp) & (wp.von <= d) & (wp.bis >= d)].mdb_id)
        f = fr[(fr.von <= d) & (fr.bis >= d) & fr.mdb_id.isin(active)].drop_duplicates("mdb_id", keep="last")
        counts = f.faction.fillna("unbekannt").value_counts()
        n_fraktionslos = len(active - set(f.mdb_id))
        for fac, n in counts.items():
            rows.append({"date": d, "faction": fac, "seats": int(n)})
        if n_fraktionslos:
            rows.append({"date": d, "faction": "fraktionslos", "seats": n_fraktionslos})
    df = pd.DataFrame(rows)
    return df.groupby(["date", "faction"], as_index=False).seats.sum()


def main() -> None:
    stamm = sqlite3.connect(STAMM_DB)
    merged = {name: [] for name in SCHEMA}
    for src, (db, lps, off) in SOURCES.items():
        t = load(db, lps)
        if t is None or t["sessions"].empty:
            print(f"{src}: keine Sitzungen im zugewiesenen Bereich")
            continue
        if src == "germaparl":
            pmap = germaparl_person_ids(t["persons"], stamm)
            t["persons"]["mdb_id"] = t["persons"].person_id.map(
                lambda p: pmap[p] if pmap[p] < UNLINKED_PERSON_BASE else None)
            for name, cols in (("persons", ["person_id"]), ("speeches", ["person_id"]),
                               ("zwischenfragen", ["person_id"]),
                               ("interjections", ["actor_person_id", "target_person_id"])):
                for c in cols:
                    t[name][c] = t[name][c].map(lambda p: pmap.get(p) if pd.notna(p) else None)
        for name, cols in (("speeches", ["speech_id"]), ("zwischenfragen", ["zwischenfrage_id", "target_speech_id"]),
                           ("interjections", ["interjection_id", "target_speech_id", "p_id"])):
            for c in cols:
                t[name][c] = t[name][c] + off
        t["sessions"]["source"] = src
        for name in SCHEMA:
            merged[name].append(t[name])
        print(f"{src}: LP {sorted(t['sessions'].lp.unique().tolist())}, {len(t['sessions'])} Sitzungen, "
              f"{len(t['speeches'])} Reden")

    tables = {name: pd.concat(parts, ignore_index=True) for name, parts in merged.items()}
    tables["persons"] = tables["persons"].drop_duplicates("person_id", keep="last")
    assert tables["sessions"].session_id.is_unique, "session_id collision between sources"
    tables["seats"] = seats_per_day(tables["sessions"][["date", "lp"]].drop_duplicates().sort_values("date"), stamm)
    tables["lp_info"] = pd.read_sql("SELECT * FROM lp_info", stamm)
    stamm.close()

    out = DATA / "parla_stats.sqlite"
    write_tables(out, tables, "CREATE INDEX ix_seats_date ON seats(date);")
    print(f"→ {out.relative_to(DATA.parent)}: {len(tables['sessions'])} Sitzungen, {len(tables['speeches'])} Reden, "
          f"{len(tables['persons'])} Personen, {len(tables['seats'])} Sitzzeilen")


if __name__ == "__main__":
    main()
