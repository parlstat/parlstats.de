"""Shared pytest setup: pipeline modules are scripts (numbered file names), so tests load
them via importlib and put pipeline/ on sys.path for `import common`."""

from __future__ import annotations

import importlib.util
import sqlite3
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
PIPELINE = ROOT / "pipeline"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
sys.path.insert(0, str(PIPELINE))


def load_script(name: str):
    """Import pipeline/<name>.py as a module (file names start with digits)."""
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), PIPELINE / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture(scope="session")
def bt_xml():
    return load_script("12_parse_bt_xml")


@pytest.fixture()
def stamm_con():
    """Minimal MdB master data for the fixture protocol (LP 21).

    1001 Anna Ministerin is not an MdB (government member without mandate)."""
    con = sqlite3.connect(":memory:")
    con.executescript("""
        CREATE TABLE mdb (mdb_id INTEGER, name TEXT, partei TEXT);
        CREATE TABLE mdb_fraktion (mdb_id INTEGER, wp INTEGER, faction TEXT, von TEXT, bis TEXT);
        CREATE TABLE mdb_wp (mdb_id INTEGER, wp INTEGER);
        CREATE TABLE mdb_names (mdb_id INTEGER, name TEXT, nachname TEXT);
        INSERT INTO mdb VALUES (1002, 'Bernd Beispiel', 'SPD'), (1003, 'Carla Test', 'AfD'),
                               (1004, 'Dora Ohneid', 'BÜNDNIS 90/DIE GRÜNEN');
        INSERT INTO mdb_fraktion VALUES (1002, 21, 'SPD', '2025-03-25', NULL),
                                        (1003, 21, 'AfD', '2025-03-25', NULL),
                                        (1004, 21, 'GRÜNE', '2025-03-25', NULL);
        INSERT INTO mdb_wp VALUES (1002, 21), (1003, 21), (1004, 21);
        INSERT INTO mdb_names VALUES (1002, 'Bernd Beispiel', 'Beispiel'), (1003, 'Carla Test', 'Test'),
                                     (1004, 'Dora Ohneid', 'Ohneid');
    """)
    yield con
    con.close()
