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
await browser.close();

console.log('\nerrors:', errors.length ? errors : 'none');
check('No script errors', !errors.length, errors.join(' | '));
console.log(`\n${results.filter(Boolean).length}/${results.length} cycle team checks passed`);
if (results.some((r) => r === false)) process.exitCode = 1;
