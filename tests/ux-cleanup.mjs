/*
 * The cleanup across the office pages and the gun:
 *  - every table has a filter box and a sort, and keeps them through a redraw
 *  - the dashboard is the live floor; second counts, adjustments and reports
 *    are Inventory Control's, and an old link there is sent on
 *  - Needs you now across the top of the dashboard
 *  - Settings grouped: Count rules (with one Get ready list), Connections, Site
 *  - Reports opens on the Pallet report, with a menu along the top
 *  - cycle counts: fill the box, send a list again, its accuracy
 *  - the gun keeps its now-and-then buttons behind More
 *  - every login's practice is a card on the Testing Suite
 */
import { chromium } from 'playwright-core';
import { signIn, more, offered } from './helpers.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];
const check = (s, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const clean = (t) => (t || '').replace(/\s+/g, ' ').trim();
const hdr = { 'content-type': 'application/json' };
const j = (r) => r.json();
const { token } = await j(await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'changeme' }) }));
const A = { ...hdr, authorization: 'Bearer ' + token };
const CSV = { authorization: 'Bearer ' + token, 'content-type': 'text/csv' };
const post = (p, b = {}) => fetch(BASE + p, { method: 'POST', headers: A, body: JSON.stringify(b) }).then(j);
const get = (p) => fetch(BASE + p, { headers: A }).then(j);

/* ---------------- a full count with something to show ---------------- */
const full = await post('/api/admin/sessions', { name: 'UX full' });
await fetch(`${BASE}/api/admin/sessions/${full.id}/master?kind=bins`, { method: 'POST', headers: CSV, body: 'Bin Location\nF01A001\nF01A002\nF01B001\nF01B002\nF02A001\nF02A002\nF03A001\n' });
await fetch(`${BASE}/api/admin/sessions/${full.id}/master?kind=pallets`, { method: 'POST', headers: CSV,
  body: 'Pallet ID,SKU,Description,UOM,Qty,Location\nUX1,S1,Peas,CS,40,F01A001\nUX2,S2,Corn,CS,10,F01A002\nUX3,S3,Beans,CS,25,F01B001\n' });
await post('/api/admin/default-session', { sessionId: full.id });
const dev = await post('/api/admin/devices', { name: 'UX-GUN' });
const dtok = (await j(await fetch(`${BASE}/api/devices/${dev.uid}`, { method: 'POST' }))).token;
const D = { ...hdr, authorization: 'Device ' + dtok };
let n = 0;
const send = (sid, rows) => fetch(`${BASE}/api/sessions/${sid}/counts`, { method: 'POST', headers: D,
  body: JSON.stringify(rows.map((r) => ({ clientId: `ux-${++n}`, team: '1', deviceId: 'UX-GUN', employees: ['E1001'], ...r }))) }).then(j);
await send(full.id, [{ palletId: 'UX1', qty: 30, location: 'F01A001' }, { palletId: 'UX2', qty: 10, location: 'F01A002' }]);

/* ---------------- Needs you now ---------------- */
const needs = await get(`/api/admin/sessions/${full.id}/needs`);
check('Needs you now: a second count nobody has picked up is on it, with the place it is dealt with',
  needs.items.some((x) => x.key === 'recounts' && x.goto.page === '/inventory' && x.goto.sub === 'second'), JSON.stringify(needs.items.map((x) => x.key)));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());

await page.goto(`${BASE}/admin#progress`);
await signIn(page);
await page.waitForSelector('#needsStrip:not([hidden])', { timeout: 15000 }).catch(() => {});
check('The dashboard shows Needs you now across the top', /Needs you now/.test(clean(await page.textContent('#needsStrip'))) && /second count/.test(clean(await page.textContent('#needsStrip'))),
  clean(await page.textContent('#needsStrip')));
const dashTabs = await page.$$eval('#subTabs button', (b) => b.map((x) => x.firstChild.textContent.trim()));
check('The dashboard is the live floor: Progress, Map, Team plan, Alerts & messages — no reconciling tabs', dashTabs.join('|') === 'Progress|Map|Team plan|Alerts & messages', dashTabs.join('|'));
await page.click('#needsStrip [data-need="recounts"]');
await page.waitForURL(/\/inventory/, { timeout: 10000 }).catch(() => {});
await page.waitForTimeout(1200);
check('…and an item is a button to where it is dealt with: Inventory Control → Second counts',
  /\/inventory/.test(page.url()) && await page.$eval('[data-sub="second"]', (el) => el.classList.contains('active')), page.url());

