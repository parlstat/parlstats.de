"""Tests for pipeline/12_parse_bt_xml.py against the hand-made fixture protocol."""

from __future__ import annotations

import pytest

from conftest import FIXTURES


@pytest.fixture()
def parsed(bt_xml, stamm_con):
    stamm = bt_xml.Stamm(stamm_con)
    ids = {"s": 0, "p": 0}
    return bt_xml.parse_protocol(FIXTURES / "mini_protocol.xml", stamm, ids)


def by_id(parsed):
    return {s["xml_id"]: s for s in parsed["speeches"]}


def test_session_metadata(parsed):
    s = parsed["session"]
    assert (s["session_id"], s["lp"], s["session_no"], s["date"]) == (21007, 21, 7, "2025-05-14")
    assert (s["cal_year"], s["parl_year"]) == (2025, "2024/25")
    assert (s["start_time"], s["end_time"]) == ("13:00", "00:45")  # "0:45" normalised, after midnight
    assert s["url"] == "https://dserver.bundestag.de/btp/21/21007.pdf"


def test_befragung_and_fragestunde_count_every_contribution(parsed):
    qa = [s for s in parsed["speeches"] if s["kind"] == "befragung"]
    # 2 <rede> in the Befragung + 2 loose speaker paragraphs in the Fragestunde
    assert len(qa) == 4
    assert [s["person_id"] for s in qa] == [1001, 1002, 1001, 1003]


def test_roles_and_factions(parsed):
    sp = by_id(parsed)
    minister = sp["ID2100700100"]
    assert minister["role"] == "government" and minister["faction"] is None
    assert sp["ID2100700200"]["role"] == "mp" and sp["ID2100700200"]["faction"] == "SPD"
    # non-MdB keeps the name from the XML
    assert parsed["persons"][1001]["name"] == "Anna Ministerin" and parsed["persons"][1001]["mdb_id"] is None


def test_debate_speech_with_zwischenfrage(parsed):
    rede = by_id(parsed)["ID2100700300"]
    assert rede["kind"] == "rede" and rede["person_id"] == 1002
    assert rede["n_turns"] == 2  # interrupted once by the Zwischenfrage
    # words of the speaker only: no presidency, no Zwischenfrage, no Klammervermerk
    assert rede["n_words"] == 54
    (zf,) = parsed["zf"]
    assert zf["person_id"] == 1003 and zf["target_speech_id"] == rede["speech_id"]
    assert zf["n_words"] == 6 and zf["faction"] == "AfD"


def test_kurzintervention_is_not_inherited(parsed):
    sp = by_id(parsed)
    assert sp["ID2100700400"]["kind"] == "kurzintervention"
    # next speech has no own announcement: must not count as Kurzintervention again
    assert sp["ID2100700500"]["kind"] == "kurzbeitrag"


def test_redner_without_id_is_linked_by_name(parsed):
    dora = by_id(parsed)["ID2100700500"]
    assert dora["person_id"] == 1004 and dora["faction"] == "GRÜNE"


def test_interjections_target_and_actor(parsed):
    ev = [e for e in parsed["inter"] if e["target_speech_id"] == by_id(parsed)["ID2100700300"]["speech_id"]]
    kinds = [(e["type"], e["actor_kind"], e["actor_faction"], e["partial"]) for e in ev]
    assert kinds == [("beifall", "faction", "SPD", 0), ("beifall", "faction", "CDU/CSU", 1),
                     ("zwischenruf", "person", "AfD", 0), ("beifall", "faction", "SPD", 0)]
    call = ev[2]
    assert call["actor_person_id"] == 1003 and call["target_person_id"] == 1002


@pytest.mark.parametrize("rolle, has_faction, expected", [
    ("Bundesministerin für Bildung", False, "government"),
    ("Parl. Staatssekretär beim Bundesminister der Finanzen", False, "government"),
    ("Bundeskanzler", False, "government"),
    ("Staatsminister im Auswärtigen Amt", False, "government"),
    ("Ministerpräsident (Sachsen)", False, "federal_council"),
    ("Staatsministerin (Bayern)", False, "federal_council"),
    ("Senatorin (Berlin)", False, "federal_council"),
    ("Wehrbeauftragte des Deutschen Bundestages", False, "parliamentary_commissioner"),
    ("Alterspräsident", True, "misc"),
    ("", True, "mp"),
    ("", False, "misc"),
])
def test_role_of(bt_xml, rolle, has_faction, expected):
    assert bt_xml.role_of(rolle, has_faction) == expected


# --- person resolution (substitute IDs, doubled fields; found 04.12.2026) ----------------------

def test_undouble(bt_xml):
    assert bt_xml.undouble("SvenjaSvenja") == "Svenja"
    assert bt_xml.undouble("SchulzeSchulze") == "Schulze"
    assert bt_xml.undouble("Anna") == "Anna"
    assert bt_xml.undouble("") == ""


def test_synthetic_id_is_stable_and_name_based(bt_xml):
    assert bt_xml.synthetic_id("Dora Ohneid") == bt_xml.synthetic_id("Dora Ohneid")
    assert bt_xml.synthetic_id("Dora Ohneid") != bt_xml.synthetic_id("Ole Schröder")
    assert 900_000_000 <= bt_xml.synthetic_id("x") < 990_000_000


def test_resolve_prefers_mdb_id_and_links_substitute_ids(bt_xml, stamm_con):
    stamm = bt_xml.Stamm(stamm_con)
    d = "2025-05-14"
    # two IDs in one attribute: the MdB ID wins
    assert stamm.resolve([1002, 999990074], "Bernd Beispiel", "SPD", 21, d) == 1002
    # substitute ID of an MdB (e.g. as minister or president): linked by name
    assert stamm.resolve([999990072], "Bernd Beispiel", None, 21, d) == 1002
    # MdB of another legislative period: unique full name across all MdB
    assert stamm.resolve([999990073], "Carla Test", None, 19, "2018-01-01") == 1003
    # real non-MdB (government member without mandate): stays unresolved
    assert stamm.resolve([1001], "Anna Ministerin", None, 21, d) is None
