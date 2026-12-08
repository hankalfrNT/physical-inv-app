/*
 * Shorter fixed waits, for the test run.
 *
 * The suites pause with page.waitForTimeout(ms) after a click or a scan, for
 * the page to fetch and redraw - over a thousand of them, most longer than the
 * page needs. Loaded before a suite (node --import), this makes each pause end
 * as soon as the page has settled:
 *
 *   - no request of its own still on the way (fetch or XHR),
 *   - nothing drawn in the last 100 ms,
 *   - and no timer of its own due to fire before the pause would have ended -
 *     a debounce, an autosave, a poll every few seconds. Waiting for one of
 *     those is what a pause is for, so it is waited for in full.
 *
 * A pause never ends before 120 ms, nor after the time it asked for. A suite
 * that fails with this on is run again on its own without it (run-all.mjs), so
 * a race it loses here cannot fail the run.
 */
import { chromium } from 'playwright-core';

const FLOOR_MS = 120;
const QUIET_MS = 100;
const STEP_MS = 40;

/* In every page: what is in flight, when the page last changed, what is scheduled. */
function watcher() {
  if (window.__settle) return;
  let inflight = 0;
  let lastChange = performance.now();
  const timers = new Map();          // id -> when it fires (performance.now() time), or [period] for intervals
  const st = window.setTimeout, ct = window.clearTimeout, si = window.setInterval, ci = window.clearInterval;
  window.setTimeout = function (fn, ms, ...rest) {
    const delay = Number(ms) || 0;
    let id;
    const wrapped = typeof fn === 'function' ? function () { timers.delete(id); return fn.apply(this, arguments); } : fn;
    id = st.call(window, wrapped, delay, ...rest);
    timers.set(id, { at: performance.now() + delay });
    return id;
  };
  window.clearTimeout = function (id) { timers.delete(id); return ct.call(window, id); };
  /* The pages' own tickers redraw a clock or keep the scan box focused, every
     second or less, whatever the test is waiting for - not something to wait on. */
  const TICKERS = new Set(['tickClocks', 'tickClock', 'armState', 'coach']);
  window.setInterval = function (fn, ms, ...rest) {
    const every = Math.max(1, Number(ms) || 0);
    if (typeof fn === 'function' && TICKERS.has(fn.name)) return si.call(window, fn, every, ...rest);
    const t = { at: performance.now() + every, every };
    const wrapped = typeof fn === 'function' ? function () { t.at = performance.now() + every; return fn.apply(this, arguments); } : fn;
    const id = si.call(window, wrapped, every, ...rest);
    timers.set(id, t);
    return id;
  };
  window.clearInterval = function (id) { timers.delete(id); return ci.call(window, id); };
  const f = window.fetch;
  if (f) window.fetch = function () { inflight++; return f.apply(this, arguments).finally(() => { inflight--; lastChange = performance.now(); }); };
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function () {
    inflight++;
    this.addEventListener('loadend', () => { inflight--; lastChange = performance.now(); }, { once: true });
    return send.apply(this, arguments);
  };
  const watch = () => new MutationObserver(() => { lastChange = performance.now(); })
    .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch); else watch();
  /* settled, for a pause that has `left` ms to run? */
  window.__settleWhy = (left) => {
    const now = performance.now();
    return { inflight, sinceChange: Math.round(now - lastChange), due: [...timers.values()].filter((t) => t.at <= now + left).map((t) => (t.every ? `every ${t.every}` : `in ${Math.round(t.at - now)}`)) };
  };
  window.__settle = (left) => {
    const now = performance.now();
    if (inflight > 0 || now - lastChange < 100) return false;
    for (const t of timers.values()) if (t.at <= now + left) return false;
    return true;
  };
}

function patch(page) {
  const proto = Object.getPrototypeOf(page);
  if (proto.__fastWaits) return;
  proto.__fastWaits = true;
  const plain = proto.waitForTimeout;
  proto.waitForTimeout = async function (ms) {
    const want = Number(ms) || 0;
    if (want <= FLOOR_MS + QUIET_MS) return plain.call(this, want);
    const start = Date.now();
    await plain.call(this, FLOOR_MS);
    for (;;) {
      const left = want - (Date.now() - start);
      if (left <= 0) return;
      let quiet = false;
      try { quiet = await this.evaluate((l) => (window.__settle ? window.__settle(l) : false), left); } catch { quiet = false; }
      if (quiet) return;
      await plain.call(this, Math.min(STEP_MS, left));
    }
  };
}

/* Every page the suites open goes through a context; watch them all. */
async function wrapContext(ctx) {
  if (!ctx || ctx.__fastWaits) return ctx;
  ctx.__fastWaits = true;
  await ctx.addInitScript(watcher).catch(() => {});
  for (const p of ctx.pages()) patch(p);
  ctx.on('page', patch);
  const newPage = ctx.newPage.bind(ctx);
  ctx.newPage = async (...a) => { const p = await newPage(...a); patch(p); return p; };
  return ctx;
}
function wrapBrowser(b) {
  const newContext = b.newContext.bind(b);
  b.newContext = async (...a) => wrapContext(await newContext(...a));
  const newPage = b.newPage.bind(b);
  b.newPage = async (...a) => {
    const p = await newPage(...a);
    await wrapContext(p.context());
    patch(p);
    return p;
  };
  return b;
}
const launch = chromium.launch.bind(chromium);
chromium.launch = async (...a) => wrapBrowser(await launch(...a));
const persistent = chromium.launchPersistentContext.bind(chromium);
chromium.launchPersistentContext = async (...a) => wrapContext(await persistent(...a));
