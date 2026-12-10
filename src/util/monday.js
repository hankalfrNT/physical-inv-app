import { db } from '../db.js';

/*
 * Monday.com: the boards the office already runs its day on.
 *
 * The app talks to Monday's one GraphQL address with an API token a Monday
 * admin makes (Profile → Developers → API token). Six jobs can each be pointed
 * at a board of their own - the crew list, count results, the day's crew plan,
 * bins to check, the fix list and SOS calls, and pallets not in location - and
 * each is switched on by itself.
 *
 * Nothing here throws at a caller: Monday being down must never stop a count,
 * an SOS or a close. What went wrong is kept on the job, for the Settings card
 * to show, and the next minute's tick tries again.
 */

const KEY = 'monday';
const TIMEOUT_MS = 10000;
export const API_VERSION = '2025-04';
export const mondayBase = () => (process.env.MONDAY_API_BASE || 'https://api.monday.com/v2').replace(/\/$/, '');

/*
 * What each job puts on its board: a role the app fills, the column title it
 * looks for (or makes), and the Monday column type. The item's own name is
 * the first thing a person reads, so each job fills that too (the person, the
 * list, the pallet).
 */
export const JOBS = {
  employees: {
    label: 'Employees',
    /* only read from the board, never written: a Shift kept as a status or a drop-down reads as well as text */
    reads: true,
    cols: { badge: ['Clock in Number', 'text'], dept: ['Department', 'text'], shift: ['Shift', 'text'] },
    /* what a crew board already calls these columns: matched as well as the title above */
    aliases: {
      badge: ['Employee #', 'Badge', 'Employee number', 'Employee no', 'Employee ID', 'Clock in number', 'Clock-in number', 'Clock #', 'Badge #', 'Badge number', 'Clock number'],
      dept: ['Dept', 'Department name', 'Area'],
      shift: ['Shift #', 'Work shift'],
    },
  },
  results: {
    label: 'Count results',
    cols: { date: ['Date', 'date'], kind: ['Kind', 'text'], bins: ['Bins', 'numbers'], accuracy: ['Accuracy %', 'numbers'],
      variance: ['Variances', 'numbers'], value: ['Value difference', 'numbers'], file: ['File', 'file'] },
  },
  plan: {
    label: 'Daily crew plan',
    cols: { date: ['Date', 'date'], team: ['Team', 'text'], position: ['Position', 'text'], tasks: ['Tasks', 'long_text'], lunch: ['Lunch', 'text'] },
  },
  tasks: {
    label: 'Bins to check',
    cols: { bins: ['Bins', 'long_text'], status: ['Status', 'status'], due: ['Due', 'date'], team: ['Team', 'text'] },
  },
  floor: {
    label: 'Fix list & SOS',
    cols: { kind: ['Kind', 'text'], team: ['Team', 'text'], where: ['Where', 'text'], note: ['Note', 'long_text'],
      raised: ['Raised', 'text'], status: ['Status', 'status'], person: ['Owner', 'people'] },
  },
  missing: {
    label: 'Missing pallets',
    cols: { pallet: ['Pallet', 'text'], sku: ['Item', 'text'], description: ['Description', 'text'], qty: ['Qty', 'numbers'],
      lot: ['Lot', 'text'], last: ['Last known location', 'text'], status: ['Status', 'status'], foundBin: ['Found bin', 'text'] },
  },
};

/* The words each job's status column uses, which a site can change to match its boards. */
const LABELS = {
  tasks: { ready: 'Ready', sent: 'Sent to the floor', done: 'Done' },
  floor: { open: 'Open', done: 'Done' },
  missing: { missing: 'Missing', found: 'Found', writtenOff: 'Written off' },
};

const clip = (v, n) => String(v ?? '').trim().slice(0, n);
export const boardIdOf = (v) => {
  const s = String(v ?? '').trim();
  const m = /\/boards\/(\d+)/.exec(s) || /^(\d{3,20})$/.exec(s);
  return m ? m[1] : '';
};

function readSaved() {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(KEY);
  try { return row ? JSON.parse(row.value) || {} : {}; } catch { return {}; }
}
function writeSaved(v) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(KEY, JSON.stringify(v));
}

