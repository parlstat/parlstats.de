"""11_import_stammdaten.py — import the Bundestag MdB master data (MdB-Stammdaten).

Context: Part of the strategy "Aktualität via Bundestags-XML ab LP 19", described in
intern/roadmap.md (Phase 1.2). The master data provide stable person IDs (the same IDs
as <redner id> in the protocol XML), faction memberships with dates (seats per day for
the Berliner Stunde, all LPs since 1949) and constituencies (later: MdB pages,
"Meinen Abgeordneten finden").

Downloads MdB-Stammdaten.zip (unless present; --refresh forces a new download) and
writes data/src_stammdaten.sqlite with the tables
  mdb          one row per person (current name, birth date, gender, party)
  mdb_names    all historical names (for linking names in protocols)
  mdb_wp       one row per person and legislative period (mandate, constituency)
  mdb_fraktion faction/group memberships with dates
  lp_info      start/end of each legislative period (derived from mandate starts)

Usage: python3 pipeline/11_import_stammdaten.py [--refresh]
"""

from __future__ import annotations

import io
import sqlite3
import sys
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from datetime import date, timedelta

import pandas as pd

from common import DATA, faction_of

URL = "https://www.bundestag.de/resource/blob/472878/MdB-Stammdaten.zip"
ZIP = DATA / "raw" / "stammdaten" / "MdB-Stammdaten.zip"
OUT_DB = DATA / "src_stammdaten.sqlite"


def iso(d: str | None) -> str | None:
    """'25.03.2025' -> '2025-03-25'; empty -> None."""
    if not d:
        return None
    dd, mm, yy = d.strip().split(".")
    return f"{yy}-{mm}-{dd}"


def display_name(n: ET.Element) -> str:
    parts = [n.findtext("VORNAME"), n.findtext("ADEL"), n.findtext("PRAEFIX"), n.findtext("NACHNAME")]
    return " ".join(p.strip() for p in parts if p and p.strip())


def main() -> None:
    if "--refresh" in sys.argv or not ZIP.exists():
        ZIP.parent.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(URL, timeout=120) as r:
            ZIP.write_bytes(r.read())
    with zipfile.ZipFile(ZIP) as z:
        root = ET.parse(io.BytesIO(z.read("MDB_STAMMDATEN.XML"))).getroot()

    mdb, names, wps, facs = [], [], [], []
    for m in root.findall("MDB"):
        mid = int(m.findtext("ID"))
        nlist = m.find("NAMEN").findall("NAME")
        for n in nlist:
            names.append({"mdb_id": mid, "name": display_name(n), "nachname": n.findtext("NACHNAME"),
                          "vorname": n.findtext("VORNAME"), "ortszusatz": n.findtext("ORTSZUSATZ") or None,
                          "titel": (n.findtext("ANREDE_TITEL") or "").strip() or None,
                          "von": iso(n.findtext("HISTORIE_VON")), "bis": iso(n.findtext("HISTORIE_BIS"))})
        cur = nlist[-1]
        bio = m.find("BIOGRAFISCHE_ANGABEN")
        mdb.append({"mdb_id": mid, "name": display_name(cur), "nachname": cur.findtext("NACHNAME"),
                    "vorname": cur.findtext("VORNAME"), "titel": (cur.findtext("ANREDE_TITEL") or "").strip() or None,
                    "geburtsdatum": iso(bio.findtext("GEBURTSDATUM")), "sterbedatum": iso(bio.findtext("STERBEDATUM")),
                    "geschlecht": bio.findtext("GESCHLECHT"), "partei": bio.findtext("PARTEI_KURZ"),
                    "beruf": bio.findtext("BERUF")})
        for w in m.find("WAHLPERIODEN").findall("WAHLPERIODE"):
            wp = int(w.findtext("WP"))
            wps.append({"mdb_id": mid, "wp": wp, "von": iso(w.findtext("MDBWP_VON")), "bis": iso(w.findtext("MDBWP_BIS")),
                        "wkr_nummer": int(w.findtext("WKR_NUMMER")) if (w.findtext("WKR_NUMMER") or "").strip() else None,
                        "wkr_name": w.findtext("WKR_NAME") or None, "wkr_land": w.findtext("WKR_LAND") or None,
                        "liste": w.findtext("LISTE") or None, "mandatsart": w.findtext("MANDATSART") or None})
            for i in w.find("INSTITUTIONEN").findall("INSTITUTION"):
                if i.findtext("INSART_LANG") != "Fraktion/Gruppe":
                    continue
                long = i.findtext("INS_LANG")
                facs.append({"mdb_id": mid, "wp": wp, "fraktion_lang": long, "faction": faction_of(long),
                             "von": iso(i.findtext("MDBINS_VON")), "bis": iso(i.findtext("MDBINS_BIS"))})

    mdb_wp = pd.DataFrame(wps)
    starts = mdb_wp.groupby("wp").von.min().sort_index()
    lp_info = pd.DataFrame({"wp": starts.index, "start": starts.values})
    lp_info["end"] = [(date.fromisoformat(s) - timedelta(days=1)).isoformat() for s in starts.values[1:]] + [None]

    if OUT_DB.exists():
        OUT_DB.unlink()
    con = sqlite3.connect(OUT_DB)
    pd.DataFrame(mdb).to_sql("mdb", con, index=False)
    pd.DataFrame(names).to_sql("mdb_names", con, index=False)
    mdb_wp.to_sql("mdb_wp", con, index=False)
    fdf = pd.DataFrame(facs)
    fdf.to_sql("mdb_fraktion", con, index=False)
    lp_info.to_sql("lp_info", con, index=False)
    con.executescript("""
        CREATE INDEX ix_wp ON mdb_wp(wp, mdb_id);
        CREATE INDEX ix_fr ON mdb_fraktion(wp, mdb_id);
        CREATE INDEX ix_names ON mdb_names(nachname);
    """)
    con.close()
    unmapped = fdf[fdf.faction.isna()].fraktion_lang.value_counts()
    print(f"{len(mdb)} Personen, {len(mdb_wp)} Mandate, {len(fdf)} Fraktionszugehörigkeiten, "
          f"{len(lp_info)} Wahlperioden (LP {lp_info.wp.max()} seit {lp_info.start.iloc[-1]})")
    if len(unmapped):
        print(f"ohne Zuordnung (historische Fraktionen, Phase 2): {len(unmapped)} Namen, "
              f"z. B. {', '.join(unmapped.index[:3])}")


if __name__ == "__main__":
    main()
