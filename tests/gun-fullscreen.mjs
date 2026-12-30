/*
 * The gun takes the whole screen at sign-on.
 *
 * Installed from a site the browser may open the app "standalone" or
 * "minimal-ui": a status bar, or a browser bar, still over the screen. The gun
 * used to take that as full screen already and ask for nothing. Only an app
 * opened full screen has nothing to ask for; the site's switch can turn it off.
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];
const check = (s, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const hdr = { 'content-type': 'application/json' };
const j = (r) => r.json();
const { token } = await j(await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'changeme' }) }));
const A = { ...hdr, authorization: 'Bearer ' + token };
const post = (p, b = {}) => fetch(BASE + p, { method: 'POST', headers: A, body: JSON.stringify(b) });

await post('/api/admin/people/employees', { badge: 'FS01', name: 'Fay Screen', equipment: [] });
const sess = await j(await post('/api/admin/sessions', { name: 'Full screen cycle', mode: 'cycle' }));
await post(`/api/admin/sessions/${sess.id}/cycle/lists`, { text: 'S01A001 S01A002' });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const errors = [];

/* a gun opened in a display mode, with requestFullscreen counted */
async function signOnAs(mode, name) {
  const dev = await j(await post('/api/admin/devices', { name }));
  const ctx = await browser.newContext({ viewport: { width: 480, height: 800 } });
  await ctx.addInitScript((m) => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q) => (/display-mode/.test(q) ? { matches: q.includes(`display-mode: ${m}`), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : real(q));
    window.__fsAsks = 0;
    Element.prototype.requestFullscreen = function () { window.__fsAsks++; return Promise.resolve(); };
  }, mode);
  const gun = await ctx.newPage();
  gun.on('pageerror', (e) => errors.push(`${mode}: ${e.message}`));
  gun.on('dialog', (d) => d.accept());
  await gun.goto(`${BASE}/?d=${dev.uid}`);
  await gun.waitForSelector('#scrSignon.active'); await gun.waitForTimeout(500);
  await gun.click('#btnModeCycle'); await gun.waitForTimeout(300);
  await gun.selectOption('#fSession', String(sess.id));
  await gun.fill('#fEmployee', 'FS01'); await gun.press('#fEmployee', 'Enter');
  await gun.click('#btnStart'); await gun.waitForSelector('#scrAssign.active', { timeout: 60000 });
  const asks = await gun.evaluate(() => window.__fsAsks);
  await ctx.close();
  return asks;
}

check('In a browser tab, signing on asks for the whole screen', (await signOnAs('browser', 'FS-TAB')) > 0);
check('Installed and opened "standalone" (status bar showing): it still asks', (await signOnAs('standalone', 'FS-STAND')) > 0);
check('Installed and opened "minimal-ui" (a browser bar showing): it still asks', (await signOnAs('minimal-ui', 'FS-MIN')) > 0);
check('Already opened full screen: nothing to ask for', (await signOnAs('fullscreen', 'FS-FULL')) === 0);

/* the sign-on screen of a gun opened a given way, before anyone signs on */
async function signOnScreen(mode, { insecure = false } = {}) {
  const dev = await j(await post('/api/admin/devices', { name: `FS-LOOK-${mode}-${insecure ? 'x' : 's'}` }));
  const ctx = await browser.newContext({ viewport: { width: 480, height: 800 } });
  await ctx.addInitScript(([m, ins]) => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q) => (/display-mode/.test(q) ? { matches: q.includes(`display-mode: ${m}`), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : real(q));
    if (ins) Object.defineProperty(window, 'isSecureContext', { get: () => false });
  }, [mode, insecure]);
  const gun = await ctx.newPage();
  gun.on('pageerror', (e) => errors.push(`${mode}: ${e.message}`));
  await gun.goto(`${BASE}/?d=${dev.uid}`);
  await gun.waitForSelector('#scrSignon.active'); await gun.waitForTimeout(500);
  const out = { button: await gun.isVisible('#btnFullScreen'), insecure: await gun.isVisible('#insecureHint'), display: await gun.evaluate(() => document.documentElement.dataset.display) };
  await ctx.close();
  return out;
}
let look = await signOnScreen('standalone');
check('Installed, a status bar showing: Hide the browser bar is offered there too, and the page says how it was opened', look.button && look.display === 'installed-with-bar' && !look.insecure, JSON.stringify(look));
look = await signOnScreen('standalone', { insecure: true });
check('Installed on a site that is not https: the gun says the address bar stays, and why', look.insecure, JSON.stringify(look));
look = await signOnScreen('fullscreen');
check('Opened full screen: nothing offered', !look.button && !look.insecure && look.display === 'fullscreen', JSON.stringify(look));

// the site's switch: Settings → Scanners → Take the whole screen
const layout = await j(await fetch(`${BASE}/api/admin/scanner-layout`, { headers: A }));
await post('/api/admin/scanner-layout', { ...layout, fullScreen: false });
check('With "Take the whole screen" off, the gun leaves the screen alone', (await signOnAs('standalone', 'FS-OFF')) === 0);
await post('/api/admin/scanner-layout', { ...layout, fullScreen: true });

await browser.close();
console.log('\nerrors:', errors.length ? errors : 'none');
check('No script errors', !errors.length, errors.join(' | '));
console.log(`\n${results.filter(Boolean).length}/${results.length} full-screen checks passed`);
if (results.some((r) => r === false)) process.exitCode = 1;
