/*
 * On a cycle count, a scanner is offered only its team's lists.
 *
 * Someone on a team (Cycle counts -> Teams) - the person who signs in for it or
 * anyone else on it - gets the lists sent to that team, and nothing else: not
 * another team's, not the lists sent for nobody. Those go to people on no team.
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
const post = (p, b = {}, h = A) => fetch(BASE + p, { method: 'POST', headers: h, body: JSON.stringify(b) });
const get = (p, h = A) => fetch(BASE + p, { headers: h }).then(j);

for (const [badge, name] of [['TO01', 'Tia One'], ['TO02', 'Tom Two'], ['TO03', 'Tess Three'], ['TO09', 'Ty Nine']]) await post('/api/admin/people/employees', { badge, name, equipment: [] });
const sess = await j(await post('/api/admin/sessions', { name: 'Team offer', mode: 'cycle' }));
const C = `/api/admin/sessions/${sess.id}/cycle`;
const team = async (n, badges) => { const t = await j(await post(`${C}/teams`, { number: n })); for (const b of badges) await post(`${C}/teams/${t.id}/members`, { badge: b }); return t; };
await team('1', ['TO01', 'TO02']); await team('2', ['TO03']);
await post(`${C}/lists`, { name: 'Shared', shares: [{ team: '1', bins: ['K01A001', 'K01A002', 'K01A003'] }, { team: '2', bins: ['K02A001', 'K02A002'] }] });
await post(`${C}/lists`, { text: 'K09A001 K09A002', name: 'For anyone', own: true });

const dev = await j(await post('/api/admin/devices', { name: 'OFFER-01' }));
const tok = (await j(await fetch(`${BASE}/api/devices/${dev.uid}`, { method: 'POST' }))).token;
const D = { ...hdr, authorization: 'Device ' + tok };
const bins = async (who) => (await get(`/api/sessions/${sess.id}/recounts?team=${who}`, D)).tasks.filter((t) => t.kind === 'cycle').map((t) => t.bin).sort().join(',');

check('The team\'s sign-in person gets only the team\'s bins: not team 2\'s, not the list for anyone', (await bins('TO01')) === 'K01A001,K01A002,K01A003', await bins('TO01'));
check('Someone else on the team gets the team\'s bins too', (await bins('TO02')) === 'K01A001,K01A002,K01A003', await bins('TO02'));
check('Team 2 gets only its own', (await bins('TO03')) === 'K02A001,K02A002', await bins('TO03'));
check('Someone on no team gets the list for anyone, and no team\'s bins', (await bins('TO09')) === 'K09A001,K09A002', await bins('TO09'));

const k1 = (await get(`/api/sessions/${sess.id}/recounts?team=TO02`, D)).tasks.find((t) => t.bin === 'K01A001');
const took = await post(`/api/sessions/${sess.id}/recounts/${k1.id}/take`, { team: 'TO02' }, D);
check('A teammate can take a bin made for the team\'s sign-in person', took.ok, String(took.status));
check('…then it is theirs, and no longer offered to the rest of the team', (await bins('TO01')) === 'K01A002,K01A003' && (await bins('TO02')).includes('K01A001'), `${await bins('TO01')} / ${await bins('TO02')}`);
const clash = await post(`/api/sessions/${sess.id}/recounts/${k1.id}/take`, { team: 'TO01' }, D);
check('…and a second scanner on the team cannot take it from them', clash.status === 409);
const k2 = (await get(`/api/sessions/${sess.id}/recounts?team=TO03`, D)).tasks.find((t) => t.bin === 'K02A001');
check('Another team cannot take a team\'s bin', (await post(`/api/sessions/${sess.id}/recounts/${k2.id}/take`, { team: 'TO01' }, D)).status === 409);

// a teammate who took a team bin and leaves it untouched: it goes back to the team
const k2b = (await get(`/api/sessions/${sess.id}/recounts?team=TO02`, D)).tasks.find((t) => t.bin === 'K01A002');
await post(`/api/sessions/${sess.id}/recounts/${k2b.id}/take`, { team: 'TO02' }, D);
check('…a team bin a teammate has taken is not offered to the rest of the team', !(await bins('TO01')).includes('K01A002'), await bins('TO01'));
const left = await j(await post(`/api/sessions/${sess.id}/recounts/${k2b.id}/leave`, { team: 'TO02' }, D));
check('Leave on a teammate\'s untouched team bin: it goes back to the team, open for anyone on it', left.released && left.status === 'open' && (await bins('TO01')).includes('K01A002') && (await bins('TO02')).includes('K01A002'), JSON.stringify({ released: left.released, status: left.status, team: left.team }));

/* the scanner */
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const gun = await (await browser.newContext({ viewport: { width: 480, height: 800 } })).newPage();
const errors = [];
gun.on('pageerror', (e) => errors.push(e.message));
gun.on('dialog', (d) => d.accept());
const g2 = await j(await post('/api/admin/devices', { name: 'OFFER-02' }));
await gun.goto(`${BASE}/?d=${g2.uid}`);
await gun.waitForSelector('#scrSignon.active'); await gun.waitForTimeout(400);
await gun.click('#btnModeCycle'); await gun.waitForTimeout(300);
await gun.selectOption('#fSession', String(sess.id));
await gun.fill('#fEmployee', 'TO02'); await gun.press('#fEmployee', 'Enter');
await gun.click('#btnStart'); await gun.waitForSelector('#scrAssign.active', { timeout: 90000 }); await gun.waitForTimeout(500);
await gun.click('#btnCycleOpen'); await gun.waitForSelector('#scrCycleOpen.active');
const open = await gun.$$eval('#cycleOpenList .item .top', (r) => r.map((x) => x.textContent.replace(/\s+/g, ' ').trim().slice(0, 7)));
check('On the scanner: Bins still open lists only the team\'s bins', open.sort().join(',') === 'K01A001,K01A002,K01A003', open.join(','));
check('…and says how many', /3/.test(clean(await gun.textContent('#cycleOpenSum'))), clean(await gun.textContent('#cycleOpenSum')));

