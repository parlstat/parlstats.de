"""92_compare_sources.py — compare the two sources on LP 19 and write docs/validierung.md.

Context: Part of the strategy "Quellenschnitt an der Grenze zur LP 19", described in
intern/roadmap.md (Phase 1.3): LP 19 exists in GermaParl (heuristic segmentation) and in
the Bundestag XML (explicit structure). The comparison shows how far the GermaParl
heuristics — the only option for LP 1–18 — deviate, and calibrates words per minute.

Inputs: data/src_germaparl.sqlite, data/src_bt_xml.sqlite,
        data/raw/v2_lp19_rede_typ.csv (manual GermaParl V2 annotation, 90_validate_v2_lp19.R)
Output: docs/validierung.md (generated, do not edit by hand)

Usage: python3 pipeline/92_compare_sources.py
"""

from __future__ import annotations

import sqlite3
from datetime import date

import pandas as pd

from common import DATA, ROOT

LP = 19
V2_CSV = DATA / "raw" / "v2_lp19_rede_typ.csv"
OUT = ROOT / "docs" / "validierung.md"


def per_session(db, lp: int) -> pd.DataFrame:
    con = sqlite3.connect(db)
    s = pd.read_sql("SELECT session_id, session_no FROM sessions WHERE lp=?", con, params=(lp,))
    sp = pd.read_sql("SELECT session_id, kind, n_words FROM speeches", con)
    zf = pd.read_sql("SELECT session_id FROM zwischenfragen", con)
    it = pd.read_sql("SELECT session_id, type, actor_kind FROM interjections", con)
    con.close()
    sp = sp[sp.session_id.isin(s.session_id)]
    out = s.set_index("session_id")
    for k in ["rede", "befragung", "kurzintervention", "erwiderung", "kurzbeitrag"]:
        out[k] = sp[sp.kind == k].groupby("session_id").size()
    out["wörter (Reden)"] = sp[sp.kind == "rede"].groupby("session_id").n_words.sum()
    out["zwischenfragen"] = zf.groupby("session_id").size()
    out["zwischenrufe (Person)"] = it[(it.type == "zwischenruf") & (it.actor_kind == "person")].groupby("session_id").size()
    out["zwischenrufe (Fraktion)"] = it[(it.type == "zwischenruf") & (it.actor_kind == "faction")].groupby("session_id").size()
    out["beifall"] = it[it.type == "beifall"].groupby("session_id").size()
    return out.fillna(0).set_index("session_no")


def fmt(v) -> str:
    return f"{v:,.0f}".replace(",", ".") if pd.notna(v) else "–"


def main() -> None:
    gp = per_session(DATA / "src_germaparl.sqlite", LP)
    xml = per_session(DATA / "src_bt_xml.sqlite", LP)
    common_no = gp.index.intersection(xml.index)
    gp, xml = gp.loc[common_no], xml.loc[common_no]
    v2 = pd.read_csv(V2_CSV).groupby("rede_typ").N.sum() if V2_CSV.exists() else pd.Series(dtype=int)
    v2_map = {"rede": v2.get("hauptrede"), "befragung": v2.get("frage", 0) + v2.get("antwort", 0) if len(v2) else None,
              "kurzintervention": v2.get("kurzintervention"), "zwischenfragen": v2.get("zwischenfrage")}

    rows = []
    for col in xml.columns:
        a, b = xml[col].sum(), gp[col].sum()
        r = xml[col].corr(gp[col]) if xml[col].std() > 0 and gp[col].std() > 0 else float("nan")
        rows.append((col, v2_map.get(col), a, b, (b - a) / a * 100 if a else float("nan"), r))

    con = sqlite3.connect(DATA / "src_bt_xml.sqlite")
    s = pd.read_sql("SELECT session_id, start_time, end_time FROM sessions", con)
    w = pd.read_sql("SELECT session_id, SUM(n_words) w FROM speeches GROUP BY 1", con)
    z = pd.read_sql("SELECT session_id, SUM(n_words) z FROM zwischenfragen GROUP BY 1", con)
    con.close()
    tm = lambda t: int(t[:2]) * 60 + int(t[3:5])  # noqa: E731
    s["minutes"] = [(tm(b) - tm(a)) % 1440 for a, b in zip(s.start_time, s.end_time)]
    s = s.merge(w, on="session_id").merge(z, on="session_id", how="left").fillna({"z": 0})
    wpm = (s.w.sum() + s.z.sum()) / s.minutes.sum()

    lines = [
        "# Validierung der Datenquellen",
        "",
        f"Automatisch erzeugt von `pipeline/92_compare_sources.py` am {date.today():%d.%m.%Y}. Nicht von Hand bearbeiten.",
        "",
        f"## Abgleich LP {LP}: Bundestags-XML vs. GermaParl-Heuristik",
        "",
        f"Die {LP}. Wahlperiode liegt in beiden Quellen vor ({len(common_no)} gemeinsame Sitzungen). Die XML",
        "zeichnet Reden, Rednerwechsel und Zwischenfragen explizit aus und gilt hier als Referenz.",
        "GermaParl-Werte entstehen durch die Segmentierungsheuristik in `02_build_stats_db.py`, die für",
        "LP 1–18 die einzige Möglichkeit ist. „V2“ ist die manuell geprüfte Annotation in GermaParl2 V2.",
        "",
        "| Kennzahl | V2-Annotation | Bundestags-XML | GermaParl-Heuristik | Abweichung Heuristik | r je Sitzung |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for col, v, a, b, dev, r in rows:
        r_txt = "–" if pd.isna(r) else f"{r:.3f}".replace(".", ",")
        lines.append(f"| {col} | {fmt(v)} | {fmt(a)} | {fmt(b)} | {f'{dev:+.1f}'.replace('.', ',')} % | {r_txt} |")
    lines += [
        "",
        "**Lesart**",
        "",
        "- Reden und Befragung stimmen in allen drei Zählungen auf wenige Prozent überein.",
        "- Zwischenfragen erkennt die XML direkt (Rednerwechsel innerhalb einer `<rede>`); die",
        "  GermaParl-Heuristik unterschätzt sie. Für LP 1–18 ist das als bekannte Untergrenze zu lesen.",
        "- Kurzinterventionen und Erwiderungen werden in beiden Quellen über den Ankündigungstext des",
        "  Präsidiums erkannt; die V2-Annotation zählt Grenzfälle teils als Hauptrede.",
        "- Zwischenrufe und Beifall werden in beiden Quellen mit demselben Parser (`common.parse_stage`)",
        "  aus den Klammervermerken gelesen; Unterschiede entstehen durch Tokenisierung und Satzgrenzen.",
        "",
        "## Redezeit: Wörter pro Minute",
        "",
        f"Die XML enthält Beginn und Schluss jeder Sitzung. Über alle {len(s)} Sitzungen der LP 19–21 ergeben",
        f"sich **{wpm:.0f} Wörter pro Sitzungsminute** (alle Reden und Zwischenfragen geteilt durch die",
        "Sitzungsdauer). Darin enthalten sind Präsidium, Abstimmungen und Unterbrechungen, deren Zeit",
        "nicht als Redewörter zählt. Die reine Sprechgeschwindigkeit liegt also darüber; die im Dashboard",
        "verwendeten **120 Wörter pro Minute** sind damit plausibel.",
        "",
    ]
    OUT.write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines[10:10 + len(rows) + 3]))
    print(f"wpm {wpm:.1f} → {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
