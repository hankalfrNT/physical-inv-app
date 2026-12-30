/*
 * Several groups on one cycle list at once.
 *
 * A list sent to anyone is walked in the same order by every gun, so six groups
 * start in the same aisle and leapfrog each other bin by bin. Split shares the
 * bins still waiting between clock-in numbers, a block of aisles each, about the
 * same number of bins; each gun is then offered only its own share. A bin being
 * counted, or counted, stays where it is, and done again later it shares out
 * what is left. Undo puts every bin back to who it was for.
 */
import { chromium } from 'playwright-core';
import { signIn } from './helpers.mjs';

const S = new URL('.', import.meta.url).pathname;
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];
const check = (s, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const clean = (t) => (t || '').replace(/\s+/g, ' ').trim();
const hdr = { 'content-type': 'application/json' };
const j = (r) => r.json();
const { token } = await j(await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'changeme' }) }));
const A = { ...hdr, authorization: 'Bearer ' + token };
const post = (p, b = {}, h = A) => fetch(BASE + p, { method: 'POST', headers: h, body: JSON.stringify(b) });
const get = (p, h = A) => fetch(BASE + p, { headers: h }).then(j);

for (const [badge, name] of [['SP01', 'Ana Split'], ['SP02', 'Ben Split'], ['SP03', 'Cy Split']]) await post('/api/admin/people/employees', { badge, name, equipment: [] });

const cyc = await j(await post('/api/admin/sessions', { name: 'Six groups', mode: 'cycle' }));
const L = `/api/admin/sessions/${cyc.id}/cycle`;
// 30 bins: six aisles of five
const bins = [];
for (let a = 1; a <= 6; a++) for (let p = 1; p <= 5; p++) bins.push(`G0${a}A00${p}`);
const made = await j(await post(`${L}/lists`, { text: bins.join(' '), name: 'Big day' }));
const bid = made.batch.id;
const split = (counters, preview = false) => post(`${L}/batches/${bid}/split`, { counters, preview });

/* ---------------- the share ---------------- */
const pv = await j(await split(['SP01', 'SP02', 'SP03'], true));
check('Preview: three counters, ten bins each, two whole aisles each',
  pv.shares.map((x) => `${x.badge}:${x.aisles}:${x.bins}`).join() === 'SP01:G01–G02:10,SP02:G03–G04:10,SP03:G05–G06:10', JSON.stringify(pv.shares));
check('…with their names', pv.shares[0].name === 'Ana Split');
const dev = await j(await post('/api/admin/devices', { name: 'SPLIT-01' }));
const tok = (await j(await fetch(`${BASE}/api/devices/${dev.uid}`, { method: 'POST' }))).token;
const D = { ...hdr, authorization: 'Device ' + tok };
const tasks = async (team, h = D) => (await get(`/api/sessions/${cyc.id}/recounts?team=${team}`, h)).tasks;
check('…and the preview changes nothing: everyone still sees every bin', (await tasks('SP01')).length === 30 && (await tasks('SP02')).length === 30);
check('One counter is not a share', (await split(['SP01'])).status === 400);
const bad = await split(['SP01', 'NOBODY9']);
check('A clock-in number not on the crew list is refused, by name', bad.status === 400 && /NOBODY9/.test((await j(bad)).error || ''));

const done = await j(await split('SP01, SP02 sp03'));
check('Split: the list is shared out', done.shares.length === 3 && !done.preview && done.batch, JSON.stringify(done.shares));
const a = await tasks('SP01'), b = await tasks('SP02'), c = await tasks('SP03');
check('Each gun is offered only its own share', a.length === 10 && b.length === 10 && c.length === 10, `${a.length}/${b.length}/${c.length}`);
check('…in its own aisles, none shared', a.every((t) => /^G0[12]/.test(t.bin)) && b.every((t) => /^G0[34]/.test(t.bin)) && c.every((t) => /^G0[56]/.test(t.bin)));
check('…starting at its first bin', a[0].bin === 'G01A001' && b[0].bin === 'G03A001' && c[0].bin === 'G05A001', `${a[0].bin} ${b[0].bin} ${c[0].bin}`);
check('The list now reads as for several', (await get(`${L}/batches`)).batches.find((x) => x.id === bid).scope.includes('several'));

