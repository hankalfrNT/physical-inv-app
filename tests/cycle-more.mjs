/*
 * A cycle program over many lists:
 *  - a Teams message when a list is finished, warning when it came out under
 *    the accuracy asked for
 *  - accuracy by list, by aisle and by counter, from verdicts kept per list -
 *    and worked out again when a count changes
 *  - the differences as adjustments on Inventory Control, their state on Results
 *  - a bin's history, the walk sheet, undo of an edit
 *  - the daily list: left in the box to check, or sent
 *  - on the gun: how far down the list, Undo for the last pallet, List finished
 */
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { signIn } from './helpers.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];
const check = (s, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const clean = (t) => (t || '').replace(/\s+/g, ' ').trim();
const hdr = { 'content-type': 'application/json' };
const j = (r) => r.json();
const { token } = await j(await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'changeme' }) }));
const A = { ...hdr, authorization: 'Bearer ' + token };
const CSV = { authorization: 'Bearer ' + token, 'content-type': 'text/csv' };
const post = (p, b = {}) => fetch(BASE + p, { method: 'POST', headers: A, body: JSON.stringify(b) });
const get = (p) => fetch(BASE + p, { headers: A }).then(j);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* a Teams channel of our own, to see what is posted */
const posted = [];
const hook = createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { try { posted.push(JSON.parse(b)); } catch { /* not json */ } res.end('1'); }); });
await new Promise((r) => hook.listen(0, '127.0.0.1', r));
await post('/api/admin/teams-webhook', { url: `http://127.0.0.1:${hook.address().port}/hook`, on: true });
const cardText = (c) => JSON.stringify(c);

const cyc = await j(await post('/api/admin/sessions', { name: 'Year cycle', mode: 'cycle' }));
const L = `/api/admin/sessions/${cyc.id}/cycle`;
await fetch(`${BASE}/api/admin/sessions/${cyc.id}/master?kind=pallets`, { method: 'POST', headers: CSV,
  body: 'Pallet ID,SKU,Description,UOM,Qty,Location\nYP1,S1,Peas,CS,10,F10A001\nYP2,S2,Corn,CS,20,F10A002\nYP3,S3,Beans,CS,5,F11A001\n' });
await post(`${L}/schedule`, { notify: true, below: 90 });

const dev = await j(await post('/api/admin/devices', { name: 'YEAR-GUN' }));
const D = { ...hdr, authorization: 'Device ' + (await j(await fetch(`${BASE}/api/devices/${dev.uid}`, { method: 'POST' }))).token };
let n = 0;
const tasksOf = (team) => fetch(`${BASE}/api/sessions/${cyc.id}/recounts?team=${team}`, { headers: D }).then(j);
async function countBin(team, bin, lines) {
  const t = (await tasksOf(team)).tasks.find((x) => x.bin === bin);
  await fetch(`${BASE}/api/sessions/${cyc.id}/recounts/${t.id}/take`, { method: 'POST', headers: D, body: JSON.stringify({ team }) });
  const ids = [];
  for (const [p, q] of lines) {
    const clientId = `yr-${++n}`; ids.push(clientId);
    await fetch(`${BASE}/api/sessions/${cyc.id}/counts`, { method: 'POST', headers: D,
      body: JSON.stringify([{ clientId, team, deviceId: 'YEAR-GUN', employees: [team], palletId: p, qty: q, location: bin, recountId: t.id }]) });
  }
  await fetch(`${BASE}/api/sessions/${cyc.id}/recounts/${t.id}/done`, { method: 'POST', headers: D, body: JSON.stringify({ team }) });
  return { task: t, ids };
}

/* ---------------- a list, counted; Teams told ---------------- */
const list1 = await j(await post(`${L}/lists`, { text: 'F10A001 F10A002 F11A001', name: 'Week 1' }));
await countBin('E1', 'F10A001', [['YP1', 10]]);
const miss = await countBin('E1', 'F10A002', [['YP2', 18]]);
check('Teams is not told while the list is still being counted', posted.length === 0, String(posted.length));
await countBin('E2', 'F11A001', [['YP3', 5]]);
for (let i = 0; i < 20 && !posted.length; i++) await wait(150);
check('The last bin done: Teams is told the list is finished, warned it matched under 90%', posted.length === 1 && /66\.7% matched, under 90%/.test(cardText(posted[0])) && /Week 1/.test(cardText(posted[0])),
  posted.length ? cardText(posted[0]).slice(0, 220) : 'nothing posted');