await page.goto('about:blank'); await page.goto(`${BASE}/admin#reports`); await page.waitForTimeout(1500);
check('An old link to the dashboard\'s reports is sent on to Inventory Control', /\/inventory#reports/.test(page.url()), page.url());
const firstCard = await page.$eval('[data-sub="reports"] .card', (c) => c.id);
check('Reports opens on the Pallet report, with a menu of the reports along the top',
  firstCard === 'palletCard' && (await page.$$('#reportMenu a')).length >= 8, `${firstCard} · ${(await page.$$('#reportMenu a')).length} links`);
await page.click('#reportMenu a[data-card="sheetsCard"]'); await page.waitForTimeout(800);
check('…a menu link opens its card without leaving the tab', /#reports$/.test(page.url()) && !(await page.$eval('#sheetsCard', (c) => c.classList.contains('folded'))), page.url());

/* ---------------- filter and sort, on every table ---------------- */
await page.goto('about:blank'); await page.goto(`${BASE}/settings#lists`); await page.waitForTimeout(1800);
await page.selectOption('#fSessionPick', String(full.id)).catch(() => {}); await page.waitForTimeout(1500);
const aisleBar = await page.$('#aisleTable');
const barThere = aisleBar && await page.evaluate((t) => { const s = t.closest('.scroll') || t; const b = s.previousElementSibling; return !!(b && b.classList.contains('table-tools')); }, aisleBar);
check('Every table has a filter box above it', barThere && (await page.$$('.table-tools input[type=search]')).length >= 1);
const before = await page.$$eval('#aisleTable tbody tr:not(.tools-hidden)', (r) => r.length);
const bar = await page.evaluateHandle(() => (document.querySelector('#aisleTable').closest('.scroll') || document.querySelector('#aisleTable')).previousElementSibling);
await (await bar.asElement().$('input[type=search]')).fill('zzz-nothing');
await page.waitForTimeout(300);
const after = await page.$$eval('#aisleTable tbody tr:not(.tools-hidden)', (r) => r.length);
check('…which hides the rows that do not match, and says so', before >= 1 && after === 0 && /Nothing matches/.test(clean(await bar.asElement().textContent())), `${before} → ${after}`);
await (await bar.asElement().$('button')).click(); await page.waitForTimeout(300);
check('…and Clear brings them back', (await page.$$eval('#aisleTable tbody tr:not(.tools-hidden)', (r) => r.length)) === before);

await post('/api/admin/sessions', { name: 'Another full count' });
await page.goto('about:blank'); await page.goto(`${BASE}/full#counts`); await page.waitForTimeout(1800);
const names = async () => page.$$eval('#fcTable tbody tr', (r) => r.map((x) => x.cells[0].textContent.trim()));
await page.click('#fcTable thead th:first-child'); await page.waitForTimeout(300);
const asc = await names();
await page.click('#fcTable thead th:first-child'); await page.waitForTimeout(300);
const desc = await names();
check('A click on a heading sorts by it, up then down', asc.length >= 2 && JSON.stringify(asc) === JSON.stringify([...asc].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))) && JSON.stringify(desc) === JSON.stringify([...asc].reverse()),
  `${asc.join(',')} / ${desc.join(',')}`);
const sortPick = await page.evaluate(() => { const b = (document.querySelector('#fcTable').closest('.scroll') || document.querySelector('#fcTable')).previousElementSibling; const sels = b.querySelectorAll('select'); return sels[1] ? sels[1].value : ''; });
check('…and the Sort picker follows it', sortPick === '0:desc', sortPick);
await page.reload(); await page.waitForTimeout(1800);
check('The sort stays put after the page reloads', JSON.stringify(await names()) === JSON.stringify(desc));
/* kept per person on this computer: a new tab tomorrow has it, another login does not */
const kept = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('tbl:')).map((k) => [k, localStorage.getItem(k)])));
const tab2 = await browser.newPage({ viewport: { width: 1440, height: 950 } });     // a fresh window: nothing in its session
await tab2.goto(`${BASE}/full#counts`);
await tab2.evaluate((d) => { for (const [k, v] of Object.entries(d)) localStorage.setItem(k, v); }, kept);
await signIn(tab2); await tab2.waitForTimeout(1500);
const names2 = await tab2.$$eval('#fcTable tbody tr', (r) => r.map((x) => x.cells[0].textContent.trim()));
check('…and in a new tab, signed in again: the table as it was left', JSON.stringify(names2) === JSON.stringify(desc), names2.join(','));
await tab2.close();
await post('/api/admin/users', { username: 'UX-OTHER', name: 'Other Person', password: 'other-pass-1', mustChange: false, profile: 'admin' });
const other = await browser.newPage({ viewport: { width: 1440, height: 950 } });
await other.goto(`${BASE}/full#counts`);
await other.evaluate((d) => { for (const [k, v] of Object.entries(d)) localStorage.setItem(k, v); }, kept);
await signIn(other, { user: 'UX-OTHER', password: 'other-pass-1' }); await other.waitForTimeout(1500);
const otherSort = await other.evaluate(() => { const b = (document.querySelector('#fcTable').closest('.scroll') || document.querySelector('#fcTable')).previousElementSibling; const sels = b.querySelectorAll('select'); return sels[1] ? sels[1].value : ''; });
check('…while another login on the same computer has its own', otherSort === '', otherSort);
await other.close();

