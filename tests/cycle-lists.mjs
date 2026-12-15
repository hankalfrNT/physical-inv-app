/*
 * Cycle count lists, easier to make and to change:
 *  - a bin a line: type or scan it, Enter, and the box is ready for the next;
 *    a paste of several goes on at once; a repeat is pointed out, not added
 *  - one list a day: bins sent out on a day that has a list join it, and the
 *    day's results are one list; a send-again stays its own list
 *  - a list that is out can be renamed, given to someone, and have bins put on
 *    or taken off; a counted bin stays on it
 *  - lists made the same day before this are folded together, once
 *  - the gun shows no crew or equipment banner on a cycle count
 */
import { chromium } from 'playwright-core';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signIn } from './helpers.mjs';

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

const cyc = await j(await post('/api/admin/sessions', { name: 'Lists cycle', mode: 'cycle' }));
const L = `/api/admin/sessions/${cyc.id}/cycle`;

/* ---------------- one list a day ---------------- */
const first = await j(await post(`${L}/lists`, { text: 'C01A001 C01A002' }));
const second = await j(await post(`${L}/lists`, { text: 'C01A002 C02A001', team: 'e9001', name: 'Freezer top-up' }));
let lists = (await get(`${L}/batches`)).batches;
check('A second list the same day joins the day\'s list', second.merged === true && second.batch.id === first.batch.id && lists.length === 1,
  JSON.stringify({ merged: second.merged, lists: lists.length }));
check('…with the new bins on it, and a bin on it already said so, not added twice', second.created === 1 && second.already.join() === 'C01A002' && lists[0].bins === 3,
  JSON.stringify({ created: second.created, already: second.already, bins: lists[0].bins }));
check('…and a name given now names the day\'s list, which had none of its own', lists[0].name === 'Freezer top-up', lists[0].name);
check('…which holds bins for anyone and bins for one person, and says so', JSON.parse(lists[0].scope).team === 'several', lists[0].scope);
const other = await j(await post(`${L}/lists`, { text: 'C03A001', due: '2026-01-05' }));
check('Another day is another list', other.merged === false && (await get(`${L}/batches`)).batches.length === 2);
const res = await get(`${L}/batches/${first.batch.id}/results`);
check('Results: the day is one list, every bin on it', res.bins.map((b) => b.bin).sort().join() === 'C01A001,C01A002,C02A001', res.bins.map((b) => b.bin).join());

/* the bin sent out for one person stays theirs when another counter hands it back */
const devH = { ...hdr };
const dev = await j(await post('/api/admin/devices', { name: 'LIST-GUN' }));
devH.authorization = 'Device ' + (await j(await fetch(`${BASE}/api/devices/${dev.uid}`, { method: 'POST' }))).token;
const tasksOf = (team) => fetch(`${BASE}/api/sessions/${cyc.id}/recounts?team=${team}`, { headers: devH }).then(j);
check('On the gun: the bin sent for one person is theirs, the others are anyone\'s',
  (await tasksOf('E9001')).tasks.some((t) => t.bin === 'C02A001') && !(await tasksOf('E9002')).tasks.some((t) => t.bin === 'C02A001') && (await tasksOf('E9002')).tasks.some((t) => t.bin === 'C01A001'));

/* ---------------- changing a list that is out ---------------- */
const t1 = (await tasksOf('E9002')).tasks.find((t) => t.bin === 'C01A001');
await fetch(`${BASE}/api/sessions/${cyc.id}/recounts/${t1.id}/take`, { method: 'POST', headers: devH, body: JSON.stringify({ team: 'E9002' }) });
await fetch(`${BASE}/api/sessions/${cyc.id}/counts`, { method: 'POST', headers: devH,
  body: JSON.stringify([{ clientId: 'cl-1', team: 'E9002', deviceId: 'LIST-GUN', employees: ['E9002'], palletId: 'P1', qty: 5, location: 'C01A001', recountId: t1.id }]) });
await fetch(`${BASE}/api/sessions/${cyc.id}/recounts/${t1.id}/done`, { method: 'POST', headers: devH, body: JSON.stringify({ team: 'E9002' }) });
let ed = await post(`${L}/batches/${first.batch.id}`, { remove: ['C01A002'], add: 'c04a001, C04A002' });
let edJ = await j(ed);
check('Edit: bins put on and taken off a list that is out', ed.status === 200 && edJ.added === 2 && edJ.removed === 1 && edJ.batch.bins === 4,
  JSON.stringify({ status: ed.status, added: edJ.added, removed: edJ.removed, bins: edJ.batch && edJ.batch.bins }));
