/*
 * Monday.com boards.
 *
 * A stand-in for Monday's GraphQL address runs here, holding boards in
 * memory, and the app is started pointing at it (run-all sets MONDAY_API_BASE).
 * It walks each job end to end: the token checked and kept out of sight, the
 * crew list brought in step with a board (and the people typed in by hand left
 * alone), a closed count and a finished cycle list sent with their files, the
 * day's crew plan with lunch, bins set to Ready coming in as a cycle list and
 * going back Done, an SOS and a fix-list item closed from either side, and
 * missing pallets found or written off from either side. Then the Settings
 * card, in a browser.
 */
import http from 'node:http';
import { chromium } from 'playwright-core';
import { signIn } from './helpers.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const MOCK = Number(process.env.MONDAY_MOCK_PORT || 3986);
const results = [];
const check = (s, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const hdr = { 'content-type': 'application/json' };
const j = (r) => r.json();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.test-token-for-the-stand-in.abcd1234WXYZ';

/* ------------------------------------------------------------ the stand-in for Monday */
let seq = 5000;
const boards = new Map();
function board(id, name, columns = []) { boards.set(String(id), { id: String(id), name, columns: columns.map(([cid, title, type]) => ({ id: cid, title, type })), groups: [{ id: 'topics', title: 'Group Title' }], items: [] }); return boards.get(String(id)); }
const textOf = (type, v) => {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (v.label != null) return v.label;
  if (v.date) return v.date;
  if (v.text != null) return v.text;
  if (v.personsAndTeams) return v.personsAndTeams.map((p) => `person ${p.id}`).join(', ');
  return JSON.stringify(v);
};
function itemOut(b, it) {
  return { id: it.id, name: it.name, group: { id: it.group, title: (b.groups.find((g) => g.id === it.group) || {}).title || '' },
    column_values: b.columns.map((c) => ({ id: c.id, text: it.cv[c.id] ?? '', value: null })),
    updates: it.updates.slice(-1).map((u) => ({ text_body: u.body, creator: { name: u.by } })) };
}
const findItem = (id) => { for (const b of boards.values()) { const it = b.items.find((i) => i.id === String(id)); if (it) return { b, it }; } return {}; };
function setValues(b, it, json) {
  const v = typeof json === 'string' ? JSON.parse(json || '{}') : (json || {});
  for (const [cid, val] of Object.entries(v)) {
    const c = b.columns.find((x) => x.id === cid);
    if (!c) throw new Error(`no column ${cid} on board ${b.id}`);
    it.cv[cid] = textOf(c.type, val);
  }
}
const mk = { auth: 0, calls: [], fail: 0, files: [] };
const readBody = (req) => new Promise((res) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => res(Buffer.concat(c))); });
const send = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const mock = http.createServer(async (req, res) => {
  const body = await readBody(req);
  if (req.headers.authorization !== TOKEN) { mk.auth++; return send(res, 401, { errors: [{ message: 'Not Authenticated' }] }); }
  if (mk.fail > 0) { mk.fail--; return send(res, 500, { errors: [{ message: 'Internal server error' }] }); }
  if (req.url === '/v2/file') {
    const txt = body.toString();
    const item = /item_id: (\d+)/.exec(txt)[1];
    const fname = /filename="([^"]+)"/.exec(txt)[1];
    mk.files.push({ item, name: fname, body: txt });
    return send(res, 200, { data: { add_file_to_column: { id: String(++seq) } } });
  }
  const { query, variables: v = {} } = JSON.parse(body.toString());
  mk.calls.push(query.replace(/\s+/g, ' ').slice(0, 60));
  try {
    if (/\bme \{/.test(query)) return send(res, 200, { data: { me: { name: 'Pat Lead', email: 'x', account: { name: 'Cold Store Co' } } } });
    if (/users\(/.test(query)) return send(res, 200, { data: { users: [{ id: '77', name: 'Pat Lead' }, { id: '78', name: 'Sam Shift' }] } });
    if (/^\s*mutation/.test(query)) {
      const data = {};
      // create_item, as one or as many aliased
      const creates = [...query.matchAll(/(?:(\w+): )?create_item\(board_id: \$b, group_id: \$g, item_name: \$(n\d*), column_values: \$(v\d*)/g)];
      for (const [, alias, n, vv] of creates) {
        const b = boards.get(String(v.b));
        const it = { id: String(++seq), name: v[n], group: v.g || b.groups[0].id, cv: {}, updates: [] };
        setValues(b, it, v[vv]);
        b.items.push(it);
        data[alias || 'create_item'] = { id: it.id };
      }
      if (/change_multiple_column_values/.test(query)) { const { b, it } = findItem(v.i); setValues(b, it, v.v); data.change_multiple_column_values = { id: it.id }; }
      if (/create_update/.test(query)) { const { it } = findItem(v.i); it.updates.push({ body: v.t, by: 'Inventory app' }); data.create_update = { id: String(++seq) }; }
      if (/delete_item/.test(query)) { const { b, it } = findItem(v.i); b.items = b.items.filter((x) => x !== it); data.delete_item = { id: v.i }; }
      if (/create_group/.test(query)) { const b = boards.get(String(v.b)); const g = { id: `g${++seq}`, title: v.t }; b.groups.push(g); data.create_group = { id: g.id }; }
      if (/create_column/.test(query)) { const b = boards.get(String(v.b)); const c = { id: `${v.ty}_${++seq}`, title: v.t, type: v.ty }; b.columns.push(c); data.create_column = { id: c.id }; }
      return send(res, 200, { data });
    }
    if (/next_items_page/.test(query)) return send(res, 200, { data: { next_items_page: { cursor: null, items: [] } } });
    if (/boards\(ids: \$ids\)/.test(query)) {
      const out = (v.ids || []).map((id) => boards.get(String(id))).filter(Boolean).map((b) => {
        const o = { id: b.id, name: b.name, columns: b.columns, groups: b.groups };
        if (/groups\(ids: \$g\)/.test(query)) o.groups = b.groups.filter((g) => v.g.includes(g.id)).map((g) => ({ items_page: { items: b.items.filter((i) => i.group === g.id).map((i) => ({ id: i.id })) } }));
        if (/items_page/.test(query) && !/groups\(ids/.test(query)) o.items_page = { cursor: null, items: b.items.map((i) => itemOut(b, i)) };
        return o;
      });
      return send(res, 200, { data: { boards: out } });
    }
    return send(res, 200, { errors: [{ message: `the stand-in does not know: ${query.slice(0, 80)}` }] });
  } catch (err) { return send(res, 200, { errors: [{ message: err.message }] }); }
});
await new Promise((r) => mock.listen(MOCK, '127.0.0.1', r));

/* the boards a site would have */
const crew = board(1001, 'Warehouse crew', [['text_badge', 'Badge', 'text'], ['text_dept', 'Department', 'text'], ['text_shift', 'Shift', 'text']]);
const resultsB = board(1002, 'Count results');
const planB = board(1003, 'Crew plan');
const tasksB = board(1004, 'Bins to check', [['long_bins', 'Bins', 'long_text'], ['status', 'Status', 'status']]);
const floorB = board(1005, 'Floor issues');
const missB = board(1006, 'Missing pallets');
const addRow = (b, name, cv) => { const it = { id: String(++seq), name, group: 'topics', cv: { ...cv }, updates: [] }; b.items.push(it); return it; };

/* ------------------------------------------------------------ the app */
const { token } = await j(await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'changeme' }) }));
const A = { ...hdr, authorization: 'Bearer ' + token };
const CSV = { authorization: 'Bearer ' + token, 'content-type': 'text/csv' };
const post = (p, b = {}) => fetch(BASE + p, { method: 'POST', headers: A, body: JSON.stringify(b) });
const get = (p) => fetch(BASE + p, { headers: A }).then(j);
const run = () => post('/api/admin/monday/run').then(j);

