/*
 * Teams for a cycle count: a roster on the Cycle counts page.
 *
 * Several groups count at once, one gun each. The office keeps team numbers,
 * who is on each, and who signs in on the team's gun - the clock-in number
 * that goes in a list's For box. A person is on one team at a time.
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
const del = (p, h = A) => fetch(BASE + p, { method: 'DELETE', headers: h });
const get = (p, h = A) => fetch(BASE + p, { headers: h }).then(j);

for (const [badge, name] of [['CT01', 'Ana Lima'], ['CT02', 'Ben Cole'], ['CT03', 'Cy Dunn'], ['CT04', 'Di Park']]) await post('/api/admin/people/employees', { badge, name, equipment: [] });
const cyc = await j(await post('/api/admin/sessions', { name: 'Team roster', mode: 'cycle' }));
const T = `/api/admin/sessions/${cyc.id}/cycle/teams`;

/* ---------------- teams ---------------- */
const t1 = await j(await post(T, { number: '1' }));
const t2 = await j(await post(T, { number: 'Team 2' }));
check('Team numbers are added ("Team 2" reads as 2)', t1.number === '1' && t2.number === '2', `${t1.number} ${t2.number}`);
check('The same number twice is refused', (await post(T, { number: '1' })).status === 409);
check('A blank number is refused', (await post(T, { number: '  ' })).status === 400);
let list = await get(T);
check('The crew to pick from comes with the teams', list.employees.some((e) => e.badge === 'CT01' && e.name === 'Ana Lima'));

/* ---------------- people ---------------- */
const a1 = await j(await post(`${T}/${t1.id}/members`, { badge: 'ct01' }));
await post(`${T}/${t1.id}/members`, { badge: 'CT02' });
await post(`${T}/${t2.id}/members`, { badge: 'CT03' });
list = await get(T);
const team = (n) => list.teams.find((t) => t.number === n);
check('People go on a team, by clock-in number', team('1').members.map((m) => m.badge).join() === 'CT01,CT02' && team('2').members[0].name === 'Cy Dunn');
check('The first one on signs in on the gun', a1.lead === true && team('1').lead === 'CT01' && team('1').leadName === 'Ana Lima');
check('Someone not on the crew list is refused, by number', await post(`${T}/${t1.id}/members`, { badge: 'NOPE9' }).then(async (r) => r.status === 400 && /NOPE9/.test((await j(r)).error)));
check('The same person twice on one team is refused', (await post(`${T}/${t1.id}/members`, { badge: 'CT02' })).status === 409);
const mv = await j(await post(`${T}/${t2.id}/members`, { badge: 'CT02' }));
list = await get(T);
check('A person is on one team at a time: adding them to another moves them', mv.movedFrom === '1' && !team('1').members.some((m) => m.badge === 'CT02') && team('2').members.some((m) => m.badge === 'CT02'));
await post(`${T}/${t2.id}`, { lead: 'CT02' });
list = await get(T);
check('Who signs in can be changed to another member', team('2').lead === 'CT02');
check('…but only to a member', (await post(`${T}/${t2.id}`, { lead: 'CT01' })).status === 400);
await del(`${T}/${t2.id}/members/CT02`);
list = await get(T);
check('Taking off the one who signs in hands it to the next member', team('2').lead === 'CT03' && team('2').members.length === 1);

/* ---------------- the lists show the team ---------------- */
const L = `/api/admin/sessions/${cyc.id}/cycle`;
await post(`${L}/lists`, { text: 'R01A001 R01A002', name: 'Team 1 — Freezer', team: 'CT01' });
check('The lists know which team a For number is on', (await get(`${L}/batches`)).teamOf.CT01 === '1');

/* ---------------- who may ---------------- */
await post('/api/admin/users', { username: 'CTLIST', name: 'List Only', password: 'cold-room-22', mustChange: false, access: ['cycle.today'] });
const lt = (await j(await post('/api/admin/login', { username: 'CTLIST', password: 'cold-room-22' }, hdr))).token;
const LH = { ...hdr, authorization: 'Bearer ' + lt };
check('A login without the Teams tab cannot change the teams', (await post(T, { number: '9' }, LH)).status === 403);
check('…nor read them', (await fetch(BASE + T, { headers: LH })).status === 403);

