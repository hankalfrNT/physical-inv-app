/*
 * One upload shared between teams.
 *
 * After Upload to review, Share between teams lists the teams on Cycle counts →
 * Teams with how many bins each gets: shared evenly to start, any number
 * changed by hand. Or the file says, in a Team column. Send makes a list for
 * each team, for the person who signs in for it.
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
const post = (p, b = {}) => fetch(BASE + p, { method: 'POST', headers: A, body: JSON.stringify(b) });
const get = (p) => fetch(BASE + p, { headers: A }).then(j);

for (const [badge, name] of [['SH01', 'Ada One'], ['SH02', 'Bo Two'], ['SH03', 'Cal Three']]) await post('/api/admin/people/employees', { badge, name, equipment: [] });
const sess = await j(await post('/api/admin/sessions', { name: 'Shared lists', mode: 'cycle' }));
const C = `/api/admin/sessions/${sess.id}/cycle`;
const team = async (n, badges) => { const t = await j(await post(`${C}/teams`, { number: n })); for (const b of badges) await post(`${C}/teams/${t.id}/members`, { badge: b }); return t; };
await team('1', ['SH01']); await team('2', ['SH02']); await team('3', ['SH03']); await team('4', []);
const batches = async () => (await get(`${C}/batches`)).batches;
const binsOf = async (id) => (await get(`${C}/batches/${id}/results`)).bins.map((b) => b.bin);

/* ---------------- the API ---------------- */
const pv = await j(await post(`${C}/lists`, { csv: 'Bin,Team\nQ01A001,1\nQ01A002,2\nQ01A003,\n', preview: true }));
check('Preview: the teams to share between come with it, with who signs in', pv.teams.map((t) => `${t.number}:${t.signsIn}`).join(',') === '1:SH01,2:SH02,3:SH03,4:', JSON.stringify(pv.teams));
check('Preview: a file\'s Team column says which team counts which bin', JSON.stringify(pv.fileTeams) === JSON.stringify({ Q01A001: '1', Q01A002: '2' }), JSON.stringify(pv.fileTeams));
check('Preview: a file without one has none', !('fileTeams' in (await j(await post(`${C}/lists`, { csv: 'Bin\nQ01A001\n', preview: true })))));
let before = (await batches()).length;
const bad = [
  [{ team: '9', bins: ['Q02A001'] }, /team 9 is not on/],
  [{ team: '4', bins: ['Q02A001'] }, /team 4 has nobody on it/],
  [[{ team: '1', bins: ['Q02A001'] }, { team: '2', bins: ['Q02A001'] }], /given to two teams/],
];
for (const [shares, re] of bad) {
  const r = await post(`${C}/lists`, { shares: Array.isArray(shares) ? shares : [shares] });
  const e = (await j(r)).error || '';
  check(`A bad share is refused, saying why (${re.source})`, r.status >= 400 && re.test(e), e);
}
check('…and a refused share sends nothing at all', (await batches()).length === before);
const sent = await j(await post(`${C}/lists`, { name: 'Morning', shares: [{ team: '1', bins: ['Q03A002', 'Q03A001'] }, { team: 'Team 2', bins: ['Q04A001'] }] }));
let all = await batches();
const l1 = all.find((b) => b.name === 'Morning · Team 1');
const l2 = all.find((b) => b.name === 'Morning · Team 2');
check('Send with shares: a list for each team, named after it', sent.lists.length === 2 && l1 && l2 && all.length === before + 2, all.map((b) => b.name).join(' | '));
check('…for the person who signs in for that team', sent.lists.map((l) => l.for).join(',') === 'SH01,SH02');
check('…each with only its own bins, in walk order', (await binsOf(l1.id)).join() === 'Q03A001,Q03A002' && (await binsOf(l2.id)).join() === 'Q04A001');