/* ---------------- the token ---------------- */
let st = await get('/api/admin/monday');
check('Nothing is set up to begin with', st.configured === false && Object.keys(st.jobs).length === 6, Object.keys(st.jobs).join(','));
check('Something that is not a token is refused', (await post('/api/admin/monday', { token: 'short' })).status === 400);
const bad = await post('/api/admin/monday/check', { token: 'eyJ-a-token-monday-does-not-know-xxxxxx' });
check('A token Monday turns down says so, and is not taken as connected', bad.status >= 500 && /token/i.test((await j(bad)).error) && !(await get('/api/admin/monday')).account);
st = await j(await post('/api/admin/monday/check', { token: TOKEN }));
check('A good token: connected, with the account and whose it is', st.account === 'Cold Store Co' && st.user === 'Pat Lead', `${st.account} / ${st.user}`);
const raw = JSON.stringify(await get('/api/admin/monday'));
check('The token is never sent back to the page — only its last four', !raw.includes(TOKEN) && raw.includes('••••WXYZ'));
check('The connection is admin-only: no sign-in, no settings', (await fetch(`${BASE}/api/admin/monday`)).status === 401);
check('Saving it is in the log', (await get('/api/admin/audit?limit=20')).some((r) => r.action === 'checked the Monday.com connection'));

