/*
 * A word from the office to the floor.
 *
 * A supervisor watching the dashboard can see a team stalled in an aisle and
 * has no way to say so through ear defenders. A message goes to one team or to
 * all of them, lands on the handheld, and is acknowledged from the gun - so the
 * dashboard shows who read it rather than who was told.
 */
import { chromium } from 'playwright-core';
import { expandSubTabs, pickSession } from './helpers.mjs';

const S = new URL('.', import.meta.url).pathname;
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];
const check = (s, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const clean = (t) => (t || '').replace(/\s+/g, ' ').trim();
const hdr = { 'content-type': 'application/json' };
const j = (r) => r.json();
const tok = (await j(await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'changeme', name: 'Dana Whitfield' }) }))).token;
const A = { ...hdr, authorization: 'Bearer ' + tok };
const csv = { authorization: 'Bearer ' + tok, 'content-type': 'text/csv' };

const BINS = 'Bin Location,Zone,Aisle\nF01A001,Freezer,F01\nF01A003,Freezer,F01\nF02A001,Freezer,F02\n';
const sess = await j(await fetch(`${BASE}/api/admin/sessions`, { method: 'POST', headers: A, body: JSON.stringify({ name: 'radio silence' }) }));
await fetch(`${BASE}/api/admin/sessions/${sess.id}/master?kind=bins`, { method: 'POST', headers: csv, body: BINS });
await fetch(`${BASE}/api/admin/sessions/${sess.id}/settings`, { method: 'POST', headers: A, body: JSON.stringify({ guided: false, askComments: false }) });

const mkDevice = async (name) => {
  const d = await j(await fetch(`${BASE}/api/admin/devices`, { method: 'POST', headers: A, body: JSON.stringify({ name }) }));
  const t = (await j(await fetch(`${BASE}/api/devices/${d.uid}`, { method: 'POST' }))).token;
  return { ...d, name, H: { ...hdr, authorization: 'Device ' + t } };
};
const one = await mkDevice('MSG-01');      // team 1
const two = await mkDevice('MSG-02');      // team 2
for (const [dev, team] of [[one, '1'], [two, '2']]) {
  await fetch(`${BASE}/api/sessions/${sess.id}/signon`, { method: 'POST', headers: dev.H, body: JSON.stringify({ deviceId: dev.name, team, employees: ['E1001'] }) });
}

/* ---------------- one team, not the other ---------------- */
const sent = await j(await fetch(`${BASE}/api/admin/sessions/${sess.id}/messages`, { method: 'POST', headers: A,
  body: JSON.stringify({ team: '1', body: '  Come to the dock   when you finish this aisle ' }) }));
check('A message is addressed to a team, and tidied up on the way in',
  sent.team === '1' && sent.body === 'Come to the dock when you finish this aisle', JSON.stringify(sent.body));
check('It says who sent it', sent.sent_by === 'Dana Whitfield', sent.sent_by);

const forOne = await j(await fetch(`${BASE}/api/sessions/${sess.id}/messages?team=1`, { headers: one.H }));
check('The team it was sent to has it', forOne.messages.length === 1 && forOne.messages[0].body === sent.body);
const forTwo = await j(await fetch(`${BASE}/api/sessions/${sess.id}/messages?team=2`, { headers: two.H }));
check('The team it was not sent to does not', forTwo.messages.length === 0, `${forTwo.messages.length} message(s)`);

await fetch(`${BASE}/api/admin/sessions/${sess.id}/messages`, { method: 'POST', headers: A,
  body: JSON.stringify({ body: 'Fifteen minute break at 10', urgent: true }) });
check('A message to every team reaches both',
  (await j(await fetch(`${BASE}/api/sessions/${sess.id}/messages?team=2`, { headers: two.H }))).messages.length === 1
  && (await j(await fetch(`${BASE}/api/sessions/${sess.id}/messages?team=1`, { headers: one.H }))).messages.length === 2);
check('An urgent one is offered first, whatever order it was sent in',
  (await j(await fetch(`${BASE}/api/sessions/${sess.id}/messages?team=1`, { headers: one.H }))).messages[0].urgent === true);
check('An empty message is refused rather than flashing a blank banner at a counter',
  (await fetch(`${BASE}/api/admin/sessions/${sess.id}/messages`, { method: 'POST', headers: A, body: JSON.stringify({ body: '   ' }) })).status === 400);
check('Sending needs a supervisor sign-in',
  (await fetch(`${BASE}/api/admin/sessions/${sess.id}/messages`, { method: 'POST', headers: hdr, body: JSON.stringify({ body: 'hello' }) })).status === 401);

