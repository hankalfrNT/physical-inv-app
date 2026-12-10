import { db, norm, getSession } from '../db.js';
import { localDate, localHour } from '../util/localtime.js';
import { toCsv } from '../util/csv.js';
import { audit } from './admin-ops.js';
import { listEmployees, upsertEmployee, updateEmployee, deleteEmployee, listTeams, readTeamCode, cleanShift } from './people.js';
import { listAssignments } from './assignments.js';
import { clockSchedule } from './clock-schedule.js';
import { progress, palletReport } from './reports.js';
import { createList, readBins, listResults } from './cycles.js';
import { listVerdicts, resultsCsv, pctOf } from './cycle-more.js';
import { fixIssue } from './issues.js';
import { closeAlert } from './alerts.js';
import { foundByHand, closeMissing } from './missing.js';
import {
  mondayConfig, stampJob, boardItems, createItem, createItems, changeValues, postUpdate, deleteItem,
  ensureGroup, groupItemIds, valuesFor, uploadFile,
} from '../util/monday.js';

/*
 * The six Monday jobs. Each reads the app and its own board, and writes what
 * changed to the other side. What has been sent where is kept in monday_links,
 * one row for each thing on a board: the item it became and the state it was
 * last sent in, so a minute's tick sends only what changed, and an outage is
 * caught up the next minute instead of lost.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS monday_links (
  kind       TEXT NOT NULL,        -- alert | issue | missing | full | cycle | task
  ref        TEXT NOT NULL,        -- the app's id (for a task: the Monday item)
  board_id   TEXT NOT NULL,
  item_id    TEXT,
  state      TEXT NOT NULL,        -- what the item last said (or 'pending' before it is made)
  info       TEXT,                 -- a task's session, list and bins
  tries      INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, ref)
)`);

const now = () => new Date().toISOString();
const MAX_TRIES = 3;      // a refusal (a bad column, a board gone) three times; Monday being down never counts
const link = (kind, ref) => db.prepare('SELECT * FROM monday_links WHERE kind = ? AND ref = ?').get(kind, String(ref));
function setLink(kind, ref, patch) {
  const was = link(kind, ref);
  const row = { board_id: '', item_id: null, state: 'pending', info: null, tries: 0, ...(was || {}), ...patch, updated_at: now() };
  db.prepare(`INSERT INTO monday_links (kind, ref, board_id, item_id, state, info, tries, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(kind, ref) DO UPDATE SET board_id = excluded.board_id, item_id = excluded.item_id, state = excluded.state,
              info = excluded.info, tries = excluded.tries, updated_at = excluded.updated_at`)
    .run(kind, String(ref), String(row.board_id), row.item_id, row.state, row.info, row.tries, row.updated_at);
}

/* A count that is real work: not the Testing Suite's, a sandbox, or a training count. */
function realSession(s) {
  if (!s || s.practice || s.practice_owner || s.sandbox) return false;
  const skip = ['trainingSession', 'trainingCycle'].map((k) => Number((db.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value) || 0);
  return !skip.includes(Number(s.id));
}

function done(name, r, extra = {}) {
  stampJob(name, { lastRun: now(), lastError: r && r.ok === false ? String(r.why || 'failed') : '', ...extra });
  return r;
}

/* ===================================================== 1. Employees */

/**
 * The crew list from Monday. The board is the master: a person on it is added
 * here or brought up to date, and - when asked - a person this sync put here
 * who has since come off the board is taken off. Somebody typed in by hand and
 * never on the board is never touched.
 */
/* someone who has left: in a Terminated group, or a status such as Termed or Inactive */
const GONE = /^(term(ed|inated)?|inactive|left|quit|fired|resigned|former|no longer here)$/i;
const gone = (it) => /terminat|inactive|former|left the company|no longer/i.test(it.groupTitle || '')
  || Object.values(it.text).some((v) => GONE.test(String(v || '').trim()));

export async function syncEmployees({ apply = false, actor = 'Monday' } = {}) {
  const cfg = mondayConfig().jobs.employees;
  if (!cfg.boardId) return { ok: false, why: 'choose the crew board first' };
  if (!cfg.cols.badge) return { ok: false, why: 'say which column holds the clock-in number (Badge)' };
  const got = await boardItems(cfg.boardId);
  if (!got.ok) return done('employees', got);
  const have = new Map(listEmployees().map((e) => [e.badge, e]));
  if (!got.items.length && have.size) return done('employees', { ok: false, why: 'the board came back empty - nothing was changed, in case it is the wrong board' });

  const add = []; const change = []; const skipped = []; const seen = new Set();
  for (const it of got.items) {
    const badge = norm(it.text[cfg.cols.badge]);
    const name = String(it.name || '').trim();
    if (gone(it)) { skipped.push({ name, badge, why: 'not active on the board' }); continue; }
    if (!badge) { skipped.push({ name, why: 'no clock-in number' }); continue; }
    if (seen.has(badge)) { skipped.push({ name, badge, why: 'the same number is on the board twice' }); continue; }
    seen.add(badge);
    const row = { badge, name };
    /* an empty cell on the board leaves what the app has: it never wipes a department or a shift */
    const dept = cfg.cols.dept ? String(it.text[cfg.cols.dept] || '').trim() : '';
    const shift = cfg.cols.shift ? cleanShift(it.text[cfg.cols.shift]) : '';
    if (dept) row.dept = dept;
    if (shift) row.shift = shift;
    const e = have.get(badge);
    if (!e) { add.push(row); continue; }
    const diff = {};
    if (name && name !== e.name) diff.name = name;
    if ('dept' in row && row.dept !== (e.dept || '')) diff.dept = row.dept;
    if ('shift' in row && row.shift !== (e.shift || '')) diff.shift = row.shift;
    if (Object.keys(diff).length) change.push({ badge, name: e.name, was: { name: e.name, dept: e.dept || '', shift: e.shift || '' }, to: diff });
  }
  const owned = new Set(cfg.owned);
  const remove = cfg.removeMissing ? [...owned].filter((b) => !seen.has(b) && have.has(b)).map((b) => ({ badge: b, name: have.get(b).name, team: have.get(b).team || '' })) : [];
  const wouldRemove = cfg.removeMissing ? 0 : [...owned].filter((b) => !seen.has(b) && have.has(b)).length;
  const out = { ok: true, board: got.items.length, add, change, remove, skipped, wouldRemove, applied: false };
  if (!apply) return out;

  for (const r of add) upsertEmployee(r);
  for (const c of change) updateEmployee(c.badge, c.to);
  for (const r of remove) deleteEmployee(r.badge);
  out.applied = true;
  const summary = `${add.length} added, ${change.length} changed, ${remove.length} removed${skipped.length ? `, ${skipped.length} skipped` : ''}`;
  if (add.length || change.length || remove.length) audit(actor, 'synced the crew from Monday', summary);
  done('employees', out, { owned: [...seen], lastCount: summary });
  return out;
}

/* ===================================================== 2. Count results */

/** A full count was closed: queue its results for the board. The tick sends it. */
export function queueFullResult(sessionId) {
  const cfg = mondayConfig().jobs.results;
  const s = getSession(sessionId);
  if (!cfg.on || !cfg.full || !realSession(s) || (s.mode || 'full') === 'cycle') return false;
  if (link('full', s.id)) return false;
  setLink('full', s.id, { board_id: cfg.boardId, state: 'pending' });
  return true;
}

function fullResultRow(sessionId) {
  const s = getSession(sessionId);
  const p = progress(sessionId);
  const rows = palletReport(sessionId);
  const matched = rows.filter((r) => r.status === 'MATCH').length;
  const off = rows.filter((r) => r.status !== 'MATCH');
  const cols = ['pallet_id', 'sku', 'description', 'uom', 'expected_qty', 'counted_qty', 'variance_qty', 'expected_location', 'found_location', 'variance_amount', 'status'];
  return {
    name: `Full count: ${s.name} (closed ${localDate()})`,
    roles: { date: localDate(), kind: 'Full count', bins: p.bins_counted, accuracy: rows.length ? pctOf(matched, rows.length) : '', variance: off.length,
      value: p.value ? p.value.variance : '' },
    file: { name: `count-${s.id}-differences.csv`, csv: toCsv(off, cols) },
    update: `${p.bins_counted} of ${p.bins_total} bins counted · ${matched} of ${rows.length} pallets matched the report${p.value ? ` · value difference ${p.value.variance} (over ${p.value.over}, under ${p.value.under})` : ''}`,
  };
}

function cycleResultRow(sessionId, batchId) {
  const s = getSession(sessionId);
  const r = listResults(sessionId, batchId);
  const v = [...listVerdicts(sessionId, batchId).verdicts.values()];
  const clean = v.filter((x) => x.clean).length;
  const f = resultsCsv(sessionId, batchId, r);
  return {
    name: `Cycle list: ${r.batch.name}`,
    roles: { date: r.batch.due_date || localDate(), kind: 'Cycle count', bins: r.summary.bins, accuracy: r.hasReport && v.length ? pctOf(clean, v.length) : '',
      variance: r.summary.differ + r.summary.notFound + r.summary.wrongBin, value: '' },
    file: { name: f.file, csv: f.csv },
    update: `${s.name} · ${r.summary.done} of ${r.summary.bins} bins done${r.hasReport && v.length ? ` · ${clean} of ${v.length} matched (${pctOf(clean, v.length)}%)` : ''} · ${r.summary.differ} differed, ${r.summary.notFound} not found`,
  };
}

async function sendResult(kind, ref, row) {
  const cfg = mondayConfig().jobs.results;
  const l = link(kind, ref);
  if (l && l.item_id) return { ok: true, already: true };
  const made = await createItem(cfg.boardId, row.name, valuesFor('results', cfg, row.roles));
  if (!made.ok) {
    const tries = ((l && l.tries) || 0) + (made.retry ? 0 : 1);
    setLink(kind, ref, { board_id: cfg.boardId, state: tries >= MAX_TRIES ? 'failed' : 'pending', tries });
    return made;
  }
  setLink(kind, ref, { board_id: cfg.boardId, item_id: made.id, state: 'sent' });
  await postUpdate(made.id, row.update);
  if (cfg.cols.file) {
    const up = await uploadFile(made.id, cfg.cols.file, row.file.name, row.file.csv);
    if (!up.ok) return { ok: true, id: made.id, warning: up.why };
  }
  return { ok: true, id: made.id };
}

/** Lists finished since the job was switched on, and full counts waiting to go. */
export async function pushResults() {
  const cfg = mondayConfig().jobs.results;
  if (!cfg.on) return { ok: true, sent: 0 };
  let sent = 0; let last = { ok: true };
  if (cfg.full) {
    for (const l of db.prepare("SELECT * FROM monday_links WHERE kind = 'full' AND state = 'pending'").all()) {
      const r = await sendResult('full', l.ref, fullResultRow(l.ref));
      if (r.ok) sent++; else last = r;
    }
  }
  if (cfg.cycle) {
    const since = cfg.since || '';
    for (const s of db.prepare("SELECT * FROM sessions WHERE mode = 'cycle'").all().filter(realSession)) {
      const lists = db.prepare(
        `SELECT b.id, (SELECT COUNT(*) FROM recounts r WHERE r.batch_id = b.id) AS bins,
                (SELECT COUNT(*) FROM recounts r WHERE r.batch_id = b.id AND r.status = 'done') AS done,
                (SELECT MAX(done_at) FROM recounts r WHERE r.batch_id = b.id) AS last
           FROM cycle_batches b WHERE b.session_id = ? AND b.strategy = 'list'`).all(s.id)
        .filter((b) => b.bins > 0 && b.done === b.bins && (!since || (b.last || '') >= since));
      for (const b of lists) {
        const l = link('cycle', b.id);
        if (l && (l.item_id || l.state === 'failed')) continue;
        const r = await sendResult('cycle', b.id, cycleResultRow(s.id, b.id));
        if (r.ok) sent++; else last = r;
      }
    }
  }
  if (sent || !last.ok) done('results', last, sent ? { lastCount: `${sent} sent` } : {});
  return { ...last, sent };
}

/** A test item, so a person can see what one looks like. */
export async function testResult() {
  const cfg = mondayConfig().jobs.results;
  if (!cfg.boardId) return { ok: false, why: 'choose the results board first' };
  const made = await createItem(cfg.boardId, 'Test from the inventory app', valuesFor('results', cfg, { date: localDate(), kind: 'Test', bins: 0, variance: 0 }));
  return done('results', made);
}

/* ===================================================== 3. The day's crew plan */

/**
 * Everybody on a team today: their team, what they do on it, the aisles the
 * team has, and lunch. What a person does is their seat on the team sheet
 * when there is one ("Scissor Lift - Counting"), else what the team code says
 * the team is ("Reach truck"), else what they can drive.
 */
export function crewDay(sessionId) {
  const s = getSession(sessionId);
  const plan = s ? listAssignments(s.id) : [];
  const clock = s ? clockSchedule(s.id) : { breaks: [] };
  const lunch = clock.breaks.find((b) => /lunch|dinner|meal/i.test(b.label)) || null;
  const rows = [];
  for (const t of listTeams()) {
    const mine = plan.filter((a) => a.team === t.name && a.status !== 'done').sort((a, b) => (a.status === 'active' ? -1 : 0) - (b.status === 'active' ? -1 : 0) || a.position - b.position);
    const tasks = mine.map((a) => `${a.aisle}${a.levels ? ` (${a.levels})` : ''}${a.status === 'active' ? ' - now' : ''}`).join(', ');
    const kind = readTeamCode(t.name).note;
    for (const m of t.members) {
      const seat = t.seats.find((x) => x.badge === m.badge);
      rows.push({
        badge: m.badge, name: m.name, team: t.name,
        position: (seat && seat.role) || kind || (m.equipment || []).join(', ') || '',
        tasks, lunch: lunch ? `${lunch.from}-${lunch.to}` : '',
      });
    }
  }
  return { session: s ? { id: s.id, name: s.name } : null, rows };
}

/** The open full count the plan is for: the one on the wall. */
function planSession() {
  const rows = db.prepare("SELECT * FROM sessions WHERE status = 'open' AND (mode IS NULL OR mode = 'full') ORDER BY id DESC").all().filter(realSession);
  return rows[0] || null;
}

export async function pushPlan({ sessionId = null, date = localDate() } = {}) {
  const cfg = mondayConfig().jobs.plan;
  if (!cfg.boardId) return { ok: false, why: 'choose the crew plan board first' };
  const s = sessionId ? getSession(sessionId) : planSession();
  if (!s) return done('plan', { ok: false, why: 'no open full count to send a plan for' });
  const day = crewDay(s.id);
  if (!day.rows.length) return done('plan', { ok: false, why: 'nobody is on a team yet' });
  const g = await ensureGroup(cfg.boardId, `Crew plan ${date}`);
  if (!g.ok) return done('plan', g);
  // sent again the same day: the day's group is replaced, not added to
  if (!g.made) {
    const old = await groupItemIds(cfg.boardId, g.id);
    if (!old.ok) return done('plan', old);
    for (const id of old.ids) { const d = await deleteItem(id); if (!d.ok) return done('plan', d); }
  }
  const made = await createItems(cfg.boardId, day.rows.map((r) => ({
    name: r.name, values: valuesFor('plan', cfg, { date, team: r.team, position: r.position, tasks: r.tasks, lunch: r.lunch }),
  })), { group: g.id });
  if (!made.ok) return done('plan', made);
  return done('plan', { ok: true, sent: made.ids.filter(Boolean).length, session: day.session }, { lastPlanDate: date, lastCount: `${day.rows.length} people` });
}

/* ===================================================== 4. Bins to check, from Monday */

function cycleProgram(cfg) {
  if (cfg.sessionId) { const s = getSession(cfg.sessionId); if (s && s.status === 'open' && s.mode === 'cycle') return s; }
  return db.prepare("SELECT * FROM sessions WHERE status = 'open' AND mode = 'cycle' ORDER BY id DESC").all().filter(realSession)[0] || null;
}

/**
 * Items set to Ready become cycle count lists; the item goes to Sent, and to
 * Done once every bin from it has been counted.
 */
export async function pullTasks({ actor = 'Monday' } = {}) {
  const cfg = mondayConfig().jobs.tasks;
  if (!cfg.boardId) return { ok: false, why: 'choose the board first' };
  if (!cfg.cols.bins || !cfg.cols.status) return { ok: false, why: 'say which columns hold the bins and the status' };
  const got = await boardItems(cfg.boardId);
  if (!got.ok) return done('tasks', got);
  const ready = got.items.filter((it) => (it.text[cfg.cols.status] || '').trim().toLowerCase() === cfg.labels.ready.toLowerCase());
  const made = []; const waiting = []; const refused = [];
  const program = cycleProgram(cfg);
  for (const it of ready) {
    const l = link('task', it.id);
    if (l && l.state === 'sent') continue;  // sent already, and somebody set it back: leave it to them
    if (!program) {
      if (!l || l.state !== 'waiting') { await postUpdate(it.id, 'There is no open cycle count program in the inventory app to send these bins to. They will go out once one is open.'); setLink('task', it.id, { board_id: cfg.boardId, state: 'waiting' }); }
      waiting.push(it.name);
      continue;
    }
    const { bins } = readBins({ text: it.text[cfg.cols.bins] || '' });
    let list;
    try {
      list = createList(program.id, { bins, name: it.name, team: cfg.cols.team ? it.text[cfg.cols.team] : '', due: cfg.cols.due && /^\d{4}-\d{2}-\d{2}$/.test(it.text[cfg.cols.due] || '') ? it.text[cfg.cols.due] : undefined });
    } catch (err) {
      if (!l || l.state !== 'refused') { await postUpdate(it.id, `Not sent to the floor: ${err.message}`); setLink('task', it.id, { board_id: cfg.boardId, state: 'refused' }); }
      refused.push({ name: it.name, why: err.message });
      continue;
    }
    const mine = bins.filter((b) => !list.skipped.includes(b));
    setLink('task', it.id, { board_id: cfg.boardId, item_id: it.id, state: 'sent', info: JSON.stringify({ session: program.id, batch: list.batch.id, bins: mine }) });
    await changeValues(cfg.boardId, it.id, valuesFor('tasks', cfg, { status: cfg.labels.sent }));
    await postUpdate(it.id, `Sent to the floor on ${list.batch.name}: ${list.created} bins${list.skipped.length ? `. Already waiting on another list: ${list.skipped.slice(0, 30).join(', ')}` : ''}.`);
    audit(actor, 'sent out a cycle count list from Monday', `${list.batch.name}: ${list.created} bins (${it.name})`, program.id);
    made.push({ item: it.name, list: list.batch.name, bins: list.created });
  }
  const finished = await finishTasks();
  const out = { ok: true, made, waiting, refused, finished };
  done('tasks', out, made.length || finished ? { lastCount: `${made.length} sent, ${finished} done` } : {});
  return out;
}

/** The items whose bins have all been counted: Done on the board. */
export async function finishTasks() {
  const cfg = mondayConfig().jobs.tasks;
  let n = 0;
  for (const l of db.prepare("SELECT * FROM monday_links WHERE kind = 'task' AND state = 'sent'").all()) {
    let info = {};
    try { info = JSON.parse(l.info || '{}'); } catch { /* nothing */ }
    const bins = info.bins || [];
    const open = bins.length ? db.prepare(`SELECT COUNT(*) n FROM recounts WHERE batch_id = ? AND status != 'done' AND bin IN (${bins.map(() => '?').join(',')})`).get(info.batch, ...bins).n : 0;
    if (open) continue;
    const r = await changeValues(l.board_id || cfg.boardId, l.item_id, valuesFor('tasks', cfg, { status: cfg.labels.done }));
    if (!r.ok) continue;
    setLink('task', l.ref, { state: 'done' });
    n++;
  }
  return n;
}

/* ===================================================== 5. Fix list & SOS */

/* What each floor row says on the board. */
function floorRow(kind, r) {
  const s = getSession(r.session_id);
  if (kind === 'alert') {
    return { name: `SOS: ${r.reason}`, open: r.status !== 'closed', outcome: r.outcome, by: r.closed_by,
      roles: { kind: 'SOS', team: r.team || '', where: [r.aisle, r.bin].filter(Boolean).join(' / '), note: [r.detail, s ? s.name : ''].filter(Boolean).join(' - '), raised: r.created_at.slice(0, 16).replace('T', ' ') } };
  }
  return { name: `${r.reason}${r.pallet_id ? ` - ${r.pallet_id}` : ''}`, open: r.status !== 'fixed', outcome: r.outcome, by: r.fixed_by,
    roles: { kind: r.kind === 'damage' ? 'Damage' : r.kind === 'blocked' ? 'Blocked' : 'Other', team: r.team || '', where: [r.aisle, r.bin].filter(Boolean).join(' / '),
      note: [r.note, s ? s.name : ''].filter(Boolean).join(' - '), raised: r.created_at.slice(0, 16).replace('T', ' ') } };
}

export async function pushFloor() {
  const cfg = mondayConfig().jobs.floor;
  if (!cfg.on) return { ok: true, sent: 0 };
  const since = cfg.since || '';
  const sources = [];
  if (cfg.sos) sources.push(['alert', db.prepare('SELECT * FROM alerts WHERE created_at >= ? ORDER BY id').all(since)]);
  if (cfg.issues) sources.push(['issue', db.prepare('SELECT * FROM issues WHERE created_at >= ? ORDER BY id').all(since)]);
  let sent = 0; let last = { ok: true };
  for (const [kind, rows] of sources) {
    for (const r of rows) {
      if (!realSession(getSession(r.session_id))) continue;
      const row = floorRow(kind, r);
      const want = row.open ? 'open' : 'done';
      const l = link(kind, r.id);
      if (l && l.state === want) continue;
      if (!l || !l.item_id) {
        if (l && l.state === 'failed') continue;
        if (!row.open && !l) continue;  // raised and put right before it ever went out
        const made = await createItem(cfg.boardId, row.name, valuesFor('floor', cfg, { ...row.roles, status: cfg.labels.open, person: cfg.owner || undefined }));
        if (!made.ok) { const tries = ((l && l.tries) || 0) + (made.retry ? 0 : 1); setLink(kind, r.id, { board_id: cfg.boardId, state: tries >= MAX_TRIES ? 'failed' : 'pending', tries }); last = made; continue; }
        setLink(kind, r.id, { board_id: cfg.boardId, item_id: made.id, state: 'open' });
        sent++;
        if (want === 'open') continue;
      }
      const item = link(kind, r.id).item_id;
      const ch = await changeValues(cfg.boardId, item, valuesFor('floor', cfg, { status: want === 'open' ? cfg.labels.open : cfg.labels.done }));
      if (!ch.ok) { last = ch; continue; }
      if (want === 'done' && row.outcome && !/^Monday:/.test(row.by || '')) await postUpdate(item, `Closed by ${row.by || 'a supervisor'}: ${row.outcome}`);
      setLink(kind, r.id, { state: want });
      sent++;
    }
  }
  if (sent || !last.ok) done('floor', last, sent ? { lastCount: `${sent} sent` } : {});
  return { ...last, sent };
}

/** Items marked Done on Monday close the SOS or fix-list entry here. */
export async function pullFloor() {
  const cfg = mondayConfig().jobs.floor;
  if (!cfg.on || !cfg.cols.status) return { ok: true, closed: 0 };
  const open = db.prepare("SELECT * FROM monday_links WHERE kind IN ('alert', 'issue') AND state = 'open' AND item_id IS NOT NULL").all();
  if (!open.length) return { ok: true, closed: 0 };
  const got = await boardItems(cfg.boardId);
  if (!got.ok) return done('floor', got);
  const byId = new Map(got.items.map((i) => [i.id, i]));
  let closed = 0;
  for (const l of open) {
    const it = byId.get(l.item_id);
    if (!it || (it.text[cfg.cols.status] || '').trim().toLowerCase() !== cfg.labels.done.toLowerCase()) continue;
    const by = `Monday: ${(it.lastUpdate && it.lastUpdate.by) || 'board'}`;
    const outcome = (it.lastUpdate && it.lastUpdate.text) || 'Marked done on Monday';
    if (l.kind === 'alert') {
      const a = db.prepare('SELECT session_id FROM alerts WHERE id = ?').get(Number(l.ref));
      if (a) { closeAlert(a.session_id, l.ref, { who: by, outcome }); audit(by, 'closed an SOS from Monday', outcome, a.session_id); }
    } else {
      const i = db.prepare('SELECT session_id, status FROM issues WHERE id = ?').get(Number(l.ref));
      if (i && i.status !== 'fixed') { fixIssue(i.session_id, l.ref, { by, outcome }); audit(by, 'marked a fix-list item fixed from Monday', outcome, i.session_id); }
    }
    setLink(l.kind, l.ref, { state: 'done' });
    closed++;
  }
  if (closed) done('floor', { ok: true }, { lastCount: `${closed} closed from Monday` });
  return { ok: true, closed };
}

/* ===================================================== 6. Missing pallets */

const missingLabel = (cfg, status) => status === 'found' ? cfg.labels.found : status === 'closed' ? cfg.labels.writtenOff : cfg.labels.missing;
const missingRoles = (r) => ({ pallet: r.pallet_id, sku: r.sku || '', description: r.description || '', qty: r.qty ?? '', lot: r.lot || '', last: r.last_location || '', foundBin: r.found_bin || '' });

export async function pushMissing() {
  const cfg = mondayConfig().jobs.missing;
  if (!cfg.on) return { ok: true, sent: 0 };
  const rows = db.prepare('SELECT * FROM missing WHERE practice_owner IS NULL ORDER BY id').all();
  // new and still lost: many at a time, so an upload of a thousand pallets goes in a few requests
  const fresh = rows.filter((r) => r.status === 'missing' && !link('missing', r.id));
  let sent = 0; let last = { ok: true };
  if (fresh.length) {
    const made = await createItems(cfg.boardId, fresh.map((r) => ({ name: r.pallet_id, values: valuesFor('missing', cfg, { ...missingRoles(r), status: cfg.labels.missing }) })));
    made.ids.forEach((id, k) => { if (id) { setLink('missing', fresh[k].id, { board_id: cfg.boardId, item_id: id, state: 'missing' }); sent++; } });
    if (!made.ok) last = made;
  }
  for (const r of rows) {
    const l = link('missing', r.id);
    if (!l || !l.item_id || l.state === r.status) continue;
    const ch = await changeValues(cfg.boardId, l.item_id, valuesFor('missing', cfg, { status: missingLabel(cfg, r.status), foundBin: r.found_bin || '' }));
    if (!ch.ok) { last = ch; continue; }
    if (r.status === 'found' && !/^Monday:/.test(r.found_device || '')) await postUpdate(l.item_id, `Found in ${r.found_bin || '?'}${r.found_team ? ` by ${r.found_team}` : r.found_device ? ` by ${r.found_device}` : ''}${r.found_how ? ` (${r.found_how})` : ''}`);
    if (r.status === 'closed' && r.outcome && !/^Monday:/.test(r.closed_by || '')) await postUpdate(l.item_id, `Closed by ${r.closed_by || 'a supervisor'}: ${r.outcome}`);
    setLink('missing', r.id, { state: r.status });
    sent++;
  }
  if (sent || !last.ok) done('missing', last, sent ? { lastCount: `${sent} sent` } : {});
  return { ...last, sent };
}

/** Found or Written off on Monday: the same here. */
export async function pullMissing() {
  const cfg = mondayConfig().jobs.missing;
  if (!cfg.on || !cfg.cols.status) return { ok: true, changed: 0 };
  const open = db.prepare("SELECT * FROM monday_links WHERE kind = 'missing' AND state = 'missing' AND item_id IS NOT NULL").all();
  if (!open.length) return { ok: true, changed: 0 };
  const got = await boardItems(cfg.boardId);
  if (!got.ok) return done('missing', got);
  const byId = new Map(got.items.map((i) => [i.id, i]));
  let changed = 0;
  for (const l of open) {
    const it = byId.get(l.item_id);
    if (!it) continue;
    const st = (it.text[cfg.cols.status] || '').trim().toLowerCase();
    const row = db.prepare('SELECT * FROM missing WHERE id = ?').get(Number(l.ref));
    if (!row || row.status !== 'missing') continue;
    const by = `Monday: ${(it.lastUpdate && it.lastUpdate.by) || 'board'}`;
    if (st === cfg.labels.found.toLowerCase()) {
      const bin = cfg.cols.foundBin ? norm(it.text[cfg.cols.foundBin]) : '';
      foundByHand(row.id, { bin, by });
      setLink('missing', row.id, { state: 'found' });
      audit(by, 'marked a missing pallet found from Monday', `${row.pallet_id}${bin ? ` in ${bin}` : ''}`);
      changed++;
    } else if (st === cfg.labels.writtenOff.toLowerCase()) {
      closeMissing(row.id, { by, outcome: (it.lastUpdate && it.lastUpdate.text) || 'written off on Monday' });
      setLink('missing', row.id, { state: 'closed' });
      audit(by, 'wrote off a missing pallet from Monday', row.pallet_id);
      changed++;
    }
  }
  if (changed) done('missing', { ok: true }, { lastCount: `${changed} changed from Monday` });
  return { ok: true, changed };
}

/* ===================================================== the tick */

const lastAt = {};
const due = (k, minutes) => !lastAt[k] || Date.now() - lastAt[k] >= minutes * 60000 - 1000;
let running = null;
let again = false;

/**
 * Once a minute, and straight away after something the board should hear
 * about (an SOS, a close). One run at a time: a nudge during a run makes one
 * more run after it, never two at once.
 */
export async function mondayTick({ pushOnly = false } = {}) {
  if (running) { again = true; return running; }
  running = (async () => {
    const c = mondayConfig();
    if (!c.configured) return;
    const j = c.jobs;
    const step = async (name, fn) => { try { await fn(); } catch (err) { stampJob(name, { lastRun: now(), lastError: err.message }); } };
    if (j.floor.on) await step('floor', pushFloor);
    if (j.missing.on) await step('missing', pushMissing);
    if (j.results.on) await step('results', pushResults);
    if (j.tasks.on) await step('tasks', finishTasks);
    if (pushOnly) return;
    if (j.tasks.on && due('tasks', 5)) { lastAt.tasks = Date.now(); await step('tasks', pullTasks); }
    if (j.floor.on && due('floorPull', 2)) { lastAt.floorPull = Date.now(); await step('floor', pullFloor); }
    if (j.missing.on && due('missingPull', 5)) { lastAt.missingPull = Date.now(); await step('missing', pullMissing); }
    if (j.employees.on && j.employees.every && due('employees', j.employees.every)) { lastAt.employees = Date.now(); await step('employees', () => syncEmployees({ apply: true })); }
    if (j.plan.on && j.plan.lastPlanDate !== localDate() && localHour() >= j.plan.hour && planSession()) await step('plan', () => pushPlan());
  })().finally(() => { running = null; if (again) { again = false; setTimeout(() => mondayTick({ pushOnly: true }).catch(() => {}), 50); } });
  return running;
}

let nudgeTimer = null;
/** Something changed that a board shows: send it now rather than at the next minute. */
export function mondayNudge() {
  if (!mondayConfig().configured) return;
  clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(() => mondayTick({ pushOnly: true }).catch(() => {}), 200);
}

/** For the tests and the card: forget when each pull last ran, so the next tick does them all. */
export const resetMondayClock = () => { for (const k of Object.keys(lastAt)) delete lastAt[k]; };