/* ---------------- 1. employees ---------------- */
await post('/api/admin/people/employees?new=1', { badge: 'H900', name: 'Hand Typed', dept: 'Office' });
await post('/api/admin/people/employees?new=1', { badge: 'E100', name: 'Old Name', dept: 'Warehouse', shift: '1' });
addRow(crew, 'Ana Ruiz', { text_badge: 'E100', text_dept: 'Warehouse', text_shift: 'Nights' });
addRow(crew, 'Ben Cole', { text_badge: 'e101', text_dept: 'Freezer', text_shift: '1st' });
addRow(crew, 'No Number', { text_badge: '' });
const cols = await get(`/api/admin/monday/boards/${encodeURIComponent('https://cold.monday.com/boards/1001')}?job=employees`);
check('Load columns reads the board from its address and matches the columns by title',
  cols.board.name === 'Warehouse crew' && cols.cols.badge === 'text_badge' && cols.cols.shift === 'text_shift', JSON.stringify(cols.cols));
await post('/api/admin/monday', { jobs: { employees: { on: true, every: 0 } } });
let pv = await j(await post('/api/admin/monday/employees/sync'));
check('Preview: one to add, one to change, a row with no number skipped — and nothing changed yet',
  pv.add.length === 1 && pv.add[0].badge === 'E101' && pv.change.length === 1 && pv.change[0].to.name === 'Ana Ruiz' && pv.change[0].to.shift === '2' && pv.skipped.length === 1
  && !(await get('/api/admin/people')).employees.some((e) => e.badge === 'E101'), JSON.stringify({ add: pv.add, change: pv.change }));
let ap = await j(await post('/api/admin/monday/employees/sync?apply=1'));
let ppl = (await get('/api/admin/people')).employees;
check('Apply brings the crew list in step with the board', ap.applied && ppl.find((e) => e.badge === 'E101')?.name === 'Ben Cole' && ppl.find((e) => e.badge === 'E100')?.name === 'Ana Ruiz' && ppl.find((e) => e.badge === 'E100')?.shift === '2');
check('…and it is in the log', (await get('/api/admin/audit?limit=20')).some((r) => r.action === 'synced the crew from Monday' && /1 added, 1 changed/.test(r.detail)));
crew.items = crew.items.filter((i) => i.name !== 'Ben Cole');
pv = await j(await post('/api/admin/monday/employees/sync'));
check('Someone taken off the board is not removed here until that is asked for', pv.remove.length === 0 && pv.wouldRemove === 1);
await post('/api/admin/monday', { jobs: { employees: { removeMissing: true } } });
ap = await j(await post('/api/admin/monday/employees/sync?apply=1'));
ppl = (await get('/api/admin/people')).employees;
check('Asked for: they come off the crew list here — and the person typed in by hand stays', ap.remove.length === 1 && !ppl.some((e) => e.badge === 'E101') && ppl.some((e) => e.badge === 'H900'));
const people = await get('/api/admin/people');
check('The Employees page is told the list is kept from Monday', people.monday && people.monday.board === 'Warehouse crew', JSON.stringify(people.monday));
const saved = crew.items; crew.items = [];
const empty = await post('/api/admin/monday/employees/sync?apply=1');
check('A board that comes back empty changes nothing — it may be the wrong board', empty.status >= 500 && (await get('/api/admin/people')).employees.some((e) => e.badge === 'E100'));
crew.items = saved;

