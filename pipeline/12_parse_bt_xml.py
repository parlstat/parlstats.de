"""12_parse_bt_xml.py — source builder for the structured Bundestag protocol XML (LP 19+).

Context: Part of the strategy "Aktualität via Bundestags-XML ab LP 19", described in
intern/roadmap.md (Phase 1.1, Zielarchitektur). Unlike GermaParl, the XML marks speeches
explicitly, so no segmentation heuristic is needed:

  <rede id>            one speech; its first <redner id> is the speaker
  <redner> inside rede a different speaker inside a speech = Zwischenfrage/-bemerkung
  <name> inside rede   presidency; its text introduces the next speaker
                       (used for Kurzintervention/Erwiderung, as in GermaParl)
  <kommentar>          "Klammervermerk", parsed with common.parse_stage
  Befragung der Bundesregierung / Fragestunde: every question and answer is its own
                       <rede>; the agenda item title marks them as "befragung"

Faction per speech comes from the MdB master data (membership on the session date);
the <fraktion> text of the XML is only a fallback (it is inconsistent).

Reads data/raw/bt_xml/<lp>/*.xml and data/src_stammdaten.sqlite, writes
data/src_bt_xml.sqlite in the shared schema (common.SCHEMA).

Usage: python3 pipeline/12_parse_bt_xml.py
"""

from __future__ import annotations

import re
import sqlite3
import zlib
import xml.etree.ElementTree as ET
from collections import defaultdict

import pandas as pd

from common import (DATA, PARTY_TO_FACTION, count_words, faction_of, norm_name, parse_stage, period_keys,
                    write_tables)

XML_DIR = DATA / "raw" / "bt_xml"
STAMM_DB = DATA / "src_stammdaten.sqlite"
OUT_DB = DATA / "src_bt_xml.sqlite"

MIN_REDE_WORDS = 50
# Kurzintervention/Erwiderung last at most 3 minutes; longer speeches announced after
# one ("... nach der Kurzintervention hat jetzt X das Wort") are regular speeches
MAX_SHORT_WORDS = 500
# substitute ID (9999…) -> MdB ID where the name is not unique among all MdB; checked by hand
SAME_PERSON = {
    999990106: 11005161,  # Michael Müller (SPD): Regierender Bürgermeister Berlin, MdB from LP 20
}
QA_TITLE = re.compile(r"Befragung der Bundesregierung|Fragestunde")
TOKEN = re.compile(r"\w+|[^\w\s]")
TIME = re.compile(r"(\d{1,2})[:.](\d{2})")


def clean(text: str | None) -> str:
    return re.sub(r"\s+", " ", (text or "").replace("\xa0", " ")).strip()


def undouble(text: str) -> str:
    """Some XML records repeat a field: "SvenjaSvenja", "SchulzeSchulze" (seen in LP 21)."""
    half = len(text) // 2
    return text[:half] if half and len(text) % 2 == 0 and text[:half] == text[half:] else text


def synthetic_id(name: str) -> int:
    """Stable ID for a speaker without any ID: derived from the name, not from file order."""
    return 900_000_000 + zlib.crc32(norm_name(name).encode("utf-8")) % 90_000_000


def text_of(el: ET.Element) -> str:
    return clean("".join(el.itertext()))


def hhmm(value: str | None) -> str | None:
    m = TIME.search(value or "")
    return f"{int(m.group(1)):02d}:{m.group(2)}" if m else None


def role_of(rolle: str, has_faction: bool) -> str:
    if not rolle:
        return "mp" if has_faction else "misc"
    if re.search(r"Wehrbeauftragt", rolle):
        return "parliamentary_commissioner"
    if re.search(r"\((?:[A-ZÄÖÜ][\w-]+(?:-[A-ZÄÖÜ][\w-]+)?)\)|Ministerpräsident|Senator|Bürgermeister", rolle):
        return "federal_council"  # members of a Land government (speak as Bundesrat members)
    if re.search(r"[Mm]inister|Staatssekretär|[Kk]anzler|Beauftragte|Koordinator", rolle):  # "Bundeskanzlerin"
        return "government"
    return "misc"  # e.g. Präsident, Alterspräsident