/* ---------------- accuracy ---------------- */
let acc = await get(`${L}/accuracy`);
check('Accuracy by list: two of three bins matched', acc.lists.length === 1 && acc.lists[0].pct === 66.7, JSON.stringify(acc.lists));
const aisle = Object.fromEntries(acc.breakdown.byAisle.map((x) => [x.key, x.pct]));
const counter = Object.fromEntries(acc.breakdown.byCounter.map((x) => [x.key, x.pct]));
check('…by aisle, worst first: F10 half, F11 all', aisle.F10 === 50 && aisle.F11 === 100 && acc.breakdown.byAisle[0].key === 'F10', JSON.stringify(acc.breakdown.byAisle));
check('…by counter: E1 half, E2 all', counter.E1 === 50 && counter.E2 === 100, JSON.stringify(acc.breakdown.byCounter));

/* ---------------- a bin's history ---------------- */
const h = await get(`${L}/history?bin=f10a002`);
check('A bin\'s history: the list it was on, who counted it, what was found, against the report', h.bin === 'F10A002' && h.visits.length === 1 && h.visits[0].verdict === 'differed'
  && h.visits[0].lines[0].qty === 18 && h.visits[0].lines[0].difference === -2 && h.onReport[0].pallet_id === 'YP2', JSON.stringify(h.visits[0]).slice(0, 200));

/* ---------------- adjustments ---------------- */
let res = await get(`${L}/batches/${list1.batch.id}/results`);
check('Results: the differences are not adjustments until asked', res.adjust && res.adjust.on === false && res.adjust.mayApprove === true);
check('…sending them there turns approvals on for the program', (await post(`${L}/adjustments`)).status === 200);
res = await get(`${L}/batches/${list1.batch.id}/results`);
const yp2 = res.rows.find((r) => r.pallet === 'YP2');
check('…and each difference shows its adjustment, waiting on Inventory Control', res.adjust.on && yp2.adjustment === 'pending', JSON.stringify(yp2));
const adj = await get(`/api/admin/sessions/${cyc.id}/adjustments`);
check('…where it is, to approve', (adj.adjustments || []).some((a) => a.pallet_id === 'YP2' && a.status === 'pending'), JSON.stringify((adj.adjustments || []).map((a) => a.pallet_id)));

/* ---------------- the daily list ---------------- */
check('Daily list: refused with no days, or no bins', (await post(`${L}/schedule`, { on: true, days: [] })).status === 400
  && (await post(`${L}/schedule`, { on: true, days: [1], limit: 0, differ: 0 })).status === 400);
let sch = await j(await post(`${L}/schedule`, { on: true, days: [0, 1, 2, 3, 4, 5, 6], hour: 0, differ: 1, limit: 2, stale: 0, send: false }));
check('Daily list: saved, with what it would make today', sch.schedule.on && sch.preview === 3, JSON.stringify({ on: sch.schedule.on, preview: sch.preview }));
const ran = await j(await post(`${L}/schedule/run`));
check('…made now and left in the box: the bin that differed first, then the ones counted longest ago', ran.ran && !ran.sent && ran.draft.length === 3 && ran.draft[0] === 'F10A002', JSON.stringify(ran));
check('…and the Lists tab is told it is waiting', (await get(`${L}/schedule`)).draft?.bins.length === 3);

/* ---------------- a change after the list was finished: worked out again ---------------- */
await fetch(`${BASE}/api/sessions/${cyc.id}/void`, { method: 'POST', headers: D, body: JSON.stringify({ clientId: miss.ids[0] }) });
await fetch(`${BASE}/api/sessions/${cyc.id}/counts`, { method: 'POST', headers: D,
  body: JSON.stringify([{ clientId: 'yr-fix', team: 'E1', deviceId: 'YEAR-GUN', employees: ['E1'], palletId: 'YP2', qty: 20, location: 'F10A002', recountId: miss.task.id }]) });
acc = await get(`${L}/accuracy`);
check('A count put right after the list finished: the accuracy follows it', acc.lists[0].pct === 100, JSON.stringify(acc.lists));