/* ---------------- 2. results: a full count closed ---------------- */
const mkCols = await j(await post('/api/admin/monday/boards/1002/columns', { job: 'results' }));
check('Add the missing columns makes them on the board, and maps them', mkCols.made.length === 7 && resultsB.columns.some((c) => c.title === 'File' && c.type === 'file') && mkCols.cols.file, mkCols.made.join(', '));
await post('/api/admin/monday', { jobs: { results: { on: true } } });
const full = await j(await post('/api/admin/sessions', { name: 'December wall to wall' }));
await fetch(`${BASE}/api/admin/sessions/${full.id}/master?kind=bins`, { method: 'POST', headers: CSV, body: 'Bin Location,Zone,Aisle\nF01A001,Freezer,F01\nF01A002,Freezer,F01\n' });
await fetch(`${BASE}/api/admin/sessions/${full.id}/master?kind=pallets`, { method: 'POST', headers: CSV, body: 'Pallet ID,SKU,Description,Qty,Location\nP1,S1,Peas,10,F01A001\nP2,S2,Corn,20,F01A002\n' });
await fetch(`${BASE}/api/admin/sessions/${full.id}/settings`, { method: 'POST', headers: A, body: JSON.stringify({ guided: false, askComments: false, askLot: false, askExpiry: false }) });
const dev = await j(await post('/api/admin/devices', { name: 'MON-GUN' }));
const D = { ...hdr, authorization: 'Device ' + (await j(await fetch(`${BASE}/api/devices/${dev.uid}`, { method: 'POST' }))).token };
await fetch(`${BASE}/api/sessions/${full.id}/counts`, { method: 'POST', headers: D, body: JSON.stringify([
  { clientId: 'm1', team: '1', deviceId: 'MON-GUN', employees: ['E100'], palletId: 'P1', qty: 10, location: 'F01A001' },
  { clientId: 'm2', team: '1', deviceId: 'MON-GUN', employees: ['E100'], palletId: 'P2', qty: 18, location: 'F01A002' }]) });

/* ---------------- 3. the crew plan (on the same count, before it closes) ---------------- */
const team = await j(await post('/api/admin/people/teams', { name: 'S1-RT05', shift: '1' }));
await post('/api/admin/people/assign', { badge: 'E100', teamId: team.id });
await post(`/api/admin/sessions/${full.id}/assignments`, { team: 'S1-RT05', aisles: 'F01', levels: 'A-B', force: true });
await post(`/api/admin/sessions/${full.id}/clock-schedule`, { on: true, breaks: [{ from: '10:00', to: '10:15', label: 'Break' }, { from: '12:00', to: '12:30', label: 'Lunch' }] });
await get('/api/admin/monday/boards/1003?job=plan');
await post('/api/admin/monday/boards/1003/columns', { job: 'plan' });
const day = await get('/api/admin/monday/plan');
const ana = day.rows.find((r) => r.badge === 'E100');
check('The day\'s plan: each person, their team, what the team is, its aisles, and lunch',
  ana && ana.team === 'S1-RT05' && /Reach truck/.test(ana.position) && /F01/.test(ana.tasks) && ana.lunch === '12:00-12:30', JSON.stringify(ana));
let sentPlan = await j(await post('/api/admin/monday/plan/send'));
const pgroup = planB.groups.find((g) => /^Crew plan \d{4}-\d{2}-\d{2}$/.test(g.title));
const pItems = () => planB.items.filter((i) => i.group === pgroup.id);
const lunchCol = planB.columns.find((c) => c.title === 'Lunch').id;
check('Send today\'s plan: a group for the day, one item per person, lunch filled in',
  sentPlan.sent === 1 && pgroup && pItems().length === 1 && pItems()[0].name === 'Ana Ruiz' && pItems()[0].cv[lunchCol] === '12:00-12:30', JSON.stringify(pItems()[0]?.cv));
sentPlan = await j(await post('/api/admin/monday/plan/send'));
check('Sent again the same day, the day\'s group is replaced, not doubled', pItems().length === 1 && planB.groups.filter((g) => g.title === pgroup.title).length === 1);

await post(`/api/admin/sessions/${full.id}/status`, { status: 'closed' });
await wait(1500);
const fullItem = resultsB.items.find((i) => /December wall to wall/.test(i.name));
const varCol = resultsB.columns.find((c) => c.title === 'Variances').id;
check('Closing the count puts an item on the results board, with how many pallets were off',
  fullItem && fullItem.cv[varCol] === '1' && /2 of 2 bins counted · 1 of 2 pallets matched/.test(fullItem.updates[0]?.body || ''), JSON.stringify(fullItem && { cv: fullItem.cv, u: fullItem.updates[0]?.body }));