class Stamm:
    """MdB master data lookups: faction on a date, party, names for linking."""

    def __init__(self, con: sqlite3.Connection):
        self.mdb = pd.read_sql("SELECT mdb_id, name, partei FROM mdb", con).set_index("mdb_id")
        fr = pd.read_sql("SELECT mdb_id, wp, faction, von, bis FROM mdb_fraktion", con)
        self.fr = defaultdict(list)
        fr = fr.astype(object).where(fr.notna(), None)
        for r in fr.itertuples(index=False):
            self.fr[r.mdb_id].append((r.von or "0000", r.bis or "9999", r.faction))
        wp = pd.read_sql("SELECT mdb_id, wp FROM mdb_wp", con)
        names = pd.read_sql("SELECT mdb_id, name, nachname FROM mdb_names", con)
        self.by_name: dict[int, dict] = {}
        for lp, ids in wp.groupby("wp").mdb_id:
            ids = set(ids)
            sub = names[names.mdb_id.isin(ids)]
            full = defaultdict(set)
            last = defaultdict(set)
            for r in sub.itertuples(index=False):
                full[norm_name(r.name)].add(r.mdb_id)
                last[r.nachname].add(r.mdb_id)
            self.by_name[lp] = {"full": full, "last": last}
        # all MdB across legislative periods: government members, presidium and the
        # commissioner get substitute IDs (9999…) in the XML, also when they were MdB in
        # another period (Olaf Scholz as minister in LP 19)
        self.full_all = defaultdict(set)
        for r in names.itertuples(index=False):
            self.full_all[norm_name(r.name)].add(r.mdb_id)

    def faction_on(self, mdb_id: int, d: str) -> str | None:
        hits = [f for von, bis, f in self.fr.get(mdb_id, []) if von <= d <= bis]
        if hits:
            return hits[-1] or "fraktionslos"
        return None

    def is_mdb(self, mdb_id: int) -> bool:
        return mdb_id in self.mdb.index

    def link(self, name: str | None, faction: str | None, lp: int, d: str) -> int | None:
        if not name:
            return None
        idx = self.by_name.get(lp)
        if not idx:
            return None
        cand = idx["full"].get(name, set())
        if len(cand) != 1:
            cand = idx["last"].get(name.split(" ")[-1], set()) if not cand else cand
            if len(cand) > 1 and faction:
                cand = {c for c in cand if self.faction_on(c, d) == faction}
        return next(iter(cand)) if len(cand) == 1 else None

    def resolve(self, ids: list[int], name: str, faction: str | None, lp: int, d: str) -> int | None:
        """MdB ID for a speaker: an MdB ID among the XML IDs, else by name in this period,
        else by a full name that is unique among all MdB."""
        for i in ids:
            if self.is_mdb(i):
                return i
            if i in SAME_PERSON:
                return SAME_PERSON[i]
        hit = self.link(norm_name(name), faction, lp, d)
        if hit:
            return hit
        cand = self.full_all.get(norm_name(name), set())
        return next(iter(cand)) if len(cand) == 1 else None


