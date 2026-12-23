# ParlStats – Statistiken aus dem Parlamentsalltag

Quellcode von [parlstats.de](https://parlstats.de). Kontakt: kontakt@parlstats.de

Statistiken zum Bundestagsplenum im Stil eines Jahresrückblicks: Dashboard zum
Selbstfiltern plus Social-Media-Kacheln zum Teilen. Zeiteinheiten Gesamt, Wahlperiode,
Kalender- und Parlamentsjahr, Sitzungswoche und Sitzungstag (nur im Dashboard, ohne statische
Kachelseiten); Ebenen Redner:innen, Gesamtplenum und Fraktionen.

Datenstand: alle Plenarsitzungen der 19. bis 21. Wahlperiode (seit 24.10.2017) aus den
XML-Protokollen des Bundestages, laufend aktualisierbar (manuell per `make update`). Ältere Wahlperioden folgen aus
GermaParl2. Wie die Zahlen geprüft wurden: [docs/validierung.md](docs/validierung.md).

## Schnellstart

```bash
make serve          # Dashboard unter http://localhost:8765
```

Die Webseite braucht nur `web/` (inkl. `web/data/stats.json`) und lässt sich auf
jedem statischen Webspace hosten.

## Daten neu erzeugen

**Aktualisierung (nur Python 3 + pandas, kein Korpus nötig):**

```bash
make update     # fetch → stammdaten → xml → merge → checks → export
make importlog  # letzte Läufe des Importprotokolls
```

| Schritt | Skript | Ergebnis |
|---|---|---|
| fetch | `pipeline/10_fetch_bt_xml.py` | `data/raw/bt_xml/<lp>/*.xml` + `index.json` (nur neue/geänderte Protokolle, über die DIP-API; optional `DIP_API_KEY`); angekündigte Sitzungen ohne XML in `pending.json` |
| stammdaten | `pipeline/11_import_stammdaten.py` | `data/src_stammdaten.sqlite` (Personen, Fraktionen, Mandate, Wahlperioden) |
| xml | `pipeline/12_parse_bt_xml.py` | `data/src_bt_xml.sqlite` |
| merge | `pipeline/13_merge.py` | `data/parla_stats.sqlite` (LP ≤ 18 GermaParl, ab LP 19 XML; Sitze pro Tag) |
| checks | `pipeline/20_checks.py` | Qualitätsschranken + Importprotokoll `data/import_log.sqlite`; bei FAIL bricht `make` vor dem Export ab, `stats.json` bleibt auf dem letzten guten Stand |
| export | `pipeline/03_export_web.py` | `web/data/stats.json` (mit `meta.pending`: Sitzungswochen mit ausstehenden Protokollen gelten als unvollständig) |

**Wöchentliche Aktualisierung (nach einer Sitzungswoche):** Der Bundestag veröffentlicht das
XML meist einige Tage nach der Sitzung; am besten Anfang der Folgewoche aktualisieren.

```bash
make update                 # neue Protokolle holen, prüfen, stats.json schreiben (bei FAIL kein Export)
make test                   # Unit-Tests auf den neuen Daten
git add web/data/stats.json && git commit -m "Daten: Plenarprotokolle bis <Datum>"
git push                    # GitHub Actions: Tests, Browser-Tests, Seite bauen, veröffentlichen (~8 Min.)
```

Gemeinsame Regeln (Fraktionen, Zwischenruf-Parser, Schema) stehen in `pipeline/common.py`.

**GermaParl (lokal, für LP 1–18 und den Quellenabgleich):** GermaParl2 als CWB-Korpus unter
`~/.germaparl2v2/registry`, R mit `RcppCWB`, `data.table`, `RSQLite`.

```bash
make germaparl GP_FROM=19 GP_TO=20   # 01_extract_cwb.R → 02_build_stats_db.py → data/src_germaparl.sqlite
make compare                         # LP 19: XML vs. GermaParl-Heuristik → docs/validierung.md
make validate                        # GermaParl-Heuristik vs. V2-Annotation (LP 19)
```

**Sonstiges:**

```bash
make site       # dist/site: Seite zum Veröffentlichen, mit Kachel-/Zeitraum-/Abgeordnetenseiten (Vorschaubilder)
make serve-site # dist/site unter http://localhost:8766
make serve-lan  # beides (8765, 8766) für Handys im LAN; ohne Browser-Cache
make test-site  # Prüfungen auf dist/site (Sitemap, Vorschau-Tags, tote Links)
make demo       # dist/parlstats-demo.html: Einzeldatei zum Verschicken
make fonts      # Schriften aus assets/fonts-src/ zuschneiden → web/fonts/
make brand      # Logo-Dateien, Favicon und web/js/brand.js erzeugen
```

Für `make fonts` und `make brand` einmalig: `python3 -m venv --system-site-packages .venv && .venv/bin/pip install fonttools brotli uharfbuzz`.

## Tests

```bash
make test       # Unit-Tests (Parser, Zwischenrufe, Rollen) + Datenintegrität + JS-Aggregation
make test-e2e   # Browser: Smoke-Test, Prüfung aller Kacheln, Nutzerführung (Headless-Chromium)
```

| Ebene | Datei | Prüft |
|---|---|---|
| Unit (Python) | `tests/test_common.py`, `tests/test_parse_bt_xml.py` | Fraktionserkennung, Klammervermerke, Parlamentsjahr, XML-Parser an `tests/fixtures/mini_protocol.xml` |
| Datenintegrität | `tests/test_data_integrity.py` | gebaute DB und `stats.json`: Referenzen, Codes, Sitzsummen, Plausibilität (Grundlage der Qualitätsschranken in Block B) |
| Unit (JS) | `tests/js/data.test.mjs` | Aggregation im Browser für alle Zeiträume: keine NaN, Summen, Filter, Profile (`node --test`) |
| End-to-End | `tests/e2e/test_smoke.py` | Seite rendert ohne JS-Fehler, ohne „NaN/undefined“, Ranglisten/Profile/Galerie gefüllt |
| Kacheln | `tests/e2e/test_tiles.py` | alle Kacheln aller Zeiträume, Fraktionen und Abgeordneten in allen Formaten: Zeitraum, Datum, Quelle, nichts abgeschnitten |
| Nutzerführung | `tests/e2e/navigation.test.mjs` | Wege wie Lesende sie gehen: Kachel öffnen/schließen, Zurück-Taste, Steckbrief hin und zurück, Handy |

Der E2E-Test nutzt die Chromium-Headless-Shell einer Playwright-Installation
(`~/.cache/ms-playwright/…`) oder `CHROME_BIN`.

## Struktur

```
pipeline/   Datenpipeline (R + Python)
data/       Zwischenstände (nicht versioniert, reproduzierbar)
web/        statisches Dashboard (index.html, css/, js/, data/)
docs/       Validierung (Quellenabgleich LP 19)
tests/      Unit-, Integritäts-, JS- und Browser-Tests
assets/     Quelldateien (Original-Schriften)
```

## Quellen und Lizenzen

- Plenarprotokolle und MdB-Stammdaten: Deutscher Bundestag, [Open Data](https://www.bundestag.de/services/opendata)
  und [DIP-API](https://dip.bundestag.de/über-dip/hilfe/api) (Quellenangabe „Deutscher Bundestag“).
- GermaParl v2.1.0 (Andreas Blätte, Christoph Leonhardt; PolMine-Projekt,
  https://polmine.github.io/corpora/), DOI 10.5281/zenodo.12794676. Lizenz laut
  Korpusdokumentation CC BY-SA 4.0 (Zenodo-Eintrag: CC BY 4.0); ab Phase 2 im Web-Export,
  abgeleitete Daten stehen dann unter derselben Lizenz. Nennung auf der Seite unter
  „Daten & Methode“ (mit Dank) und im Impressum.
- Schriften: SIL Open Font License, siehe `assets/fonts-src/LICENSE.txt`.