const f = mk.files.find((x) => x.item === fullItem?.id);
check('…with the differences file on it', f && /differences\.csv/.test(f.name) && /P2/.test(f.body) && !/\nP1,/.test(f.body), f && f.name);
await post(`/api/admin/sessions/${full.id}/status`, { status: 'open' });
await post(`/api/admin/sessions/${full.id}/status`, { status: 'closed' });
await wait(800);
check('Closed again after a reopen: still one item, not two', resultsB.items.filter((i) => /December wall to wall/.test(i.name)).length === 1);

/* ---------------- 4. bins to check, from Monday; and a finished list's results ---------------- */
await get('/api/admin/monday/boards/1004?job=tasks');
await post('/api/admin/monday', { jobs: { tasks: { on: true } } });
const t1 = addRow(tasksB, 'Recheck F10 after the spill', { long_bins: 'F10A001, F10A002', status: 'Ready' });
let pull = await j(await post('/api/admin/monday/tasks/pull'));
check('With no cycle program open, the item is told so and left Ready', pull.waiting.length === 1 && t1.cv.status === 'Ready' && /no open cycle count program/i.test(t1.updates[0]?.body || ''));
pull = await j(await post('/api/admin/monday/tasks/pull'));
check('…once, not every few minutes', t1.updates.length === 1);
const cyc = await j(await post('/api/admin/sessions', { name: 'Year cycle', mode: 'cycle' }));
await fetch(`${BASE}/api/admin/sessions/${cyc.id}/master?kind=pallets`, { method: 'POST', headers: CSV, body: 'Pallet ID,SKU,Description,UOM,Qty,Location\nYP1,S1,Peas,CS,10,F10A001\nYP2,S2,Corn,CS,20,F10A002\n' });
pull = await j(await post('/api/admin/monday/tasks/pull'));
const lists = (await get(`/api/admin/sessions/${cyc.id}/cycle/batches`)).batches;
check('A cycle program open: the Ready item becomes a cycle count list, and goes to Sent',
  pull.made.length === 1 && pull.made[0].bins === 2 && lists.length === 1 && t1.cv.status === 'Sent to the floor', JSON.stringify(pull.made));
check('…in the log, as from Monday', (await get('/api/admin/audit?limit=20')).some((r) => r.action === 'sent out a cycle count list from Monday'));
pull = await j(await post('/api/admin/monday/tasks/pull'));
check('Checked again, it is not sent twice', pull.made.length === 0 && (await get(`/api/admin/sessions/${cyc.id}/cycle/batches`)).batches.length === 1);
let n = 0;
const tasksOf = () => fetch(`${BASE}/api/sessions/${cyc.id}/recounts?team=7`, { headers: D }).then(j);
async function countBin(bin, pallet, qty) {
  const t = (await tasksOf()).tasks.find((x) => x.bin === bin);
  await fetch(`${BASE}/api/sessions/${cyc.id}/recounts/${t.id}/take`, { method: 'POST', headers: D, body: JSON.stringify({ team: '7' }) });
  await fetch(`${BASE}/api/sessions/${cyc.id}/counts`, { method: 'POST', headers: D, body: JSON.stringify([{ clientId: `c-${++n}`, team: '7', deviceId: 'MON-GUN', employees: ['7'], palletId: pallet, qty, location: bin, recountId: t.id }]) });
  await fetch(`${BASE}/api/sessions/${cyc.id}/recounts/${t.id}/done`, { method: 'POST', headers: D, body: JSON.stringify({ team: '7' }) });
}
await countBin('F10A001', 'YP1', 10);
await wait(600);
check('Half counted, the item stays Sent', t1.cv.status === 'Sent to the floor');
await countBin('F10A002', 'YP2', 19);
await wait(1500);
check('Every bin counted: Done on the board, straight away', t1.cv.status === 'Done', t1.cv.status);
const cycItem = resultsB.items.find((i) => /^Cycle list:/.test(i.name));
const accCol = resultsB.columns.find((c) => c.title === 'Accuracy %').id;
check('…and the finished list is on the results board: 1 of 2 matched, with its file',
  cycItem && cycItem.cv[accCol] === '50' && mk.files.some((x) => x.item === cycItem.id && /cycle-count-/.test(x.name)), JSON.stringify(cycItem && cycItem.cv));