def parse_protocol(path, stamm: Stamm, ids: dict) -> dict:
    root = ET.parse(path).getroot()
    lp, no = int(root.get("wahlperiode")), int(root.get("sitzung-nr"))
    dd, mm, yy = root.get("sitzung-datum").split(".")
    d = f"{yy}-{mm}-{dd}"
    sid = lp * 1000 + no
    cal_year, parl_year = period_keys(d)
    out = {"session": {"session_id": sid, "lp": lp, "session_no": no, "date": d, "cal_year": cal_year,
                       "parl_year": parl_year, "start_time": hhmm(root.get("sitzung-start-uhrzeit")),
                       "end_time": hhmm(root.get("sitzung-ende-uhrzeit")),
                       "url": f"https://dserver.bundestag.de/btp/{lp}/{lp}{no:03d}.pdf"},
           "speeches": [], "zf": [], "inter": [], "persons": {}}
    order = 0
    last_pres = ""  # text of the latest presidency utterance (introduces the next speaker)

    def person(red: ET.Element) -> tuple[int, str, str | None, str]:
        name = clean(" ".join(filter(None, [undouble(clean(red.findtext(f"name/{part}")))
                                            for part in ("vorname", "namenszusatz", "nachname")])))
        fac_txt = clean(red.findtext("name/fraktion"))
        rolle = clean(red.findtext("name/rolle/rolle_lang"))
        # id="" (rare), id="9999…" (substitute ID for non-MdB roles) or two IDs "11005217 999990074"
        xml_ids = [int(x) for x in re.findall(r"\d+", red.get("id") or "")]
        rid = (stamm.resolve(xml_ids, name, faction_of(fac_txt), lp, d)
               or (xml_ids[0] if xml_ids else synthetic_id(name)))
        if rid not in out["persons"]:
            mdb = stamm.is_mdb(rid)
            out["persons"][rid] = {"person_id": rid, "mdb_id": rid if mdb else None,
                                   "name": stamm.mdb.at[rid, "name"] if mdb else name,
                                   "party": stamm.mdb.at[rid, "partei"] if mdb else None}
        return rid, rolle, faction_of(fac_txt), name

    def add_events(kom: ET.Element, target_speech: int | None, target_person: int | None):
        for ev in parse_stage(text_of(kom)):
            ids["p"] += 1
            ev.update({"interjection_id": ids["p"], "session_id": sid, "p_id": ids["p"],
                       "target_speech_id": target_speech, "target_person_id": target_person,
                       "n_words": count_words(ev["text"]),
                       "actor_person_id": stamm.link(ev["actor_name"], ev["actor_faction"], lp, d)
                       if ev["actor_kind"] == "person" else None})
            out["inter"].append(ev)

    def speech(elements: list[ET.Element], qa: bool, xml_id: str | None):
        """One speech: the first <redner> is the speaker; other <redner> are Zwischenfragen."""
        nonlocal order, last_pres
        main, rolle, xml_fac, _ = person(elements[0].find("redner"))
        # the announcement belongs to this speech only; a following speech without new
        # presidency text must not inherit "Kurzintervention"
        prev_pres, last_pres = last_pres, ""
        ids["s"] += 1
        spid = ids["s"]
        cur, words, tokens, quest, turns = main, 0, 0, 0, 0
        zf_cur = None
        for e in elements:
            if e.tag == "p" and e.get("klasse") == "redner":
                rid = person(e.find("redner"))[0]
                cur = rid
                if rid == main:
                    turns += 1
                    zf_cur = None
                else:
                    zf_cur = {"session_id": sid, "person_id": rid, "target_speech_id": spid, "n_words": 0}
                    out["zf"].append(zf_cur)
            elif e.tag == "name":
                cur, last_pres = "pres", ""
            elif e.tag == "p":
                t = text_of(e)
                if cur == "pres":
                    last_pres += " " + t
                elif cur == main:
                    words += count_words(t)
                    tokens += len(TOKEN.findall(t))
                    quest += t.count("?")
                elif zf_cur is not None:
                    zf_cur["n_words"] += count_words(t)
            elif e.tag == "kommentar":
                add_events(e, spid, main)
        fac = stamm.faction_on(main, d)
        role = role_of(rolle, bool(fac or xml_fac))
        if role == "mp":
            faction = fac or xml_fac or "fraktionslos"
            incl_gov = faction
        else:
            faction = None
            party = out["persons"][main]["party"]
            incl_gov = fac if role == "government" and fac else (
                PARTY_TO_FACTION.get(party) if role == "government" else None)
        short = words <= MAX_SHORT_WORDS and role == "mp"
        kind = ("befragung" if qa
                else "kurzintervention" if short and "Kurzintervention" in prev_pres
                else "erwiderung" if short and re.search(r"Erwiderung|erwidern", prev_pres) else "rede")
        if kind == "rede" and words < MIN_REDE_WORDS:
            kind = "kurzbeitrag"
        order += 1
        out["speeches"].append({
            "speech_id": spid, "session_id": sid, "person_id": main, "role": role, "faction": faction,
            "faction_incl_gov": incl_gov, "party": out["persons"][main]["party"], "kind": kind,
            "order_in_session": order, "n_turns": max(turns, 1), "n_tokens": tokens, "n_words": words,
            "n_questions": quest, "xml_id": xml_id})

    for section in root.find("sitzungsverlauf"):
        title = " ".join(text_of(p) for p in section if p.tag == "p" and p.get("klasse", "").startswith("T_"))
        qa = bool(QA_TITLE.search(title))
        in_pres = False
        loose: list[ET.Element] | None = None  # speaker paragraphs outside <rede> (Fragestunde)
        for el in list(section) + [None]:
            is_redner = el is not None and el.tag == "p" and el.get("klasse") == "redner"
            if loose is not None and (el is None or el.tag in ("name", "rede") or is_redner):
                speech(loose, qa, None)
                loose = None
            if el is None:
                break
            if is_redner:
                loose, in_pres = [el], False
            elif loose is not None:
                loose.append(el)
            elif el.tag == "name":
                in_pres, last_pres = True, ""
            elif el.tag == "p" and in_pres:
                last_pres += " " + text_of(el)
            elif el.tag == "kommentar":
                add_events(el, None, None)
            elif el.tag == "rede":
                in_pres = False
                elements = list(el)
                first = next((i for i, e in enumerate(elements)
                              if e.tag == "p" and e.get("klasse") == "redner" and e.find("redner") is not None), None)
                if first is not None:
                    speech(elements[first:], qa, el.get("id"))
    # Zwischenfragen: faction/role of the asking person on that day
    for z in out["zf"]:
        z["faction"] = stamm.faction_on(z["person_id"], d)
        z["role"] = "mp" if z["faction"] else "misc"
    out["zf"] = [z for z in out["zf"] if z["n_words"] > 0]
    return out