/* ---------------- removing ---------------- */
const t3 = await j(await post(T, { number: '3' }));
await post(`${T}/${t3.id}/members`, { badge: 'CT04' });
await del(`${T}/${t3.id}`);
list = await get(T);
check('Removing a team takes its people off with it', !team('3') && !list.teams.some((t) => t.members.some((m) => m.badge === 'CT04')));
await post(`${T}/${t1.id}/members`, { badge: 'CT04' });
check('…and they can go on another team after', (await get(T)).teams.find((t) => t.number === '1').members.some((m) => m.badge === 'CT04'));
const log = await get('/api/admin/audit?limit=40');
check('The changes are in the log', ['added a cycle count team', 'added a person to a cycle count team', 'took a person off a cycle count team', 'removed a cycle count team', 'changed who signs in for a cycle count team']
  .every((a) => log.some((r) => r.action === a)));

/* ---------------- the page ---------------- */
const fresh = await j(await post('/api/admin/sessions', { name: 'Teams page', mode: 'cycle' }));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());
await page.goto(`${BASE}/cycle#teams`);
await signIn(page);
await page.evaluate((id) => window.appApi.pickSession && window.appApi.pickSession(id), fresh.id); await page.waitForTimeout(1500);
await page.evaluate(() => window.appApi.showSub('teams')); await page.waitForTimeout(500);
check('Page: Cycle counts has a Teams tab', await page.isVisible('#teamsCard') && /No teams yet/.test(clean(await page.textContent('#teamCards'))));
await page.fill('#fTeamNo', '4'); await page.press('#fTeamNo', 'Enter'); await page.waitForTimeout(700);
await page.fill('#fTeamNo', '5'); await page.click('#btnTeamAdd'); await page.waitForTimeout(700);
check('Page: teams are added, a card each', (await page.$$eval('#teamCards .cteam', (c) => c.map((x) => x.dataset.team))).join() === '4,5');
check('Page: the new team\'s add box is ready to type in', await page.evaluate(() => document.activeElement.classList.contains('cteam-add') && document.activeElement.closest('.cteam').dataset.team === '5'));
const addTo = async (n, v) => { const sel = `.cteam[data-team="${n}"] .cteam-add`; await page.fill(sel, v); await page.press(sel, 'Enter'); await page.waitForTimeout(700); };
await addTo('4', 'CT01');
await addTo('4', 'Ben Cole');          // by name, from the crew list
await addTo('5', 'CT03');
const chips4 = () => page.$$eval('.cteam[data-team="4"] .bin-chip', (c) => c.map((x) => x.firstChild.textContent));
check('Page: people go on by clock-in number or by name', (await chips4()).join('|') === 'Ana Lima (CT01) · signs in|Ben Cole (CT02)', (await chips4()).join('|'));
check('Page: the card says which number to put in For', /Use CT01 in a list's For box/.test(clean(await page.textContent('.cteam[data-team="4"]'))));
await page.selectOption('.cteam[data-team="4"] .cteam-lead', 'CT02'); await page.waitForTimeout(700);
check('Page: who signs in can be changed', /Use CT02 in a list's For box/.test(clean(await page.textContent('.cteam[data-team="4"]'))));
await page.screenshot({ path: `${S}screenshots/cycle-teams.png` });
await page.click('.cteam[data-team="4"] .bin-chip:first-child button'); await page.waitForTimeout(700);
check('Page: ✕ takes a person off', (await chips4()).join('|') === 'Ben Cole (CT02) · signs in', (await chips4()).join('|'));
await page.locator('.cteam[data-team="5"] button', { hasText: 'Remove team' }).click(); await page.waitForTimeout(700);
check('Page: Remove team takes the card away', (await page.$$eval('#teamCards .cteam', (c) => c.map((x) => x.dataset.team))).join() === '4');
await post(`/api/admin/sessions/${fresh.id}/cycle/lists`, { text: 'R09A001', name: 'For Ben', team: 'CT02' });
await page.reload(); await page.waitForSelector('#scrMain.active'); await page.waitForTimeout(1500);
await page.selectOption('#fSessionPick', String(fresh.id)).catch(() => {}); await page.waitForTimeout(800);
await page.evaluate(() => window.appApi.showSub('today')); await page.waitForTimeout(500);
check('Page: on Lists, For shows the team too', /CT02 · Team 4/.test(clean(await page.textContent('#batchTable'))), clean(await page.textContent('#batchTable')).slice(0, 160));

/* ---------------- team numbers on Still open and Results ---------------- */
const F = `/api/admin/sessions/${fresh.id}/cycle`;
await post(`${F}/lists`, { text: 'R09A002', team: 'CT02' });
const gd = await j(await post('/api/admin/devices', { name: 'CTEAM-01' }));
const gt = (await j(await fetch(`${BASE}/api/devices/${gd.uid}`, { method: 'POST' }))).token;
const G = { ...hdr, authorization: 'Device ' + gt };
await post(`/api/sessions/${fresh.id}/signon`, { deviceId: 'CTEAM-01', team: 'CT02', employees: ['CT02'] }, G);
const mine = (await get(`/api/sessions/${fresh.id}/recounts?team=CT02`, G)).tasks;
const r1 = mine.find((t) => t.bin === 'R09A001');
await post(`/api/sessions/${fresh.id}/recounts/${r1.id}/take`, { team: 'CT02' }, G);
await post(`/api/sessions/${fresh.id}/counts`, [{ clientId: 'ct-1', palletId: 'PT-1', qty: 12, location: 'R09A001', team: 'CT02', employees: ['CT02'], deviceId: 'CTEAM-01', recountId: r1.id, pass: 1, scannedAt: new Date().toISOString() }], G);
await post(`/api/sessions/${fresh.id}/recounts/${r1.id}/done`, { team: 'CT02' }, G);
const openRows = await get(`${F}/open`);
check('Still open: each bin carries its team number', openRows.find((r) => r.bin === 'R09A002')?.teamNo === '4', JSON.stringify(openRows.map((r) => [r.bin, r.teamNo])));
const bid = (await get(`${F}/batches`)).batches[0].id;
const res = await get(`${F}/batches/${bid}/results`);
check('Results: each line carries the counter\'s team number', res.rows.find((x) => x.bin === 'R09A001')?.team === '4', JSON.stringify(res.rows.map((x) => [x.bin, x.team])));
const csvText = await fetch(`${BASE}${F}/batches/${bid}/results.csv`, { headers: A }).then((r) => r.text());
check('Results CSV: a Team column', /Counted by,Team,Counted at/.test(csvText.split('\n')[0]) && /,4,/.test(csvText), csvText.split('\n').slice(0, 2).join(' / '));
await page.reload(); await page.waitForSelector('#scrMain.active'); await page.waitForTimeout(1500);
await page.selectOption('#fSessionPick', String(fresh.id)).catch(() => {}); await page.waitForTimeout(800);
await page.evaluate(() => window.appApi.showSub('open')); await page.waitForTimeout(500);
const openHead = await page.$$eval('#openTable th', (t) => t.map((x) => x.textContent.trim()));
check('Page: Still open has a Team column, showing the team', openHead.some((h) => /^Team/i.test(h)) && /Team 4/.test(clean(await page.textContent('#openTable'))), openHead.join('|'));
await page.evaluate(() => window.appApi.showSub('results')); await page.waitForTimeout(400);
await page.selectOption('#fResultsList', String(bid)); await page.waitForTimeout(900);
check('Page: Results shows the team beside who counted', /Ben Cole \(CT02\)\s*Team 4/.test(clean(await page.textContent('#resultsTable'))), clean(await page.textContent('#resultsTable')).slice(0, 200));
check('Page: …and a Team picker with the teams that counted', (await page.$$eval('#fResultsTeam option', (o) => o.map((x) => x.textContent))).join('|') === 'All teams|Team 4');
check('Page: Lists, Counted by shows the team', (await page.evaluate(() => window.appApi.showSub('today')), /CT02 · Team 4/.test(clean(await page.textContent('#batchTable')))));

/* ---------------- upload to review, a thousand bins and more ---------------- */
await post(`${F}/separate`, { on: true });
const before = (await get(`${F}/batches`)).batches.length;
const pv = await j(await post(`${F}/lists`, { text: 'R09A002 R10A001 R10A002', team: 'CT02', preview: true }));
check('Preview: says what would happen and writes nothing', pv.preview && pv.bins.join() === 'R10A001,R10A002' && pv.skipped.join() === 'R09A002' && pv.newBins.length === 2
  && pv.forTeam === '4' && pv.forName === 'Ben Cole' && (await get(`${F}/batches`)).batches.length === before, JSON.stringify({ bins: pv.bins, skipped: pv.skipped, forTeam: pv.forTeam }));
const big = [];
for (let a = 1; a <= 30; a++) for (let p = 1; p <= 50; p++) big.push(`Z${String(a).padStart(2, '0')}A${String(p).padStart(3, '0')}`);
const xlsxPath = `${S}screenshots/cycle-1500-bins.xlsx`;
await page.reload(); await page.waitForSelector('#scrMain.active'); await page.waitForTimeout(1200);
await page.selectOption('#fSessionPick', String(fresh.id)).catch(() => {}); await page.waitForTimeout(800);
await page.evaluate(() => window.appApi.showSub('today')); await page.waitForTimeout(300);
const b64 = await page.evaluate(async (bins) => {
  if (!window.XLSX) await new Promise((res) => { const sc = document.createElement('script'); sc.src = '/vendor/xlsx.full.min.js'; sc.onload = res; document.head.appendChild(sc); });
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet([['Bin'], ...bins.map((b) => [b])]), 'Bins');
  return window.XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
}, [...big, 'R09A002']);
(await import('node:fs')).writeFileSync(xlsxPath, Buffer.from(b64, 'base64'));
const cols = await page.$$eval('.src-grid .src-col', (c) => c.map((x) => ({ h: x.querySelector('h3').textContent.replace(/\s+/g, ' ').trim(), top: Math.round(x.getBoundingClientRect().top), left: Math.round(x.getBoundingClientRect().left) })));
check('Page: three ways in, side by side, each with its heading', cols.length === 3 && cols.map((c) => c.h).join('|') === '1 Type or scan|2 Upload a file|3 Fill the box from'
  && new Set(cols.map((c) => c.top)).size === 1 && cols[0].left < cols[1].left && cols[1].left < cols[2].left, JSON.stringify(cols));
check('Page: …each with its own controls', !!(await page.$('#srcType #fBinAdd')) && !!(await page.$('#srcFile #fListFile')) && !!(await page.$('#srcFile #btnUploadReview')) && !!(await page.$('#srcFill #btnFill')));
await page.screenshot({ path: `${S}screenshots/cycle-three-ways.png` });
check('Page: Upload to review waits for a file', await page.isDisabled('#btnUploadReview'));
await page.setInputFiles('#fListFile', xlsxPath); await page.waitForTimeout(1000);
await page.fill('#fListFor', 'CT02');
await page.click('#btnUploadReview'); await page.waitForTimeout(2000);
const review = clean(await page.textContent('#reviewBox'));
check('Page: the review says how many, what is left off, and for whom', await page.isVisible('#reviewBox') && /1,500 bins to send/.test(review) && /R09A002/.test(review) && /Ben Cole \(CT02\) · Team 4/.test(review) && /own list/.test(review), review.slice(0, 300));
check('Page: the bins are in the box to check: 400 shown, the rest counted', (await page.$$eval('#binChips .bin-chip', (c) => c.length)) === 401 && /\+1,100 more/.test(clean(await page.textContent('#binChips'))));
check('Page: …and nothing has gone out yet', (await get(`${F}/batches`)).batches.length === before);
await page.screenshot({ path: `${S}screenshots/cycle-upload-review.png` });
const t0 = Date.now();
await page.click('#btnSendList'); await page.waitForFunction(() => /Sent “/.test(document.getElementById('cycleMsg').textContent), null, { timeout: 30000 });
const took = Date.now() - t0;
const lists = (await get(`${F}/batches`)).batches;
const bigList = lists.find((x) => x.bins === 1500);
check('Send: the reviewed 1,500 go out as one list, quickly', lists.length === before + 1 && bigList && took < 15000, `${took} ms · ${lists.map((x) => x.bins).join(',')}`);
check('…the review is put away', await page.isHidden('#reviewBox'));
check('…and the team\'s gun is offered all 1,500 (plus its other bin)', (await get(`/api/sessions/${fresh.id}/recounts?team=CT02`, G)).tasks.length === 1501);
const huge = Array.from({ length: 10001 }, (_, i) => `Y${String(i).padStart(6, '0')}`).join(' ');
const tooBig = await post(`${F}/lists`, { text: huge });
check('More than 10,000 bins in one list is refused, saying so', tooBig.status === 400 && /10,000/.test((await j(tooBig)).error || ''));
await browser.close();

console.log('\nerrors:', errors.length ? errors : 'none');
check('No script errors', !errors.length, errors.join(' | '));
console.log(`\n${results.filter(Boolean).length}/${results.length} cycle team checks passed`);
if (results.some((r) => r === false)) process.exitCode = 1;
