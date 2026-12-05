"""common.py — shared definitions for all parla_stats source builders.

Context: Part of the strategy "Quellenschnitt: GermaParl bis LP 18, Bundestags-XML ab
LP 19", described in intern/roadmap.md (Zielarchitektur). Both source builders
(02_build_stats_db.py for GermaParl, 12_parse_bt_xml.py for Bundestag XML) write the
same schema and parse interjections ("Klammervermerke") with the same rules, so
numbers stay comparable across sources.
"""

from __future__ import annotations

import re
import sqlite3
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"

# Display order; also the index order of the web export and the CSS tokens --f0…--f7
FACTIONS = ["CDU/CSU", "SPD", "AfD", "FDP", "GRÜNE", "LINKE", "BSW", "fraktionslos"]
KINDS = ["rede", "befragung", "kurzintervention", "erwiderung", "kurzbeitrag"]
ROLES = ["mp", "government", "federal_council", "parliamentary_commissioner", "misc"]

FACTION_PATTERNS = [
    ("CDU/CSU", re.compile(r"CDU/ ?CSU|Christlich Demokratischen Union")),
    ("SPD", re.compile(r"\bSPD|Sozialdemokratischen Partei")),  # no right boundary: "SPDSPD" occurs
    ("AfD", re.compile(r"\bAfD\b|Alternative für Deutschland")),
    ("FDP", re.compile(r"\bF\.?D\.?P\b|Freien Demokratischen Partei")),
    ("GRÜNE", re.compile(r"BÜNDNIS(?:SES)? 90|GRÜNEN?\b|\bGrünen\b")),
    ("BSW", re.compile(r"\bBSW\b|Sahra Wagenknecht")),
    ("LINKE", re.compile(r"\bLINKEN?\b|\bLinken?\b|\bPDS\b")),
    ("fraktionslos", re.compile(r"fraktionslos", re.I)),
]
# Party of government members -> faction (for "incl. government" views)
PARTY_TO_FACTION = {"CDU": "CDU/CSU", "CSU": "CDU/CSU", "SPD": "SPD", "FDP": "FDP", "GRUENE": "GRÜNE",
                    "BÜNDNIS 90/DIE GRÜNEN": "GRÜNE", "DIE LINKE": "LINKE", "Die Linke": "LINKE",
                    "AfD": "AfD", "BSW": "BSW"}

EVENT_TYPES = {
    "beifall": re.compile(r"^(?:Anhaltender |Lebhafter |Starker |Langanhaltender )?Beifall"),
    "zwischenruf": re.compile(r"^(?:Weitere[rn]? )?(?:Zurufe?|Gegenrufe?|Gegenzuruf|Ruf|Rufe)\b"),
    "lachen": re.compile(r"^(?:Lachen|Gelächter)"),
    "heiterkeit": re.compile(r"^Heiterkeit"),
    "widerspruch": re.compile(r"^Widerspruch"),
    "unruhe": re.compile(r"^Unruhe"),
}
# "Name [Ort] [Fraktion], an X gewandt: Text" — the place bracket and the
# addressee clause are optional
NAMED_CALL = re.compile(r"^([^\[\]:]{3,80}?)\s*(?:\[[^\]]+\]\s*)?\[([^\]]+)\][^:\[]{0,80}(?:\[[^\]]+\][^:]{0,40})?:\s*(.*)$")
PERSON_REF = re.compile(r"([A-ZÄÖÜ][^\[\],]*?)\s*(?:\[[^\]]+\]\s*)?\[([^\]]+)\]")
SCHLUSS = re.compile(r"Schluss:\s*(\d{1,2})[.:](\d{2})\s*Uhr")
TITLES = re.compile(r"\b(?:Dr\.|Prof\.|h\.\s?c\.|med\.|rer\.\s?nat\.|Dipl\.-\w+)\s*")
WORD = re.compile(r"\w+")


def detok(text: str) -> str:
    """Normalise a stage text: drop outer brackets, undo CWB tokenisation spacing
    ('CDU / CSU' -> 'CDU/CSU', 'Abg .' -> 'Abg.'). Harmless on untokenised XML text."""
    s = text.strip()
    if s.startswith("(") and s.endswith(")"):
        s = s[1:-1].strip()
    s = re.sub(r"\s*/\s*", "/", s)
    s = re.sub(r"(\w) - (\w)", r"\1-\2", s)
    s = re.sub(r"\s+([.,:;!?)\]])", r"\1", s)
    s = re.sub(r"([(\[])\s+", r"\1", s)
    return s


def norm_name(name: str) -> str:
    return re.sub(r"\s+", " ", TITLES.sub("", name)).strip()


