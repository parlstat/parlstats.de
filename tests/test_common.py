"""Unit tests for pipeline/common.py: faction detection, Klammervermerk parsing, periods."""

from __future__ import annotations

import pytest

from common import count_words, faction_of, factions_in, parse_stage, period_keys


@pytest.mark.parametrize("text, expected", [
    ("Fraktion der Christlich Demokratischen Union/Christlich - Sozialen Union", "CDU/CSU"),
    ("Fraktion der Sozialdemokratischen Partei Deutschlands", "SPD"),
    ("Fraktion Alternative für Deutschland", "AfD"),
    ("Fraktion der Freien Demokratischen Partei", "FDP"),
    ("Fraktion BÜNDNIS 90/DIE GRÜNEN", "GRÜNE"),
    ("BÜNDNIS 90/DIE GRÜNEN".replace(" ", " "), "GRÜNE"),
    ("Fraktion Die Grünen", "GRÜNE"),
    ("Fraktion DIE LINKE.", "LINKE"),
    ("Gruppe Die Linke", "LINKE"),
    ("Gruppe BSW - Bündnis Sahra Wagenknecht - Vernunft und Gerechtigkeit", "BSW"),
    ("Fraktionslos", "fraktionslos"),
    ("SPDSPD", "SPD"),
    ("zur Geschäftsordnung", None),
    (None, None),
])
def test_faction_of(text, expected):
    assert faction_of(text) == expected


def test_factions_in_marks_partial_mentions():
    hits = factions_in("Beifall bei der SPD sowie bei Abgeordneten der CDU/CSU und des BÜNDNISSES 90/DIE GRÜNEN")
    assert hits == [("SPD", False), ("CDU/CSU", True), ("GRÜNE", True)]


def test_parse_stage_applause_with_partial_faction():
    ev = parse_stage("(Beifall bei der SPD sowie bei Abgeordneten der CDU/CSU)")
    assert [(e["type"], e["actor_faction"], e["partial"]) for e in ev] == [
        ("beifall", "SPD", 0), ("beifall", "CDU/CSU", 1)]


def test_parse_stage_splits_segments_and_reads_named_calls():
    ev = parse_stage("(Beifall bei der AfD – Dr. Carsten Brodesser [CDU/CSU]: Das ist doch Quatsch!)")
    assert ev[0]["type"] == "beifall" and ev[0]["actor_faction"] == "AfD"
    call = ev[1]
    assert call["type"] == "zwischenruf" and call["actor_kind"] == "person"
    assert call["actor_name"] == "Carsten Brodesser"  # academic title removed
    assert call["actor_faction"] == "CDU/CSU"
    assert call["text"] == "Das ist doch Quatsch!"


def test_parse_stage_named_call_with_place_and_addressee():
    ev = parse_stage("(Michael Müller [Berlin] [SPD], an die AfD gewandt: Unglaublich!)")
    assert ev[0]["actor_name"] == "Michael Müller" and ev[0]["actor_faction"] == "SPD"


@pytest.mark.parametrize("text, etype, kind, faction", [
    ("(Zurufe von der LINKEN)", "zwischenruf", "faction", "LINKE"),
    ("(Lachen bei der AfD)", "lachen", "faction", "AfD"),
    ("(Heiterkeit)", "heiterkeit", "none", None),
    ("(Widerspruch bei der FDP)", "widerspruch", "faction", "FDP"),
    ("(Zuruf des Abg. Stephan Brandner [AfD])", "zwischenruf", "person", "AfD"),
    ("(Beifall beim BSW)", "beifall", "faction", "BSW"),
])
def test_parse_stage_event_types(text, etype, kind, faction):
    ev = parse_stage(text)[0]
    assert (ev["type"], ev["actor_kind"], ev["actor_faction"]) == (etype, kind, faction)


def test_parse_stage_ignores_closing_time():
    assert parse_stage("(Schluss: 0.45 Uhr)") == []


@pytest.mark.parametrize("date, expected", [
    ("2024-07-05", (2024, "2023/24")),  # last sessions before the summer break
    ("2024-08-01", (2024, "2024/25")),  # August starts the new parliamentary year
    ("2025-01-15", (2025, "2024/25")),
    ("2099-12-31", (2099, "2099/00")),
])
def test_period_keys(date, expected):
    assert period_keys(date) == expected


def test_count_words_ignores_punctuation():
    assert count_words("Sehr geehrte Frau Präsidentin! – Ja, CDU/CSU.") == 7
    assert count_words(None) == 0