/* ---------------- the guns ---------------- */
await post(`/api/sessions/${cyc.id}/signon`, { deviceId: 'SPLIT-01', team: 'SP01', employees: ['SP01'] }, D);
const steal = await post(`/api/sessions/${cyc.id}/recounts/${b[0].id}/take`, { team: 'SP01' }, D);
check('A gun cannot take a bin shared out to someone else', steal.status === 409, String(steal.status));
// Ana counts two bins and is half way through a third
for (const t of a.slice(0, 2)) { await post(`/api/sessions/${cyc.id}/recounts/${t.id}/take`, { team: 'SP01' }, D); await post(`/api/sessions/${cyc.id}/recounts/${t.id}/done`, { team: 'SP01' }, D); }
await post(`/api/sessions/${cyc.id}/recounts/${a[2].id}/take`, { team: 'SP01' }, D);
const on = await j(await split([], true));
check('The office sees who is signed on, to add with a tap', on.signedOn.some((p) => p.badge === 'SP01' && p.name === 'Ana Split'), JSON.stringify(on.signedOn));

/* ---------------- share out what's left ---------------- */
const left = await j(await split(['SP02', 'SP03'], true));
check('Share out what\'s left: counted and in-progress bins are not shared', left.waiting === 27 && left.counted === 2 && left.kept.length === 1 && left.kept[0].bin === 'G01A003',
  JSON.stringify({ waiting: left.waiting, counted: left.counted, kept: left.kept }));
await split(['SP02', 'SP03']);
const b2 = await tasks('SP02'), c2 = await tasks('SP03'), a2 = await tasks('SP01');
check('…the waiting bins go between the two named', b2.length + c2.length === 27 && Math.abs(b2.length - c2.length) <= 5, `${b2.length}/${c2.length}`);
check('…and Ana keeps only the bin she is in the middle of', a2.length === 1 && a2[0].bin === 'G01A003', a2.map((t) => t.bin).join());

/* ---------------- undo ---------------- */
await post(`${L}/batches/${bid}/undo`);
const back = await tasks('SP02');
check('Undo puts the bins back to who they were for (the first split)', back.length === 10 && back.every((t) => /^G0[34]/.test(t.bin)), `${back.length} ${back.map((t) => t.bin).slice(0, 3)}`);
check('The split is in the log',
  (await get('/api/admin/audit?limit=30')).some((r) => r.action === 'shared a cycle count list between counters' && /SP01 G01–G02 \(10\)/.test(r.detail)));

/* ---------------- one list per team, kept apart ---------------- */
const per = await j(await post('/api/admin/sessions', { name: 'One list per team', mode: 'cycle' }));
const LP = `/api/admin/sessions/${per.id}/cycle`;
check('A program starts with one list a day', (await get(`${LP}/batches`)).separate === false);
await post(`${LP}/separate`, { on: true });
check('…and can keep each upload as its own list', (await get(`${LP}/batches`)).separate === true);
const t1 = await j(await post(`${LP}/lists`, { text: 'K01A001 K01A002', name: 'Team 1 — Freezer', team: 'SP01' }));
const t2 = await j(await post(`${LP}/lists`, { text: 'K02A001 K02A002 K02A003', name: 'Team 2 — Cooler', team: 'SP02' }));
const pl = (await get(`${LP}/batches`)).batches;
check('Two uploads the same day stay two lists, each with its own name', !t2.merged && pl.length === 2 && pl.some((x) => x.name === 'Team 1 — Freezer') && pl.some((x) => x.name === 'Team 2 — Cooler'),
  JSON.stringify(pl.map((x) => [x.name, x.bins])));
const pt1 = (await get(`/api/sessions/${per.id}/recounts?team=SP01`, D)).tasks, pt2 = (await get(`/api/sessions/${per.id}/recounts?team=SP02`, D)).tasks;
check('Each team\'s gun is offered its own list only', pt1.map((t) => t.bin).join() === 'K01A001,K01A002' && pt2.length === 3, `${pt1.map((t) => t.bin)} | ${pt2.map((t) => t.bin)}`);
check('Switching it on is in the log', (await get('/api/admin/audit?limit=30')).some((r) => r.action === 'kept each cycle count upload as its own list'));
await post(`${LP}/separate`, { on: false });
const t3 = await j(await post(`${LP}/lists`, { text: 'K03A001', name: 'Later' }));
check('Switched off, the next upload joins the day\'s list again', t3.merged === true, JSON.stringify({ merged: t3.merged }));

/* ---------------- the page ---------------- */
const fresh = await j(await post('/api/admin/sessions', { name: 'Split page', mode: 'cycle' }));
const L2 = `/api/admin/sessions/${fresh.id}/cycle`;
await post(`${L2}/lists`, { text: 'H01A001 H01A002 H02A001 H02A002 H03A001 H03A002', name: 'Page list' });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());
await page.goto(`${BASE}/cycle#today`);
await signIn(page);
await page.evaluate((id) => window.appApi.pickSession && window.appApi.pickSession(id), fresh.id); await page.waitForTimeout(1500);
await page.evaluate(() => window.appApi.showSub('today')); await page.waitForTimeout(400);
check('Page: the upload guide is at the top of Lists', await page.isVisible('#guideCard') && /How to upload and assign a list/.test(clean(await page.textContent('#guideCard')))
  && (await page.$$eval('#scrMain [data-sub="today"] > .card', (c) => c[0].id)) === 'guideCard');