function shapeJob(name, j = {}) {
  const spec = JOBS[name];
  const cols = {};
  for (const role of Object.keys(spec.cols)) cols[role] = clip(j.cols && j.cols[role], 64);
  const out = {
    boardId: boardIdOf(j.boardId), boardName: clip(j.boardName, 120), on: !!j.on && !!boardIdOf(j.boardId), cols,
    lastRun: j.lastRun || '', lastError: j.lastError || '', lastCount: j.lastCount || '', since: j.since || '',
    colNames: j.colNames && typeof j.colNames === 'object' ? j.colNames : {},
  };
  if (LABELS[name]) out.labels = Object.fromEntries(Object.entries(LABELS[name]).map(([k, d]) => [k, clip(j.labels && j.labels[k], 40) || d]));
  if (name === 'employees') {
    out.every = [0, 5, 15, 30, 60, 240, 1440].includes(Number(j.every)) ? Number(j.every) : 15;
    out.removeMissing = !!j.removeMissing;
    out.owned = Array.isArray(j.owned) ? j.owned.map(String) : [];
  }
  if (name === 'results') { out.full = j.full !== false; out.cycle = j.cycle !== false; }
  if (name === 'plan') { out.hour = Number.isInteger(Number(j.hour)) && j.hour !== '' && j.hour != null ? Math.max(0, Math.min(23, Number(j.hour))) : 6; out.lastPlanDate = j.lastPlanDate || ''; }
  if (name === 'tasks') { out.sessionId = Number(j.sessionId) || 0; }
  if (name === 'floor') { out.sos = j.sos !== false; out.issues = j.issues !== false; out.owner = clip(j.owner, 20).replace(/\D/g, ''); }
  return out;
}

/** Everything the server needs, token included. Never send this to a page. */
export function mondayConfig() {
  const v = readSaved();
  const token = String(v.token || '');
  const jobs = Object.fromEntries(Object.keys(JOBS).map((k) => [k, shapeJob(k, (v.jobs || {})[k])]));
  return { token, configured: !!token, account: v.account || '', user: v.user || '', checkedAt: v.checkedAt || '', jobs };
}

/** What the Settings page sees: the token as its last four characters, nothing a person could use. */
export function mondayPublic() {
  const c = mondayConfig();
  const jobs = {};
  for (const [k, j] of Object.entries(c.jobs)) { const { owned, ...rest } = j; jobs[k] = { ...rest, ...(owned ? { owned: owned.length } : {}) }; }
  return { configured: c.configured, masked: c.token ? `••••${c.token.slice(-4)}` : '', account: c.account, user: c.user, checkedAt: c.checkedAt, jobs };
}

/**
 * Save what the page sent. The token is left alone unless a new one is typed
 * ('clear' takes it off); a job's settings merge over what is there, so the
 * page can send one job at a time.
 */
export function saveMondayConfig(body = {}) {
  const v = readSaved();
  if (body.token !== undefined && String(body.token).trim() !== '') {
    const t = String(body.token).trim();
    if (t === 'clear') { v.token = ''; v.account = ''; v.user = ''; v.checkedAt = ''; } else {
      if (t.length < 20 || /\s/.test(t)) throw Object.assign(new Error('that does not look like a Monday API token - copy it from Profile → Developers → API token'), { status: 400 });
      if (t !== v.token) { v.account = ''; v.user = ''; v.checkedAt = ''; }
      v.token = t;
    }
  }
  v.jobs = v.jobs || {};
  for (const [k, j] of Object.entries(body.jobs || {})) {
    if (!JOBS[k] || !j || typeof j !== 'object') continue;
    const was = v.jobs[k] || {};
    const next = { ...was };
    for (const f of ['on', 'every', 'removeMissing', 'full', 'cycle', 'hour', 'sessionId', 'sos', 'issues', 'owner', 'boardName']) if (f in j) next[f] = j[f];
    /* switched on: from now. A board does not fill with every SOS and list there has ever been */
    if (j.on && !was.on) next.since = new Date().toISOString();
    if ('boardId' in j) {
      const id = boardIdOf(j.boardId);
      if (String(j.boardId || '').trim() && !id) throw Object.assign(new Error(`${JOBS[k].label}: paste the board's address or its number`), { status: 400 });
      if (id !== boardIdOf(was.boardId)) { next.cols = {}; next.colNames = {}; next.boardName = j.boardName || ''; if (k === 'employees') next.owned = []; }
      next.boardId = id;
    }
    if (j.colNames && typeof j.colNames === 'object') next.colNames = Object.fromEntries(Object.entries(j.colNames).slice(0, 200).map(([id, t]) => [clip(id, 64), clip(t, 80)]));
    if (j.cols && typeof j.cols === 'object') next.cols = { ...(next.cols || {}), ...Object.fromEntries(Object.entries(j.cols).filter(([r]) => r in JOBS[k].cols)) };
    if (j.labels && typeof j.labels === 'object') next.labels = { ...(next.labels || {}), ...j.labels };
    v.jobs[k] = next;
  }
  writeSaved(v);
  return mondayPublic();
}

