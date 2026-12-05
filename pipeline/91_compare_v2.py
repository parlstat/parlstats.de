"""91_compare_v2.py — compare segmentation with V2 rede_typ counts for LP 19.

Context: Validation of the heuristics in 02_build_stats_db.py, see
intern/konzept.md, section "Validierung". Requires 90_validate_v2_lp19.R output.
"""
import sqlite3
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
con = sqlite3.connect(ROOT / "data" / "src_germaparl.sqlite")
v2 = pd.read_csv(ROOT / "data" / "raw" / "v2_lp19_rede_typ.csv")
v2 = v2[v2.role != "presidency"]
mine = pd.read_sql("""SELECT sp.session_id AS protocol_id, kind, count(*) AS n FROM speeches sp
                      JOIN sessions s USING(session_id) WHERE s.lp = 19 GROUP BY 1, 2""", con)
zf = pd.read_sql("""SELECT z.session_id AS protocol_id, count(*) AS n FROM zwischenfragen z
                    JOIN sessions s USING(session_id) WHERE s.lp = 19 GROUP BY 1""", con)
v2map = {"hauptrede": "rede", "frage": "befragung", "antwort": "befragung",
         "kurzintervention": "kurzintervention", "zwischenfrage": "zwischenfrage"}
v2["kind"] = v2.rede_typ.map(v2map)
tot_v2 = v2.groupby("kind").N.sum()
tot_mine = mine.groupby("kind").n.sum()
tot_mine["zwischenfrage"] = zf.n.sum()
print(pd.DataFrame({"v2_lp19": tot_v2, "heuristic_lp19": tot_mine}).fillna(0).astype(int))
# per-protocol correlation for the main kinds
for k in ["rede", "befragung", "zwischenfrage"]:
    a = v2[v2.kind == k].groupby("protocol_id").N.sum()
    b = (zf.set_index("protocol_id").n if k == "zwischenfrage"
         else mine[mine.kind == k].set_index("protocol_id").n)
    j = pd.concat([a, b], axis=1, keys=["v2", "mine"]).fillna(0)
    print(f"{k}: per-protocol r={j.v2.corr(j.mine):.3f}, mean abs diff={(j.v2 - j.mine).abs().mean():.1f}")