/* ---------------- the page ---------------- */
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('dialog', (d) => d.accept());
await page.goto(`${BASE}/cycle#today`);
await signIn(page);
await page.selectOption('#fSessionPick', String(sess.id)).catch(() => {}); await page.waitForTimeout(800);
await page.evaluate(() => window.appApi.showSub('today')); await page.waitForTimeout(300);
const xlsx = async (rows, file) => {
  const b64 = await page.evaluate(async (r) => {
    if (!window.XLSX) await new Promise((res) => { const sc = document.createElement('script'); sc.src = '/vendor/xlsx.full.min.js'; sc.onload = res; document.head.appendChild(sc); });
    const wb = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.aoa_to_sheet(r), 'Bins');
    return window.XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
  }, rows);
  const path = `${S}screenshots/${file}`;
  (await import('node:fs')).writeFileSync(path, Buffer.from(b64, 'base64'));
  return path;
};
const upload = async (path) => {
  await page.setInputFiles('#fListFile', path); await page.waitForTimeout(800);
  await page.click('#btnUploadReview'); await page.waitForTimeout(1500);
};
const rowsNow = () => page.$$eval('#shareRows tr', (r) => r.map((x) => ({ team: x.dataset.team, off: x.classList.contains('off'), n: x.querySelector('input[type=number]')?.value ?? x.lastElementChild.textContent.trim(), who: x.children[2].textContent.trim() })));
const total = () => page.textContent('#shareTotal').then(clean);

// 100 bins, no Team column: shared by count
const hundred = [];
for (let a = 1; a <= 4; a++) for (let p = 1; p <= 25; p++) hundred.push(`W${String(a).padStart(2, '0')}A${String(p).padStart(3, '0')}`);
await upload(await xlsx([['Bin'], ...[...hundred].reverse().map((b) => [b])], 'share-100.xlsx'));
check('Review: Share between teams is offered, off to start', await page.isVisible('#shareBox') && !(await page.isChecked('#fShareOn')) && await page.isHidden('#shareBody'));
await page.check('#fShareOn'); await page.waitForTimeout(200);
let rows = await rowsNow();
check('Ticked: every team on the Teams tab, shared evenly to start', rows.map((r) => `${r.team}:${r.n}`).join(',') === '1:25,2:25,3:25,4:25', JSON.stringify(rows));
check('…with who signs in for each, and a team with nobody on it said so', /Ada One \(SH01\)/.test(rows[0].who) && rows[3].who === 'nobody on it yet', rows.map((r) => r.who).join(' | '));
check('…and For is not used while the list is shared', await page.isDisabled('#fListFor'));
await page.uncheck('#shareRows tr[data-team="4"] input[type=checkbox]'); await page.waitForTimeout(200);
rows = await rowsNow();
check('A team ticked off: the bins are shared between the rest', rows.map((r) => `${r.team}:${r.n}`).join(',') === '1:34,2:33,3:33,4:0' && rows[3].off, JSON.stringify(rows));
check('…and the total says what Send will do', /All 100 bins given out — 3 lists on Send: Team 1 34 · Team 2 33 · Team 3 33/.test(await total()), await total());
await page.fill('#shareRows tr[data-team="1"] input[type=number]', '50');
await page.fill('#shareRows tr[data-team="2"] input[type=number]', '20');
await page.fill('#shareRows tr[data-team="3"] input[type=number]', '20'); await page.waitForTimeout(200);
check('Numbers changed by hand: the bins not yet given out are counted', /10 bins are not given to a team yet/.test(await total()) && (await page.getAttribute('#shareTotal', 'class')).includes('bad'), await total());
before = (await batches()).length;
await page.click('#btnSendList'); await page.waitForTimeout(800);
check('…and Send will not go until they add up', /do not add up/.test(clean(await page.textContent('#cycleMsg'))) && (await batches()).length === before, clean(await page.textContent('#cycleMsg')));
await page.fill('#shareRows tr[data-team="3"] input[type=number]', '30'); await page.waitForTimeout(200);
await page.fill('#fListName', 'Night');
await page.screenshot({ path: `${S}screenshots/cycle-share-teams.png`, fullPage: true });
await page.click('#btnSendList');
await page.waitForFunction(() => /Sent 3 lists/.test(document.getElementById('cycleMsg').textContent), null, { timeout: 20000 }).catch(() => {});
check('Send: a list per team', /Sent 3 lists, one per team: Team 1 — 50 bins for SH01 · Team 2 — 20 bins for SH02 · Team 3 — 30 bins for SH03/.test(clean(await page.textContent('#cycleMsg'))), clean(await page.textContent('#cycleMsg')));
all = await batches();
const night = (n) => all.find((b) => b.name === `Night · Team ${n}`);
const walk = [...hundred].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
check('…each a block of the walk: team 1 the first 50 bins, team 2 the next 20, team 3 the last 30',
  (await binsOf(night(1).id)).join() === walk.slice(0, 50).join() && (await binsOf(night(2).id)).join() === walk.slice(50, 70).join() && (await binsOf(night(3).id)).join() === walk.slice(70).join());
