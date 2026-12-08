/*
 * Cycle counts, over the weeks.
 *
 *  - repeat misses: a bin whose last two counts on a list both differed - on
 *    Results, and first on the daily list
 *  - the week's summary to Teams: lists, bins, accuracy, the worst aisles, the
 *    repeat misses - sent by itself on its day, or now
 *  - the office sees what a bin held last time (Still open, the office copy of
 *    the walk sheet); the counter's walk sheet does not
 */
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { signIn } from './helpers.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];
const check = (s, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const hdr = { 'content-type': 'application/json' };
const j = (r) => r.json();
const { token } = await j(await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'changeme' }) }));
const A = { ...hdr, authorization: 'Bearer ' + token };
const post = (p, b = {}) => fetch(BASE + p, { method: 'POST', headers: A, body: JSON.stringify(b) });
const get = (p) => fetch(BASE + p, { headers: A }).then(j);

const posted = [];
const hook = createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { try { posted.push(JSON.parse(b)); } catch { /* not json */ } res.end('1'); }); });
await new Promise((r) => hook.listen(0, '127.0.0.1', r));
await post('/api/admin/teams-webhook', { url: `http://127.0.0.1:${hook.address().port}/hook`, on: true });

const cyc = await j(await post('/api/admin/sessions', { name: 'Weeks cycle', mode: 'cycle' }));
const L = `/api/admin/sessions/${cyc.id}/cycle`;
await fetch(`${BASE}/api/admin/sessions/${cyc.id}/master?kind=pallets`, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'text/csv' },
  body: 'Pallet ID,SKU,Description,UOM,Qty,Location\nWP1,S1,Peas,CS,10,G10A001\nWP2,S2,Corn,CS,20,G10A002\nWP3,S3,Beans,CS,5,G11A001\n' });

const dev = await j(await post('/api/admin/devices', { name: 'WEEK-GUN' }));
const D = { ...hdr, authorization: 'Device ' + (await j(await fetch(`${BASE}/api/devices/${dev.uid}`, { method: 'POST' }))).token };
let n = 0;
async function countBin(team, bin, lines) {
  const t = (await fetch(`${BASE}/api/sessions/${cyc.id}/recounts?team=${team}`, { headers: D }).then(j)).tasks.find((x) => x.bin === bin);
  await fetch(`${BASE}/api/sessions/${cyc.id}/recounts/${t.id}/take`, { method: 'POST', headers: D, body: JSON.stringify({ team }) });
  for (const [p, q] of lines) {
    await fetch(`${BASE}/api/sessions/${cyc.id}/counts`, { method: 'POST', headers: D,
      body: JSON.stringify([{ clientId: `wk-${++n}`, team, deviceId: 'WEEK-GUN', employees: [team], palletId: p, qty: q, location: bin, recountId: t.id }]) });
  }
  await fetch(`${BASE}/api/sessions/${cyc.id}/recounts/${t.id}/done`, { method: 'POST', headers: D, body: JSON.stringify({ team }) });
}

/* two lists: G10A002 short both times, G10A001 short once then right */
await post(`${L}/lists`, { text: 'G10A001 G10A002 G11A001', name: 'Monday' });
await countBin('E1', 'G10A001', [['WP1', 9]]);
await countBin('E1', 'G10A002', [['WP2', 18]]);
await countBin('E1', 'G11A001', [['WP3', 5]]);
check('One miss is not a repeat', (await get(`${L}/repeats`)).bins.length === 0);
await post(`${L}/batches/${(await get(`${L}/batches`)).batches[0].id}/again`, { which: 'all' });
await countBin('E2', 'G10A001', [['WP1', 10]]);
await countBin('E2', 'G10A002', [['WP2', 17]]);
await countBin('E2', 'G11A001', [['WP3', 5]]);
const rep = await get(`${L}/repeats`);
check('Missed on the last two lists in a row: a repeat - and only that bin', rep.bins.length === 1 && rep.bins[0].bin === 'G10A002' && rep.bins[0].inARow === 2 && !rep.bins[0].waiting, JSON.stringify(rep.bins));

/* the daily list: the repeat first, even with no "differed" asked for */
await post(`${L}/schedule`, { on: true, days: [0, 1, 2, 3, 4, 5, 6], hour: 0, differ: 0, limit: 0, stale: 0, repeat: true });
let made = await j(await post(`${L}/schedule/run`));
check('The daily list puts the repeat misses on first, whatever the numbers', made.ran && !made.sent && made.draft && made.draft[0] === 'G10A002', JSON.stringify(made));
await post(`${L}/schedule`, { repeat: false, limit: 5 });
made = await j(await post(`${L}/schedule/run`));
check('…and not when asked not to', made.ran && !(made.draft || []).includes('G10A002') || made.bins === 0, JSON.stringify(made));
await fetch(`${BASE}${L}/schedule/draft`, { method: 'DELETE', headers: A });