/* ---------------- walk sheet, edit and undo ---------------- */
const list2 = await j(await post(`${L}/lists`, { text: 'F12A002 F12A001', keepOrder: true, team: 'E8', due: '2026-01-07' }));
const sheet = await (await fetch(`${BASE}/api/admin/sessions/${cyc.id}/print/cycle-list/${list2.batch.id}?t=${token}`)).text();
check('Walk sheet: the bins in the order the gun walks them, with lines to write on', /Walk sheet/.test(sheet) && sheet.indexOf('F12A002') < sheet.indexOf('F12A001') && /Pallet ID/.test(sheet) && /for E8/.test(sheet));
const sheet1 = await (await fetch(`${BASE}/api/admin/sessions/${cyc.id}/print/cycle-list/${list1.batch.id}?t=${token}`)).text();
check('…a list all counted says so', /Every bin on this list has been counted/.test(sheet1));
await post(`${L}/batches/${list2.batch.id}`, { remove: ['F12A001'], add: ['F12A003'], name: 'Changed' });
let b2 = (await get(`${L}/batches`)).batches.find((b) => b.id === list2.batch.id);
check('Edit leaves a way back', !!b2.undo && b2.name === 'Changed');
const undo = await j(await post(`${L}/batches/${list2.batch.id}/undo`));
const binsNow = (await get(`${L}/batches/${list2.batch.id}/results`)).bins.map((b) => b.bin).sort().join();
b2 = (await get(`${L}/batches`)).batches.find((b) => b.id === list2.batch.id);
check('Undo edit: the list is as it was - its bins, its name, who it is for', binsNow === 'F12A001,F12A002' && b2.name === list2.batch.name && !b2.undo
  && (await tasksOf('E8')).tasks.filter((t) => /^F12/.test(t.bin)).length === 2, `${binsNow} · ${b2.name} · back ${undo.back} off ${undo.off}`);
check('…and once undone there is nothing more to undo', (await post(`${L}/batches/${list2.batch.id}/undo`)).status === 409);

/* ---------------- the page ---------------- */
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());
await page.goto(`${BASE}/cycle#results`);
await signIn(page);
await page.evaluate((id) => window.appApi.pickSession && window.appApi.pickSession(id), cyc.id); await page.waitForTimeout(1500);
await page.selectOption('#fResultsList', String(list1.batch.id)); await page.waitForTimeout(800);
check('Results: with approvals on, a column with each adjustment\'s state - and, nothing differing now, no line about them', /Adjustment/.test(await page.textContent('#resultsTable thead')) && await page.isHidden('#adjustLine'));
await page.click('#resultsTable .binlink >> nth=0'); await page.waitForTimeout(600);
check('…a bin is a link to its history', !(await page.$eval('#histModal', (m) => m.hidden)) && /Week 1/.test(clean(await page.textContent('#histBody'))), clean(await page.textContent('#histTitle')));
await page.click('#btnHistClose');
await page.fill('#fHistBin', 'F11A001'); await page.press('#fHistBin', 'Enter'); await page.waitForTimeout(600);
check('…and any bin can be looked up by its code', (await page.textContent('#histTitle')) === 'F11A001');
await page.click('#btnHistClose');
check('Accuracy by aisle and by counter, under the chart', !(await page.$eval('#accSplit', (e) => e.hidden)) && (await page.$$('#accAisleTable tbody tr')).length === 2 && (await page.$$('#accCounterTable tbody tr')).length >= 2);
await page.evaluate(() => window.appApi.showSub('today')); await page.waitForTimeout(500);
check('Lists: the daily list waiting is a banner over the box', !(await page.isHidden('#draftBanner')) && /3 bins/.test(clean(await page.textContent('#draftText'))));
await page.click('#btnDraftUse'); await page.waitForTimeout(200);
check('…Put them in the box', (await page.$$('#binChips .bin-chip')).length === 3);
check('Each list still to count has Print', (await page.$$('#batchTable button:has-text("Print"):visible')).length === 1);
await page.evaluate(() => window.appApi.showSub('setup')); await page.waitForTimeout(400);
check('Program & data: the daily list as saved', await page.isChecked('#fSchOn') && (await page.inputValue('#fSchDiffer')) === '1' && (await page.$$('#fSchDays input:checked')).length === 7);
check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

