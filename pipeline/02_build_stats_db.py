"""02_build_stats_db.py — source builder for GermaParl (heuristic speech segmentation).

Context: Part of the strategy "granular stats DB instead of full corpus",
described in intern/konzept.md (sections "Datenmodell" and "Heuristiken"), and of the
source split in intern/roadmap.md: GermaParl serves LP 1–18; for LP 19 it is kept as
the calibration counterpart of the Bundestag XML.

Reads the raw CWB extract (data/raw/germaparl_extract.sqlite) and writes
data/src_germaparl.sqlite in the shared schema (common.SCHEMA). It contains no
speech full text — only counts per speech plus parsed interjection events.
Seats are not built here; 13_merge.py takes them from the MdB master data.

Steps:
  1. sessions   — protocol metadata, period keys, closing time ("Schluss")
  2. speeches   — speaker turns merged into speeches; embedded short turns of
                  other speakers become Zwischenfragen
  3. interjections — stage paragraphs parsed into events (Zwischenruf,
                  Beifall, Lachen, ...) with actor (person or faction) and target

Usage: python3 pipeline/02_build_stats_db.py
"""

from __future__ import annotations

import re
import sqlite3
from collections import Counter

import pandas as pd

from common import (DATA, PARTY_TO_FACTION, SCHLUSS, count_words, detok, norm_name, parse_stage,
                    period_keys, write_tables)

RAW_DB = DATA / "raw" / "germaparl_extract.sqlite"
OUT_DB = DATA / "src_germaparl.sqlite"

PRESIDENCY = "presidency"
# Embedded turn of another speaker counts as Zwischenfrage only if short
MAX_ZWISCHENFRAGE_WORDS = 300
# How many turns to look ahead for the interrupted speaker to resume
LOOKAHEAD_TURNS = 4
# Non-embedded speeches below this length are "kurzbeitrag", not "rede"
MIN_REDE_WORDS = 50

# Presidency phrases that hand over the floor or change the agenda item.
# A presidency turn matching one of these ends the current speech.
FLOOR_BREAK = re.compile(
    r"\bWort\b|\bRedner(?:in)?\b|\brufe\b|Kurzintervention|Erwiderung|Tagesordnung"
    r"|Abstimmung|abstimmen|Ausschuss|Fragestunde|Befragung|Aussprache|\bSitzung\b"
)
# Question cues of Fragestunde / Regierungsbefragung ("Zwischenfrage" does not
# match \bFrage). Each question and answer becomes its own "befragung" speech.
# QA_START switches the mode on; inside the mode the weaker QA_CUE also breaks.
QA_START = re.compile(r"Fragestunde|Befragung|Zusatzfrage|Nachfrage|Fragesteller|\bFrage \d+|nächste Frage"
                      r"|stellt (?:die|eine|ihre|seine) (?:nächste |erste |zweite )?Frage")
QA_CUE = re.compile(r"\bFragen?\b|Nachfrage|Zusatzfrage|Antwort")
QA_END = re.compile(r"Tagesordnungspunkt|Zusatzpunkt|Aktuelle Stunde|Aussprache|Debatte|Redner"
                    r"|\brufe\b.{0,60}\bauf\b")
# Presidency turns that only manage a Zwischenfrage never end the speech
ZF_CONTEXT = re.compile(r"Zwischenfrage|Zwischenbemerkung|Beantwortung|beantworten")
ZF_OVERRIDE = re.compile(r"Kurzintervention|Redner|\brufe\b|Tagesordnung")

PARLGROUP_MAP = {"CDU/CSU": "CDU/CSU", "SPD": "SPD", "AfD": "AfD", "FDP": "FDP",
                 "GRUENE": "GRÜNE", "DIE LINKE": "LINKE", "fraktionslos": "fraktionslos"}

# --- 1. sessions ------------------------------------------------------------------

def build_sessions(raw: sqlite3.Connection) -> pd.DataFrame:
    prot = pd.read_sql("SELECT protocol_id, lp, session_no, date, url FROM protocols", raw)
    prot = prot.sort_values(["date", "protocol_id"]).reset_index(drop=True)
    prot["session_id"] = prot["protocol_id"]
    prot["session_no"] = prot["session_no"].astype(int)
    keys = prot["date"].map(period_keys)
    prot["cal_year"] = [k[0] for k in keys]
    prot["parl_year"] = [k[1] for k in keys]

    stage = pd.read_sql(
        "SELECT protocol_id, text FROM paragraphs WHERE p_type='stage' AND text LIKE '%Schluss%Uhr%'", raw)
    end_times = {}
    for pid, text in stage.itertuples(index=False):
        m = SCHLUSS.search(detok(text))
        if m:
            end_times[pid] = f"{int(m.group(1)):02d}:{m.group(2)}"
    prot["end_time"] = prot["protocol_id"].map(end_times)
    prot["start_time"] = None  # GermaParl protocols carry no "Beginn" time
    return prot[["session_id", "lp", "session_no", "date", "cal_year", "parl_year", "start_time", "end_time", "url"]]


# --- 2. speeches -------------------------------------------------------------------