/* ---------------- Full Counts: no Set-up tab; Get ready ---------------- */
const fullTabs = await page.$$eval('#subTabs button', (b) => b.map((x) => x.firstChild.textContent.trim()));
check('Full Counts: Counts and New count — the set-up list is the Get ready list on Settings now', fullTabs.join('|') === 'Counts|New count' && (await page.$$('#fcTable button:has-text("Get ready")')).length >= 1, fullTabs.join('|'));
check('…and New count can take the bin list and the report with it', !!(await page.$('#fNewBins')) && !!(await page.$('#fNewPallets')));

/* ---------------- Settings, grouped ---------------- */
await page.goto('about:blank'); await page.goto(`${BASE}/settings#start`); await page.waitForTimeout(1800);
const setTabs = await page.$$eval('#subTabs button', (b) => b.map((x) => x.firstChild.textContent.trim()));
check('Settings: Count rules · Lists & racking · Scanners · Connections · Backups & log · Logins & access · Site',
  setTabs.join('|') === 'Count rules|Lists & racking|Scanners|Connections|Backups & log|Logins & access|Site', setTabs.join('|'));
check('Count rules holds the Get ready list, this count, how it runs, its hours and the quiet-team alert',
  await page.$eval('[data-sub="start"]', (el) => ['countdayCard', 'sessionCard', 'countGunCard', 'clockCard', 'idleCard'].every((id) => !!el.querySelector('#' + id))));
check('…one Get ready list, with the site settings check folded into it; no second checklist, no Start a new count',
  !!(await page.$('#countdayCard #readyCard')) && !(await page.$('#startSteps')) && !(await page.$('#fNewMode')));
check('Scanners is for every count: the devices, what they offer, the screen, the test book',
  await page.$eval('[data-sub="gun"]', (el) => ['devicesCard', 'offersCard', 'layoutCard', 'bookCard'].every((id) => !!el.querySelector('#' + id)) && !el.querySelector('#countGunCard')));
check('Teams has no second counting-plan upload (it is on the Team plan)', !(await (async () => { const p = await browser.newPage(); await p.goto(`${BASE}/teams`); await p.waitForTimeout(800); const has = !!(await p.$('#planCard')); await p.close(); return has; })()));

/* ---------------- cycle counts: fill, again, accuracy ---------------- */
const cyc = await post('/api/admin/sessions', { name: 'UX cycle', mode: 'cycle' });
await fetch(`${BASE}/api/admin/sessions/${cyc.id}/master?kind=bins`, { method: 'POST', headers: CSV, body: 'Bin Location\nF02A001\nF02A002\nF02A003\nF03A001\n' });
await fetch(`${BASE}/api/admin/sessions/${cyc.id}/master?kind=pallets`, { method: 'POST', headers: CSV,
  body: 'Pallet ID,SKU,Description,UOM,Qty,Location\nCY1,S1,Peas,CS,40,F02A001\nCY2,S2,Corn,CS,10,F02A002\n' });