/* ---------------- acknowledging ---------------- */
await fetch(`${BASE}/api/sessions/${sess.id}/messages/${sent.id}/ack`, { method: 'POST', headers: one.H, body: JSON.stringify({ team: '1' }) });
check('Once a scanner says it has read one, that scanner is not shown it again',
  (await j(await fetch(`${BASE}/api/sessions/${sess.id}/messages?team=1`, { headers: one.H }))).messages.every((m) => m.id !== sent.id));
const listed = (await j(await fetch(`${BASE}/api/admin/sessions/${sess.id}/messages`, { headers: A }))).messages;
const mine = listed.find((m) => m.id === sent.id);
check('...and the dashboard says which scanner read it', mine.acks === 1 && /MSG-01/.test(mine.ack_devices), mine.ack_devices);
check('...out of the scanners it was meant for', mine.sent_to === 1, `${mine.acks} of ${mine.sent_to}`);
check('Acknowledging twice does not count twice',
  (await fetch(`${BASE}/api/sessions/${sess.id}/messages/${sent.id}/ack`, { method: 'POST', headers: one.H, body: JSON.stringify({ team: '1' }) })).ok
  && (await j(await fetch(`${BASE}/api/admin/sessions/${sess.id}/messages`, { headers: A }))).messages.find((m) => m.id === sent.id).acks === 1);

const all = listed.find((m) => !m.team);
await fetch(`${BASE}/api/admin/sessions/${sess.id}/messages/${all.id}`, { method: 'DELETE', headers: A });
check('A supervisor can take a message off the scanners without losing what was said',
  (await j(await fetch(`${BASE}/api/sessions/${sess.id}/messages?team=2`, { headers: two.H }))).messages.length === 0
  && (await j(await fetch(`${BASE}/api/admin/sessions/${sess.id}/messages`, { headers: A }))).messages.some((m) => m.id === all.id));
check('Sending is recorded in the log',
  (await j(await fetch(`${BASE}/api/admin/audit?limit=20`, { headers: A }))).some((r) => r.action === 'sent a message to the floor'));

/* ================= on the gun ================= */
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const errors = [];
const gun = await browser.newPage({ viewport: { width: 400, height: 780 }, deviceScaleFactor: 2 });
gun.on('pageerror', (e) => errors.push('gun: ' + e.message));
gun.on('dialog', (d) => d.accept());
await gun.goto(`${BASE}/?d=${one.uid}`);
await gun.waitForSelector('#scrSignon.active'); await gun.waitForTimeout(900);

/* ---- the sign-on screen asks the device for no keyboard either ---- */
check('Gun: the clock-in box does not ask for a keyboard — badges are scanned',
  (await gun.$eval('#fEmployee', (f) => f.inputMode || f.getAttribute('inputmode'))) === 'none');
check('Gun: nor does the team box', (await gun.$eval('#fTeam', (f) => f.inputMode || f.getAttribute('inputmode'))) === 'none');
check('Gun: and the cursor is already in the team box, so the team card scans without a tap (Enter moves it to the badges)',
  await gun.evaluate(() => document.activeElement && document.activeElement.id === 'fTeam'),
  await gun.evaluate(() => (document.activeElement || {}).id || 'nothing'));
await gun.click('#btnSignonKeyboard'); await gun.waitForTimeout(300);
check('Gun: whoever has to type says so first, and then gets one',
  (await gun.$eval('#fEmployee', (f) => f.inputMode)) === 'text' && (await gun.$eval('#fTeam', (f) => f.inputMode)) === 'text');
await gun.click('#btnSignonKeyboard'); await gun.waitForTimeout(300);
check('Gun: and can put it away again', (await gun.$eval('#fEmployee', (f) => f.inputMode)) === 'none');

check('Gun: the app asks the device to stay upright, one way up', await gun.evaluate(() => {
  // the manifest is what an installed app obeys; the API is the belt to its braces.
  // portrait-primary, not portrait - plain portrait is both ways up, and a gun
  // flipped end over end would be held upside down. See gun-portrait.mjs.
  return fetch('/manifest.webmanifest').then((r) => r.json()).then((mf) => mf.orientation === 'portrait-primary');
}));

await gun.selectOption('#fSession', String(sess.id));
await gun.fill('#fTeam', '1');
await gun.fill('#fEmployee', 'E1001'); await gun.press('#fEmployee', 'Enter');
await gun.click('#btnStart'); await gun.waitForTimeout(2600);
if (await gun.$('#scrAssign.active')) await gun.click('#btnCount');
await gun.waitForSelector('#scrScan.active', { timeout: 90000 }); await gun.waitForTimeout(800);

await fetch(`${BASE}/api/admin/sessions/${sess.id}/messages`, { method: 'POST', headers: A,
  body: JSON.stringify({ team: '1', body: 'Bring the pallet jack back to the dock', urgent: true }) });