/* shift change: the next person on the gun never sees the last person's list */
const T = async (sel) => clean(await gun.textContent(sel));
const gunBins = () => gun.evaluate(() => 0).then(async () => T('#recountCount'));
const signOn = async (badge) => {
  await gun.waitForSelector('#scrSignon.active'); await gun.waitForTimeout(300);
  if (!(await gun.isVisible('#btnModeCycle'))) { /* mode already picked */ } else { await gun.click('#btnModeCycle'); await gun.waitForTimeout(200); }
  await gun.selectOption('#fSession', String(sess.id));
  await gun.fill('#fEmployee', badge); await gun.press('#fEmployee', 'Enter');
  await gun.click('#btnStart'); await gun.waitForSelector('#scrAssign.active', { timeout: 90000 }); await gun.waitForTimeout(500);
};
await gun.click('#btnCycleOpenBack'); await gun.waitForSelector('#scrAssign.active');
check('My list says whose list it is', /List for Tom Two \(#TO02\)/.test(await T('#recountFor')), await T('#recountFor'));
await gun.click('#btnSignoff');
await signOn('TO03');
check('Signed off, then 2nd shift (team 2) signs on: only team 2\'s bins, as their list', (await T('#recountCount')) === '2' && /Tess Three/.test(await T('#recountFor')), `${await T('#recountCount')} · ${await T('#recountFor')}`);
// handed over without Sign off: the app is opened again and the next person signs on
await gun.reload(); await signOn('TO01');
check('Handed over without Sign off: the next person gets their own team\'s bins, not the last person\'s', (await T('#recountCount')) === '2' && /Tia One/.test(await T('#recountFor')), `${await T('#recountCount')} · ${await T('#recountFor')}`);
// the list cannot be loaded at sign-on: an empty list and a message, never the last person's
await gun.route('**/recounts?team=*', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"server busy"}' }));
await gun.reload(); await signOn('TO03');
const nothing = !(await gun.isVisible('#btnRecounts')) && !(await gun.isVisible('#btnCycleOpen'));
check('List could not load at sign-on: the gun shows none of the last person\'s bins, and says tap Refresh', nothing && /Could not load your list/.test(await T('#assignMsg')), `${await T('#recountCount')} · ${await T('#assignMsg')}`);
await gun.unroute('**/recounts?team=*');
await gun.click('#btnAssignRefresh'); await gun.waitForTimeout(800);
check('…and Refresh loads their own list', (await T('#recountCount')) === '2', await T('#recountCount'));
await browser.close();
check('No script errors', !errors.length, errors.join(' | '));
console.log(`\n${results.filter(Boolean).length}/${results.length} team offer checks passed`);
if (results.some((r) => r === false)) process.exitCode = 1;