const stale = await get(`/api/admin/sessions/${cyc.id}/cycle/suggest?by=stale&days=30&limit=10`);
check('Fill from: the bins never counted, in bin order', stale.bins.join(',') === 'F02A001,F02A002,F02A003,F03A001', stale.bins.join(','));
const inAisle = await get(`/api/admin/sessions/${cyc.id}/cycle/suggest?by=stale&days=30&aisle=F03`);
check('…narrowed to one aisle', inAisle.bins.join(',') === 'F03A001', inAisle.bins.join(','));
const list = await post(`/api/admin/sessions/${cyc.id}/cycle/lists`, { text: 'F02A001 F02A002', name: 'UX list' });
const tasks = (await j(await fetch(`${BASE}/api/sessions/${cyc.id}/recounts?team=E1`, { headers: D }))).tasks;
for (const t of tasks) {
  await fetch(`${BASE}/api/sessions/${cyc.id}/recounts/${t.id}/take`, { method: 'POST', headers: D, body: JSON.stringify({ team: 'E1' }) });
  await send(cyc.id, [{ team: 'E1', employees: ['E1'], palletId: t.bin === 'F02A001' ? 'CY1' : 'CY2', qty: t.bin === 'F02A001' ? 40 : 7, location: t.bin, recountId: t.id }]);
  await fetch(`${BASE}/api/sessions/${cyc.id}/recounts/${t.id}/done`, { method: 'POST', headers: D, body: JSON.stringify({ team: 'E1' }) });
}
const acc = await get(`/api/admin/sessions/${cyc.id}/cycle/accuracy`);
check('Accuracy: one list, one of its two bins matched the report — 50%', acc.lists.length === 1 && acc.lists[0].done === 2 && acc.lists[0].clean === 1 && acc.lists[0].pct === 50, JSON.stringify(acc.lists));
const differ = await get(`/api/admin/sessions/${cyc.id}/cycle/suggest?by=differ`);
check('Fill from: the bins that differed last time', differ.bins.join(',') === 'F02A002', differ.bins.join(','));
check('…and the stale fill leaves out bins counted just now', !(await get(`/api/admin/sessions/${cyc.id}/cycle/suggest?by=stale&days=30`)).bins.includes('F02A001'));
const again = await post(`/api/admin/sessions/${cyc.id}/cycle/batches/${list.batch.id}/again`, { only: 'differ' });
check('Send the differences again: a new list of only the bin that did not match', again.created === 1 && /again/.test(again.batch.name), `${again.created} · ${again.batch && again.batch.name}`);
await page.goto('about:blank'); await page.goto(`${BASE}/cycle#results`); await page.waitForTimeout(1500);
await page.evaluate((id) => window.appApi.pickSession && window.appApi.pickSession(id), cyc.id); await page.waitForTimeout(1800);
check('Results shows the Accuracy card, a bar per list', !(await page.$eval('#accuracyCard', (c) => c.hidden)) && (await page.$$('#accuracyChart .acc-col')).length >= 1);
await page.evaluate(() => window.appApi.showSub('today')); await page.waitForTimeout(600);
check('Each list has Send again', (await page.$$('#batchTable button:has-text("Send again")')).length >= 2);
await page.selectOption('#fFillBy', 'stale'); await page.fill('#fFillDays', '30'); await page.click('#btnFill'); await page.waitForTimeout(800);
check('Fill puts the bins in the box', /F02A003/.test(await page.inputValue('#fListBins')) && /F03A001/.test(await page.inputValue('#fListBins')), clean(await page.inputValue('#fListBins')));

/* ---------------- every login's practice on the Testing Suite ---------------- */
await page.goto('about:blank'); await page.goto(`${BASE}/practice`); await page.waitForTimeout(2500);
check('Practice data: the old address lands on the Testing Suite, and its card is there for an admin',
  /\/testing/.test(page.url()) && !(await page.$eval('#practiceDataCard', (c) => c.hidden)), page.url());
check('…and the sidebar has no Practice data entry', !(await page.$$eval('#navTabs a', (a) => a.map((x) => x.getAttribute('href')))).includes('/practice'));

/* ---------------- the gun: More ---------------- */
const gun = await browser.newPage({ viewport: { width: 480, height: 900 } });
gun.on('pageerror', (e) => errors.push('gun: ' + e.message));
await gun.goto(`${BASE}/?d=${dev.uid}`); await gun.waitForTimeout(1500);
await gun.fill('#fTeam', '3'); await gun.press('#fTeam', 'Enter');
await gun.fill('#fEmployee', 'E1001'); await gun.press('#fEmployee', 'Enter');
await gun.click('#btnStart'); await gun.waitForSelector('#scrScan.active, #scrAssign.active', { timeout: 60000 }); await gun.waitForTimeout(400);
if (await gun.isVisible('#scrAssign.active')) { await gun.click('#btnCount'); await gun.waitForSelector('#scrScan.active'); await gun.waitForTimeout(400); }
check('Gun: History and Report a problem are behind More, not on the counting screen',
  await gun.isVisible('#btnMore') && !(await gun.isVisible('#btnHistory')) && !(await gun.isVisible('#btnIssue')) && await gun.isVisible('#btnSos'));
await gun.click('#btnMore'); await gun.waitForTimeout(200);
check('…More opens them', await gun.isVisible('#btnHistory') && await gun.isVisible('#btnIssue') && /Less/.test(await gun.textContent('#btnMore')));
await gun.click('#btnHistory'); await gun.waitForSelector('#scrHistory.active');
await gun.click('#btnHistoryBack'); await gun.waitForSelector('#scrScan.active');
check('…and closes again once one is pressed', await gun.$eval('#moreBox', (b) => b.hidden));
await more(gun, '#btnIssue'); await gun.waitForTimeout(300);
check('…the test helper reaches a button behind it', await gun.isVisible('#scrIssue.active'));

check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