/* ---------------- on the gun ---------------- */
await post(`${L}/lists`, { text: 'F13A001 F13A002', team: 'E9', due: '2026-01-08' });
const gctx = await browser.newContext({ viewport: { width: 480, height: 800 } });
const gun = await gctx.newPage();
gun.on('pageerror', (e) => errors.push('gun: ' + e.message));
gun.on('dialog', (d) => d.accept());
const T = (sel) => gun.textContent(sel).then(clean);
const scan = async (v) => { await gun.fill('#fScan', v); await gun.press('#fScan', 'Enter'); await gun.waitForTimeout(350); };
await gun.goto(`${BASE}/?d=${dev.uid}`);
await gun.waitForSelector('#scrSignon.active'); await gun.waitForTimeout(400);
await gun.click('#btnModeCycle'); await gun.waitForTimeout(300);
await gun.selectOption('#fSession', String(cyc.id));
await gun.fill('#fEmployee', 'E9'); await gun.press('#fEmployee', 'Enter');
await gun.click('#btnStart'); await gun.waitForSelector('#scrAssign.active', { timeout: 90000 }); await gun.waitForTimeout(500);
check('Gun: the list up front - how many bins, which first', /2 bins to count/.test(await T('#assignCard')) && /First F13A001/.test(await T('#assignCard')), await T('#assignCard'));
check('Gun: no crew or equipment banner on a cycle count', await gun.$eval('#crewBanner', (e) => e.hidden));
await gun.click('#btnRecounts'); await gun.waitForSelector('#scrScan.active'); await gun.waitForTimeout(400);
check('Gun: how far down the list - 1 of 2', /1 of 2/.test(await T('#recountBanner')), (await T('#recountBanner')).slice(0, 60));
await scan('F13A001'); await scan('YX1'); await scan('70');
check('Gun: one label - its quantity closes the bin and goes on to the next', /2 of 2/.test(await T('#recountBanner')) && /Bin F13A001 done — 1 label: YX1 × 70/.test(await T('#scanMsg')), `${(await T('#recountBanner')).slice(0, 60)} / ${await T('#scanMsg')}`);
check('Gun: Undo offered for the pallet just counted', !(await gun.isHidden('#btnUndoLast')) && /Undo YX1 — 70/.test(await T('#btnUndoLast')), await T('#btnUndoLast'));
await gun.click('#btnUndoLast'); await gun.waitForTimeout(800);
check('…Undo voids it and takes the gun back into that bin for the pallet again', /Undone: YX1 — back in F13A001/.test(await T('#scanMsg')) && (await T('#prompt')) === 'Scan a PALLET in F13A001' && /bin F13A001/.test(await T('#recountBanner')) && await gun.isHidden('#btnUndoLast'),
  `${await T('#scanMsg')} / ${await T('#prompt')}`);
let reopened = null;
for (const bt of (await get(`${L}/batches`)).batches) reopened = reopened || (await get(`${L}/batches/${bt.id}/results`)).bins.find((x) => x.bin === 'F13A001' && x.status !== 'done');
check('…and on the server the bin is open again for this counter', reopened && reopened.status === 'taken', JSON.stringify(reopened));
await scan('YX1'); await gun.click('#btnMoreLabels'); await scan('7');
check('…and the next scan takes Undo away', !(await gun.isHidden('#btnUndoLast')));
await scan('YX2');
check('…as soon as it is read', await gun.isHidden('#btnUndoLast'));
await scan('3');
await gun.click('#btnRecountDone'); await gun.waitForTimeout(900);
check('Gun: All labels in this location - 2 of 2', /2 of 2/.test(await T('#recountBanner')), (await T('#recountBanner')).slice(0, 60));
await scan('F13A002'); await scan('YX3'); await scan('4');
await gun.waitForTimeout(1200);
check('Gun: the last bin done - List finished, with how many', /List finished/.test(await T('#assignCard')) && /2 bins counted/.test(await T('#assignCard')), await T('#assignCard'));
await wait(800);
const lines = await get(`${L}/history?bin=F13A001`);
const yx1 = (lines.visits[0]?.lines || []).filter((l) => l.pallet === 'YX1');
check('On the server: the undone line is gone, the recount stands', yx1.length === 1 && yx1[0].qty === 7, JSON.stringify(yx1));
check('No gun errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();

/* ---------------- the daily list, sent straight out ---------------- */
await post(`${L}/schedule`, { send: true, differ: 0, limit: 1 });
const sent = await j(await post(`${L}/schedule/run`));
check('Daily list sent straight out: it goes on today\'s list', sent.ran && sent.sent && sent.bins === 1 && sent.batch.id === list1.batch.id, JSON.stringify(sent).slice(0, 160));
check('…and leaves nothing in the box', !(await get(`${L}/schedule`)).draft);

hook.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