check('…and the review is put away, For usable again', await page.isHidden('#reviewBox') && !(await page.isDisabled('#fListFor')));

// a Team column in the file
const fileRows = [['Bin', 'Team'], ...Array.from({ length: 12 }, (_, i) => [`V01A${String(i + 1).padStart(3, '0')}`, i < 8 ? '1' : 'Team 2'])];
await upload(await xlsx(fileRows, 'share-file-teams.xlsx'));
check('A file with a Team column: the review says so, Share is on by itself', /The file has a Team column: 2 teams/.test(clean(await page.textContent('#reviewLines'))) && await page.isChecked('#fShareOn'), clean(await page.textContent('#reviewLines')));
check('…and it says the lists go out a team each, not For or today\'s list', /Shared between teams: each team’s bins go out as a list of its own/.test(clean(await page.textContent('#reviewLines')))
  && !/For is blank|Joins today/.test(clean(await page.textContent('#reviewLines'))), clean(await page.textContent('#reviewLines')));
rows = await rowsNow();
check('…the counts are the file\'s', rows.map((r) => `${r.team}:${r.n}`).join(',') === '1:8,2:4' && await page.isHidden('#btnShareEven'), JSON.stringify(rows));
await page.fill('#fListName', 'From file');
await page.click('#btnSendList');
await page.waitForFunction(() => /Sent 2 lists/.test(document.getElementById('cycleMsg').textContent), null, { timeout: 20000 }).catch(() => {});
all = await batches();
const ff = (n) => all.find((b) => b.name === `From file · Team ${n}`);
check('Send: each team gets the bins the file gave it', ff(1) && ff(2) && (await binsOf(ff(1).id)).length === 8 && (await binsOf(ff(2).id)).join() === 'V01A009,V01A010,V01A011,V01A012', all.map((b) => b.name).join(' | '));

// a team in the file that is not on the Teams tab
await upload(await xlsx([['Bin', 'Team'], ['U01A001', '1'], ['U01A002', '9']], 'share-unknown.xlsx'));
check('A team in the file not on the Teams tab: said, and Send will not go', /Team 9 in the file is not on Cycle counts → Teams/.test(await total()), await total());

// a plain upload later the same day: it does not join a team's list
const plain = await j(await post(`${C}/lists`, { text: 'P01A001 P01A002' }));
check('A plain list later the same day does not join a team\'s list', !plain.merged && !/· Team \d/.test(plain.batch.name), JSON.stringify({ merged: plain.merged, name: plain.batch.name }));
const plain2 = await j(await post(`${C}/lists`, { text: 'P01A003' }));
check('…the next plain one joins that day\'s list as before', plain2.merged && plain2.batch.id === plain.batch.id, JSON.stringify({ merged: plain2.merged, name: plain2.batch.name }));

// the sample has the Team column
const dl = page.waitForEvent('download');
await page.click('#btnSampleXlsx');
const d = await dl;
const sample = await d.path();
const head = await page.evaluate(async (b64) => {
  const wb = window.XLSX.read(b64, { type: 'base64' });
  return window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })[0];
}, (await import('node:fs')).readFileSync(sample).toString('base64'));
check('The sample Excel has a Team column beside Bin', JSON.stringify(head) === '["Bin","Team"]', JSON.stringify(head));

await browser.close();
check('No script errors', !errors.length, errors.join(' | '));
console.log(`\n${results.filter(Boolean).length}/${results.length} share checks passed`);
if (results.some((r) => r === false)) process.exitCode = 1;