def factions_in(text: str) -> list[tuple[str, bool]]:
    """Return (faction, partial) for each faction mentioned, in order.

    partial=True when the mention refers only to some members
    ("bei Abgeordneten der SPD")."""
    hits = []
    for fac, pat in FACTION_PATTERNS:
        for m in pat.finditer(text):
            hits.append((m.start(), m.end(), fac))
    hits.sort()
    out, seen, partial, prev_end = [], set(), False, 0
    for start, end, fac in hits:
        if start < prev_end:  # overlapping alternative patterns
            continue
        between = text[prev_end:start]
        if "Abgeordnete" in between:
            partial = True
        elif re.search(r"\bbei(?:m| der| dem| den)?\b|\bvon(?:m| der| dem)?\b", between):
            partial = False
        prev_end = end
        if fac not in seen:
            seen.add(fac)
            out.append((fac, partial))
    return out


def faction_of(name: str | None) -> str | None:
    """Canonical faction for a faction label or long institution name."""
    if not name:
        return None
    hits = factions_in(name)
    return hits[0][0] if hits else None


def period_keys(date: str) -> tuple[int, str]:
    """Calendar year and parliamentary year (August–July, "2022/23") of an ISO date."""
    y, m = int(date[:4]), int(date[5:7])
    start = y if m >= 8 else y - 1
    return y, f"{start}/{(start + 1) % 100:02d}"


def parse_stage(text: str) -> list[dict]:
    """Parse one stage paragraph ("Klammervermerk") into interjection events."""
    events = []
    for seg in re.split(r"\s+[–—]\s+", detok(text)):
        seg = seg.strip()
        if not seg or SCHLUSS.search(seg) or seg.startswith("Beginn"):
            continue
        etype = next((k for k, pat in EVENT_TYPES.items() if pat.search(seg)), None)
        if etype is None:
            m = NAMED_CALL.match(seg)
            if m:
                events.append({"type": "zwischenruf", "actor_kind": "person", "actor_name": norm_name(m.group(1)),
                               "actor_faction": faction_of(m.group(2)), "partial": 0, "text": m.group(3)})
            else:
                events.append({"type": "sonstiges", "actor_kind": "none", "actor_name": None,
                               "actor_faction": None, "partial": 0, "text": seg[:200]})
            continue
        head, _, said = seg.partition(":")
        said = said.strip() or None
        if "Abg." in head:
            refs = PERSON_REF.findall(head.split("Abg.", 1)[1])
            for name, grp in refs:
                events.append({"type": etype, "actor_kind": "person", "actor_name": norm_name(name),
                               "actor_faction": faction_of(grp), "partial": 0, "text": said})
            # Factions mentioned before the person reference ("Beifall bei der SPD sowie des Abg. X")
            head = head.split("Abg.", 1)[0]
            head = PERSON_REF.sub("", head)
        facs = factions_in(head)
        for fac, partial in facs:
            events.append({"type": etype, "actor_kind": "faction", "actor_name": None, "actor_faction": fac,
                           "partial": int(partial), "text": said})
        if not facs and "Abg." not in seg:
            events.append({"type": etype, "actor_kind": "none", "actor_name": None, "actor_faction": None,
                           "partial": 0, "text": said})
    return events


def count_words(text: str | None) -> int:
    return len(WORD.findall(text)) if text else 0


# Shared schema of the per-source databases (data/src_*.sqlite) and the merged
# data/parla_stats.sqlite. Source builders fill these tables; 13_merge.py combines them.
SCHEMA = {
    "sessions": ["session_id", "lp", "session_no", "date", "cal_year", "parl_year", "start_time", "end_time", "url",
                 "source"],
    "persons": ["person_id", "mdb_id", "name", "faction", "party", "roles"],
    "speeches": ["speech_id", "session_id", "person_id", "role", "faction", "faction_incl_gov", "party", "kind",
                 "order_in_session", "n_turns", "n_tokens", "n_words", "n_questions",
                 "n_zwischenfragen_received", "n_interj_received", "n_applause_received"],
    "zwischenfragen": ["zwischenfrage_id", "session_id", "person_id", "role", "faction", "target_speech_id", "n_words"],
    "interjections": ["interjection_id", "session_id", "p_id", "target_speech_id", "target_person_id", "type",
                      "actor_kind", "actor_name", "actor_person_id", "actor_faction", "partial", "n_words", "text"],
}


def write_tables(path: Path, tables: dict, extra_sql: str = "") -> None:
    """Write DataFrames (schema columns only, in schema order) to a fresh SQLite file."""
    if path.exists():
        path.unlink()
    con = sqlite3.connect(path)
    for name, df in tables.items():
        cols = SCHEMA.get(name, list(df.columns))
        for c in cols:
            if c not in df.columns:
                df[c] = None
        df[cols].to_sql(name, con, index=False)
    con.executescript("""
        CREATE INDEX IF NOT EXISTS ix_speeches_session ON speeches(session_id);
        CREATE INDEX IF NOT EXISTS ix_speeches_person ON speeches(person_id);
        CREATE INDEX IF NOT EXISTS ix_inter_session ON interjections(session_id);
    """ + extra_sql)
    con.close()
