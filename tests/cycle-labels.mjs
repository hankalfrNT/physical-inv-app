/*
 * A cycle bin with more than one label in it.
 *
 * One label is the quick case: its quantity ends the bin and the gun goes on.
 * More than one is said on the first label's quantity screen - More than 1 label
 * in this bin - and the gun then waits for each next label with its own
 * quantity, until All labels in this location. Results number every label in
 * the bin: 2 of 3.
 */
import { chromium } from 'playwright-core';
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

await post('/api/admin/people/employees', { badge: 'ML01', name: 'Mo Labels', equipment: [] });
const sess = await j(await post('/api/admin/sessions', { name: 'Many labels', mode: 'cycle' }));
const L = `/api/admin/sessions/${sess.id}/cycle`;
// the inventory report: two pallets in the first bin, one in the second
await fetch(`${BASE}/api/admin/sessions/${sess.id}/master?kind=pallets`, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'text/csv' },
  body: 'Pallet ID,SKU,Description,UOM,Qty,Location\nML-P1,SKU-1,Peas,CS,10,M01A001\nML-P2,SKU-2,Corn,CS,5,M01A001\nML-P4,SKU-4,Beans,CS,4,M01A002\n' });
const made = await j(await post(`${L}/lists`, { text: 'M01A001 M01A002 M01A003 M01A004', name: 'Labels' }));
const batchId = made.batch.id;
const dev = await j(await post('/api/admin/devices', { name: 'ML-GUN' }));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const ctx = await browser.newContext({ viewport: { width: 480, height: 800 } });
const gun = await ctx.newPage();
const errors = [];
gun.on('pageerror', (e) => errors.push(e.message));
gun.on('dialog', (d) => d.accept());
const T = (sel) => gun.textContent(sel).then(clean);
const scan = async (v) => { await gun.fill('#fScan', v); await gun.press('#fScan', 'Enter'); await gun.waitForTimeout(350); };
const signOn = async () => {
  await gun.goto(`${BASE}/?d=${dev.uid}`);
  await gun.waitForSelector('#scrSignon.active'); await gun.waitForTimeout(400);
  await gun.click('#btnModeCycle'); await gun.waitForTimeout(300);
  await gun.selectOption('#fSession', String(sess.id));
  await gun.fill('#fEmployee', 'ML01'); await gun.press('#fEmployee', 'Enter');
  await gun.click('#btnStart'); await gun.waitForSelector('#scrAssign.active', { timeout: 90000 }); await gun.waitForTimeout(400);
  await gun.click('#btnRecounts'); await gun.waitForSelector('#scrScan.active'); await gun.waitForTimeout(400);
};
await signOn();

/* ---- bin 1: three labels */
await scan('M01A001');
check('Bin: no More than 1 label button before a label is scanned', await gun.isHidden('#btnMoreLabels'));
await scan('ML-P1');
check('First label: the quantity screen offers More than 1 label in this bin', !(await gun.isHidden('#btnMoreLabels')) && /QUANTITY/.test(await T('#prompt')), await T('#prompt'));
check('…and the full count\'s one-pallet-many-labels button is not offered on a cycle bin', await gun.isHidden('#btnMultiLabel'));
await gun.click('#btnMoreLabels'); await gun.waitForTimeout(200);
check('Tapped: the quantity is for label 1, the button goes', (await T('#prompt')) === 'Enter QUANTITY on label 1' && await gun.isHidden('#btnMoreLabels'), await T('#prompt'));
await scan('10');
check('Label 1 in: the gun waits for label 2 in the same bin', (await T('#prompt')) === 'Scan LABEL 2 in M01A001' && /Label 1 counted: ML-P1/.test(await T('#scanMsg')), `${await T('#prompt')} / ${await T('#scanMsg')}`);
check('…with All labels in this location (1)', (await T('#btnRecountDone')) === 'All labels in this location (1)', await T('#btnRecountDone'));
await scan('ML-P1');
check('The same label again is refused as a misread', /ML-P1 is already counted in this bin/.test(await T('#scanMsg')) && (await T('#prompt')) === 'Scan LABEL 2 in M01A001', await T('#scanMsg'));
await scan('ML-P2');
check('Label 2: its own quantity', (await T('#prompt')) === 'Enter QUANTITY on label 2', await T('#prompt'));
await scan('9');
await gun.click('#btnUndoLast'); await gun.waitForTimeout(600);
check('Undo label 2: back to label 2, the count steps back', (await T('#prompt')) === 'Scan LABEL 2 in M01A001' && (await T('#btnRecountDone')) === 'All labels in this location (1)', `${await T('#prompt')} / ${await T('#btnRecountDone')}`);
await scan('ML-P2'); await scan('5');
await scan('ML-STRAY'); await scan('7');
check('Three labels in', (await T('#btnRecountDone')) === 'All labels in this location (3)' && (await T('#prompt')) === 'Scan LABEL 4 in M01A001', await T('#btnRecountDone'));