/** Stamps the jobs keep for themselves: last run, last error, the people the crew sync owns. */
export function stampJob(name, patch) {
  const v = readSaved();
  v.jobs = v.jobs || {};
  v.jobs[name] = { ...(v.jobs[name] || {}), ...patch };
  writeSaved(v);
}
export function stampAccount(patch) { const v = readSaved(); writeSaved({ ...v, ...patch }); }

/* ------------------------------------------------------------ the API */

/**
 * One GraphQL request. Returns { ok, data, why, retry } and never throws.
 * `retry` says Monday asked us to come back later (rate or complexity limit).
 */
export async function gql(query, variables = {}, { token } = {}) {
  const key = token || mondayConfig().token;
  if (!key) return { ok: false, why: 'no Monday token saved' };
  try {
    const res = await fetch(mondayBase(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: key, 'api-version': API_VERSION },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    const errs = json && (json.errors || (json.error_message ? [{ message: json.error_message }] : null));
    if (res.status === 429 || (errs && errs.some((e) => /complexity|rate limit|too many/i.test(e.message || '')))) {
      return { ok: false, retry: true, why: 'Monday asked us to slow down - trying again in a minute' };
    }
    if (res.status === 401 || res.status === 403) return { ok: false, why: 'Monday did not accept the token - make a new one and save it again' };
    if (!res.ok) return { ok: false, retry: res.status >= 500, why: `Monday answered ${res.status}${errs ? `: ${errs[0].message}` : ''}` };
    if (errs && errs.length) return { ok: false, why: `Monday: ${errs[0].message || 'error'}`, data: json && json.data };
    return { ok: true, data: (json && json.data) || {} };
  } catch (err) {
    return { ok: false, retry: true, why: err.name === 'TimeoutError' ? 'Monday did not answer in time' : `could not reach Monday (${err.message})` };
  }
}

/** Who the token belongs to, for the card's "Connected to …". */
export async function whoAmI(token) {
  const r = await gql('query { me { name email account { name } } }', {}, { token });
  if (!r.ok) return r;
  const me = r.data.me || {};
  return { ok: true, user: me.name || '', account: (me.account && me.account.name) || '' };
}

export async function boardInfo(boardId) {
  const r = await gql('query ($ids: [ID!]) { boards(ids: $ids) { id name columns { id title type } groups { id title } } }', { ids: [String(boardId)] });
  if (!r.ok) return r;
  const b = (r.data.boards || [])[0];
  if (!b) return { ok: false, why: `no board ${boardId} that this token can see` };
  return { ok: true, board: b };
}

export async function listUsers() {
  const r = await gql('query { users(limit: 500) { id name email } }');
  if (!r.ok) return r;
  return { ok: true, users: (r.data.users || []).map((u) => ({ id: String(u.id), name: u.name })) };
}

const ITEM_FIELDS = 'id name group { id title } column_values { id text value } updates (limit: 1) { text_body creator { name } }';

/** Every item on a board, a page at a time. */
export async function boardItems(boardId, { max = 20000 } = {}) {
  const items = [];
  let r = await gql(`query ($ids: [ID!]) { boards(ids: $ids) { items_page(limit: 500) { cursor items { ${ITEM_FIELDS} } } } }`, { ids: [String(boardId)] });
  if (!r.ok) return r;
  const b = (r.data.boards || [])[0];
  if (!b) return { ok: false, why: `no board ${boardId} that this token can see` };
  let page = b.items_page || { items: [] };
  items.push(...(page.items || []));
  while (page.cursor && items.length < max) {
    r = await gql(`query ($c: String!) { next_items_page(limit: 500, cursor: $c) { cursor items { ${ITEM_FIELDS} } } }`, { c: page.cursor });
    if (!r.ok) return r;
    page = r.data.next_items_page || { items: [] };
    items.push(...(page.items || []));
  }
  return { ok: true, items: items.map(flatItem) };
}

/* An item as the jobs read it: its columns by id, as Monday shows them in text. */
function flatItem(it) {
  const text = {}; const value = {};
  for (const c of it.column_values || []) { text[c.id] = c.text == null ? '' : String(c.text); value[c.id] = c.value; }
  const u = (it.updates || [])[0];
  return { id: String(it.id), name: it.name || '', group: it.group ? it.group.id : '', groupTitle: it.group ? it.group.title : '', text, value,
    lastUpdate: u ? { text: u.text_body || '', by: (u.creator && u.creator.name) || '' } : null };
}

/** The value Monday wants for one column, from the column's type. */
export function colValue(type, v) {
  if (v == null) return null;
  switch (type) {
    case 'status': return { label: String(v) };
    case 'date': return /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? { date: String(v).slice(0, 10) } : null;
    case 'numbers': return Number.isFinite(Number(v)) ? String(Number(v)) : '';
    case 'long_text': return { text: String(v).slice(0, 2000) };
    case 'people': return v ? { personsAndTeams: [{ id: Number(v), kind: 'person' }] } : null;
    case 'file': return null;   // a file goes up on its own
    default: return String(v).slice(0, 255);
  }
}

/** The column_values JSON for a job: its roles filled, the ones not mapped to a column left out. */
export function valuesFor(job, cfgJob, roles) {
  const out = {};
  for (const [role, v] of Object.entries(roles)) {
    const id = cfgJob.cols[role];
    if (!id || v === undefined) continue;
    const val = colValue(JOBS[job].cols[role][1], v);
    if (val !== null) out[id] = val;
  }
  return out;
}

export async function createItem(boardId, name, values = {}, { group = '' } = {}) {
  const r = await gql(`mutation ($b: ID!, $g: String, $n: String!, $v: JSON) {
    create_item(board_id: $b, group_id: $g, item_name: $n, column_values: $v, create_labels_if_missing: true) { id } }`,
  { b: String(boardId), g: group || null, n: clip(name, 255) || '—', v: JSON.stringify(values) });
  return r.ok ? { ok: true, id: String(r.data.create_item.id) } : r;
}

/** Many items in one request: aliased mutations, 50 at a time. Returns the ids in order (null where one failed). */
export async function createItems(boardId, rows, { group = '' } = {}) {
  const ids = [];
  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50);
    const vars = { b: String(boardId), g: group || null };
    const defs = ['$b: ID!', '$g: String'];
    const body = chunk.map((row, k) => {
      vars[`n${k}`] = clip(row.name, 255) || '—'; vars[`v${k}`] = JSON.stringify(row.values || {});
      defs.push(`$n${k}: String!`, `$v${k}: JSON`);
      return `i${k}: create_item(board_id: $b, group_id: $g, item_name: $n${k}, column_values: $v${k}, create_labels_if_missing: true) { id }`;
    });
    const r = await gql(`mutation (${defs.join(', ')}) { ${body.join('\n')} }`, vars);
    if (!r.ok && !r.data) return { ok: false, why: r.why, retry: r.retry, ids };
    chunk.forEach((_, k) => { const x = r.data && r.data[`i${k}`]; ids.push(x ? String(x.id) : null); });
  }
  return { ok: true, ids };
}