/* the week */
const w = await get(`${L}/weekly`);
check('The week: two lists, six bins, three matched', w.lists === 2 && w.bins === 6 && w.matched === 3 && w.pct === 50, JSON.stringify({ lists: w.lists, bins: w.bins, matched: w.matched, pct: w.pct }));
check('…the worst aisle first, and the repeat misses', w.worstAisles[0] && w.worstAisles[0].key === 'G10' && w.repeats === 1 && w.repeatBins[0] === 'G10A002', JSON.stringify(w.worstAisles));
const before = posted.length;
const sent = await j(await post(`${L}/weekly`));
for (let i = 0; i < 20 && posted.length === before; i++) await new Promise((r) => setTimeout(r, 100));
const card = JSON.stringify(posted[posted.length - 1] || {});
check('Send this week\'s now: on the Teams channel', sent.sent === true && /Cycle counts, the week to/.test(card) && /Missed twice in a row/.test(card) && /G10A002/.test(card) && /G10 25%/.test(card), card.slice(0, 300));
await post('/api/admin/teams-webhook', { on: false });
const off = await j(await post(`${L}/weekly`));
check('…and says why when the channel is off', off.sent === false && /switched off/.test(off.why));
await post('/api/admin/teams-webhook', { on: true });
const saved = (await get(`${L}/schedule`)).schedule;
await post(`${L}/schedule`, { weekly: true, weekDay: 3, weekHour: 9 });
const again = (await get(`${L}/schedule`)).schedule;
check('The weekly summary is saved with its day and hour', again.weekly === true && again.weekDay === 3 && again.weekHour === 9 && saved.weekly === false);

/* the office sees what the bin held last time */
const list3 = await j(await post(`${L}/lists`, { text: 'G10A002 G12A009', name: 'Wednesday', again: true }));
const open = await get(`${L}/open`);
const o = Object.fromEntries(open.map((r) => [r.bin, r.last]));
check('Still open: each bin\'s last count, for the office', o.G10A002 && o.G10A002.pallets === 1 && o.G10A002.qty === 17 && o.G10A002.matched === false && o.G12A009 === null, JSON.stringify(o));
const bid = (list3.batch || {}).id;
const plain = await (await fetch(`${BASE}/api/admin/sessions/${cyc.id}/print/cycle-list/${bid}?t=${token}`)).text();
const office = await (await fetch(`${BASE}/api/admin/sessions/${cyc.id}/print/cycle-list/${bid}?t=${token}&office=1`)).text();
check('The counter\'s walk sheet stays blind', !/Last counted/.test(plain) && !/17 in all/.test(plain));
check('The office copy has the last counts, and says not to hand it over', /Last counted .* 1 pallet, 17 in all — <b>differed<\/b>/.test(office) && /never on a list/.test(office) && /Office copy/.test(office));
const tasks = await fetch(`${BASE}/api/sessions/${cyc.id}/recounts?team=E1`, { headers: D }).then(j);
check('The gun never gets the last count', !/"last"/.test(JSON.stringify(tasks)) && !/17/.test(JSON.stringify(tasks.tasks.map((t) => [t.bin, t.detail]))), JSON.stringify(tasks.tasks[0] || {}).slice(0, 200));

/* the page */
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`${BASE}/cycle#results`);
await signIn(page);
await page.evaluate((id) => window.appApi.pickSession && window.appApi.pickSession(id), cyc.id); await page.waitForTimeout(1500);
await page.evaluate(() => window.appApi.showSub('results')); await page.waitForTimeout(500);
check('Results: Missed twice in a row, with the bin and that it is on a list now', await page.isVisible('#repeatCard') && /G10A002/.test(await page.textContent('#repeatTable')) && /on a list now/.test(await page.textContent('#repeatTable')));
await page.evaluate(() => window.appApi.showSub('open')); await page.waitForTimeout(400);
check('Still open: a Last counted column', /Last counted/.test(await page.textContent('#openTable thead')) && /differed/.test(await page.textContent('#openTable tbody')));
await page.evaluate(() => window.appApi.showSub('today')); await page.waitForTimeout(400);
check('Lists: an Office copy beside Print', (await page.$$('#batchTable button:has-text("Office copy"):visible')).length === 1);
await page.evaluate(() => window.appApi.showSub('setup')); await page.waitForTimeout(600);
check('Program & data: the weekly summary as saved, with what it would say', await page.isChecked('#fSchWeekly') && (await page.inputValue('#fSchWeekDay')) === '3' && /3 lists, 6 bins counted, 50% matched/.test(await page.textContent('#weeklyPreview')), await page.textContent('#weeklyPreview'));
check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
hook.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