const shown = await gun.waitForFunction(() => {
  const el = document.getElementById('msgBar');
  return el && !el.hidden && /pallet jack/.test(el.textContent);
}, null, { timeout: 40000, polling: 800 }).then(() => true).catch(() => false);
check('Gun: a message sent while counting arrives on its own', shown);
if (shown) {
  check('Gun: an urgent one is unmistakable', /urgent/i.test(await gun.$eval('#msgBar', (el) => el.className + ' ' + el.textContent)));
  check('Gun: it says who it came from', /Dana Whitfield/.test(clean(await gun.textContent('#msgFrom'))), clean(await gun.textContent('#msgFrom')));
  await gun.screenshot({ path: `${S}screenshots/gun-message.png` });
  await gun.click('#btnMsgAck');
  await gun.waitForTimeout(1200);
  check('Gun: tapping Got it takes it off the screen', await gun.$eval('#msgBar', (el) => el.hidden));
  const after = (await j(await fetch(`${BASE}/api/admin/sessions/${sess.id}/messages`, { headers: A }))).messages[0];
  check('...and the dashboard sees that it was read', after.acks === 1 && /MSG-01/.test(after.ack_devices || ''), after.ack_devices);
  check('Gun: and it does not come back on the next sync', await gun.$eval('#msgBar', (el) => el.hidden));
}
await gun.close();

/* ========== every scanner, whichever count it is on ==========
   A cycle counter is signed on to the cycle count, not the full count the
   Dashboard is showing. "Message the floor" must reach them all the same. */
const F = '/api/admin/floor-messages';
await fetch(`${BASE}/api/admin/people/employees`, { method: 'POST', headers: A, body: JSON.stringify({ badge: 'E9001', name: 'Rosa Cycle', equipment: [] }) });
const cyc = await j(await fetch(`${BASE}/api/admin/sessions`, { method: 'POST', headers: A, body: JSON.stringify({ name: 'Year cycle msgs', mode: 'cycle' }) }));
await fetch(`${BASE}/api/admin/sessions/${cyc.id}/cycle/lists`, { method: 'POST', headers: A, body: JSON.stringify({ text: 'F01A001 F01A003', name: 'Freezer' }) });
const cg = await mkDevice('MSG-CYC');
await fetch(`${BASE}/api/sessions/${cyc.id}/signon`, { method: 'POST', headers: cg.H, body: JSON.stringify({ deviceId: cg.name, team: 'E9001', employees: ['E9001'] }) });
const gunSees = async (sid, team, dev) => (await j(await fetch(`${BASE}/api/sessions/${sid}/messages?team=${team}`, { headers: dev.H }))).messages;

const floor = await j(await fetch(`${BASE}${F}?session=${sess.id}`, { headers: A }));
const fc = floor.to.find((c) => c.sessionId === sess.id), cc = floor.to.find((c) => c.sessionId === cyc.id);
check('Floor: the To list has the full count with its teams', fc && fc.mode === 'full' && fc.teams.some((t) => t.label === 'Team 1'), JSON.stringify(fc && fc.teams.map((t) => t.label)));
check('Floor: …and the cycle count with its counter by name', cc && cc.mode === 'cycle' && cc.teams.some((t) => t.label === 'Rosa Cycle (E9001)'), JSON.stringify(cc && cc.teams));

const ev = await j(await fetch(BASE + F, { method: 'POST', headers: A, body: JSON.stringify({ to: '', body: 'Fire drill at two', session: sess.id }) }));
check('Floor: every scanner reaches both counts', ev.reached.some((r) => r.sessionId === sess.id) && ev.reached.some((r) => r.sessionId === cyc.id), JSON.stringify(ev.reached));
check('Floor: the full-count gun has it', (await gunSees(sess.id, '2', two)).some((m) => m.body === 'Fire drill at two'));
const onCyc = await gunSees(cyc.id, 'E9001', cg);
check('Floor: the cycle-count gun has it too', onCyc.some((m) => m.body === 'Fire drill at two'));
const evRow = () => fetch(`${BASE}${F}?session=${sess.id}`, { headers: A }).then(j).then((d) => d.messages.find((m) => m.key === ev.batch));
let row = await evRow();
check('Floor: it is listed once, as every scanner', row && row.audience === 'every scanner' && row.sent_to === 3, JSON.stringify(row && [row.audience, row.sent_to]));
await fetch(`${BASE}/api/sessions/${cyc.id}/messages/${onCyc.find((m) => m.body === 'Fire drill at two').id}/ack`, { method: 'POST', headers: cg.H, body: JSON.stringify({ deviceId: cg.name, team: 'E9001' }) });
row = await evRow();
check('Floor: a read on the cycle count counts toward the one message', row.acks === 1 && /MSG-CYC/.test(row.ack_devices), JSON.stringify([row.acks, row.ack_devices]));