export async function changeValues(boardId, itemId, values) {
  if (!Object.keys(values).length) return { ok: true };
  const r = await gql(`mutation ($b: ID!, $i: ID!, $v: JSON!) {
    change_multiple_column_values(board_id: $b, item_id: $i, column_values: $v, create_labels_if_missing: true) { id } }`,
  { b: String(boardId), i: String(itemId), v: JSON.stringify(values) });
  return r.ok ? { ok: true } : r;
}

export async function postUpdate(itemId, body) {
  const r = await gql('mutation ($i: ID!, $t: String!) { create_update(item_id: $i, body: $t) { id } }', { i: String(itemId), t: clip(body, 4000) });
  return r.ok ? { ok: true } : r;
}

export async function deleteItem(itemId) {
  const r = await gql('mutation ($i: ID!) { delete_item(item_id: $i) { id } }', { i: String(itemId) });
  return r.ok ? { ok: true } : r;
}

/** The group with this title on the board, made when it is not there. */
export async function ensureGroup(boardId, title) {
  const info = await boardInfo(boardId);
  if (!info.ok) return info;
  const have = info.board.groups.find((g) => g.title.trim().toLowerCase() === String(title).trim().toLowerCase());
  if (have) return { ok: true, id: have.id, made: false };
  const r = await gql('mutation ($b: ID!, $t: String!) { create_group(board_id: $b, group_name: $t) { id } }', { b: String(boardId), t: clip(title, 255) });
  return r.ok ? { ok: true, id: String(r.data.create_group.id), made: true } : r;
}

