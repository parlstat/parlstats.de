// Navigation test: the ways into and out of every view of the dashboard, as a reader takes them
// (mouse clicks, Esc, the browser's back button), on desktop and phone.
// Run: node --test tests/e2e/   (part of make test-e2e); skipped without a headless Chromium.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { launch, serve, findBrowser } from "./cdp.mjs";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "../../web");
const skip = findBrowser() ? false : "kein Headless-Chromium gefunden (CHROME_BIN setzen)";
const READY = "document.querySelector('#highlight-cards .card')";
let server;
before(async () => { if (!skip) server = await serve(WEB); });
after(() => server?.close());

async function withPage(opts, fn) {
  const page = await launch(opts);
  try { await fn(page); assert.deepEqual(page.errors, [], "JavaScript-Fehler"); }
  finally { await page.close(); }
}
const dialogOpen = "document.querySelector('#tile-dialog').open";
const current = "document.querySelector('#period-current').textContent";

test("Start ohne Parameter zeigt das aktuelle Kalenderjahr", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(server.url, READY);
  assert.equal(await page.eval("document.querySelector('#period-type [aria-checked=true]').dataset.type"), "year");
  const [, year] = (await page.eval(current)).match(/^Kalenderjahr (\d{4})$/);
  assert.equal(await page.eval("location.search"), `?jahr=${year}`);
  assert.equal(await page.eval("document.querySelector('#period-next').disabled"), true, "neuester Zeitraum");
}));

test("Kachel-Dialog: Zurück-Taste schließt ihn und bleibt im Dashboard", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(`${server.url}?wp=21`, READY);
  await page.goto(`${server.url}?jahr=2026&m=meiste-woerter`, READY);
  const y0 = await page.eval("(document.querySelector('#faction-cards').scrollIntoView(), scrollY)");
  await page.click("#faction-cards .card-share");
  await page.until(dialogOpen);
  assert.equal(await page.eval("location.search"), "?jahr=2026&m=meiste-woerter", "Dialog ändert die Adresse nicht");
  await page.back();
  await page.until(`!${dialogOpen}`);
  assert.equal(await page.eval("location.search"), "?jahr=2026&m=meiste-woerter", "Zurück verlässt das Dashboard nicht");
  await page.until(`Math.abs(scrollY - ${y0}) < 80`, 3000);
  // the next back leaves the view as usual
  await page.back();
  await page.until("location.search === '?wp=21'");
}));

test("Kachel-Dialog: ✕, Esc und Klick daneben schließen ihn ohne Spuren im Verlauf", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(`${server.url}?wp=21`, READY);
  await page.goto(`${server.url}?jahr=2026`, READY);
  for (const how of ["x", "esc", "backdrop"]) {
    await page.click("#highlight-cards .card-share");
    await page.until(dialogOpen);
    if (how === "x") await page.click("#tile-dialog .icon-btn");
    if (how === "esc") await page.key("Escape", "Escape", 27);
    if (how === "backdrop") await page.click(null, { x: 3, y: 3 });
    await page.until(`!${dialogOpen}`);
    await page.until("!history.state?.dialog");
    assert.equal(await page.eval("location.search"), "?jahr=2026", how);
  }
  // no leftover dialog entries: one back returns to the previous view
  await page.back();
  await page.until("location.search === '?wp=21'");
}));

test("Kachel aus der Galerie öffnen und mit Zurück schließen", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(`${server.url}?jahr=2026`, READY);
  await page.click("#gallery-toggle");
  await page.until("document.querySelector('#gallery canvas')");
  await page.click("#gallery canvas:nth-child(3)");
  await page.until(dialogOpen);
  await page.back();
  await page.until(`!${dialogOpen}`);
  assert.equal(await page.eval("location.search"), "?jahr=2026");
}));

test("Handy: Schließen-Knopf bleibt beim Scrollen im Dialog sichtbar", { skip, timeout: 40000 }, () =>
  withPage({ width: 390, height: 844, mobile: true }, async (page) => {
    await page.goto(`${server.url}?jahr=2026`, READY);
    await page.click("#highlight-cards .card-share");
    await page.until(dialogOpen);
    await page.eval("(() => { const d = document.querySelector('#tile-dialog'); d.scrollTop = d.scrollHeight; })()");
    const r = await page.eval("document.querySelector('#tile-dialog .icon-btn').getBoundingClientRect().toJSON()");
    assert.ok(r.top >= 0 && r.bottom <= 844, `✕ außerhalb des Bildschirms: ${JSON.stringify(r)}`);
    await page.click("#tile-dialog .icon-btn");
    await page.until(`!${dialogOpen}`);
  }));