/* ---------------- 5. SOS and the fix list ---------------- */
const sosEarly = await j(await fetch(`${BASE}/api/sessions/${cyc.id}/alerts`, { method: 'POST', headers: D, body: JSON.stringify({ clientId: 'early', reason: 'Need a supervisor', team: '7', deviceId: 'MON-GUN' }) }));
await post('/api/admin/monday/boards/1005/columns', { job: 'floor' });
await post('/api/admin/monday', { jobs: { floor: { on: true, owner: '78' } } });
await run();
check('An SOS from before the job was switched on is not sent', !floorB.items.some((i) => /Need a supervisor/.test(i.name)) && sosEarly.alert);
const sos = await j(await fetch(`${BASE}/api/sessions/${cyc.id}/alerts`, { method: 'POST', headers: D, body: JSON.stringify({ clientId: 'sos-m1', reason: 'Injury — someone needs help now', team: '7', deviceId: 'MON-GUN', aisle: 'F10', bin: 'F10A002' }) }));
await wait(1200);
const statusCol = floorB.columns.find((c) => c.type === 'status').id;
const ownerCol = floorB.columns.find((c) => c.type === 'people').id;
let sosItem = floorB.items.find((i) => /Injury/.test(i.name));
check('An SOS goes on the board within a second, Open, with where and who owns it',
  sosItem && sosItem.cv[statusCol] === 'Open' && sosItem.cv[floorB.columns.find((c) => c.title === 'Where').id] === 'F10 / F10A002' && sosItem.cv[ownerCol] === 'person 78', JSON.stringify(sosItem?.cv));
await post(`/api/admin/sessions/${cyc.id}/alerts/${sos.alert.id}/close`, { outcome: 'First aid given' });
await wait(1200);
check('Closed in the app: Done on the board, with what was done', sosItem.cv[statusCol] === 'Done' && /First aid given/.test(sosItem.updates.at(-1)?.body || ''));
await fetch(`${BASE}/api/sessions/${cyc.id}/issues`, { method: 'POST', headers: D, body: JSON.stringify({ clientId: 'iss-m1', kind: 'damage', target: 'pallet', confirm: 'none', reason: 'Crushed cases', bin: 'F10A001', palletId: 'YP1', aisle: 'F10', team: '7', deviceId: 'MON-GUN' }) });
await wait(1200);
const issItem = floorB.items.find((i) => /Crushed cases/.test(i.name));
check('A problem reported from the floor goes on too', issItem && issItem.cv[statusCol] === 'Open' && issItem.cv[floorB.columns.find((c) => c.title === 'Kind').id] === 'Damage');
issItem.cv[statusCol] = 'Done';
issItem.updates.push({ body: 'Restacked onto a new pallet', by: 'Sam Shift' });
await run();
const fl = await get(`/api/admin/sessions/${cyc.id}/fixlist`);
const fixed = fl.rows.find((r) => r.reason === 'Crushed cases');
check('Done on the board: fixed here, by who, with their note', fixed && fixed.status === 'fixed' && fixed.fixed_by === 'Monday: Sam Shift' && fixed.outcome === 'Restacked onto a new pallet', JSON.stringify(fixed && [fixed.status, fixed.fixed_by, fixed.outcome]));
check('…in the log', (await get('/api/admin/audit?limit=30')).some((r) => r.action === 'marked a fix-list item fixed from Monday'));
const updatesBefore = issItem.updates.length;
await run();
check('…and it is not echoed back to the board', issItem.updates.length === updatesBefore);