export async function groupItemIds(boardId, groupId) {
  const r = await gql('query ($ids: [ID!], $g: [String]) { boards(ids: $ids) { groups(ids: $g) { items_page(limit: 500) { items { id } } } } }',
    { ids: [String(boardId)], g: [String(groupId)] });
  if (!r.ok) return r;
  const g = (((r.data.boards || [])[0] || {}).groups || [])[0];
  return { ok: true, ids: g ? (g.items_page.items || []).map((i) => String(i.id)) : [] };
}

/**
 * Fill a job's columns from the board: a role keeps its column when it is
 * still there; one not set yet takes the column whose title matches.
 */
export function autoMap(job, columns, current = {}) {
  const out = {};
  for (const [role, [title, type]] of Object.entries(JOBS[job].cols)) {
    const kept = current[role] && columns.find((c) => c.id === current[role]);
    if (kept) { out[role] = kept.id; continue; }
    const titles = [title, ...((JOBS[job].aliases || {})[role] || [])].map((t) => t.toLowerCase());
    const byTitle = titles.map((t) => columns.find((c) => c.title.trim().toLowerCase() === t)).find(Boolean)
      || (type === 'status' ? columns.find((c) => c.type === 'status') : null)
      || (type === 'people' ? columns.find((c) => c.type === 'people') : null)
      || (type === 'file' ? columns.find((c) => c.type === 'file') : null);
    out[role] = byTitle ? byTitle.id : '';
  }
  return out;
}

/** Make the columns a job uses that the board has not got, and map them. */
/** Every column a role could be: its title and the names boards already use for it. */
export function candidates(job, role, columns) {
  const [title] = JOBS[job].cols[role];
  const titles = [title, ...((JOBS[job].aliases || {})[role] || [])].map((t) => t.toLowerCase());
  return columns.filter((c) => titles.includes(c.title.trim().toLowerCase()));
}

/**
 * A board can carry two columns that both look like the clock-in number - say an
 * "Employee #" the office fills in and an empty "Badge" made later. Read the board
 * and take the one that is filled in, so the sync never matches on an empty column.
 */
export async function pickFilled(job, boardId, columns, cols) {
  const roles = Object.keys(JOBS[job].cols).filter((role) => candidates(job, role, columns).length > 1);
  if (!roles.length) return cols;
  const got = await boardItems(boardId, { max: 2000 });
  if (!got.ok || !got.items.length) return cols;
  const filled = (id) => got.items.filter((it) => String(it.text[id] || '').trim()).length;
  const out = { ...cols };
  for (const role of roles) {
    const now = out[role] ? filled(out[role]) : 0;
    const best = candidates(job, role, columns).map((c) => [c.id, filled(c.id)]).sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] > now) out[role] = best[0];
  }
  return out;
}

export async function ensureColumns(job, boardId, current = {}) {
  const info = await boardInfo(boardId);
  if (!info.ok) return info;
  const cols = autoMap(job, info.board.columns, current);
  const made = [];
  for (const [role, [title, type]] of Object.entries(JOBS[job].cols)) {
    if (cols[role]) continue;
    const r = await gql('mutation ($b: ID!, $t: String!, $ty: ColumnType!) { create_column(board_id: $b, title: $t, column_type: $ty) { id } }',
      { b: String(boardId), t: title, ty: type });
    if (!r.ok) return { ...r, cols, made };
    cols[role] = String(r.data.create_column.id);
    made.push(title);
  }
  return { ok: true, cols, made, board: info.board };
}

/** A file onto an item's file column: Monday takes these as a multipart upload at /file. */
export async function uploadFile(itemId, columnId, filename, content, { type = 'text/csv' } = {}) {
  const key = mondayConfig().token;
  if (!key) return { ok: false, why: 'no Monday token saved' };
  const form = new FormData();
  form.append('query', `mutation ($file: File!) { add_file_to_column(item_id: ${Number(itemId)}, column_id: ${JSON.stringify(String(columnId))}, file: $file) { id } }`);
  form.append('map', JSON.stringify({ file: 'variables.file' }));
  form.append('file', new Blob([content], { type }), filename);
  try {
    const res = await fetch(`${mondayBase()}/file`, { method: 'POST', headers: { authorization: key, 'api-version': API_VERSION }, body: form, signal: AbortSignal.timeout(30000) });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || json.errors) return { ok: false, why: `the file did not go up (${res.status}${json && json.errors ? `: ${json.errors[0].message}` : ''})` };
    return { ok: true };
  } catch (err) {
    return { ok: false, why: `the file did not go up (${err.message})` };
  }
}