check('…and a new bin joins the bin list', (await get(`${L}/batches`)).bins >= 6);
ed = await post(`${L}/batches/${first.batch.id}`, { name: 'Freezer, week 49', team: 'e9003' });
edJ = await j(ed);
check('Edit: renamed, and the bins nobody has started are for one person now', edJ.batch.name === 'Freezer, week 49'
  && (await tasksOf('E9003')).tasks.filter((t) => /^C0[24]/.test(t.bin)).length === 3 && !(await tasksOf('E9001')).tasks.some((t) => t.bin === 'C02A001'));
check('Edit: a list cannot be emptied - remove it instead',
  (await post(`${L}/batches/${other.batch.id}`, { remove: ['C03A001'] })).status === 400);
check('Edit: a bin waiting on another list stays there, and is said so',
  (await j(await post(`${L}/batches/${first.batch.id}`, { add: ['C03A001'] }))).skipped.join() === 'C03A001');

/* ---------------- a counted bin taken off: out of the results, and back with Undo ---------------- */
const resOf = () => get(`${L}/batches/${first.batch.id}/results`);
let lr = await resOf();
check('Before: the counted bin and its pallet are in the results', lr.rows.some((r) => r.bin === 'C01A001' && r.pallet === 'P1') && lr.bins.some((b) => b.bin === 'C01A001' && b.status === 'done'));
const binsBefore = lr.summary.bins;
ed = await post(`${L}/batches/${first.batch.id}`, { remove: ['C01A001'] });
edJ = await j(ed);
check('Edit: a counted bin comes off too, and says how many lines went with it',
  ed.status === 200 && edJ.removedCounted.join() === 'C01A001' && edJ.voidedLines === 1 && edJ.removed === 1, JSON.stringify({ s: ed.status, c: edJ.removedCounted, v: edJ.voidedLines }));
lr = await resOf();
check('…it is gone from the results: its bin, its pallet, the totals',
  !lr.rows.some((r) => r.bin === 'C01A001') && !lr.bins.some((b) => b.bin === 'C01A001') && lr.summary.bins === binsBefore - 1 && lr.summary.pallets === 0, JSON.stringify(lr.summary));
check('…and the log says its lines were voided, not lost', (await get('/api/admin/audit?limit=10')).some((r) => r.action === 'changed a cycle count list' && /1 lines voided: C01A001/.test(r.detail)));
const un = await post(`${L}/batches/${first.batch.id}/undo`);
lr = await resOf();
check('Undo: the counted bin is back, done, with its pallet in the results',
  un.status === 200 && lr.bins.some((b) => b.bin === 'C01A001' && b.status === 'done') && lr.rows.some((r) => r.bin === 'C01A001' && r.pallet === 'P1' && r.qty === 5) && lr.summary.bins === binsBefore,
  JSON.stringify({ s: un.status, bins: lr.bins.map((b) => b.bin + ':' + b.status) }));

/* ---------------- send-again keeps its own list ---------------- */
const again = await j(await post(`${L}/batches/${first.batch.id}/again`, { only: 'all' }).catch(() => null));
check('A send-again is its own list, even the same day', again && again.merged === false && again.batch.id !== first.batch.id, JSON.stringify(again && { merged: again.merged }));

/* ---------------- the page ---------------- */
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());
const fresh = await j(await post('/api/admin/sessions', { name: 'Typing cycle', mode: 'cycle' }));
await page.goto(`${BASE}/cycle#today`);
await signIn(page);
await page.evaluate((id) => window.appApi.pickSession && window.appApi.pickSession(id), fresh.id); await page.waitForTimeout(1500);
await page.evaluate(() => window.appApi.showSub('today')); await page.waitForTimeout(400);
for (const b of ['f05a001', 'F05A002', 'F05A003']) { await page.fill('#fBinAdd', b); await page.press('#fBinAdd', 'Enter'); }
const chips = () => page.$$eval('#binChips .bin-chip', (c) => c.map((x) => x.dataset.bin));
check('Type a bin, Enter: it joins the list and the box is empty for the next', (await chips()).join() === 'F05A001,F05A002,F05A003' && (await page.inputValue('#fBinAdd')) === ''
  && await page.evaluate(() => document.activeElement.id === 'fBinAdd'), (await chips()).join());
