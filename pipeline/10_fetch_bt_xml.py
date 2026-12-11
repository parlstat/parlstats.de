"""10_fetch_bt_xml.py — fetch Bundestag plenary protocols (XML) via the DIP API.

Context: Part of the strategy "Aktualität via Bundestags-XML ab LP 19", described in
intern/roadmap.md (Phase 1, Zielarchitektur).

Lists all plenary protocols of the Bundestag for the given legislative periods via
the DIP API (search.dip.bundestag.de) and downloads each structured XML
(fundstelle.xml_url) to data/raw/bt_xml/<lp>/<lp><no>.xml. An index
(data/raw/bt_xml/index.json) keeps xml_hash and "aktualisiert" per protocol, so a
re-run only downloads new or changed protocols (protocols are corrected after their
first publication). Protocols listed in DIP without XML yet (published a few days after
the sitting) go to data/raw/bt_xml/pending.json, so the dashboard can say that a sitting
week is not complete yet.

API key: environment variable DIP_API_KEY, otherwise the public key from the DIP
documentation (rotates yearly, see intern/roadmap.md).

Usage: python3 pipeline/10_fetch_bt_xml.py [lp_from] [lp_to]   (default 19 21)
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "raw" / "bt_xml"
INDEX = OUT / "index.json"
PENDING = OUT / "pending.json"
API = "https://search.dip.bundestag.de/api/v1/plenarprotokoll"
PUBLIC_KEY = "R2BZaee.DjdCyihKZMf8AOjtScubP2EVydegzjmBIQ"
FIRST_STRUCTURED_LP = 19  # structured XML (DTD dbtplenarprotokoll) exists from LP 19 on


def get(url: str, retries: int = 3) -> bytes:
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "parla_stats/0.1 (Plenum Rückblick)"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except Exception as e:  # network hiccups: retry with backoff
            if attempt == retries - 1:
                raise
            print(f"  retry {url}: {e}")
            time.sleep(5 * (attempt + 1))
    raise RuntimeError("unreachable")


def list_protocols(lp: int, key: str) -> list[dict]:
    docs, cursor = [], None
    while True:
        params = {"f.zuordnung": "BT", "f.wahlperiode": lp, "apikey": key}
        if cursor:
            params["cursor"] = cursor
        page = json.loads(get(f"{API}?{urllib.parse.urlencode(params)}"))
        docs += page["documents"]
        if not page["documents"] or page.get("cursor") == cursor:
            break
        cursor = page["cursor"]
    return docs


def main() -> None:
    lp_from, lp_to = (int(a) for a in (sys.argv[1:3] if len(sys.argv) > 2 else (19, 21)))
    if lp_from < FIRST_STRUCTURED_LP:
        sys.exit(f"Strukturierte XML erst ab LP {FIRST_STRUCTURED_LP}; ältere LPs kommen aus GermaParl.")
    key = os.environ.get("DIP_API_KEY", PUBLIC_KEY)
    index = json.loads(INDEX.read_text(encoding="utf-8")) if INDEX.exists() else {}
    new = changed = 0
    pending = []
    for lp in range(lp_from, lp_to + 1):
        docs = list_protocols(lp, key)
        print(f"LP {lp}: {len(docs)} Protokolle in DIP")
        for d in sorted(docs, key=lambda x: x["dokumentnummer"]):
            url = d.get("fundstelle", {}).get("xml_url")
            if not url:
                print(f"  {d['dokumentnummer']}: keine XML")
                if d.get("datum"):
                    pending.append({"lp": lp, "no": int(d["dokumentnummer"].split("/")[1]), "date": d["datum"]})
                continue
            num = d["dokumentnummer"]
            path = OUT / str(lp) / Path(urllib.parse.urlparse(url).path).name
            known = index.get(num)
            if known and known["xml_hash"] == d.get("xml_hash") and path.exists():
                continue
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(get(url))
            changed += bool(known)
            new += not known
            index[num] = {"lp": lp, "datum": d.get("datum"), "xml_hash": d.get("xml_hash"),
                          "aktualisiert": d.get("aktualisiert"), "file": str(path.relative_to(OUT))}
            time.sleep(0.3)  # be polite to dserver.bundestag.de
        INDEX.write_text(json.dumps(index, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")
    PENDING.write_text(json.dumps(pending, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"neu: {new}, geändert: {changed}, gesamt im Index: {len(index)}, ohne XML: {len(pending)}")


if __name__ == "__main__":
    main()
