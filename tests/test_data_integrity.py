"""Integrity checks on the built data: data/parla_stats.sqlite and web/data/stats.json.

These are the seed of the Block B quality gates (intern/roadmap.md, "Automatischer Betrieb"):
a failing check here must stop a deploy. Skipped when the data has not been built.
"""

from __future__ import annotations

import json
import sqlite3
from datetime import date

import pandas as pd
import pytest

from common import FACTIONS, KINDS, ROLES
from conftest import ROOT

DB = ROOT / "data" / "parla_stats.sqlite"
JSON = ROOT / "web" / "data" / "stats.json"
EVENT_TYPES = {"zwischenruf", "beifall", "lachen", "heiterkeit", "widerspruch", "unruhe", "sonstiges"}
# Bundestag sizes since LP 19: 709 (LP 19), 736 (LP 20), 630 (LP 21); vacancies lower the count
SEATS_RANGE = (600, 740)


@pytest.fixture(scope="module")
def db():
    if not DB.exists():
        pytest.skip("data/parla_stats.sqlite fehlt (make update)")
    con = sqlite3.connect(DB)
    t = {name: pd.read_sql(f"SELECT * FROM {name}", con)
         for name in ("sessions", "persons", "speeches", "zwischenfragen", "seats", "lp_info")}
    t["interjections"] = pd.read_sql(
        "SELECT session_id, target_speech_id, type, actor_kind, actor_person_id, actor_faction FROM interjections", con)
    con.close()
    return t


@pytest.fixture(scope="module")
def web():
    if not JSON.exists():
        pytest.skip("web/data/stats.json fehlt (make export)")

    def no_nan(value):
        raise ValueError(f"nicht-JSON-Wert {value} in stats.json")
    return json.loads(JSON.read_text(encoding="utf-8"), parse_constant=no_nan)


# --- stats DB -------------------------------------------------------------------------------

def test_sessions_unique_and_complete(db):
    s = db["sessions"]
    assert s.session_id.is_unique
    assert not s.duplicated(["lp", "session_no"]).any()
    xml = s[s.source == "bt_xml"]
    assert xml.start_time.notna().all() and xml.end_time.notna().all(), "XML-Sitzungen ohne Beginn/Schluss"


def test_session_dates_inside_their_legislative_period(db):
    s = db["sessions"].merge(db["lp_info"], left_on="lp", right_on="wp")
    end = s.end.fillna(date.today().isoformat())
    bad = s[(s.date < s.start) | (s.date > end)]
    assert bad.empty, bad[["lp", "session_no", "date"]].head().to_string()


def test_every_session_has_speeches_and_plausible_volume(db):
    words = db["speeches"].groupby("session_id").n_words.sum()
    missing = set(db["sessions"].session_id) - set(words.index)
    assert not missing, f"Sitzungen ohne Reden: {sorted(missing)[:5]}"
    # election of the chancellor (e.g. 20/005, 08.12.2021) is a full session with ~200 words
    assert (words > 100).all(), words[words <= 100].head().to_string()


def test_speech_references_and_codes(db):
    sp = db["speeches"]
    assert sp.speech_id.is_unique
    assert sp.session_id.isin(db["sessions"].session_id).all()
    assert sp.person_id.isin(db["persons"].person_id).all()
    assert set(sp.kind) <= set(KINDS)
    assert set(sp.role) <= set(ROLES)
    mp = sp[sp.role == "mp"]
    assert mp.faction.isin(FACTIONS).all(), mp[~mp.faction.isin(FACTIONS)].faction.value_counts().to_string()


def test_government_speeches_include_the_chancellor(db):
    """Regression: 'Bundeskanzler' was once classified as misc (case-sensitive pattern)."""
    sp, persons = db["speeches"], db["persons"]
    scholz = persons[persons.name == "Olaf Scholz"].person_id
    gov = sp[sp.person_id.isin(scholz) & (sp.role == "government")]
    assert len(gov) > 100
    assert (sp.role == "misc").mean() < 0.01, "zu viele Reden mit unklarer Rolle"


def test_zwischenfragen_point_to_speeches(db):
    z = db["zwischenfragen"]
    assert z.target_speech_id.isin(db["speeches"].speech_id).all()
    assert (z.n_words > 0).all()


def test_interjections_are_typed_and_linked(db):
    it = db["interjections"]
    assert set(it.type) <= EVENT_TYPES
    persons = it[it.actor_kind == "person"]
    assert persons.actor_person_id.notna().mean() >= 0.98, "zu viele Zwischenrufe ohne Personenzuordnung"
    targets = it.target_speech_id.dropna()
    assert targets.isin(db["speeches"].speech_id).all()


def test_seats_per_day_add_up(db):
    seats = db["seats"]
    assert set(seats.faction) <= set(FACTIONS), set(seats.faction) - set(FACTIONS)
    total = seats.groupby("date").seats.sum()
    assert set(db["sessions"].date) <= set(total.index), "Sitzungstage ohne Sitzverteilung"
    lo, hi = SEATS_RANGE
    assert total.between(lo, hi).all(), total[~total.between(lo, hi)].head().to_string()


# --- web export ------------------------------------------------------------------------------

def test_json_tables_are_rectangular(web):
    for table in ("sessions", "persons", "speeches", "zwischenfragen", "calls", "faction_events", "seats"):
        lengths = {k: len(v) for k, v in web[table].items()}
        assert len(set(lengths.values())) == 1, f"{table}: {lengths}"


def test_json_indices_in_range(web):
    n_sessions, n_persons = len(web["sessions"]["date"]), len(web["persons"]["name"])
    for table in ("speeches", "zwischenfragen", "calls", "faction_events", "seats"):
        assert all(0 <= i < n_sessions for i in web[table]["s"]), f"{table}.s außerhalb"
    for table in ("speeches", "zwischenfragen", "calls"):
        assert all(0 <= i < n_persons for i in web[table]["p"]), f"{table}.p außerhalb"
    nf = len(web["factions"])
    assert all(-1 <= f < nf for f in web["speeches"]["f"])
    assert all(-1 <= f < nf for f in web["persons"]["faction"])


def test_json_meta_matches_content(web):
    dates = web["sessions"]["date"]
    assert dates == sorted(dates)
    assert web["meta"]["coverage"] == {"start": dates[0], "end": dates[-1]}
    assert set(web["meta"]["lps"]) == {str(x) for x in web["sessions"]["lp"]}
    assert web["factions"] == FACTIONS
    assert len(set(web["persons"]["id"])) == len(web["persons"]["id"])
    assert web["meta"]["sources"], "Quellenangabe fehlt"
