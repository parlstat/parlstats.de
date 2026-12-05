# Validierung der Datenquellen

Automatisch erzeugt von `pipeline/92_compare_sources.py` am 24.10.2026. Nicht von Hand bearbeiten.

## Abgleich LP 19: Bundestags-XML vs. GermaParl-Heuristik

Die 19. Wahlperiode liegt in beiden Quellen vor (239 gemeinsame Sitzungen). Die XML
zeichnet Reden, Rednerwechsel und Zwischenfragen explizit aus und gilt hier als Referenz.
GermaParl-Werte entstehen durch die Segmentierungsheuristik in `02_build_stats_db.py`, die für
LP 1–18 die einzige Möglichkeit ist. „V2“ ist die manuell geprüfte Annotation in GermaParl2 V2.

| Kennzahl | V2-Annotation | Bundestags-XML | GermaParl-Heuristik | Abweichung Heuristik | r je Sitzung |
|---|---:|---:|---:|---:|---:|
| rede | 19.978 | 20.250 | 20.116 | -0,7 % | 0,994 |
| befragung | 10.445 | 10.261 | 10.523 | +2,6 % | 0,988 |
| kurzintervention | 389 | 436 | 523 | +20,0 % | 0,943 |
| erwiderung | – | 75 | 56 | -25,3 % | 0,817 |
| kurzbeitrag | – | 90 | 169 | +87,8 % | 0,779 |
| wörter (Reden) | – | 13.120.019 | 12.897.695 | -1,7 % | 0,997 |
| zwischenfragen | 1.580 | 1.445 | 1.211 | -16,2 % | 0,907 |
| zwischenrufe (Person) | – | 80.743 | 80.821 | +0,1 % | 0,998 |
| zwischenrufe (Fraktion) | – | 9.527 | 9.536 | +0,1 % | 0,999 |
| beifall | – | 216.605 | 216.700 | +0,0 % | 0,999 |

**Lesart**

- Reden und Befragung stimmen in allen drei Zählungen auf wenige Prozent überein.
- Zwischenfragen erkennt die XML direkt (Rednerwechsel innerhalb einer `<rede>`); die
  GermaParl-Heuristik unterschätzt sie. Für LP 1–18 ist das als bekannte Untergrenze zu lesen.
- Kurzinterventionen und Erwiderungen werden in beiden Quellen über den Ankündigungstext des
  Präsidiums erkannt; die V2-Annotation zählt Grenzfälle teils als Hauptrede.
- Zwischenrufe und Beifall werden in beiden Quellen mit demselben Parser (`common.parse_stage`)
  aus den Klammervermerken gelesen; Unterschiede entstehen durch Tokenisierung und Satzgrenzen.

## Redezeit: Wörter pro Minute

Die XML enthält Beginn und Schluss jeder Sitzung. Über alle 556 Sitzungen der LP 19–21 ergeben
sich **113 Wörter pro Sitzungsminute** (alle Reden und Zwischenfragen geteilt durch die
Sitzungsdauer). Darin enthalten sind Präsidium, Abstimmungen und Unterbrechungen, deren Zeit
nicht als Redewörter zählt. Die reine Sprechgeschwindigkeit liegt also darüber; die im Dashboard
verwendeten **120 Wörter pro Minute** sind damit plausibel.
