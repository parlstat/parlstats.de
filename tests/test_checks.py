"""Unit tests for the quality gates (pipeline/20_checks.py) plus the gate on the built DB."""

from __future__ import annotations

import sqlite3

import pandas as pd
import pytest

from conftest import ROOT, load_script

checks = load_script("20_checks")


def session(**over) -> pd.Series:
    base = {"lp": 21, "session_no": 7, "date": "2025-06-04", "start_time": "09:00", "end_time": "18:30",
            "n_speeches": 80, "n_words": 60000, "n_unknown_faction": 0, "n_interjections": 300,
            "n_person_calls": 200, "n_person_calls_linked": 199, "n_zwischenfragen": 3, "seats": 630,
            "lp_start": "2025-03-25", "lp_end": "2099-01-01", "duration_h": 9.5}
    return pd.Series({**base, **over})


def test_doc_no_matches_dip_numbering():
    assert checks.doc_no(21007) == "21/7"
    assert checks.doc_no(19239) == "19/239"


def test_duration_handles_midnight():
    assert checks.duration("09:00", "18:30") == 9.5
    assert checks.duration("09:00", "01:15") == 16.25
    assert checks.duration(None, "12:00") is None


def test_clean_session_has_no_hard_findings():
    assert checks.hard_findings(session()) == []


@pytest.mark.parametrize("over, expected", [
    ({"n_speeches": 0}, "keine Reden"),
    ({"end_time": None}, "Beginn/Schluss"),
    ({"date": "2025-03-01"}, "außerhalb der WP"),
    ({"n_words": 80}, "Wörter"),
    ({"seats": float("nan")}, "Sitzverteilung"),
    ({"seats": 900}, "Sitzverteilung"),
    ({"n_unknown_faction": 2}, "unbekannter Fraktion"),
])
def test_hard_findings(over, expected):
    found = checks.hard_findings(session(**over))
    assert any(expected in f for f in found), found


def test_soft_findings_flag_outliers_against_history():
    history = pd.DataFrame([session(n_speeches=n).to_dict() for n in range(60, 120)])
    assert checks.soft_findings(session(), history) == []
    found = checks.soft_findings(session(n_speeches=400, n_person_calls_linked=150), history)
    assert any(f.startswith("Reden 400") for f in found)
    assert any("verknüpft" in f for f in found)


def test_global_findings_detect_gaps_and_unparsed_protocols():
    m = pd.DataFrame([session(session_no=n).to_dict() for n in (1, 2, 4)], index=[21001, 21002, 21004])
    found = checks.global_findings(m, {"21/1": {}, "21/2": {}, "21/4": {}, "21/5": {}})
    assert any("21/5" in f for f in found)
    assert any("fehlende Sitzungsnummern [3]" in f for f in found)
    assert checks.global_findings(m.iloc[:2], {"21/1": {}, "21/2": {}}) == []


def test_built_database_passes_hard_checks():
    db = ROOT / "data" / "parla_stats.sqlite"
    if not db.exists():
        pytest.skip("data/parla_stats.sqlite fehlt (make update)")
    con = sqlite3.connect(db)
    metrics = checks.session_metrics(con)
    con.close()
    failing = {checks.doc_no(i): f for i, m in metrics.iterrows() if (f := checks.hard_findings(m))}
    assert not failing, list(failing.items())[:5]


def test_person_findings():
    ok = pd.DataFrame({"person_id": [1, 2], "name": ["Olaf Scholz", "Carsten Sieling, Bürgermeister"]})
    assert checks.person_findings(ok) == []
    bad = pd.DataFrame({"person_id": [1, 2, 3], "name": ["Olaf Scholz", "Olaf Scholz", "SvenjaSvenja SchulzeSchulze"]})
    found = checks.person_findings(bad)
    assert any("Olaf Scholz" in f for f in found) and any("SvenjaSvenja" in f for f in found)


def test_no_bare_vh_heights_in_css():
    """Heights in vh hide content under the phone browser's address bar (100vh = bar hidden).

    Every vh height needs a dvh/svh line right after it (vh stays as fallback for old browsers)."""
    import re
    from pathlib import Path
    for css in Path(__file__).resolve().parents[1].glob("web/css/*.css"):
        for rule in re.findall(r"\{[^}]*\}", css.read_text(encoding="utf-8")):
            for prop in re.findall(r"((?:max-|min-)?height):[^;]*\d+vh", rule):
                assert re.search(rf"{prop}:[^;]*\d+[ds]vh", rule), f"{css.name}: {prop} in vh ohne dvh/svh: {rule[:80]}"