const solo = await j(await fetch(BASE + F, { method: 'POST', headers: A, body: JSON.stringify({ to: `${cyc.id}:E9001`, body: 'Rosa, call the office', session: sess.id }) }));
check('Floor: one cycle counter can be messaged alone', solo.reached.length === 1 && solo.audience === 'Rosa Cycle (E9001) · Year cycle msgs', solo.audience);
check('Floor: …and only that gun has it', (await gunSees(cyc.id, 'E9001', cg)).some((m) => m.body === 'Rosa, call the office')
  && !(await gunSees(sess.id, '2', two)).some((m) => m.body === 'Rosa, call the office'));
check('Floor: a scanner not on an open count is refused', (await fetch(BASE + F, { method: 'POST', headers: A, body: JSON.stringify({ to: '999999:1', body: 'x' }) })).status === 400);

await fetch(`${BASE}${F}/${ev.batch}`, { method: 'DELETE', headers: A });
check('Floor: taking it down clears it on every count',
  !(await gunSees(sess.id, '2', two)).some((m) => m.body === 'Fire drill at two') && !(await gunSees(cyc.id, 'E9001', cg)).some((m) => m.body === 'Fire drill at two'));
check('Floor: and the list shows it taken down', !!(await evRow()).cleared_at);

// a practice count is the Testing Suite's own: not reached unless it is the one being watched
const pr = await j(await fetch(`${BASE}/api/admin/practice`, { method: 'POST', headers: A, body: '{}' }));
const prId = pr.session && pr.session.id;
if (prId) {
  const ev2 = await j(await fetch(BASE + F, { method: 'POST', headers: A, body: JSON.stringify({ to: '', body: 'Real floor only', session: sess.id }) }));
  check('Floor: a practice count is not reached from a real Dashboard', !ev2.reached.some((r) => r.sessionId === prId));
  const ev3 = await j(await fetch(BASE + F, { method: 'POST', headers: A, body: JSON.stringify({ to: '', body: 'Practice too', session: prId }) }));
  check('Floor: …but is when it is the count on the Dashboard', ev3.reached.some((r) => r.sessionId === prId));
  await fetch(`${BASE}${F}/${ev2.batch}`, { method: 'DELETE', headers: A });
  await fetch(`${BASE}${F}/${ev3.batch}`, { method: 'DELETE', headers: A });
} else check('Floor: a practice count was made to check against', false, JSON.stringify(pr).slice(0, 120));
await fetch(`${BASE}${F}/${solo.batch}`, { method: 'DELETE', headers: A });

/* ================= from the dashboard ================= */
const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(BASE + '/admin');
await page.fill('#fPassword', 'changeme'); await page.click('#btnLogin');
await page.waitForSelector('#scrMain.active'); await expandSubTabs(page); await page.waitForTimeout(1800);
await pickSession(page, sess.id);
await page.waitForTimeout(1200);
const opts = await page.$$eval('#fMsgTeam option', (o) => o.map((x) => x.textContent + '@' + (x.parentElement.label || '')));
check('Dashboard: every scanner first, then the teams signed on under their count',
  /^Every scanner \(\d+\)@$/.test(opts[0]) && opts.includes('Team 1@radio silence · FULL') && opts.includes('Team 2@radio silence · FULL'), opts.join('|'));
check('Dashboard: …and the cycle counter by name, under the cycle count', opts.includes('Rosa Cycle (E9001)@Year cycle msgs · CYCLE'), opts.join('|'));
await page.selectOption('#fMsgTeam', `${sess.id}:2`);
await page.fill('#fMsgBody', 'Start F02 when you are done');
await page.click('#btnSendMsg');
await page.waitForTimeout(1200);
check('Dashboard: sending says where it went',
  /Sent to team 2/.test(clean(await page.textContent('#msgMsg'))), clean(await page.textContent('#msgMsg')).slice(0, 80));
check('Dashboard: and it is in the list with nobody having read it yet',
  /Start F02 when you are done/.test(await page.textContent('#msgTable')) && /0 of 1/.test(await page.textContent('#msgTable')),
  clean(await page.textContent('#msgTable')).slice(0, 120));
await page.screenshot({ path: `${S}screenshots/dashboard-messages.png` });
await page.close();

console.log('\nerrors:', errors.length ? errors : 'none');
console.log(`\n${results.filter(Boolean).length}/${results.length} message checks passed`);
await browser.close();
if (results.some((r) => r === false)) process.exitCode = 1;