test("Steckbrief: hin und zurück an dieselbe Stelle, auch mit der Zurück-Taste", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(`${server.url}?jahr=2026&m=meiste-fragen`, READY);
  for (const how of ["link", "back-button"]) {
    const y0 = await page.eval("(document.querySelector('#person-list li:nth-child(5)').scrollIntoView({ block: 'center' }), scrollY)");
    assert.ok(y0 > 0);
    await page.click("#person-list li:nth-child(5) a");
    await page.until("!document.querySelector('#profile').hidden");
    await page.until("scrollY < 50", 3000);
    if (how === "link") await page.click("#profile a.back");
    else await page.back();
    await page.until("document.querySelector('#profile').hidden");
    assert.equal(await page.eval("location.search"), "?jahr=2026&m=meiste-fragen", "Filter und Rangliste bleiben");
    await page.until(`Math.abs(scrollY - ${y0}) < 80`, 3000).catch(async () =>
      assert.fail(`${how}: zurück an der Liste erwartet (y0=${y0}, scrollY=${await page.eval("scrollY")})`));
  }
}));

test("Steckbrief über direkten Link: Zur Übersicht führt ins Dashboard", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(`${server.url}?wp=21&id=11004424`, "!document.querySelector('#profile').hidden");
  await page.click("#profile a.back");
  await page.until("document.querySelector('#profile').hidden");
  assert.equal(await page.eval("location.search"), "?wp=21");
}));

test("Sprungmarke aus einer Kachelseite landet beim Abschnitt", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  for (const id of ["speakers", "plenum", "factions"]) {
    await page.goto(`${server.url}?jahr=2026#${id}`, READY);
    await page.until(`Math.abs(document.getElementById('${id}').getBoundingClientRect().top) < 5`, 3000);
  }
}));

test("Filter wechseln und mit Zurück verlassen", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(`${server.url}?wp=20`, READY);
  await page.goto(`${server.url}?jahr=2026`, READY);
  await page.click("#speaker-metrics [data-metric=calls]");
  assert.equal(await page.eval("location.search"), "?jahr=2026&m=meiste-zwischenrufe");
  await page.click("#period-type [data-type=lp]");
  await page.until("location.search.startsWith('?wp=')");
  // filter changes replace the entry: back leaves the dashboard view instead of undoing each click
  await page.back();
  await page.until("location.search === '?wp=20'");
}));

// --- period controls and sitting weeks --------------------------------------------------------------------------
const pick = (sel, value) => `(() => { const s = document.querySelector('${sel}'); s.value = ${JSON.stringify(value)};
  s.dispatchEvent(new Event('change', { bubbles: true })); return location.search; })()`;

const picker = "!document.querySelector('#period-picker').hidden";
const keys = (sel) => `[...document.querySelectorAll('#period-picker ${sel} [data-key]')].map((b) => b.dataset.key)`;

test("Zeiteinheit wechseln behält den Zeitpunkt", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(`${server.url}?woche=2023-50`, READY);
  await page.click("#period-type [data-type=year]");
  assert.equal(await page.eval("location.search"), "?jahr=2023");
  await page.click("#period-type [data-type=lp]");
  assert.equal(await page.eval("location.search"), "?wp=20");
  await page.click("#period-type [data-type=week]");
  assert.match(await page.eval("location.search"), /^\?woche=2025-/, "letzte Sitzungswoche der 20. WP");
  await page.click("#period-type [data-type=day]");
  assert.match(await page.eval("location.search"), /^\?tag=2025-/);
  await page.click("#period-type [data-type=all]");
  assert.equal(await page.eval("location.search"), "?gesamt");
  assert.equal(await page.eval("document.querySelector('#period-open').disabled"), true, "Gesamt hat nichts zu wählen");
  // "Jahr" keeps the variant last used (parliamentary year)
  await page.goto(`${server.url}?pj=2024-25`, READY);
  await page.click("#period-type [data-type=week]");
  await page.click("#period-type [data-type=year]");
  assert.equal(await page.eval("location.search"), "?pj=2024-25");
}));