check('Page: …with the steps, For included', (await page.$$eval('#guideCard .guide-steps li', (l) => l.length)) === 6 && /clock-in number/.test(clean(await page.textContent('#guideCard'))));
check('Page: the keep-apart switch starts off', !(await page.isChecked('#fSeparate')));
await page.check('#fSeparate'); await page.waitForTimeout(900);
check('Page: ticking it keeps each upload apart, and the page says so',
  (await get(`/api/admin/sessions/${fresh.id}/cycle/batches`)).separate === true && /not merged/.test(clean(await page.textContent('#mergeNote'))), clean(await page.textContent('#mergeNote')));
await page.screenshot({ path: `${S}screenshots/cycle-upload-guide.png` });
await page.uncheck('#fSeparate'); await page.waitForTimeout(700);
const splitBtn = page.locator('#batchTable button', { hasText: 'Split' }).first();
check('Page: each list that has bins waiting has a Split button', await splitBtn.isVisible());
await splitBtn.click(); await page.waitForTimeout(600);
check('Page: Split opens the panel, ready for clock-in numbers', await page.isVisible('#listSplit') && await page.evaluate(() => document.activeElement.id === 'fSplitWho'));
await page.fill('#fSplitWho', 'sp01 sp02 sp03'); await page.waitForTimeout(900);
const rows = (await page.$$eval('#splitPreview .split-row', (r) => r.map((x) => x.textContent.replace(/\s+/g, ' ').trim())));
check('Page: typing them shows each share before anything changes',
  rows.join('|') === 'Ana Split (SP01) — H01 · 2 bins|Ben Split (SP02) — H02 · 2 bins|Cy Split (SP03) — H03 · 2 bins', rows.join('|'));
await page.screenshot({ path: `${S}screenshots/cycle-split.png` });
await page.click('#btnSplitGo'); await page.waitForTimeout(1200);
check('Page: Split shares it out and says how', /Shared “Page list” between 3 counters/.test(clean(await page.textContent('#cycleMsg'))), clean(await page.textContent('#cycleMsg')).slice(0, 140));
check('Page: the list now reads For several', /several/.test(clean(await page.textContent('#batchTable'))));

/* ---------------- a sample Excel file to start from ---------------- */
await page.evaluate(() => window.appApi.showSub('today')); await page.waitForTimeout(300);
check('Page: a sample Excel file is offered beside the file picker, and in the guide', await page.isVisible('#btnSampleXlsx') && await page.isVisible('#btnSampleXlsx2'));
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnSampleXlsx')]);
const samplePath = `${S}screenshots/cycle-count-list-sample.xlsx`;
await dl.saveAs(samplePath);
check('Page: it downloads as an Excel file', dl.suggestedFilename() === 'cycle-count-list-sample.xlsx', dl.suggestedFilename());
const sheets = await page.evaluate(async (b64) => {
  const wb = window.XLSX.read(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), { type: 'array' });
  return { names: wb.SheetNames, first: window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 }) };
}, (await import('node:fs')).readFileSync(samplePath).toString('base64'));
check('…a Bins sheet headed Bin, with example bins, and a How to sheet', sheets.names.join() === 'Bins,How to' && sheets.first[0][0] === 'Bin' && sheets.first.length === 11, JSON.stringify(sheets.names));
await page.setInputFiles('#fListFile', samplePath); await page.waitForTimeout(800);
await page.fill('#fListName', 'From the sample');
await page.click('#btnSendList'); await page.waitForTimeout(1200);
const fromSample = (await get(`/api/admin/sessions/${fresh.id}/cycle/batches`)).batches;
check('…and the sample, sent as it is, goes out as a list of its ten bins', fromSample.some((x) => x.bins >= 10) || /10 bins|10 bin/.test(clean(await page.textContent('#cycleMsg'))), clean(await page.textContent('#cycleMsg')).slice(0, 140));
await browser.close();

console.log('\nerrors:', errors.length ? errors : 'none');
check('No script errors', !errors.length, errors.join(' | '));
console.log(`\n${results.filter(Boolean).length}/${results.length} split checks passed`);
if (results.some((r) => r === false)) process.exitCode = 1;
