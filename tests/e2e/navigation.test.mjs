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
const latestYear = (page) => page.eval("Math.max(...[...document.querySelectorAll('#period-key option')].map((o) => +o.value))");

test("Start ohne Parameter zeigt das aktuelle Kalenderjahr", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(server.url, READY);
  assert.equal(await page.eval("document.querySelector('#period-type [aria-checked=true]').dataset.type"), "year");
  const year = await latestYear(page);
  assert.equal(await page.eval("document.querySelector('#period-key').value"), String(year));
  assert.equal(await page.eval("location.search"), `?jahr=${year}`);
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
  await page.goto(`${server.url}?wp=21`, READY);
  await page.goto(`${server.url}?jahr=2026`, READY);
  await page.click("#speaker-metrics [data-metric=calls]");
  assert.equal(await page.eval("location.search"), "?jahr=2026&m=meiste-zwischenrufe");
  await page.click("#period-type [data-type=lp]");
  await page.until("location.search.startsWith('?wp=')");
  // filter changes replace the entry: back leaves the dashboard view instead of undoing each click
  await page.back();
  await page.until("location.search === '?wp=21'");
}));

// --- sitting weeks --------------------------------------------------------------------------
const pick = (sel, value) => `(() => { const s = document.querySelector('${sel}'); s.value = ${JSON.stringify(value)};
  s.dispatchEvent(new Event('change', { bubbles: true })); return location.search; })()`;
const options = (sel) => `[...document.querySelectorAll('${sel} option')].map((o) => o.value)`;

test("Zeitraum-Auswahl: neuester Zeitraum steht oben", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  for (const type of ["lp", "parl_year", "year"]) {
    await page.goto(`${server.url}?jahr=2024`, READY);
    await page.click(`#period-type [data-type=${type}]`);
    const vals = await page.eval(options("#period-key"));
    assert.equal(await page.eval("document.querySelector('#period-key').selectedIndex"), 0, `${type}: neuester ausgewählt`);
    assert.deepEqual(vals, [...vals].sort((a, b) => b.localeCompare(a, "de", { numeric: true })), `${type}: absteigend`);
  }
}));

test("Sitzungswoche: erst Jahr, dann Woche wählen", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(`${server.url}?jahr=2026`, READY);
  await page.click("#period-type [data-type=week]");
  await page.until("location.search.startsWith('?woche=2026-')");
  assert.equal(await page.eval("document.querySelector('#period-year').hidden"), false, "Jahresauswahl sichtbar");
  const weeks = await page.eval(options("#period-key"));
  assert.ok(weeks.length > 5 && weeks.length < 30, `Wochen eines Jahres: ${weeks.length}`);
  assert.ok(weeks.every((w) => w.startsWith("2026-")) && weeks[0] > weeks.at(-1), "nur 2026, neueste oben");
  // another week of the year
  assert.equal(await page.eval(pick("#period-key", weeks[2])), `?woche=${weeks[2]}`);
  assert.match(await page.eval("document.querySelector('#week-cards').textContent"), /Sitzungszeit/);
  // another year: its latest week
  await page.eval(pick("#period-year", "2023"));
  const y23 = await page.eval(options("#period-key"));
  assert.equal(await page.eval("location.search"), `?woche=${y23[0]}`);
  assert.ok(y23.every((w) => w.startsWith("2023-")));
  // other period types hide the year select again
  await page.click("#period-type [data-type=lp]");
  assert.equal(await page.eval("document.querySelector('#period-year').hidden"), true);
}));

test("Sitzungswoche: blättern und Fraktionsfilter", { skip, timeout: 40000 }, () => withPage({}, async (page) => {
  await page.goto(`${server.url}?woche=2026-48`, READY);
  const big = (i) => page.eval(`+document.querySelectorAll('#week-cards .big')[${i}].firstChild.textContent.replace(/\\./g, '')`);
  const [hours, reden] = [await big(0), await big(1)];
  await page.eval(pick("#faction", "2"));
  assert.equal(await big(0), hours, "Sitzungszeit bleibt das ganze Plenum");
  assert.ok(await big(1) < reden, "Reden nur der Fraktion");
  assert.match(await page.eval("document.querySelector('#week-cards').textContent"), /Reden der Fraktion/);
  await page.eval(pick("#faction", "-1"));
  await page.click("#week-nav a[rel=prev]");
  await page.until("location.search !== '?woche=2026-48'");
  assert.ok(await page.eval("location.search < '?woche=2026-48'"), "Vorwoche");
  await page.back();
  await page.until("location.search === '?woche=2026-48'");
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
