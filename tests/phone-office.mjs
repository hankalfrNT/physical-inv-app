/*
 * The office pages on a phone.
 *
 *  - no page is wider than the phone: a wide table scrolls sideways inside
 *    its own card, the page itself does not
 *  - a page starts right under the bar, with no empty band above it
 *  - the sub-tabs stay one row that swipes
 *  - a pop-up fits the screen
 */
import { chromium } from 'playwright-core';
import { signIn } from './helpers.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];
const check = (s, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const hdr = { 'content-type': 'application/json' };
const j = (r) => r.json();
const { token } = await j(await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'changeme' }) }));
const A = { ...hdr, authorization: 'Bearer ' + token };
const post = (p, b = {}) => fetch(BASE + p, { method: 'POST', headers: A, body: JSON.stringify(b) });

/* a cycle program with a long list, so its tables have something wide in them */
const cyc = await j(await post('/api/admin/sessions', { name: 'Phone cycle', mode: 'cycle' }));
const rows = Array.from({ length: 12 }, (_, i) => `PH${i},SKU-${i},A rather long description of a product number ${i},CS,${10 + i},F10A0${String(i).padStart(2, '0')}`);
await fetch(`${BASE}/api/admin/sessions/${cyc.id}/master?kind=pallets`, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'text/csv' },
  body: 'Pallet ID,SKU,Description,UOM,Qty,Location\n' + rows.join('\n') + '\n' });
await post(`/api/admin/sessions/${cyc.id}/cycle/lists`, { text: rows.map((r) => r.split(',').pop()).join(' '), name: 'A list with a long name for a phone' });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`${BASE}/admin`);
await signIn(page);
await page.evaluate((id) => window.appApi.pickSession && window.appApi.pickSession(id), cyc.id);
await page.waitForTimeout(600);

const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
for (const pg of ['admin', 'inventory', 'cycle', 'full', 'teams', 'settings', 'crew', 'missing', 'front']) {
  await page.goto(`${BASE}/${pg}`); await page.waitForTimeout(900);
  const over = await wide();
  check(`/${pg}: no wider than the phone`, over <= 1, `${over}px too wide`);
}

await page.goto(`${BASE}/cycle#today`); await page.waitForTimeout(1200);
const gap = await page.evaluate(() => {
  const bar = document.querySelector('.side').getBoundingClientRect();
  const h1 = document.querySelector('.topbar h1').getBoundingClientRect();
  return Math.round(h1.top - bar.bottom);
});
check('A page starts right under the bar', gap < 40, `${gap}px between`);
const t = await page.evaluate(() => {
  const tb = [...document.querySelectorAll('.card table')].find((x) => x.offsetParent && x.scrollWidth > x.clientWidth);
  return tb ? { scrolls: getComputedStyle(tb).overflowX, fits: tb.getBoundingClientRect().right <= innerWidth + 1 } : null;
});
check('A wide table scrolls inside its card', t && t.scrolls === 'auto' && t.fits, JSON.stringify(t));
const tabs = await page.evaluate(() => { const s = document.querySelector('.subtabs'); const b = [...s.querySelectorAll('button')].filter((x) => x.offsetParent);
  return { tops: new Set(b.map((x) => Math.round(x.getBoundingClientRect().top))).size, wrap: getComputedStyle(s).flexWrap }; });
check('The sub-tabs are one row', tabs.tops === 1 && tabs.wrap === 'nowrap', JSON.stringify(tabs));

await page.evaluate(() => window.appApi.showSub('results')); await page.waitForTimeout(500);
await page.fill('#fHistBin', 'F10A001'); await page.press('#fHistBin', 'Enter'); await page.waitForTimeout(700);
const box = await page.evaluate(() => { const r = document.querySelector('#histModal .modal-box').getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right) }; });
check('A pop-up fits the screen', box.l >= 0 && box.r <= 390, JSON.stringify(box));
await page.screenshot({ path: new URL('./screenshots/phone-office-cycle.png', import.meta.url).pathname });

check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