def build_speeches(raw: sqlite3.Connection):
    turns = pd.read_sql(
        "SELECT turn_id, protocol_id, speaker_name, parlgroup, party, role FROM turns ORDER BY turn_id", raw)
    paras = pd.read_sql(
        "SELECT turn_id, p_type, n_tokens, n_words, n_questions, text FROM paragraphs WHERE turn_id >= 0", raw)
    sp = paras[paras.p_type == "speech"].groupby("turn_id")[["n_tokens", "n_words", "n_questions"]].sum()
    turns = turns.join(sp, on="turn_id").fillna({"n_tokens": 0, "n_words": 0, "n_questions": 0})
    pres_text = (paras[paras.p_type == "speech"].dropna(subset=["text"])
                 .groupby("turn_id")["text"].apply(lambda t: " ".join(t)))
    turns["pres_text"] = turns["turn_id"].map(pres_text).fillna("")
    turns["is_pres"] = turns["role"] == PRESIDENCY
    pt = turns["pres_text"]
    turns["qa_start"] = turns["is_pres"] & pt.str.contains(QA_START)
    turns["qa_cue"] = turns["is_pres"] & pt.str.contains(QA_CUE)
    zf_only = pt.str.contains(ZF_CONTEXT) & ~pt.str.contains(ZF_OVERRIDE)
    turns["is_break"] = turns["is_pres"] & ~zf_only & (
        pt.str.contains(FLOOR_BREAK) | (turns["n_words"] > 80) | turns["qa_start"])

    speech_of_turn: dict[int, int] = {}
    zwischenfragen = []  # (turn_id, target_speech_idx)
    speeches = []        # dicts

    for pid, grp in turns.groupby("protocol_id", sort=False):
        rows = grp.to_dict("records")
        current = None  # index into speeches
        last_pres_text = ""
        order = 0
        qa_mode = False
        for i, t in enumerate(rows):
            if t["is_pres"]:
                if t["qa_start"]:
                    qa_mode = True
                elif qa_mode and t["is_break"] and not t["qa_cue"] and QA_END.search(t["pres_text"]):
                    qa_mode = False
                if t["is_break"] or (qa_mode and t["qa_cue"]):
                    current = None
                last_pres_text = t["pres_text"] or last_pres_text
                continue
            if current is not None and speeches[current]["speaker_name"] == t["speaker_name"]:
                speeches[current]["turn_ids"].append(t["turn_id"])
                speech_of_turn[t["turn_id"]] = current
                continue
            if current is not None and not qa_mode and t["n_words"] <= MAX_ZWISCHENFRAGE_WORDS:
                resumes = False
                for nxt in rows[i + 1:i + 1 + LOOKAHEAD_TURNS]:
                    if nxt["is_pres"]:
                        if nxt["is_break"]:
                            break
                        continue
                    if nxt["speaker_name"] == t["speaker_name"]:
                        continue
                    resumes = nxt["speaker_name"] == speeches[current]["speaker_name"]
                    break
                if resumes:
                    zwischenfragen.append((t["turn_id"], current))
                    continue
            lpt = last_pres_text
            kind = ("befragung" if qa_mode
                    else "kurzintervention" if "Kurzintervention" in lpt
                    else "erwiderung" if "Erwiderung" in lpt else "rede")
            order += 1
            speeches.append({
                "session_id": pid, "speaker_name": t["speaker_name"], "role": t["role"],
                "parlgroup": t["parlgroup"], "party": t["party"], "kind": kind,
                "order_in_session": order, "turn_ids": [t["turn_id"]],
            })
            current = len(speeches) - 1
            speech_of_turn[t["turn_id"]] = current
            last_pres_text = ""

    tstats = turns.set_index("turn_id")[["n_tokens", "n_words", "n_questions"]]
    for idx, s in enumerate(speeches):
        agg = tstats.loc[s["turn_ids"]].sum()
        s["speech_id"] = idx + 1
        s["n_turns"] = len(s["turn_ids"])
        s["n_tokens"], s["n_words"], s["n_questions"] = int(agg.n_tokens), int(agg.n_words), int(agg.n_questions)
        if s["kind"] == "rede" and s["n_words"] < MIN_REDE_WORDS:
            s["kind"] = "kurzbeitrag"
    sdf = pd.DataFrame(speeches).drop(columns=["turn_ids"])

    zf_rows = []
    tmeta = turns.set_index("turn_id")
    for turn_id, target in zwischenfragen:
        tm = tmeta.loc[turn_id]
        zf_rows.append({"session_id": tm.protocol_id, "speaker_name": tm.speaker_name, "role": tm.role,
                        "parlgroup": tm.parlgroup, "party": tm.party, "target_speech_id": target + 1,
                        "n_words": int(tm.n_words), "turn_id": turn_id})
    zdf = pd.DataFrame(zf_rows)
    turn_to_speech = {t: s + 1 for t, s in speech_of_turn.items()}
    turn_to_speech.update({t: s + 1 for t, s in zwischenfragen})
    return sdf, zdf, turn_to_speech, turns


# --- 3. interjections ------------------------------------------------------------------