/* ---------------- 6. missing pallets ---------------- */
await post('/api/admin/monday/boards/1006/columns', { job: 'missing' });
await post('/api/admin/monday', { jobs: { missing: { on: true } } });
const many = ['Pallet,Item,Description,Qty,Last known location', ...Array.from({ length: 60 }, (_, i) => `L-${i + 1},S${i},Peas,10,F03B0${String(i).padStart(2, '0')}`)].join('\n') + '\n';
const callsBefore = mk.calls.length;
await fetch(`${BASE}/api/admin/missing/import?name=lost.csv`, { method: 'POST', headers: CSV, body: many });
await wait(2000);
const mStatus = missB.columns.find((c) => c.type === 'status').id;
const creates = mk.calls.slice(callsBefore).filter((c) => /create_item|mutation \(\$b/.test(c)).length;
check('An upload of 60 missing pallets goes on the board in a couple of requests, not 60', missB.items.length === 60 && creates <= 3 && missB.items.every((i) => i.cv[mStatus] === 'Missing'), `${missB.items.length} items, ${creates} requests`);
await fetch(`${BASE}/api/sessions/${cyc.id}/counts`, { method: 'POST', headers: D, body: JSON.stringify([{ clientId: 'lf-1', team: '7', deviceId: 'MON-GUN', employees: ['7'], palletId: 'L-1', qty: 10, location: 'F10A001' }]) });
await wait(1500);
const l1 = missB.items.find((i) => i.name === 'L-1');
const binCol = missB.columns.find((c) => c.title === 'Found bin').id;
check('Scanned on a count: Found on the board, with the bin', l1.cv[mStatus] === 'Found' && l1.cv[binCol] === 'F10A001' && /Found in F10A001/.test(l1.updates.at(-1)?.body || ''), JSON.stringify(l1.cv));
const l2 = missB.items.find((i) => i.name === 'L-2');
l2.cv[mStatus] = 'Found'; l2.cv[binCol] = 'f22c004';
const l3 = missB.items.find((i) => i.name === 'L-3');
l3.cv[mStatus] = 'Written off'; l3.updates.push({ body: 'Dumped - freezer burn', by: 'Pat Lead' });
await run();
const ml = (await get('/api/admin/missing')).rows;
const r2 = ml.find((r) => r.pallet_id === 'L-2'); const r3 = ml.find((r) => r.pallet_id === 'L-3');
check('Found on the board: found here, in the bin typed there', r2.status === 'found' && r2.found_bin === 'F22C004' && r2.found_device === 'Monday: board', JSON.stringify([r2.status, r2.found_bin, r2.found_device]));
check('Written off on the board: closed here, with the note', r3.status === 'closed' && r3.outcome === 'Dumped - freezer burn' && r3.closed_by === 'Monday: Pat Lead');

/* ---------------- an outage ---------------- */
mk.fail = 3;
await fetch(`${BASE}/api/sessions/${cyc.id}/issues`, { method: 'POST', headers: D, body: JSON.stringify({ clientId: 'iss-m2', kind: 'blocked', target: 'bin', confirm: 'none', reason: 'Trailer in the way', bin: 'F10A002', aisle: 'F10', team: '7', deviceId: 'MON-GUN' }) });
await wait(1200);
st = await get('/api/admin/monday');
check('Monday down: the job says so on the card', /500/.test(st.jobs.floor.lastError), st.jobs.floor.lastError);
await run();
await run();
check('…and it goes the next time round', floorB.items.some((i) => /Trailer in the way/.test(i.name)) && !(await get('/api/admin/monday')).jobs.floor.lastError);

/* ---------------- the Settings card ---------------- */
await post(`/api/admin/sessions/${full.id}/status`, { status: 'open' });   // the day's plan is for an open count
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
await page.goto(`${BASE}/settings`);
await signIn(page);
await page.waitForSelector('#mondayCard');
check('Settings → Connections has the Monday card, connected', /connected/.test(await page.textContent('#monState')) && await page.isVisible('#monJobs'));
check('…with a section for each of the six jobs', (await page.$$('.mon-job')).length === 6);
const tokenBox = await page.inputValue('#fMonToken');
check('The token box is empty — the token is only shown as its last four', tokenBox === '' && /WXYZ/.test(await page.getAttribute('#fMonToken', 'placeholder')));
const sec = '.mon-job[data-job="employees"]';
check('The crew section shows its board and its columns', /Warehouse crew/.test(await page.textContent(sec)) && await page.$eval('#mon-employees-col-badge', (s) => s.value) === 'text_badge');
addRow(crew, 'Cara Diaz', { text_badge: 'E102', text_dept: 'Dock', text_shift: '2' });
await page.click(`${sec} button:text("Preview")`);
await page.waitForSelector('#mon-employees-table:not([hidden]) tbody tr');
check('Preview lists who would be added', /Cara Diaz/.test(await page.textContent('#mon-employees-table')) && /1 to add/.test(await page.textContent('#mon-employees-msg')));
await page.click('.mon-job[data-job="plan"] button:text("Who is on it")');
await page.waitForSelector('#mon-plan-table:not([hidden]) tbody tr');
check('Who is on it shows the plan before it is sent', /Ana Ruiz/.test(await page.textContent('#mon-plan-table')) && /12:00-12:30/.test(await page.textContent('#mon-plan-table')));
await page.click('.mon-job[data-job="floor"] button:text("Load the people")');
await page.waitForFunction(() => document.querySelectorAll('#mon-floor-owner option').length === 3);
check('Load the people fills the owner list from Monday', await page.$eval('#mon-floor-owner', (s) => s.value) === '78');
await page.screenshot({ path: new URL('./screenshots/monday-card.png', import.meta.url).pathname, fullPage: false });
await page.goto(`${BASE}/teams`);
await page.waitForSelector('#peopleMonday.show', { state: 'attached' });
check('The Employees card says the list is kept on Monday', /Warehouse crew/.test(await page.textContent('#peopleMonday')));

/* ---------------- a crew board laid out like a real one ----------------
   The clock-in number is in "Employee #"; an empty "Badge" and "Department"
   were added later; the shift is a status such as "1st Shift (6-2)"; people
   who left sit in a Terminated group marked Termed, with no number. */
const real = board(1010, 'Warehouse Employees', [['text_emp', 'Employee #', 'text'], ['status', 'Status', 'status'], ['color_shift', 'Shift', 'status'],
  ['text_badge2', 'Badge', 'text'], ['text_dept2', 'Department', 'text']]);
real.groups.push({ id: 'g_active', title: 'Active Employees' }, { id: 'g_gone', title: 'Terminated' });
const realRow = (name, group, cv) => { const it = addRow(real, name, cv); it.group = group; return it; };
realRow('OPEN', 'topics', { color_shift: '1st Shift (6-2)' });
realRow('Ana Ruiz', 'g_active', { text_emp: 'E100', status: 'Active', color_shift: '1st Shift (6-2)' });
realRow('Dee Park', 'g_active', { text_emp: '999146', status: 'Active', color_shift: '2nd Shift (2-10)' });
realRow('Lee Gone', 'g_gone', { text_emp: '999001', status: 'Termed', color_shift: '2nd Shift (2-10)' });
realRow('Old Hand', 'g_gone', { text_emp: '', status: 'Termed' });
const before = (await get('/api/admin/people')).employees.find((e) => e.badge === 'E100');
const link = await get('/api/admin/monday/boards/' + encodeURIComponent('https://natures-touch-squad.monday.com/boards/1010') + '?job=employees');
check('A board link with a team address is read, and the clock-in number is matched to the filled-in "Employee #", not the empty "Badge"',
  link.board.name === 'Warehouse Employees' && link.cols.badge === 'text_emp' && link.cols.shift === 'color_shift', JSON.stringify(link.cols));
pv = await j(await post('/api/admin/monday/employees/sync'));
check('Preview: the active person is added with their shift read from "2nd Shift (2-10)"',
  pv.add.length === 1 && pv.add[0].badge === '999146' && pv.add[0].shift === '2', JSON.stringify(pv.add));
check('Someone marked Termed or in the Terminated group is left out, and says why',
  !pv.add.some((r) => r.name === 'Lee Gone') && pv.skipped.some((r) => r.name === 'Lee Gone' && /not active/.test(r.why)), JSON.stringify(pv.skipped));
check('An empty Department on the board does not wipe the one the app has',
  !pv.change.some((c) => c.badge === 'E100' && 'dept' in c.to) && before && before.dept, JSON.stringify(pv.change));
await page.goto(`${BASE}/settings`);
await page.evaluate(() => window.appApi.showSub('erp'));
await page.waitForSelector('#mondayCard #mon-employees-board');
await page.fill('#mon-employees-board', 'https://natures-touch-squad.monday.com/boards/1010');
await page.click(`${sec} button:text("Load columns")`);
await page.waitForFunction(() => [...document.querySelectorAll('#mon-employees-col-shift option')].some((o) => /\(status\)/.test(o.textContent)));
const shiftOpts = await page.$$eval('#mon-employees-col-shift option', (o) => o.map((x) => x.textContent));
check('The Shift drop-down offers a Shift kept as a status column, and has it chosen',
  shiftOpts.some((t) => /^Shift \(status\)/.test(t)) && await page.$eval('#mon-employees-col-shift', (s) => s.value) === 'color_shift', shiftOpts.join(' | '));
check('…and the clock-in number drop-down has Employee # chosen', await page.$eval('#mon-employees-col-badge', (s) => s.value) === 'text_emp');
await browser.close();

mock.close();
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