test("Blättern, Neueste und Auswahl in Liste und Jahresspalten", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(`${server.url}?jahr=2024`, READY);
  await page.click("#period-prev");
  assert.equal(await page.eval("location.search"), "?jahr=2023");
  await page.click("#period-next");
  await page.click("#period-next");
  assert.equal(await page.eval("location.search"), "?jahr=2025");
  await page.click("#period-latest");
  assert.equal(await page.eval("document.querySelector('#period-latest').hidden"), true);
  // years: calendar and parliamentary years side by side, newest first
  await page.click("#period-open");
  await page.until(picker);
  const years = await page.eval(keys(".pick-col:first-child"));
  assert.deepEqual(years, [...years].sort().reverse(), "absteigend");
  await page.click("#period-picker [data-key='2022/23']");
  assert.equal(await page.eval("location.search"), "?pj=2022-23");
  assert.equal(await page.eval(picker), false, "Auswahl schließt");
  // Esc and a click outside close the picker
  await page.click("#period-open");
  await page.until(picker);
  await page.key("Escape", "Escape", 27);
  await page.until(`!${picker}`);
  await page.click("#period-open");
  await page.until(picker);
  await page.click("#highlights h2");
  await page.until(`!${picker}`);
}));

test("Sitzungswoche: Kalender, blättern und Fraktionsfilter", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(`${server.url}?woche=2026-48`, READY);
  await page.click("#period-open");
  await page.until(picker);
  const weeks = await page.eval(keys(".pick-year"));
  assert.ok(weeks.length > 150, `alle Sitzungswochen im Kalender: ${weeks.length}`);
  assert.equal(await page.eval("document.querySelector('#period-picker [aria-current=true]').dataset.key"), "2026-48");
  await page.click(`#period-picker [data-key='${weeks[30]}']`);
  assert.equal(await page.eval("location.search"), `?woche=${weeks[30]}`);
  await page.goto(`${server.url}?woche=2026-48`, READY);
  const big = (i) => page.eval(`+document.querySelectorAll('#week-cards .big')[${i}].firstChild.textContent.replace(/\\./g, '')`);
  const [hours, reden] = [await big(0), await big(1)];
  await page.eval(pick("#faction", "2"));
  assert.equal(await big(0), hours, "Sitzungszeit bleibt das ganze Plenum");
  assert.ok(await big(1) < reden, "Reden nur der Fraktion");
  assert.match(await page.eval("document.querySelector('#week-cards').textContent"), /Reden der Fraktion/);
  await page.eval(pick("#faction", "-1"));
  await page.click("#period-prev");
  assert.ok(await page.eval("location.search < '?woche=2026-48'"), "Vorwoche");
}));

test("Sitzungstag: Monatskalender und Vergleich mit dem Durchschnittstag", { skip, timeout: 40000 }, () => withPage({ width: 390, height: 844, mobile: true }, async (page) => {
  await page.goto(`${server.url}?tag=2026-11-26`, READY);
  assert.match(await page.eval(current), /^Do, 26\.11\.2026$/);
  assert.match(await page.eval("document.querySelector('#week-desc').textContent"), /durchschnittlichen Sitzungstag/);
  await page.click("#period-open");
  await page.until(picker);
  assert.match(await page.eval("document.querySelector('.pick-head strong').textContent"), /November/);
  await page.click("#period-picker .pick-nav[data-month]");          // the earlier month with sessions
  assert.match(await page.eval("document.querySelector('.pick-head strong').textContent"), /Oktober/);
  const day = await page.eval("document.querySelector('#period-picker [data-key]').dataset.key");
  await page.click(`#period-picker [data-key='${day}']`);
  assert.equal(await page.eval("location.search"), `?tag=${day}`);
  // the picker sits above the content on phones
  await page.click("#period-open");
  await page.until(picker);
  const r = await page.eval("JSON.stringify(document.querySelector('#period-picker [data-key]').getBoundingClientRect())");
  const { x, y, width, height } = JSON.parse(r);
  assert.equal(await page.eval(`!!document.elementFromPoint(${x + width / 2}, ${y + height / 2}).closest('#period-picker')`), true);
}));

test("Sitzungswoche mit ausstehenden Protokollen: Hinweis, kein Vergleich", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  // the latest week counts as incomplete when its protocols are pending; checked against the data
  await page.goto(`${server.url}?jahr=2026`, READY);
  await page.click("#period-type [data-type=week]");
  const pending = await page.eval("fetch('data/stats.json').then((r) => r.json()).then((d) => d.meta.pending.length)");
  if (!pending) return;     // nothing pending right now
  assert.equal(await page.eval("document.querySelector('#period-note').hidden"), false);
  assert.match(await page.eval("document.querySelector('#week-desc').textContent"), /sobald alle Protokolle/);
  assert.doesNotMatch(await page.eval("document.querySelector('#week-cards').textContent"), /Durchschnitt/);
}));