/* ---- the gun is closed mid-bin and opened again: it carries on at label 4 */
await gun.reload(); await gun.waitForTimeout(800);
if (await gun.isVisible('#scrSignon.active')) await signOn();
else { await gun.click('#btnRecounts'); await gun.waitForSelector('#scrScan.active'); await gun.waitForTimeout(400); }
check('Back in a bin with labels counted: it carries on with the next label', /bin M01A001/.test(await T('#recountBanner')) && (await T('#prompt')) === 'Scan LABEL 4 in M01A001' && (await T('#btnRecountDone')) === 'All labels in this location (3)',
  `${(await T('#recountBanner')).slice(0, 40)} / ${await T('#prompt')} / ${await T('#btnRecountDone')}`);
await gun.click('#btnRecountDone'); await gun.waitForTimeout(900);
check('All labels in this location: on to the next bin', /bin M01A002/.test(await T('#recountBanner')) && (await T('#prompt')) === 'Go to M01A002 — scan the BIN', await T('#prompt'));

/* ---- bin 2: one label, the button not tapped */
await scan('M01A002'); await scan('ML-P4'); await scan('4');
check('One label: its quantity ends the bin, the gun goes on by itself', /bin M01A003/.test(await T('#recountBanner')) && /Bin M01A002 done — 1 label: ML-P4 × 4/.test(await T('#scanMsg')),
  `${(await T('#recountBanner')).slice(0, 40)} / ${await T('#scanMsg')}`);

/* ---- bin 3: one label, then More than 1 label is still there for the next bin */
await scan('M01A003'); await scan('ML-X5');
check('Each new bin offers More than 1 label again', !(await gun.isHidden('#btnMoreLabels')));
await scan('2');
await gun.waitForTimeout(600);
check('After a one-label close: More labels in that bin is offered, beside Undo', await gun.isVisible('#btnReopenBin') && (await T('#btnReopenBin')) === 'More labels in M01A003' && await gun.isVisible('#btnUndoLast'), await T('#btnReopenBin'));
await gun.click('#btnReopenBin'); await gun.waitForTimeout(600);
check('…tapped: back in that bin at label 2, the first label kept', /bin M01A003/.test(await T('#recountBanner')) && (await T('#prompt')) === 'Scan LABEL 2 in M01A003' && (await T('#btnRecountDone')) === 'All labels in this location (1)',
  `${(await T('#recountBanner')).slice(0, 40)} / ${await T('#prompt')} / ${await T('#btnRecountDone')}`);
const lang = async () => { await gun.click('#btnLang'); await gun.waitForTimeout(300); };
await lang();
check('In Spanish: the label prompt and the bin button read in Spanish', (await T('#prompt')) === 'Escanea la ETIQUETA 2 en M01A003' && (await T('#btnRecountDone')) === 'Todas las etiquetas de esta ubicación (1)', `${await T('#prompt')} / ${await T('#btnRecountDone')}`);
await lang();
await scan('ML-X6'); await scan('3');
await gun.click('#btnRecountDone'); await gun.waitForTimeout(900);
check('All labels in this location: on to the last bin', /bin M01A004/.test(await T('#recountBanner')), (await T('#recountBanner')).slice(0, 40));

/* ---- the last bin, one label: Undo and More labels on the list-done screen */
await scan('M01A004'); await scan('ML-X7'); await scan('1');
await gun.waitForTimeout(900);
check('Last bin closed on one label: the list-done screen offers Undo and More labels', await gun.isVisible('#scrAssign.active') && await gun.isVisible('#lastBinRow')
  && (await T('#btnUndoAssign')) === 'Undo ML-X7 — 1' && (await T('#btnReopenAssign')) === 'More labels in M01A004', `${await T('#btnUndoAssign')} / ${await T('#btnReopenAssign')}`);