def main() -> None:
    con = sqlite3.connect(STAMM_DB)
    stamm = Stamm(con)
    con.close()
    ids = {"s": 0, "p": 0}
    sessions, speeches, zf, inter, persons = [], [], [], [], {}
    files = sorted(XML_DIR.glob("*/*.xml"))
    for path in files:
        r = parse_protocol(path, stamm, ids)
        sessions.append(r["session"])
        speeches += r["speeches"]
        zf += r["zf"]
        inter += r["inter"]
        persons.update(r["persons"])

    sp = pd.DataFrame(speeches)
    zdf = pd.DataFrame(zf)
    zdf.insert(0, "zwischenfrage_id", range(1, len(zdf) + 1))
    idf = pd.DataFrame(inter)
    for col, typ in [("n_interj_received", "zwischenruf"), ("n_applause_received", "beifall")]:
        cnt = idf[idf.type == typ].groupby("target_speech_id").size()
        sp[col] = sp.speech_id.map(cnt).fillna(0).astype(int)
    sp["n_zwischenfragen_received"] = sp.speech_id.map(zdf.groupby("target_speech_id").size()).fillna(0).astype(int)

    # MdB who only appear as interjectors (never spoke in the period) still need a person row
    callers = idf.dropna(subset=["actor_person_id"])
    for pid in set(callers.actor_person_id.astype(int)) - set(persons):
        persons[pid] = {"person_id": pid, "mdb_id": pid, "name": stamm.mdb.at[pid, "name"],
                        "party": stamm.mdb.at[pid, "partei"]}
    pdf = pd.DataFrame(persons.values())
    main_fac = pd.concat([sp[sp.role == "mp"][["person_id", "faction"]],
                          callers.rename(columns={"actor_person_id": "person_id", "actor_faction": "faction"})
                          [["person_id", "faction"]]]).dropna()
    main_fac = main_fac.groupby("person_id").faction.agg(lambda s: s.value_counts().index[0])
    pdf["faction"] = pdf.person_id.map(main_fac)
    pdf["roles"] = pdf.person_id.map(sp.groupby("person_id").role.agg(lambda s: ",".join(sorted(set(s)))))
    sdf = pd.DataFrame(sessions).sort_values(["date", "session_id"])

    write_tables(OUT_DB, {"sessions": sdf, "persons": pdf, "speeches": sp, "zwischenfragen": zdf,
                          "interjections": idf})
    print(f"{len(files)} Protokolle: sessions={len(sdf)} persons={len(pdf)} speeches={len(sp)} "
          f"zwischenfragen={len(zdf)} interjections={len(idf)}")
    print(sp.groupby([sp.session_id // 1000, "kind"]).size().unstack(fill_value=0).to_string())
    print(sp.role.value_counts().to_string())
    pi = idf[idf.actor_kind == "person"]
    print(f"Zwischenrufe von Personen verknüpft: {pi.actor_person_id.notna().mean():.1%}; "
          f"Sitzungen ohne Start-/Endzeit: {sdf.start_time.isna().sum()}/{sdf.end_time.isna().sum()}")


if __name__ == "__main__":
    main()
