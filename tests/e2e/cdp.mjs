// cdp.mjs — tiny Chrome DevTools Protocol driver for the navigation tests (no npm packages).
// Starts headless Chromium (CHROME_BIN or Playwright's chrome-headless-shell) and a static server.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

export function findBrowser() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const base = join(homedir(), ".cache/ms-playwright");
  if (!existsSync(base)) return null;
  const dir = readdirSync(base).filter((d) => d.startsWith("chromium_headless_shell-")).sort().pop();
  const bin = dir && join(base, dir, "chrome-headless-shell-linux64/chrome-headless-shell");
  return bin && existsSync(bin) ? bin : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => {
  const s = createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// static server for a directory (python3 -m http.server, as in the other tests)
export async function serve(dir) {
  const port = await freePort();
  const proc = spawn("python3", ["-m", "http.server", String(port), "-b", "127.0.0.1", "-d", dir], { stdio: "ignore" });
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 50; i++) {
    try { await fetch(url); break; } catch { await sleep(100); }
  }
  return { url, close: () => proc.kill() };
}

export async function launch({ width = 1280, height = 900, mobile = false } = {}) {
  const port = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "parlstats-cdp-"));
  const proc = spawn(findBrowser(), ["--headless", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`, "--host-resolver-rules=MAP gc.zgo.at ~NOTFOUND", "about:blank"], { stdio: "ignore" });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); }
    catch { await sleep(100); }
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map(), errors = [], waiters = [];
  ws.addEventListener("message", (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
    if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description ?? "exception");
    if (d.method === "Page.loadEventFired") waiters.splice(0).forEach((w) => w());
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const i = ++id;
    pending.set(i, (d) => (d.error ? reject(new Error(`${method}: ${d.error.message}`)) : resolve(d.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });

  const page = {
    errors,
    /** evaluate an expression (awaits promises), return its JSON value */
    async eval(expr) {
      const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`eval failed: ${expr}\n${r.exceptionDetails.exception?.description}`);
      return r.result.value;
    },
    /** wait until the expression is truthy */
    async until(expr, timeout = 10000) {
      const t0 = Date.now();
      for (;;) {
        if (await page.eval(`!!(${expr})`)) return;
        if (Date.now() - t0 > timeout) throw new Error(`timeout waiting for: ${expr}`);
        await sleep(50);
      }
    },
    async goto(url, ready = "document.readyState === 'complete'") {
      const loaded = new Promise((r) => waiters.push(r));
      const nav = await send("Page.navigate", { url });
      if (nav.loaderId) await loaded;          // no loaderId: same-document navigation (only the #hash changed)
      else waiters.length = 0;
      await page.until(ready);
    },
    /** a real mouse click at the centre of the element (or at x/y), so default actions run as for a user;
     *  the page is scrolled only if the element is not visible, like a reader would */
    async click(selector, { x, y } = {}) {
      if (selector) {
        const r = await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)});
          let b = el.getBoundingClientRect();
          if (b.top < 0 || b.bottom > innerHeight) { el.scrollIntoView({ block: "center" }); b = el.getBoundingClientRect(); }
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
        ({ x, y } = r);
      }
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      }
      await sleep(150);
    },
    async key(key, code = key, keyCode = 0) {
      for (const type of ["rawKeyDown", "keyUp"]) {
        await send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
      }
      await sleep(150);
    },
    /** PNG of the viewport (for looking at a layout while developing) */
    async screenshot(path) {
      const r = await send("Page.captureScreenshot", { format: "png" });
      writeFileSync(path, Buffer.from(r.data, "base64"));
    },
    async back() { await page.eval("history.back()"); await sleep(400); },
    async close() { ws.close(); proc.kill(); await sleep(100); rmSync(profile, { recursive: true, force: true }); },
  };
  return page;
}
