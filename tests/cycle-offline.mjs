/*
 * A cycle list counted with no signal from start to finish.
 *
 * The gun loads the list at sign-on; with the signal gone it still walks it,
 * bin by bin: the bins it takes, the ones it leaves for someone else, the
 * pallets and the bins finished are all kept on the gun and go up, in order,
 * when the signal is back.
 */
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];
const check = (s, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const clean = (t) => (t || '').replace(/\s+/g, ' ').trim();
const hdr = { 'content-type': 'application/json' };
const j = (r) => r.json();
const { token } = await j(await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'changeme' }) }));
const A = { ...hdr, authorization: 'Bearer ' + token };
const post = (p, b = {}) => fetch(BASE + p, { method: 'POST', headers: A, body: JSON.stringify(b) });
const get = (p) => fetch(BASE + p, { headers: A }).then(j);

const sess = await j(await post('/api/admin/sessions', { name: 'Offline cycle', mode: 'cycle' }));
await post(`/api/admin/sessions/${sess.id}/cycle/lists`, { text: 'H01A001 H01A002 H01A003', name: 'Basement' });
const dev = await j(await post('/api/admin/devices', { name: 'CAVE-01' }));
const L = `/api/admin/sessions/${sess.id}/cycle`;
const bins = async () => Object.fromEntries((await get(`${L}/batches/${(await get(`${L}/batches`)).batches[0].id}/results`)).bins.map((b) => [b.bin, b.status]));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const ctx = await browser.newContext({ viewport: { width: 480, height: 800 } });
const gun = await ctx.newPage();
const errors = [];
gun.on('pageerror', (e) => errors.push(e.message));
gun.on('dialog', (d) => d.accept());
const T = (sel) => gun.textContent(sel).then(clean);
const scan = async (v) => { await gun.fill('#fScan', v); await gun.press('#fScan', 'Enter'); await gun.waitForTimeout(300); };

await gun.goto(`${BASE}/?d=${dev.uid}`);
await gun.waitForSelector('#scrSignon.active'); await gun.waitForTimeout(400);
await gun.click('#btnModeCycle'); await gun.waitForTimeout(300);
await gun.selectOption('#fSession', String(sess.id));
await gun.fill('#fEmployee', 'E9001'); await gun.press('#fEmployee', 'Enter');
await gun.click('#btnStart'); await gun.waitForSelector('#scrAssign.active', { timeout: 90000 });
check('Signed on with a signal: the list is on the gun', (await T('#recountCount')) === '3');
check('My list has Bins still open, with how many', await gun.isVisible('#btnCycleOpen') && (await T('#btnCycleOpen')) === 'Bins still open (3)', await T('#btnCycleOpen'));
await gun.click('#btnCycleOpen'); await gun.waitForSelector('#scrCycleOpen.active');
let openRows = await gun.$$eval('#cycleOpenList .item .top', (r) => r.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
check('…which lists every bin on the list, the first one marked Next', openRows.length === 3 && /^H01A001\s*Next$/.test(openRows[0]) && /^H01A003/.test(openRows[2]), openRows.join(' | '));
await gun.click('#btnCycleOpenBack'); await gun.waitForSelector('#scrAssign.active');

/* the signal goes */
await ctx.setOffline(true);
await gun.waitForTimeout(500);
check('No signal: the gun says it is counting from the list it loaded', /No signal/.test(await T('#assignMsg')) && /Counting from the list loaded at/.test(await T('#assignMsg')), await T('#assignMsg'));
await gun.click('#btnRecounts'); await gun.waitForSelector('#scrScan.active'); await gun.waitForTimeout(300);
check('…and walks it all the same', /^CYCLE COUNT · bin H01A001/.test(await T('#recountBanner')), (await T('#recountBanner')).slice(0, 40));
await scan('H01A001'); await scan('CAVE-P1'); await scan('12');
await gun.click('#btnRecountDone'); await gun.waitForTimeout(600);
check('Next bin with no signal: on to the second bin', /^CYCLE COUNT · bin H01A002/.test(await T('#recountBanner')), (await T('#recountBanner')).slice(0, 40));
await gun.click('#btnRecountSkip'); await gun.waitForTimeout(400);
await gun.click('#btnRecounts'); await gun.waitForTimeout(400);
check('Leave for someone else with no signal: the third bin next', /^CYCLE COUNT · bin H01A003/.test(await T('#recountBanner')), (await T('#recountBanner')).slice(0, 40));
await gun.click('#btnMore'); await gun.click('#btnCycleOpenMore'); await gun.waitForSelector('#scrCycleOpen.active');
openRows = await gun.$$eval('#cycleOpenList .item .top', (r) => r.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));
check('While counting, More → Bins still open: the bin done is gone, the one left for someone else is last', openRows.length === 2 && /^H01A003/.test(openRows[0]) && /^H01A002\s*Left for someone else$/.test(openRows[1]), openRows.join(' | '));
check('…and says how many are left, with no signal too', /^2 bins still to count · 1 done on this scanner/.test(await T('#cycleOpenSum')), await T('#cycleOpenSum'));
await gun.click('#btnCycleOpenBack'); await gun.waitForSelector('#scrScan.active');
check('Back goes to the bin being counted', /^CYCLE COUNT · bin H01A003/.test(await T('#recountBanner')));
await scan('H01A003');
await gun.click('#btnRecountDone'); await gun.waitForTimeout(300);
await gun.click('#btnEmptyYes'); await gun.waitForTimeout(700);
let now = await bins();
check('Nothing has reached the office yet', Object.values(now).every((s) => s === 'open'), JSON.stringify(now));

/* the signal is back */
await ctx.setOffline(false);
await gun.evaluate(() => window.dispatchEvent(new Event('online')));
for (let i = 0; i < 30; i++) { now = await bins(); if (now.H01A001 === 'done' && now.H01A003 === 'done') break; await gun.waitForTimeout(300); }
check('Signal back: the two bins finished go up as done', now.H01A001 === 'done' && now.H01A003 === 'done', JSON.stringify(now));
check('…the one left for someone else is back on the list for anyone', now.H01A002 === 'open', JSON.stringify(now));
const res = await get(`${L}/batches/${(await get(`${L}/batches`)).batches[0].id}/results`);
check('…with the pallet counted in the dark, and the empty bin', res.rows.some((r) => r.bin === 'H01A001' && r.pallet === 'CAVE-P1' && r.qty === 12) && res.rows.some((r) => r.bin === 'H01A003' && r.note === 'Bin empty'),
  JSON.stringify(res.rows.map((r) => [r.bin, r.pallet, r.qty, r.note])));
const by = res.bins.find((b) => b.bin === 'H01A001');
check('…counted by this person, who took the bin while offline', by && by.by === 'E9001', JSON.stringify(by));
check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
