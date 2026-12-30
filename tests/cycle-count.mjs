/*
 * Cycle counts: an admin sends out a list of bins - typed, pasted or a file -
 * and a counter walks it on the gun a bin at a time: scan the bin, scan every
 * pallet in it with its quantity, Next bin. Nothing but the list is needed;
 * the inventory report, when there is one, is compared on the Results tab.
 */
import { chromium } from 'playwright-core';
import { expandSubTabs } from './helpers.mjs';
import { readFileSync } from 'node:fs';
const S = new URL('.', import.meta.url).pathname;
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];
const check = (step, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? ' — ' + detail : ''}`); };
const clean = (t) => (t || '').replace(/\s+/g, ' ').trim();
let shotN = 0;
const shot = async (t, n) => { await t.screenshot({ path: `${S}screenshots/c${String(++shotN).padStart(2, '0')}-${n}.png` }); };

const hdr = { 'content-type': 'application/json' };
const j = (r) => r.json();
const { token } = await j(await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'changeme' }) }));
const A = { ...hdr, authorization: 'Bearer ' + token };
const post = (p, body) => fetch(`${BASE}${p}`, { method: 'POST', headers: A, body: JSON.stringify(body) });

// a cycle-count program with nothing uploaded: no bin list, no inventory report
const sess = await j(await post('/api/admin/sessions', { name: '2026 cycle counts', mode: 'cycle' }));
check('Cycle: program created in cycle mode', sess.mode === 'cycle' && sess.guided === 0, `mode=${sess.mode} guided=${sess.guided}`);
await post('/api/admin/sessions', { name: 'a full count too' });
const dev = await j(await post('/api/admin/devices', { name: 'CYCLE-01' }));
const setup = await j(await fetch(`${BASE}/api/admin/sessions/${sess.id}/setup`, { headers: A }));
const need = Object.fromEntries((setup.steps || []).map((x) => [x.key, x.need]));
check('Setup: on a cycle count the bin list and the inventory report are optional; a list of bins is what is needed',
  need.bins === 'optional' && need.pallets === 'optional' && need.batch === 'required', JSON.stringify(need));

async function enrolScanner(name) {
  const d = await j(await post('/api/admin/devices', { name }));
  const e = await j(await fetch(`${BASE}/api/devices/${d.uid}`, { method: 'POST' }));
  return { uid: d.uid, headers: { 'content-type': 'application/json', authorization: 'Device ' + e.token } };
}
const api = await enrolScanner('SUITE-API');

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const errors = [];
const admin = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 1.25 });
admin.on('pageerror', (e) => errors.push('admin: ' + e.message));
admin.on('console', (m) => { if (m.type() === 'error' && !/40[019]/.test(m.text())) errors.push('admin: ' + m.text()); });
admin.on('dialog', (d) => d.accept());
await admin.goto(BASE + '/cycle');
await admin.fill('#fPassword', 'changeme'); await admin.click('#btnLogin');
await admin.waitForSelector('#scrMain.active'); await admin.waitForTimeout(500);
const tabs = await admin.$$eval('#subTabs button', (b) => b.map((x) => x.firstChild.textContent.trim()));
check('Cycle page: the tabs are Lists, Teams, Still open, Results, Program & data', tabs.join('|') === 'Lists|Teams|Still open|Results|Program & data', tabs.join(' | '));
check('Cycle page: no batch picker, schedule or coverage left', !(await admin.$('#fCycStrategy')) && !(await admin.$('#fCycAuto')) && !(await admin.$('#coverageCard')));
await expandSubTabs(admin);
await admin.selectOption('#fSessionPick', String(sess.id)); await admin.waitForTimeout(1200);
check('Cycle page: /cycle lists only cycle-count programs', (await admin.$$eval('#fSessionPick option', (o) => o.length)) === 1);
check('Cycle page: Program & data says both files are optional', /both optional/.test(clean(await admin.textContent('#dataCard'))) && /0 bins · no inventory report/.test(clean(await admin.textContent('#dataNow'))), clean(await admin.textContent('#dataNow')));

// a list typed in: lower case, commas, a repeat - every bin new to the program
await admin.click('#binTextWrap summary');
await admin.fill('#fListBins', 'f01b001, F01A001\nF01A002  F01A001');
check('Cycle page: the box counts the bins as they are typed, each once', /^3 bins$/.test(clean(await admin.textContent('#listCountHint'))), clean(await admin.textContent('#listCountHint')));
await admin.fill('#fListName', 'Freezer recheck');
await admin.click('#btnSendList'); await admin.waitForTimeout(1200);
const sent = clean(await admin.textContent('#cycleMsg'));
check('Cycle page: Send to the scanners sends the list and says the new bins joined the bin list',
  /Sent “Freezer recheck”: 3 bins to count/.test(sent) && /3 bins were new to the program/.test(sent) && /1 repeated bin counted once/.test(sent), sent.slice(0, 200));
await shot(await admin.$('#listCard'), 'admin-send-list');
let batches = await j(await fetch(`${BASE}/api/admin/sessions/${sess.id}/cycle/batches`, { headers: A }));
check('Cycle: the list is a batch of its own kind, and the bins are on the program now',
  batches.batches.length === 1 && batches.batches[0].strategy === 'list' && batches.batches[0].bins === 3 && batches.bins === 3,
  JSON.stringify({ n: batches.batches.length, strategy: batches.batches[0]?.strategy, bins: batches.bins }));
const tasks = await j(await fetch(`${BASE}/api/sessions/${sess.id}/recounts?team=E7001`, { headers: api.headers }));
check('Cycle: the gun walks the list in bin order', tasks.tasks.map((t) => t.bin).join(',') === 'F01A001,F01A002,F01B001' && tasks.tasks.every((t) => t.kind === 'cycle'),
  tasks.tasks.map((t) => t.bin).join(','));

// a second list from a file with a Bin Location column, in the order given; one bin is already waiting
const file = await j(await post(`/api/admin/sessions/${sess.id}/cycle/lists`, { csv: 'Bin Location,Zone\nF02C010,Freezer\nF02A003,Freezer\nF01A001,Freezer\n', keepOrder: true, team: 'e7002', due: '2026-01-02' }));     // another day's list: one day, one list
check('Cycle: a file is read by its bin column; a bin already waiting on a list is left there and said so',
  file.created === 2 && file.skipped.join() === 'F01A001' && file.added === 2, JSON.stringify({ created: file.created, skipped: file.skipped, added: file.added }));
const t2 = await j(await fetch(`${BASE}/api/sessions/${sess.id}/recounts?team=E7002`, { headers: api.headers }));
check('Cycle: a list for one person comes first on their gun, in the order given', t2.tasks.slice(0, 2).map((t) => t.bin).join(',') === 'F02C010,F02A003',
  t2.tasks.map((t) => t.bin).join(','));
const t1 = await j(await fetch(`${BASE}/api/sessions/${sess.id}/recounts?team=E7001`, { headers: api.headers }));
check('Cycle: …and nobody else is offered it', !t1.tasks.some((t) => /^F02/.test(t.bin)), t1.tasks.map((t) => t.bin).join(','));
const none = await post(`/api/admin/sessions/${sess.id}/cycle/lists`, { text: '  ,\n ' });
check('Cycle: an empty list is refused with what to do', none.status === 400 && /type or paste the bin codes/.test((await j(none)).error));

// a counter works the list
const ctx = await browser.newContext({ viewport: { width: 480, height: 800 }, deviceScaleFactor: 2 });
const gun = await ctx.newPage();
gun.on('pageerror', (e) => errors.push('gun: ' + e.message));
gun.on('dialog', (d) => d.accept());
const T = (sel) => gun.textContent(sel).then(clean);
const scan = async (v) => { await gun.fill('#fScan', v); await gun.press('#fScan', 'Enter'); await gun.waitForTimeout(300); };
await gun.goto(`${BASE}/?d=${dev.uid}`);
await gun.waitForSelector('#scrSignon.active'); await gun.waitForTimeout(400);
await gun.click('#btnModeCycle'); await gun.waitForTimeout(300);
await gun.selectOption('#fSession', String(sess.id));
check('Gun: a cycle count asks for a clock-in number only - no team box', await gun.isHidden('#fTeam') && /Your clock-in number/.test(await gun.textContent('#employeeLabel')));
await gun.fill('#fEmployee', 'E7001'); await gun.press('#fEmployee', 'Enter');
await gun.click('#btnStart'); await gun.waitForSelector('#scrAssign.active', { timeout: 90000 });
check('Gun: the list is waiting', /Cycle count/.test(await T('#recountCardTitle')) && (await T('#recountCount')) === '3', `${await T('#recountCount')} bins`);
await gun.click('#btnRecounts'); await gun.waitForSelector('#scrScan.active'); await gun.waitForTimeout(400);
check('Gun: it sends the counter to the first bin, and asks for the bin first', /^CYCLE COUNT · bin F01A001/.test(await T('#recountBanner')) && (await T('#prompt')) === 'Go to F01A001 — scan the BIN',
  `${(await T('#recountBanner')).slice(0, 40)} / ${await T('#prompt')}`);
check('Gun: no Empty button before the bin is scanned, and Next bin is offered', await gun.isHidden('#btnEmpty') && (await T('#btnRecountDone')) === 'Next bin');
await shot(gun, 'gun-cycle-go-to-bin');
await scan('F01A002');
check('Gun: the wrong bin is refused', /This cycle count is for bin F01A001/.test(await T('#scanMsg')), (await T('#scanMsg')).slice(0, 80));
await scan('F01A001');
check('Gun: after the bin, a pallet in it', (await T('#prompt')) === 'Scan a PALLET in F01A001' && !(await gun.isHidden('#btnEmpty')), await T('#prompt'));
await scan('PLT01001A');
check('Gun: then the quantity, with More than 1 label in this bin offered', /QUANTITY/.test(await T('#prompt')) && !(await gun.isHidden('#btnMoreLabels')), await T('#prompt'));
await gun.click('#btnMoreLabels'); await gun.waitForTimeout(200);
check('Gun: More than 1 label: the quantity is for label 1', (await T('#prompt')) === 'Enter QUANTITY on label 1' && await gun.isHidden('#btnMoreLabels'), await T('#prompt'));
await scan('40');
check('Gun: the gun stays in the bin for the next label', (await T('#prompt')) === 'Scan LABEL 2 in F01A001' && /scan the next label, or tap All labels in this location/.test(await T('#scanMsg')),
  `${await T('#prompt')} / ${(await T('#scanMsg')).slice(0, 90)}`);
check('Gun: a bin with a label counted in it offers no Empty, and the button says how many', await gun.isHidden('#btnEmpty') && (await T('#btnRecountDone')) === 'All labels in this location (1)', await T('#btnRecountDone'));
await scan('ANY-PALLET-77');
check('Gun: any pallet ID is taken - no "not on the list" question', await gun.isHidden('#overrideBox').catch(() => true) && /QUANTITY/.test(await T('#prompt')), `${await T('#prompt')} / ${(await T('#scanMsg')).slice(0, 80)}`);
await scan('5');
await shot(gun, 'gun-cycle-next-pallet');
await gun.click('#btnRecountDone'); await gun.waitForTimeout(900);
check('Gun: Next bin moves to the next bin on the list', /^CYCLE COUNT · bin F01A002/.test(await T('#recountBanner')) && (await T('#prompt')) === 'Go to F01A002 — scan the BIN', await T('#prompt'));
// nothing recorded: Next bin will not leave the bin uncounted
await gun.click('#btnRecountDone'); await gun.waitForTimeout(300);
check('Gun: Next bin with nothing recorded says what to do instead', /Nothing counted in F01A002 yet/.test(await T('#scanMsg')) && /^CYCLE COUNT · bin F01A002/.test(await T('#recountBanner')), (await T('#scanMsg')).slice(0, 120));
await scan('F01A002');
await gun.click('#btnRecountDone'); await gun.waitForTimeout(300);
check('Gun: …and once the bin is scanned, Next bin asks whether it is empty', !(await gun.isHidden('#emptyConfirm')) && /Mark F01A002 EMPTY/.test(await T('#emptyConfirmText')), await T('#emptyConfirmText'));
await gun.click('#btnEmptyYes'); await gun.waitForTimeout(900);
check('Gun: an empty bin is recorded and the next bin comes up', /^CYCLE COUNT · bin F01B001/.test(await T('#recountBanner')), (await T('#recountBanner')).slice(0, 40));
await scan('F01B001'); await scan('PLT01002A'); await scan('48');
await gun.waitForTimeout(1200);
check('Gun: the last bin, one label: its quantity ends the bin and the list', (await gun.$('#scrAssign.active')) !== null && /Cycle count list done/.test(await T('#assignMsg')), (await T('#assignMsg')).slice(0, 80));
for (let i = 0; i < 20 && (await j(await fetch(`${BASE}/api/admin/sessions/${sess.id}/cycle/batches`, { headers: A }))).batches.find((b) => b.name === 'Freezer recheck').done < 3; i++) await gun.waitForTimeout(500);

// what the list found, with no report on the program
const listId = batches.batches[0].id;
let res = await j(await fetch(`${BASE}/api/admin/sessions/${sess.id}/cycle/batches/${listId}/results`, { headers: A }));
check('Results: every line counted on the list, without a report', !res.hasReport && res.summary.done === 3 && res.summary.pallets === 3 && res.summary.empty === 1
  && res.rows.map((r) => `${r.bin}:${r.pallet}:${r.qty}`).join(',') === 'F01A001:PLT01001A:40,F01A001:ANY-PALLET-77:5,F01A002:EMPTY:0,F01B001:PLT01002A:48',
  res.rows.map((r) => `${r.bin}:${r.pallet}:${r.qty}`).join(','));
check('Results: each line says who counted it', res.rows.every((r) => /E7001/.test(r.countedBy)), res.rows.map((r) => r.countedBy).join(','));

// the inventory report, uploaded after: the same results, compared
await fetch(`${BASE}/api/admin/sessions/${sess.id}/master?kind=pallets`, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'text/csv' }, body: readFileSync(`${S}fixtures/pallets.csv`, 'utf8') });
res = await j(await fetch(`${BASE}/api/admin/sessions/${sess.id}/cycle/batches/${listId}/results`, { headers: A }));
const by = (p) => res.rows.find((r) => r.pallet === p) || {};
check('Results: with a report, a pallet that matches shows no difference', res.hasReport && by('PLT01001A').expected === 40 && by('PLT01001A').difference === 0 && by('PLT01001A').note === '', JSON.stringify(by('PLT01001A')));
check('Results: a pallet the report does not know is said so', by('ANY-PALLET-77').note === 'Not on the inventory report' && by('ANY-PALLET-77').expected == null);
check('Results: a pallet found in another bin says where the report has it', by('PLT01002A').note === 'Report puts it in F01A002', by('PLT01002A').note);
check('Results: a pallet the report puts in a counted bin, not found there, is listed with its whole quantity off',
  by('PLT01001B').bin === 'F01B001' && by('PLT01001B').difference === -96 && /not found/.test(by('PLT01001B').note), JSON.stringify(by('PLT01001B')));
check('Results: a pallet found elsewhere on the list is not also listed as not found in its own bin', res.rows.filter((r) => r.pallet === 'PLT01002A').length === 1);
const csv = await (await fetch(`${BASE}/api/admin/sessions/${sess.id}/cycle/batches/${listId}/results.csv`, { headers: A })).text();
check('Results: the CSV has the report columns', /^Bin,Pallet,Label,Counted qty,Item,Description,UOM,Report qty,Report bin,Difference,Note,Counted by,Team,Counted at/.test(csv) && /PLT01001B/.test(csv), csv.split('\n')[0]);
const csv2 = await (await fetch(`${BASE}/api/admin/sessions/${sess.id}/cycle/batches/${file.batch.id}/results.csv`, { headers: A })).text();
check('Results: a list not yet counted still downloads, every bin on it marked Not counted yet', (csv2.match(/Not counted yet/g) || []).length === 2, csv2.split('\n').slice(0, 3).join(' / '));

// the office page shows it
await admin.reload(); await admin.waitForSelector('#scrMain.active'); await expandSubTabs(admin); await admin.waitForTimeout(800);
await admin.selectOption('#fResultsList', String(listId)); await admin.waitForTimeout(800);
const rt = clean(await admin.textContent('#resultsTable'));
check('Results tab: the table carries the report beside each count', /Report qty/.test(rt) && /ANY-PALLET-77/.test(rt) && /Not on the inventory report/.test(rt) && /-96/.test(rt), rt.slice(0, 160));
check('Results tab: the stats say what the list found', /On the report, not found/.test(clean(await admin.textContent('#resultsStats'))), clean(await admin.textContent('#resultsStats')).slice(0, 160));
await shot(await admin.$('#resultsCard'), 'admin-results');
const lt = clean(await admin.textContent('#batchTable'));
check('Lists tab: each list with its progress, who it is for and who counted it', /Freezer recheck/.test(lt) && /E7002/.test(lt) && /E7001/.test(lt), lt.slice(0, 200));
const ot = clean(await admin.textContent('#openTable'));
check('Still open: the second list\'s bins wait there', /F02C010/.test(ot) && /F02A003/.test(ot) && !/F01A001/.test(ot), ot.slice(0, 160));

/* the same equipment check, against the levels of the bins on the list */
await post('/api/admin/people/employees', { badge: 'C001', name: 'Pat Lowe', dept: 'Freezer', equipment: ['SCISSOR LIFT'] });
await post(`/api/admin/sessions/${sess.id}/cycle/lists`, { text: 'F03E001 F03F002' });

/* Leave for someone else: a bin handed back goes to the next person, unless the list was made for this one */
{
  const H = api.headers;
  const req = (path, body) => fetch(`${BASE}/api/sessions/${sess.id}${path}`, { method: 'POST', headers: H, body: JSON.stringify(body) }).then(j);
  const mine = (await j(await fetch(`${BASE}/api/sessions/${sess.id}/recounts?team=X1`, { headers: H }))).tasks.find((t) => t.bin === 'F03E001');
  await req(`/recounts/${mine.id}/take`, { team: 'X1' });
  const hidden = (await j(await fetch(`${BASE}/api/sessions/${sess.id}/recounts?team=X2`, { headers: H }))).tasks.some((t) => t.bin === 'F03E001');
  const left = await req(`/recounts/${mine.id}/leave`, { team: 'X1' });
  const back = (await j(await fetch(`${BASE}/api/sessions/${sess.id}/recounts?team=X2`, { headers: H }))).tasks.some((t) => t.bin === 'F03E001');
  check('Leave for someone else: a taken cycle bin is handed back and the next person is offered it', !hidden && left.released && back, `hidden before=${!hidden} released=${left.released} offered after=${back}`);
  const theirs = t2.tasks.find((t) => t.bin === 'F02C010');
  await req(`/recounts/${theirs.id}/take`, { team: 'E7002' });
  const kept = await req(`/recounts/${theirs.id}/leave`, { team: 'E7002' });
  check('…but a bin on a list made for one person stays theirs', kept.released === false && kept.team === 'E7002', JSON.stringify({ released: kept.released, team: kept.team }));
  await req(`/recounts/${mine.id}/take`, { team: 'C001' }).catch(() => {});
}
await gun.goto(`${BASE}/?d=${dev.uid}`); await gun.waitForSelector('#scrSignon.active'); await gun.waitForTimeout(400);
for (const chip of await gun.$$('#employeeChips button')) await chip.click();
await gun.click('#btnModeCycle'); await gun.waitForTimeout(200);
await gun.selectOption('#fSession', String(sess.id));
await gun.fill('#fEmployee', 'C001'); await gun.press('#fEmployee', 'Enter');
await gun.click('#btnStart'); await gun.waitForSelector('#scrAssign.active', { timeout: 90000 }); await gun.waitForTimeout(600);
const crewBanner = clean(await gun.textContent('#crewBanner'));
check('Gun: no crew or equipment banner on a cycle count - that is a full count\'s', await gun.$eval('#crewBanner', (el) => el.hidden), crewBanner.slice(0, 190));

console.log('\nerrors:', errors.length ? errors : 'none');
check('No page errors', !errors.length, errors.join(' | ').slice(0, 300));
console.log(`\n${results.filter(Boolean).length}/${results.length} cycle checks passed`);
await browser.close();
if (results.some((r) => r === false)) process.exitCode = 1;
