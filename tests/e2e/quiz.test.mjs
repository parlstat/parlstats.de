// Holiday quiz (web/quiz/): play it through as a reader, on desktop and phone.
// Run: node --test tests/e2e/   (part of make test-e2e); skipped without a headless Chromium.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { launch, serve, findBrowser } from "./cdp.mjs";
import { readFileSync } from "node:fs";

const WEB = join(dirname(fileURLToPath(import.meta.url)), "../../web");
const skip = findBrowser() ? false : "kein Headless-Chromium gefunden (CHROME_BIN setzen)";
const { encodeScore } = await import(`data:text/javascript;base64,${Buffer.from(readFileSync(join(WEB, "js/quiz-questions.js"))).toString("base64")}`);
let server;
before(async () => { if (!skip) server = await serve(WEB); });
after(() => server?.close());

const shown = (id) => `!document.querySelector('${id}').hidden`;
const text = (sel) => `document.querySelector('${sel}').textContent`;

async function play(page, guess) {
  await page.click("#quiz-start");
  for (let i = 0; i < 7; i++) {
    assert.equal(await page.eval(text("#q-door")), `Türchen ${i + 1} von 7`);
    assert.equal(await page.eval("document.querySelector('#q-submit').disabled"), true, "ohne Schätzung kein Abgeben");
    await guess(i);
    assert.equal(await page.eval("document.querySelector('#q-submit').disabled"), false);
    await page.click("#q-submit");
    await page.until(shown("#q-reveal"));
    assert.match(await page.eval(text("#r-points")), /^\d+ \/ 10$/);
    await page.click("#q-next");
  }
  await page.until(shown("#quiz-result"));
  return Number(await page.eval(text("#res-total")));
}

for (const mobile of [false, true]) {
  test(`Quiz durchspielen (${mobile ? "Handy" : "Desktop"})`, { skip, timeout: 60000 }, async () => {
    const page = await launch(mobile ? { width: 390, height: 844, mobile: true } : {});
    try {
      await page.goto(`${server.url}quiz/`, shown("#quiz-intro"));
      assert.equal(await page.eval(shown("#challenge")), false);
      // the slider: every question gets its own position
      const total = await play(page, (i) => page.eval(`(() => { const r = document.querySelector('#q-range');
        r.value = ${100 + i * 80}; r.dispatchEvent(new Event('input')); })()`));
      assert.ok(total >= 0 && total <= 70);
      assert.equal(await page.eval("document.querySelectorAll('#res-rows tr').length"), 7);
      assert.equal(await page.eval("document.querySelectorAll('#baubles-end li').length"), 7);
      // nothing is stored in the browser
      assert.equal(await page.eval("localStorage.length + sessionStorage.length"), 0);
      assert.equal(await page.eval("document.cookie"), "");
      assert.deepEqual(page.errors, [], "JavaScript-Fehler");
    } finally { await page.close(); }
  });
}

test("Richtige Antworten eintippen ergibt alle Punkte, geteilter Link fordert heraus", { skip, timeout: 60000 }, async () => {
  const page = await launch({});
  try {
    await page.goto(`${server.url}quiz/#${encodeScore(62)}`, shown("#quiz-intro"));
    assert.match(await page.eval(text("#challenge")), /62 von 70 Punkten/);
    // a first round reveals the answers (result table); typing them in the second round scores all points
    await play(page, () => page.eval(`(() => { const i = document.querySelector('#q-input');
      i.value = '1'; i.dispatchEvent(new Event('input')); })()`));
    const answers = await page.eval("[...document.querySelectorAll('#res-rows tr td:nth-child(3)')].map((td) => td.textContent)");
    await page.click("#res-again");
    const total = await play(page, (i) => page.eval(`(() => { const el = document.querySelector('#q-input');
      el.value = ${JSON.stringify(answers)}[${i}]; el.dispatchEvent(new Event('input')); })()`));
    assert.equal(total, 70);
    assert.match(await page.eval("document.querySelector('#res-link').value"), new RegExp(`/quiz/#${encodeScore(70)}$`));
    assert.match(await page.eval(text("#res-text")), /62 Punkte geschlagen/);
    assert.deepEqual(page.errors, [], "JavaScript-Fehler");
  } finally { await page.close(); }
});

test("Ungültige Herausforderung im Link wird ignoriert", { skip, timeout: 30000 }, async () => {
  const page = await launch({});
  try {
    for (const p of [encodeScore(71), "62", "abcd", encodeScore(62).slice(0, 3) + "q", "<b>"]) {
      await page.goto("about:blank");
      await page.goto(`${server.url}quiz/#${encodeURIComponent(p)}`, shown("#quiz-intro"));
      assert.equal(await page.eval(shown("#challenge")), false, p);
    }
  } finally { await page.close(); }
});