def build_interjections(raw: sqlite3.Connection, turn_to_speech: dict[int, int]) -> pd.DataFrame:
    stage = pd.read_sql(
        "SELECT p_id, protocol_id, turn_id, text FROM paragraphs WHERE p_type='stage' AND text IS NOT NULL", raw)
    rows = []
    for p_id, pid, turn_id, text in stage.itertuples(index=False):
        for ev in parse_stage(text):
            ev.update({"p_id": p_id, "session_id": pid, "target_speech_id": turn_to_speech.get(turn_id)})
            ev["n_words"] = count_words(ev["text"])
            rows.append(ev)
    df = pd.DataFrame(rows)
    df.insert(0, "interjection_id", range(1, len(df) + 1))
    return df


# --- 4. persons ----------------------------------------------------------------

def build_persons(speeches: pd.DataFrame, zf: pd.DataFrame, inter: pd.DataFrame) -> pd.DataFrame:
    """One row per speaker name; interjectors are linked by normalised name."""
    allsp = pd.concat([speeches[["speaker_name", "role", "parlgroup", "party"]],
                       zf[["speaker_name", "role", "parlgroup", "party"]]])
    persons = []
    for name, g in allsp.groupby("speaker_name"):
        mp = g[g.role == "mp"]
        pg = Counter(mp.parlgroup.map(PARLGROUP_MAP).dropna()).most_common(1)
        party = Counter(g.party.dropna().replace("NA", None).dropna()).most_common(1)
        faction = pg[0][0] if pg else PARTY_TO_FACTION.get(party[0][0] if party else "", None)
        persons.append({"name": name, "faction": faction, "party": party[0][0] if party else None,
                        "roles": ",".join(sorted(set(g.role)))})
    pdf = pd.DataFrame(persons).sort_values("name").reset_index(drop=True)
    pdf.insert(0, "person_id", range(1, len(pdf) + 1))
    return pdf


def link_person(names: pd.Series, factions: pd.Series, persons: pd.DataFrame) -> pd.Series:
    by_norm = {norm_name(n): pid for n, pid in zip(persons.name, persons.person_id)}
    by_last = {}
    for n, pid, fac in zip(persons.name, persons.person_id, persons.faction):
        by_last.setdefault((norm_name(n).split(" ")[-1], fac), []).append(pid)

    def one(name, fac):
        if not isinstance(name, str):
            return None
        if name in by_norm:
            return by_norm[name]
        cand = by_last.get((name.split(" ")[-1], fac), [])
        return cand[0] if len(cand) == 1 else None
    return pd.Series([one(n, f) for n, f in zip(names, factions)], index=names.index, dtype="Int64")


# --- main ---------------------------------------------------------------------------------

def main() -> None:
    raw = sqlite3.connect(RAW_DB)
    sessions = build_sessions(raw)
    speeches, zf, turn_to_speech, turns = build_speeches(raw)
    inter = build_interjections(raw, turn_to_speech)
    raw.close()

    persons = build_persons(speeches, zf, inter)
    pid = dict(zip(persons.name, persons.person_id))
    speeches["person_id"] = speeches.speaker_name.map(pid)
    zf["person_id"] = zf.speaker_name.map(pid)
    speeches["faction"] = speeches.parlgroup.map(PARLGROUP_MAP)
    gov = speeches.faction.isna()
    speeches.loc[gov, "faction_incl_gov"] = speeches.loc[gov, "party"].map(PARTY_TO_FACTION)
    speeches.loc[~gov, "faction_incl_gov"] = speeches.loc[~gov, "faction"]
    zf["faction"] = zf.parlgroup.map(PARLGROUP_MAP)

    inter["actor_person_id"] = link_person(inter.actor_name, inter.actor_faction, persons)
    tgt = speeches.set_index("speech_id")
    inter["target_person_id"] = inter.target_speech_id.map(tgt.person_id).astype("Int64")

    # per-speech received counts
    for col, mask in [("n_interj_received", (inter.type == "zwischenruf")),
                      ("n_applause_received", (inter.type == "beifall"))]:
        cnt = inter[mask].groupby("target_speech_id").size()
        speeches[col] = speeches.speech_id.map(cnt).fillna(0).astype(int)
    speeches["n_zwischenfragen_received"] = speeches.speech_id.map(
        zf.groupby("target_speech_id").size()).fillna(0).astype(int)

    zf.insert(0, "zwischenfrage_id", range(1, len(zf) + 1))
    write_tables(OUT_DB, {"sessions": sessions, "persons": persons, "speeches": speeches,
                          "zwischenfragen": zf, "interjections": inter})

    print(f"sessions={len(sessions)} persons={len(persons)} speeches={len(speeches)} "
          f"zwischenfragen={len(zf)} interjections={len(inter)}")
    print(speeches.kind.value_counts().to_string())
    print(inter.groupby(["type", "actor_kind"]).size().to_string())
    linked = inter[inter.actor_kind == "person"].actor_person_id.notna().mean()
    print(f"person interjections linked to speakers: {linked:.1%}")


if __name__ == "__main__":
    main()