await page.fill('#fBinAdd', 'F05A002'); await page.press('#fBinAdd', 'Enter');
check('…a repeat is pointed out, not added', (await chips()).length === 3 && /on the list already/.test(clean(await page.textContent('#cycleMsg'))));
await page.focus('#fBinAdd');
await page.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', 'F06A001\r\nF06A002\r\nF06A003\r\n'); document.getElementById('fBinAdd').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
await page.waitForTimeout(100);
check('…a paste of several goes on at once', (await chips()).length === 6, (await chips()).join());
await page.click('#binChips .bin-chip[data-bin="F05A003"] button');
check('…✕ takes one off', !(await chips()).includes('F05A003') && /^5 bins$/.test(clean(await page.textContent('#listCountHint'))));
await page.fill('#fBinAdd', 'F07A001'); await page.press('#fBinAdd', 'Tab');
check('…Tab puts it on too', (await chips()).includes('F07A001'));
check('…and the text box underneath is the same list', (await page.inputValue('#fListBins')).split('\n').length === 6);
await page.click('#btnSendList'); await page.waitForTimeout(1200);
check('Send: the list goes out', /Sent “/.test(clean(await page.textContent('#cycleMsg'))), clean(await page.textContent('#cycleMsg')).slice(0, 120));
await page.fill('#fBinAdd', 'F08A001'); await page.press('#fBinAdd', 'Enter');
await page.click('#btnSendList'); await page.waitForTimeout(1200);
check('…and a second send the same day joins it, and says so', /Added 1 bin to today's list/.test(clean(await page.textContent('#cycleMsg'))) && (await page.$$('#batchTable tbody tr')).length === 1,
  clean(await page.textContent('#cycleMsg')).slice(0, 120));
await page.click('#batchTable button:has-text("Edit")'); await page.waitForTimeout(800);
check('Edit opens under the lists with the bins on it', !(await page.$eval('#listEdit', (e) => e.hidden)) && (await page.$$('#editChips .bin-chip')).length === 7);
await page.fill('#fEditAdd', 'F09A001'); await page.press('#fEditAdd', 'Enter');
await page.click('#editChips .bin-chip[data-bin="F05A001"] button');
check('…bins go on and come off there, struck through until saved', await page.$eval('#editChips .bin-chip[data-bin="F05A001"]', (e) => e.classList.contains('gone'))
  && await page.$eval('#editChips .bin-chip[data-bin="F09A001"]', (e) => e.classList.contains('new')), clean(await page.textContent('#editCountHint')));
await page.fill('#fEditName', 'Typed list');
await page.click('#btnEditSave'); await page.waitForTimeout(1200);
const saved = (await get(`/api/admin/sessions/${fresh.id}/cycle/batches`)).batches[0];
check('…Save changes', saved.name === 'Typed list' && saved.bins === 7 && (await page.$eval('#listEdit', (e) => e.hidden)), JSON.stringify({ name: saved.name, bins: saved.bins }));
check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();

/* ---------------- the lists made before, folded once ---------------- */
{
  const dir = mkdtempSync(join(tmpdir(), 'fold-'));
  process.env.DB_PATH = join(dir, 'fold.db');
  const { db } = await import('../src/db.js');
  const { mergeSameDayLists, listBatches } = await import('../src/routes/cycles.js');
  const sid = db.prepare("INSERT INTO sessions (name, mode, created_at) VALUES ('old', 'cycle', ?)").run(new Date().toISOString()).lastInsertRowid;
  const mk = (name, due, team, bins) => {
    const b = db.prepare("INSERT INTO cycle_batches (session_id, name, due_date, target, strategy, scope, auto, created_at) VALUES (?, ?, ?, ?, 'list', ?, 0, ?)")
      .run(sid, name, due, bins.length, JSON.stringify({ list: true, team }), new Date().toISOString()).lastInsertRowid;
    for (const x of bins) db.prepare("INSERT INTO recounts (session_id, bin, reason, detail, source, team, for_team, batch_id, status, created_at) VALUES (?, ?, 'CYCLE', '', 'cycle', ?, ?, ?, 'open', ?)")
      .run(sid, x, team || null, team || null, b, new Date().toISOString());
    return b;
  };
  mk('2026-11-02 · 2 bins', '2026-11-02', '', ['A1', 'A2']);
  mk('Dock doors', '2026-11-02', 'E5', ['A3']);
  mk('Dock doors — again', '2026-11-02', '', ['A1']);
  mk('2026-11-03 · 1 bin', '2026-11-03', '', ['B1']);
  const folded = mergeSameDayLists(sid);
  const after = listBatches(sid);
  const day = after.find((b) => b.due_date === '2026-11-02' && !/again/.test(b.name));
  check('Lists made the same day before are folded into one, once', folded === 1 && after.length === 3 && day.bins === 3 && day.name === 'Dock doors',
    JSON.stringify({ folded, lists: after.map((b) => `${b.name}:${b.bins}`) }));
  check('…a send-again kept apart, and a second fold changes nothing', after.some((b) => /again/.test(b.name)) && mergeSameDayLists(sid) === 0);
  rmSync(dir, { recursive: true, force: true });
}

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