await gun.click('#btnUndoAssign'); await gun.waitForTimeout(800);
check('…Undo there takes the gun back into the bin for the label again', /bin M01A004/.test(await T('#recountBanner')) && (await T('#prompt')) === 'Scan a PALLET in M01A004', await T('#prompt'));
await scan('ML-X7'); await scan('6');
await gun.waitForTimeout(900);
await gun.click('#btnReopenAssign'); await gun.waitForTimeout(800);
check('…and More labels there opens it again at label 2', (await T('#prompt')) === 'Scan LABEL 2 in M01A004', await T('#prompt'));
await gun.click('#btnRecountDone'); await gun.waitForTimeout(1000);
check('…All labels in this location ends the list', await gun.isVisible('#scrAssign.active') && /Cycle count list done/.test(await T('#assignMsg')), await T('#assignMsg'));
await gun.waitForTimeout(600);

/* ---- Results */
const res = await get(`${L}/batches/${batchId}/results`);
const rowsIn = (bin) => res.rows.filter((r) => r.bin === bin && r.at);
const a = rowsIn('M01A001');
check('Results: the first bin has every label, numbered 1 of 3, 2 of 3, 3 of 3', a.length === 3 && a.map((r) => r.label).join('|') === '1 of 3|2 of 3|3 of 3' && a.map((r) => r.pallet).join('|') === 'ML-P1|ML-P2|ML-STRAY',
  JSON.stringify(a.map((r) => [r.pallet, r.label, r.qty])));
check('…the voided label is not among them, the quantities are what was counted', a.map((r) => r.qty).join('|') === '10|5|7');
check('…and the label the report does not know says so', a[2].note === 'Not on the inventory report', a[2].note);
check('Results: the one-label bin is 1 of 1', rowsIn('M01A002').map((r) => r.label).join('|') === '1 of 1');
check('Results: the bin opened again has both labels, 1 of 2 and 2 of 2', rowsIn('M01A003').map((r) => `${r.pallet}:${r.label}`).join('|') === 'ML-X5:1 of 2|ML-X6:2 of 2', JSON.stringify(rowsIn('M01A003').map((r) => [r.pallet, r.label])));
check('Results: the label undone on the list-done screen is gone, its recount stands', rowsIn('M01A004').map((r) => `${r.pallet}:${r.qty}`).join('|') === 'ML-X7:6', JSON.stringify(rowsIn('M01A004').map((r) => [r.pallet, r.qty])));
const bins = Object.fromEntries(res.bins.map((b) => [b.bin, b]));
check('Results: each bin says how many labels', bins.M01A001.labels === 3 && bins.M01A002.labels === 1 && bins.M01A003.labels === 2 && bins.M01A004.labels === 1 && Object.values(bins).every((b) => b.status === 'done'),
  JSON.stringify(res.bins.map((b) => [b.bin, b.labels, b.status])));
const csv = await fetch(`${BASE}${L}/batches/${batchId}/results.csv`, { headers: A }).then((r) => r.text());
check('Results CSV: a Label column after Pallet', /^Bin,Pallet,Label,Counted qty/.test(csv) && /ML-P2,2 of 3/.test(csv), csv.split('\n').slice(0, 2).join(' / '));

const office = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
office.on('pageerror', (e) => errors.push('office: ' + e.message));
await office.goto(`${BASE}/cycle#results`);
await signIn(office);
await office.selectOption('#fSessionPick', String(sess.id)).catch(() => {}); await office.waitForTimeout(800);
await office.evaluate(() => window.appApi.showSub('results')); await office.waitForTimeout(400);
await office.selectOption('#fResultsList', String(batchId)); await office.waitForTimeout(900);
const heads = await office.$$eval('#resultsTable th', (t) => t.map((x) => x.textContent.trim()));
const rt = clean(await office.textContent('#resultsTable').catch(() => ''));
check('Results page: a Label column showing 2 of 3', heads.some((h) => /^Label/.test(h)) && /2 of 3/.test(rt), heads.join(','));

await browser.close();
check('No script errors', !errors.length, errors.slice(0, 3).join(' | '));
console.log(`\n${results.filter(Boolean).length}/${results.length} several-label checks passed`);
if (results.some((r) => r === false)) process.exitCode = 1;
