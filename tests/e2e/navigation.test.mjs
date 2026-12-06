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
