LP_FROM ?= 19
LP_TO ?= 21
# GermaParl range (LP 1–18 in production; LP 19 for the source comparison)
GP_FROM ?= 19
GP_TO ?= 20
RSCRIPT = RENV_CONFIG_AUTOLOADER_ENABLED=FALSE Rscript

.PHONY: all update fetch stammdaten xml merge checks importlog export site serve-site serve-lan test-site germaparl extract build validate compare serve demo fonts brand test test-e2e

# Update path (pure Python, no CWB): new protocols -> web/data/stats.json
all: update
# checks: quality gates + import log; a failed check stops before export (intern/roadmap.md, Block B)
update: fetch stammdaten xml merge checks export

fetch:
	python3 pipeline/10_fetch_bt_xml.py $(LP_FROM) $(LP_TO)

stammdaten:
	python3 pipeline/11_import_stammdaten.py

xml:
	python3 pipeline/12_parse_bt_xml.py

merge:
	python3 pipeline/13_merge.py

checks:
	python3 pipeline/20_checks.py

# last runs of the import log (data/import_log.sqlite)
importlog:
	python3 pipeline/20_checks.py --report 10

export:
	python3 pipeline/03_export_web.py

# GermaParl path (local CWB corpus required)
germaparl: extract build

extract:
	$(RSCRIPT) pipeline/01_extract_cwb.R $(GP_FROM) $(GP_TO)

build:
	python3 pipeline/02_build_stats_db.py

# Quality: LP 19 in both sources (docs/validierung.md) and against the V2 annotation
compare:
	python3 pipeline/92_compare_sources.py

validate:
	$(RSCRIPT) pipeline/90_validate_v2_lp19.R
	python3 pipeline/91_compare_v2.py

serve:
	python3 tools/devserver.py 8765 web

# publishable site: web/ + static tile/period/MdB pages with link previews (intern/veroeffentlichung.md)
site:
	python3 pipeline/07_build_site.py

serve-site:
	python3 tools/devserver.py 8766 dist/site

# dashboard (8765) and dist/site (8766) for phones in the local network
serve-lan:
	python3 tools/devserver.py 8765 web 0.0.0.0 & \
	python3 tools/devserver.py 8766 dist/site 0.0.0.0; kill $$!

demo:
	python3 pipeline/04_build_demo.py

fonts:
	.venv/bin/python pipeline/05_build_fonts.py

# logo files, favicon and web/js/brand.js (intern/marke.md)
brand:
	.venv/bin/python pipeline/06_build_brand.py

# Tests: unit (pipeline + client aggregation) and data integrity; e2e needs headless Chromium
test:
	python3 -m pytest tests --ignore=tests/e2e -q
	node --test tests/js/*.test.mjs

# e2e: smoke test and tile check (pytest), navigation as a reader takes it (node, Chrome DevTools Protocol)
test-e2e:
	python3 -m pytest tests/e2e -q
	node --test --test-force-exit tests/e2e/*.test.mjs

# checks on the built site (make site first)
test-site:
	python3 -m pytest tests/test_site.py -q
