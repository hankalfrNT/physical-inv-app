import { db, norm, getSession, bumpMasterVersion } from '../db.js';
import { loadLayout } from '../util/layouts.js';
import { localDate } from '../util/localtime.js';
import { parseBinCode } from '../util/bincode.js';
import { parseCsv } from '../util/csv.js';
import { differedBins } from './cycle-more.js';
import { openSignons } from './idle.js';
import { teamOfBadge, listCycleTeams } from './cycle-teams.js';

/* the most bins one list takes - a whole zone's worth uploaded at once */
export const MAX_LIST_BINS = 10000;

/*
 * Cycle counting.
 *
 * A cycle count is a list of bins an admin sends out to be counted blind. The
 * admin types, pastes or uploads the bins - nothing else is needed: a bin the
 * program has never seen is added to its bin list as the list is made. The
 * counter goes to each bin in turn, scans it, scans every pallet in it with
 * its quantity, and moves on. An inventory report is optional; with one, the
 * results are compared with it.
 *
 * Each bin on a list becomes a task, the same kind of task a second count
 * uses, so the gun, the offline queue and the hand-out between counters are
 * shared. A list is a row in cycle_batches (strategy 'list').
 *
 * The older way of making a batch - picking bins by how long they have gone
 * without a count - is still here for the Front bins page, which sends the
 * front-placed bins of an aisle out as one batch.
 */

const now = () => new Date().toISOString();
const today = () => localDate();      // the warehouse's date, not the server's

export const STRATEGIES = {
  oldest: 'Longest since it was counted',
  never: 'Never counted',
  random: 'Random sample',
};

/*
 * Which face of the racking a bin is on: the front, which is what a team sees
 * and reaches from the aisle, or the back. The bin list's own description says
 * so at most sites ("... Position # 001 - Front"); where it does not, the site
 * drawing says which positions face front (odd or even).
 */
export function faceOf(code, description, faces) {
  const d = String(description || '');
  if (/\bfront\b/i.test(d)) return 'front';
  if (/\bback\b/i.test(d)) return 'back';
  if (faces) {
    const m = /(\d+)\s*$/.exec(String(code || ''));
    if (m) {
      const side = Number(m[1]) % 2 === 1 ? faces.odd : faces.even;
      if (/front/i.test(side || '')) return 'front';
      if (/back/i.test(side || '')) return 'back';
    }
  }
  return '';
}

const facesFor = (sessionId) => loadLayout(getSession(sessionId)?.layout)?.faces || null;

/** Keep the bins on one face, when a face was asked for. */
function onFace(sessionId, rows, face) {
  const want = String(face || '').toLowerCase();
  if (want !== 'front' && want !== 'back') return rows;
  const faces = facesFor(sessionId);
  return rows.filter((r) => faceOf(r.code, r.description, faces) === want);
}

/** Bins eligible for a batch, in the order the strategy wants them. */
function candidates(sessionId, { strategy = 'oldest', zone = '', aisle = '', levels = '', openTasks = false } = {}) {
  const id = Number(sessionId);
  const where = ['l.session_id = ?'];
  const args = [id];
  if (zone) { where.push('UPPER(COALESCE(l.zone, \'\')) = ?'); args.push(norm(zone)); }
  if (aisle) {
    const list = String(aisle).split(/[,\s]+/).map(norm).filter(Boolean);
    if (list.length) { where.push(`l.aisle IN (${list.map(() => '?').join(',')})`); args.push(...list); }
  }
  if (levels) {
    const list = [...norm(levels)].filter((c) => /[A-Z]/.test(c));
    if (list.length) { where.push(`COALESCE(l.level, '') IN (${list.map(() => '?').join(',')})`); args.push(...list); }
  }
  // never pick a bin that already has an open task
  if (!openTasks) where.push("NOT EXISTS (SELECT 1 FROM recounts r WHERE r.session_id = l.session_id AND r.bin = l.code AND r.status != 'done')");
  if (strategy === 'never') where.push('l.last_counted IS NULL');

  const order = strategy === 'random' ? 'RANDOM()'
    : strategy === 'never' ? 'l.code'
    : 'l.last_counted IS NOT NULL, l.last_counted, l.code';   // nulls first, then oldest

  return { sql: `SELECT l.code, l.zone, l.aisle, l.level, l.description, l.last_counted,
      EXISTS (SELECT 1 FROM recounts r WHERE r.session_id = l.session_id AND r.bin = l.code AND r.status != 'done') AS open_task
    FROM locations l WHERE ${where.join(' AND ')} ORDER BY ${order}`, args };
}

/**
 * Every bin in a scope, on one face if asked - the list a supervisor prints or
 * hands to a team, not a batch. "The front-placed bins in the freezer" is the
 * question this answers.
 */
export function binList(sessionId, opts = {}) {
  const { sql, args } = candidates(sessionId, { ...opts, strategy: 'oldest', openTasks: true });
  const faces = facesFor(sessionId);
  const rows = onFace(sessionId, db.prepare(sql.replace(/ORDER BY .*$/s, 'ORDER BY l.code')).all(...args), opts.face)
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
  return {
    face: ['front', 'back'].includes(String(opts.face || '').toLowerCase()) ? String(opts.face).toLowerCase() : '',
    count: rows.length,
    bins: rows.map((r) => ({
      code: r.code, zone: r.zone || '', aisle: r.aisle || '', level: r.level || '',
      face: faceOf(r.code, r.description, faces), last_counted: r.last_counted || null, open_task: !!r.open_task,
    })),
  };
}

export function previewBatch(sessionId, opts) {
  const { sql, args } = candidates(sessionId, opts);
  const target = Math.max(1, Number(opts.target) || 40);
  const rows = onFace(sessionId, db.prepare(sql).all(...args), opts.face);
  return { available: rows.length, picked: rows.slice(0, target) };
}

export function generateBatch(sessionId, opts = {}) {
  const id = Number(sessionId);
  const s = getSession(id);
  if (!s) throw Object.assign(new Error('session not found'), { status: 404 });
  if (s.status !== 'open') throw Object.assign(new Error('session is closed'), { status: 409 });

  const strategy = STRATEGIES[opts.strategy] ? opts.strategy : 'oldest';
  const target = Math.max(1, Math.min(5000, Number(opts.target) || 40));
  const due = String(opts.due || today()).slice(0, 10);
  const scope = { zone: opts.zone || '', aisle: opts.aisle || '', levels: opts.levels || '', face: opts.face || '' };

  const { sql, args } = candidates(id, { ...scope, strategy });
  const picked = onFace(id, db.prepare(sql).all(...args), scope.face).slice(0, target);
  if (!picked.length) throw Object.assign(new Error('no bins match that scope - they may all have open tasks already'), { status: 400 });

  const name = String(opts.name || '').trim() || `${due} · ${picked.length} bins`;
  const info = db
    .prepare(
      `INSERT INTO cycle_batches (session_id, name, due_date, target, strategy, scope, auto, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, name, due, target, strategy, JSON.stringify(scope), opts.auto ? 1 : 0, now());
  const batchId = info.lastInsertRowid;

  const ins = db.prepare(
    `INSERT INTO recounts (session_id, bin, reason, detail, source, team, batch_id, status, created_at)
     VALUES (?, ?, 'CYCLE', ?, 'cycle', ?, ?, 'open', ?)`
  );
  db.exec('BEGIN');
  try {
    for (const b of picked) {
      ins.run(id, b.code, b.last_counted ? `last counted ${b.last_counted.slice(0, 10)}` : 'never counted',
        opts.team ? norm(opts.team) : null, batchId, now());
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { batch: getBatch(id, batchId), created: picked.length };
}

export const getBatch = (sessionId, batchId) =>
  db.prepare(
    `SELECT b.*,
            (SELECT COUNT(*) FROM recounts r WHERE r.batch_id = b.id) AS bins,
            (SELECT COUNT(*) FROM recounts r WHERE r.batch_id = b.id AND r.status = 'done') AS done
       FROM cycle_batches b WHERE b.session_id = ? AND b.id = ?`
  ).get(Number(sessionId), Number(batchId));

export const listBatches = (sessionId) =>
  db.prepare(
    `SELECT b.*,
            (SELECT COUNT(*) FROM recounts r WHERE r.batch_id = b.id) AS bins,
            (SELECT COUNT(*) FROM recounts r WHERE r.batch_id = b.id AND r.status = 'done') AS done,
            (SELECT GROUP_CONCAT(DISTINCT r.done_by_team) FROM recounts r WHERE r.batch_id = b.id AND r.done_by_team IS NOT NULL) AS teams
       FROM cycle_batches b WHERE b.session_id = ? ORDER BY b.due_date DESC, b.id DESC`
  ).all(Number(sessionId));

export function deleteBatch(sessionId, batchId) {
  const id = Number(sessionId);
  db.prepare("DELETE FROM recounts WHERE session_id = ? AND batch_id = ? AND status != 'done'").run(id, Number(batchId));
  return db.prepare('DELETE FROM cycle_batches WHERE session_id = ? AND id = ?').run(id, Number(batchId)).changes;
}

/* ------------------------------------------------------------------ lists */

/* The column a file's bins are in, by its header - the bin list's own names for it */
const BIN_HEADERS = new Set(['location', 'locations', 'loc', 'bin', 'bins', 'bincode', 'binlocation', 'binlocations',
  'locationcode', 'slot', 'code', 'warehouselocation', 'binlocationcode']);
const headerKey = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// an optional column in the file saying which team counts each bin
const TEAM_HEADERS = new Set(['team', 'teams', 'teamno', 'teamnumber', 'teamnum', 'group', 'crew', 'cycleteam']);

/**
 * The bins an admin gave, in the order given, each once. Typed or pasted text
 * is split on lines, commas, semicolons, tabs and spaces; a file is read by its
 * bin column (Bin Location, Bin, Location ...), or its first column when no
 * header says which.
 */
export function readBins({ bins, text, csv } = {}) {
  let raw = [];
  let teamsRaw = null;            // the file's Team column, row for row, when it has one
  if (Array.isArray(bins)) raw = bins;
  else if (csv != null && String(csv).trim()) {
    const rows = parseCsv(String(csv)).filter((r) => r.some((c) => String(c).trim()));
    if (rows.length) {
      const col = rows[0].findIndex((h) => BIN_HEADERS.has(headerKey(h)));
      raw = col >= 0 ? rows.slice(1).map((r) => r[col]) : rows.map((r) => r.find((c) => String(c).trim()));
      const tcol = col >= 0 ? rows[0].findIndex((h) => TEAM_HEADERS.has(headerKey(h))) : -1;
      if (tcol >= 0) teamsRaw = rows.slice(1).map((r) => String(r[tcol] ?? '').trim().replace(/^team\s*/i, ''));
    }
  } else if (text != null) raw = String(text).split(/[\s,;]+/);
  const seen = new Set();
  const out = [];
  const teamOf = {};
  let repeats = 0;
  raw.forEach((b, i) => {
    const code = norm(b);
    if (!code) return;
    if (seen.has(code)) { repeats++; return; }
    seen.add(code); out.push(code);
    if (teamsRaw && teamsRaw[i]) teamOf[code] = teamsRaw[i];
  });
  return { bins: out, repeats, ...(teamsRaw ? { teamOf } : {}) };
}

/* who signs in for a team: its lead, or else the first person on it */
const signsIn = (t) => t.lead || (t.members[0] || {}).badge || '';

/**
 * One upload shared between teams: each team's bins go out as a list of its
 * own, for the clock-in number that signs in for that team. Every share is
 * checked before any list is made, so a bad share sends nothing.
 */
export function createTeamLists(sessionId, { shares, name, keepOrder, due } = {}) {
  const id = Number(sessionId);
  if (!Array.isArray(shares) || !shares.length) throw Object.assign(new Error('no teams to share the list between'), { status: 400 });
  const teams = new Map(listCycleTeams(id).teams.map((t) => [String(t.number).toUpperCase(), t]));
  const seen = new Set();
  const plan = [];
  for (const sh of shares) {
    const t = teams.get(String(sh.team ?? '').trim().replace(/^team\s*/i, '').toUpperCase());
    if (!t) throw Object.assign(new Error(`team ${sh.team} is not on Cycle counts → Teams - add it there first`), { status: 400 });
    const badge = signsIn(t);
    if (!badge) throw Object.assign(new Error(`team ${t.number} has nobody on it - add the person who signs in for it on Teams`), { status: 400 });
    const bins = readBins({ bins: sh.bins || [] }).bins;
    if (!bins.length) continue;
    const twice = bins.filter((b) => seen.has(b));
    if (twice.length) throw Object.assign(new Error(`${twice.slice(0, 5).join(', ')} given to two teams`), { status: 400 });
    bins.forEach((b) => seen.add(b));
    plan.push({ team: t.number, badge, bins });
  }
  if (!plan.length) throw Object.assign(new Error('no bins given to any team'), { status: 400 });
  const base = String(name || '').trim().slice(0, 64) || String(due || today()).slice(0, 10);
  // every share looked at first: a share with nothing it can send stops the lot
  for (const p of plan) {
    const look = createList(id, { bins: p.bins, team: p.badge, keepOrder, due, own: true, preview: true });
    if (!look.bins.length) throw Object.assign(new Error(`nothing to send for team ${p.team} - every one of its bins is already waiting on another list`), { status: 409 });
  }
  const lists = plan.map((p) => ({ team: p.team, for: p.badge,
    ...createList(id, { bins: p.bins, team: p.badge, keepOrder, due, own: true, name: `${base} · Team ${p.team}` }) }));
  return { lists, created: lists.reduce((n, l) => n + l.created, 0) };
}

/* A list's name when the admin gave none: its day and how many bins */
const autoName = (due, n) => `${due} · ${n} bin${n === 1 ? '' : 's'}`;
const isAutoName = (name, due) => new RegExp(`^${due} · \\d+ bins?$`).test(String(name || ''));
const scopeOf = (b) => { try { return JSON.parse(b.scope || '{}'); } catch { return {}; } };

/*
 * Put bins on a list (inside a transaction the caller holds). A bin the program
 * does not know yet joins its bin list. Returns the bins new to the bin list.
 */
function putOnList(id, batchId, picked, team, name, known) {
  const added = picked.filter((b) => !known.has(b));
  const addBin = db.prepare(
    `INSERT INTO locations (session_id, code, zone, aisle, level, last_counted, description) VALUES (?, ?, '', ?, ?, NULL, '')
     ON CONFLICT(session_id, code) DO NOTHING`);
  const addAisle = db.prepare('INSERT INTO aisles (session_id, aisle, block) VALUES (?, ?, ?) ON CONFLICT(session_id, aisle) DO NOTHING');
  const ins = db.prepare(
    `INSERT INTO recounts (session_id, bin, reason, detail, source, team, for_team, batch_id, status, created_at)
     VALUES (?, ?, 'CYCLE', ?, 'cycle', ?, ?, ?, 'open', ?)`);
  for (const b of added) {
    const { aisle, level } = parseBinCode(b);
    addBin.run(id, b, aisle || '', level || '');
    if (aisle) addAisle.run(id, aisle, aisle);
  }
  for (const b of picked) ins.run(id, b, `on the list ${name}`, team, team, batchId, now());
  return added;
}

/* The day's list of a program, if one has been sent out that day (not a send-again) */
const listOfDay = (id, due) => db.prepare(
  "SELECT * FROM cycle_batches WHERE session_id = ? AND strategy = 'list' AND due_date = ? ORDER BY id").all(id, due)
  .find((b) => !scopeOf(b).again && !scopeOf(b).own);      // a team's own list is never joined

/* A list's name and who it is for, once bins have joined it */
function settleList(id, batchId) {
  const b = db.prepare('SELECT * FROM cycle_batches WHERE id = ?').get(batchId);
  const n = db.prepare('SELECT COUNT(*) n FROM recounts WHERE batch_id = ?').get(batchId).n;
  const teams = new Set(db.prepare('SELECT COALESCE(for_team, \'\') t FROM recounts WHERE batch_id = ?').all(batchId).map((r) => r.t));
  const scope = { ...scopeOf(b), team: teams.size === 1 ? [...teams][0] : (teams.size ? 'several' : '') };
  db.prepare('UPDATE cycle_batches SET target = ?, scope = ?, name = ? WHERE id = ?')
    .run(n, JSON.stringify(scope), isAutoName(b.name, b.due_date) ? autoName(b.due_date, n) : b.name, batchId);
}

/**
 * Send a list of bins out to be counted. A bin the program does not know yet
 * is added to its bin list, so a list is all a cycle count needs. A bin that
 * is already waiting on another list is left where it is, and said so.
 *
 * One list a day: bins sent out on a day that already has a list join it, so
 * the day's counting and its results are in one place. A send-again
 * (opts.again) is its own list.
 */
export function createList(sessionId, opts = {}) {
  const id = Number(sessionId);
  const s = getSession(id);
  if (!s) throw Object.assign(new Error('session not found'), { status: 404 });
  if (s.status !== 'open') throw Object.assign(new Error('this cycle count is closed - reopen it first'), { status: 409 });
  if ((s.mode || 'full') !== 'cycle') throw Object.assign(new Error('lists of bins are for a cycle count'), { status: 400 });

  const { bins, repeats, teamOf: fileTeamOf } = readBins(opts);
  if (!bins.length) throw Object.assign(new Error('no bins in that list - type or paste the bin codes, or choose a file with a bin column'), { status: 400 });
  if (bins.length > MAX_LIST_BINS) throw Object.assign(new Error(`that is ${bins.length.toLocaleString()} bins - a list takes ${MAX_LIST_BINS.toLocaleString()} at most; split the file in two`), { status: 400 });

  const due = String(opts.due || today()).slice(0, 10);
  // one list a day - unless the program keeps each upload as its own list (one per team)
  const day = opts.again || opts.own || s.cycle_separate ? null : listOfDay(id, due);
  const onDay = new Set(day ? db.prepare('SELECT bin FROM recounts WHERE batch_id = ?').all(day.id).map((r) => r.bin) : []);
  const known = new Set(db.prepare('SELECT code FROM locations WHERE session_id = ?').all(id).map((r) => r.code));
  const waiting = new Set(db.prepare("SELECT bin FROM recounts WHERE session_id = ? AND reason = 'CYCLE' AND status != 'done'").all(id).map((r) => r.bin));
  const already = bins.filter((b) => onDay.has(b));                 // on today's list already - counted or not
  const skipped = bins.filter((b) => !onDay.has(b) && waiting.has(b));
  let picked = bins.filter((b) => !onDay.has(b) && !waiting.has(b));
  if (opts.preview) {
    const forBadge = opts.team ? norm(opts.team) : '';
    const sorted = opts.keepOrder ? picked : [...picked].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return {
      preview: true, bins: sorted, newBins: sorted.filter((b) => !known.has(b)), skipped, already, repeats,
      joins: day ? day.name : null, separate: !!s.cycle_separate,
      forBadge, forKnown: !forBadge || !!db.prepare('SELECT 1 FROM employees WHERE badge = ?').get(forBadge),
      forName: forBadge ? ((db.prepare('SELECT name FROM employees WHERE badge = ?').get(forBadge) || {}).name || '') : '',
      forTeam: forBadge ? (teamOfBadge(id)[forBadge] || '') : '',
      // the teams on Cycle counts -> Teams, to share the list between, and the file's own Team column
      teams: listCycleTeams(id).teams.map((t) => ({ number: t.number, signsIn: signsIn(t), name: t.lead ? t.leadName : (t.members[0] || {}).name || '', people: t.members.length })),
      ...(fileTeamOf ? { fileTeams: Object.fromEntries(sorted.filter((b) => fileTeamOf[b]).map((b) => [b, fileTeamOf[b]])) } : {}),
    };
  }
  if (!picked.length) {
    if (already.length && !skipped.length) throw Object.assign(new Error(`every bin on that list is on today's list already (${already.slice(0, 5).join(', ')}${already.length > 5 ? ' …' : ''})`), { status: 409 });
    throw Object.assign(new Error(`every bin on that list is already waiting to be counted on another list (${[...already, ...skipped].slice(0, 5).join(', ')}${already.length + skipped.length > 5 ? ' …' : ''})`), { status: 409 });
  }
  // the counter walks the list in bin order, unless the admin's order is the walk
  if (!opts.keepOrder) picked = [...picked].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const team = opts.team ? norm(opts.team) : null;
  const given = String(opts.name || '').trim().slice(0, 80);
  let batchId, added;
  db.exec('BEGIN');
  try {
    if (day) {
      batchId = day.id;
      // a name given now names the day's list, unless it already has one of its own
      if (given && isAutoName(day.name, day.due_date)) db.prepare('UPDATE cycle_batches SET name = ? WHERE id = ?').run(given, batchId);
      added = putOnList(id, batchId, picked, team, given || day.name, known);
    } else {
      const name = given || autoName(due, picked.length);
      batchId = db.prepare(
        `INSERT INTO cycle_batches (session_id, name, due_date, target, strategy, scope, auto, created_at)
         VALUES (?, ?, ?, ?, 'list', ?, 0, ?)`
      ).run(id, name, due, picked.length, JSON.stringify({ list: true, team: team || '', ...(opts.again ? { again: true } : {}), ...(opts.own ? { own: true } : {}) }), now()).lastInsertRowid;
      added = putOnList(id, batchId, picked, team, name, known);
    }
    settleList(id, batchId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  // the guns hold the bin list: a new bin on it has to reach them
  if (added.length) bumpMasterVersion(id);
  return { batch: getBatch(id, batchId), created: picked.length, merged: !!day, added: added.length, addedBins: added.slice(0, 50), skipped, already, repeats };
}

/**
 * Change a list that is already out: its name, who it is for, and its bins.
 * A bin that has been counted stays on it - the count is a record; one still
 * waiting (or being counted) can come off. New bins join it as they would a
 * new list.
 */
export function editList(sessionId, batchId, { name, team, add, remove } = {}) {
  const id = Number(sessionId);
  const bid = Number(batchId);
  const b = db.prepare("SELECT * FROM cycle_batches WHERE session_id = ? AND id = ? AND strategy = 'list'").get(id, bid);
  if (!b) throw Object.assign(new Error('list not found'), { status: 404 });
  const s = getSession(id);
  if (!s || s.status !== 'open') throw Object.assign(new Error('this cycle count is closed - reopen it first'), { status: 409 });

  const onList = new Map(db.prepare('SELECT bin, status FROM recounts WHERE batch_id = ?').all(bid).map((r) => [r.bin, r.status]));
  const out = readBins({ text: Array.isArray(remove) ? remove.join(' ') : String(remove || '') }).bins;
  const counted = out.filter((x) => onList.get(x) === 'done');
  const taking = out.filter((x) => onList.has(x) && onList.get(x) !== 'done');
  const toAdd = readBins(Array.isArray(add) ? { bins: add } : { text: String(add || '') }).bins;
  const waiting = new Set(db.prepare("SELECT bin FROM recounts WHERE session_id = ? AND reason = 'CYCLE' AND status != 'done' AND batch_id != ?").all(id, bid).map((r) => r.bin));
  const already = toAdd.filter((x) => onList.has(x) && !taking.includes(x) && !counted.includes(x));
  const skipped = toAdd.filter((x) => !onList.has(x) && waiting.has(x));
  const picked = toAdd.filter((x) => !onList.has(x) && !waiting.has(x));
  /* a counted bin taken off: its tasks on this list, and the lines counted on them */
  const doneRows = counted.length
    ? db.prepare(`SELECT * FROM recounts WHERE batch_id = ? AND status = 'done' AND bin IN (${counted.map(() => '?').join(',')})`).all(bid, ...counted)
    : [];
  if (onList.size - taking.length - counted.length + picked.length > MAX_LIST_BINS) throw Object.assign(new Error(`a list takes ${MAX_LIST_BINS.toLocaleString()} bins at most`), { status: 400 });
  if (onList.size - taking.length - counted.length + picked.length === 0) throw Object.assign(new Error('that would leave the list empty - remove the list instead'), { status: 400 });

  const newName = name != null ? String(name).trim().slice(0, 80) : null;
  const newTeam = team != null ? (String(team).trim() ? norm(team) : null) : undefined;
  const known = new Set(db.prepare('SELECT code FROM locations WHERE session_id = ?').all(id).map((r) => r.code));
  // what the list was, so this change can be undone: its name, its scope, and the bins not yet counted
  const before = {
    at: now(), name: b.name, scope: b.scope,
    open: db.prepare("SELECT bin, team, for_team, status FROM recounts WHERE batch_id = ? AND status != 'done' ORDER BY id").all(bid),
    counted: [],
  };
  let added = [];
  let voidedLines = 0;
  const approvedHit = new Set();     // pallets on those bins whose adjustment was approved already
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE cycle_batches SET undo = ? WHERE id = ?').run(JSON.stringify(before), bid);
    if (taking.length) {
      const del = db.prepare("DELETE FROM recounts WHERE batch_id = ? AND bin = ? AND status != 'done'");
      for (const x of taking) del.run(bid, x);
    }
    /* Counted bins off: their lines are voided - kept in the record, out of the
       list's results, its accuracy and the adjustments - and the task goes.
       What was voided is noted so Undo can put exactly that back. */
    if (doneRows.length) {
      const lineIds = db.prepare('SELECT id FROM counts WHERE session_id = ? AND recount_id = ? AND voided = 0');
      const voidLine = db.prepare('UPDATE counts SET voided = 1 WHERE id = ?');
      const delTask = db.prepare('DELETE FROM recounts WHERE id = ?');
      for (const row of doneRows) {
        const ids = lineIds.all(id, row.id).map((r) => r.id);
        for (const lid of ids) {
          const pal = db.prepare('SELECT pallet_id FROM counts WHERE id = ?').get(lid)?.pallet_id;
          if (pal && db.prepare("SELECT 1 FROM adjustments WHERE session_id = ? AND pallet_id = ? AND status = 'approved'").get(id, pal)) approvedHit.add(pal);
        }
        for (const lid of ids) voidLine.run(lid);
        voidedLines += ids.length;
        before.counted.push({ row, lines: ids });
        delTask.run(row.id);
      }
      db.prepare('UPDATE cycle_batches SET undo = ?, verdicts = NULL WHERE id = ?').run(JSON.stringify(before), bid);
    }
    if (newName) db.prepare('UPDATE cycle_batches SET name = ? WHERE id = ?').run(newName, bid);
    // who it is for: the bins nobody has started on yet
    if (newTeam !== undefined) db.prepare("UPDATE recounts SET team = ?, for_team = ? WHERE batch_id = ? AND status = 'open'").run(newTeam, newTeam, bid);
    const t = newTeam !== undefined ? newTeam : (scopeOf(b).team && scopeOf(b).team !== 'several' ? scopeOf(b).team : null);
    if (picked.length) added = putOnList(id, bid, picked, t, newName || b.name, known);
    settleList(id, bid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  if (added.length) bumpMasterVersion(id);
  return { batch: getBatch(id, bid), added: picked.length, removed: taking.length + counted.length, removedCounted: counted, voidedLines, approvedHit: [...approvedHit], kept: [], skipped, already, newBins: added.length };
}

/** Keep each upload as its own list (one per team), or go back to one list a day. */
export function setSeparateLists(sessionId, on) {
  const id = Number(sessionId);
  const s = getSession(id);
  if (!s || (s.mode || 'full') !== 'cycle') throw Object.assign(new Error('that is not a cycle count'), { status: 404 });
  db.prepare('UPDATE sessions SET cycle_separate = ? WHERE id = ?').run(on ? 1 : 0, id);
  return { separate: !!on };
}

/**
 * Share a list out between several counters - one gun and one clock-in number
 * per group - so six groups are not all walking the same aisle, leapfrogging
 * bin by bin. The bins still waiting are cut into runs of whole aisles, next
 * to each other, about the same number of bins each. A bin being counted, or
 * counted, stays where it is. Done again later it is "share out what's left".
 * Undo puts every bin back to who it was for.
 */
export function splitList(sessionId, batchId, { counters = [], preview = false } = {}) {
  const id = Number(sessionId);
  const bid = Number(batchId);
  const b = db.prepare("SELECT * FROM cycle_batches WHERE session_id = ? AND id = ? AND strategy = 'list'").get(id, bid);
  if (!b) throw Object.assign(new Error('list not found'), { status: 404 });
  const s = getSession(id);
  if (!s || s.status !== 'open') throw Object.assign(new Error('this cycle count is closed - reopen it first'), { status: 409 });

  const nameOf = (badge) => (db.prepare('SELECT name FROM employees WHERE badge = ?').get(badge) || {}).name || '';
  const signedOn = [...new Set(openSignons(id).map((r) => r.team).filter(Boolean))].map((badge) => ({ badge, name: nameOf(badge) }));

  const list = (Array.isArray(counters) ? counters : String(counters || '').split(/[\s,;]+/)).map(norm).filter(Boolean);
  const who = [...new Set(list)];
  const rows = db.prepare('SELECT r.id, r.bin, r.status, r.team, l.aisle FROM recounts r LEFT JOIN locations l ON l.session_id = r.session_id AND l.code = r.bin WHERE r.batch_id = ? ORDER BY r.id').all(bid);
  const waiting = rows.filter((r) => r.status === 'open');
  const kept = rows.filter((r) => r.status === 'taken').map((r) => ({ bin: r.bin, team: r.team }));
  const counted = rows.filter((r) => r.status === 'done').length;
  const base = { signedOn, waiting: waiting.length, counted, kept };
  if (!who.length && preview) return { ...base, preview: true, shares: [] };
  if (who.length < 2) throw Object.assign(new Error('give at least two clock-in numbers to share the list between'), { status: 400 });
  if (who.length > 12) throw Object.assign(new Error('a list can be shared between 12 counters at most'), { status: 400 });
  const unknown = who.filter((x) => !db.prepare('SELECT 1 FROM employees WHERE badge = ?').get(x));
  if (unknown.length) throw Object.assign(new Error(`not on the crew list: ${unknown.join(', ')} - check the clock-in number, or add them under Teams & crew`), { status: 400 });
  if (!waiting.length) throw Object.assign(new Error('every bin on this list is counted or being counted - nothing left to share out'), { status: 409 });

  /* aisles in order, each with its waiting bins in order */
  const byNum = (a, c) => String(a).localeCompare(String(c), undefined, { numeric: true });
  const groups = new Map();
  for (const r of waiting) {
    const a = r.aisle || parseBinCode(r.bin).aisle || String(r.bin).slice(0, 3);
    if (!groups.has(a)) groups.set(a, []);
    groups.get(a).push(r);
  }
  const aisles = [...groups.keys()].sort(byNum).map((a) => ({ aisle: a, bins: groups.get(a).sort((x, y) => byNum(x.bin, y.bin)) }));

  /* cut into runs next to each other: whole aisles when there are enough of them, bins when not */
  const units = aisles.length >= who.length
    ? aisles
    : aisles.flatMap((a) => a.bins.map((r) => ({ aisle: a.aisle, bins: [r] })));
  const shares = [];
  let i = 0;
  let left = waiting.length;
  for (let k = 0; k < who.length; k++) {
    const target = left / (who.length - k);
    const mine = [];
    let n = 0;
    const last = k === who.length - 1;
    const mustLeave = who.length - k - 1;        // one unit at least for each counter still to come
    while (i < units.length - mustLeave) {
      const u = units[i];
      // stop when the next aisle takes this share further from its fair part (the last takes the rest)
      if (!last && n > 0 && Math.abs(n + u.bins.length - target) > Math.abs(n - target)) break;
      mine.push(u); n += u.bins.length; i++;
    }
    left -= n;
    const names = [...new Set(mine.map((u) => u.aisle))];
    shares.push({
      badge: who[k], name: nameOf(who[k]), bins: n,
      aisles: names.length ? (names.length === 1 ? names[0] : `${names[0]}–${names[names.length - 1]}`) : '',
      ids: mine.flatMap((u) => u.bins.map((r) => r.id)),
    });
  }
  const out = { ...base, preview: !!preview, shares: shares.map(({ ids, ...x }) => x) };
  if (preview) return out;

  const before = {
    at: now(), name: b.name, scope: b.scope,
    open: db.prepare("SELECT bin, team, for_team, status FROM recounts WHERE batch_id = ? AND status != 'done' ORDER BY id").all(bid),
    counted: [],
  };
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE cycle_batches SET undo = ? WHERE id = ?').run(JSON.stringify(before), bid);
    const set = db.prepare("UPDATE recounts SET team = ?, for_team = ? WHERE id = ? AND status = 'open'");
    for (const sh of shares) for (const rid of sh.ids) set.run(sh.badge, sh.badge, rid);
    settleList(id, bid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  // the bin list itself is unchanged; each gun picks up its own share on its next refresh
  return { ...out, batch: getBatch(id, bid) };
}

/**
 * Undo the last change made with Edit: the name, who it was for, and the bins
 * not yet counted, as they were. A bin counted since stays - its count is a
 * record - and a bin that has gone onto another list since stays there.
 */
export function undoEdit(sessionId, batchId) {
  const id = Number(sessionId);
  const bid = Number(batchId);
  const b = db.prepare("SELECT * FROM cycle_batches WHERE session_id = ? AND id = ? AND strategy = 'list'").get(id, bid);
  if (!b) throw Object.assign(new Error('list not found'), { status: 404 });
  let snap = null;
  try { snap = JSON.parse(b.undo || 'null'); } catch { snap = null; }
  if (!snap) throw Object.assign(new Error('nothing to undo on this list'), { status: 409 });
  const s = getSession(id);
  if (!s || s.status !== 'open') throw Object.assign(new Error('this cycle count is closed - reopen it first'), { status: 409 });
  const was = new Map(snap.open.map((r) => [r.bin, r]));
  const nowOn = db.prepare('SELECT id, bin, status FROM recounts WHERE batch_id = ?').all(bid);
  const onNow = new Set(nowOn.map((r) => r.bin));
  const elsewhere = new Set(db.prepare("SELECT bin FROM recounts WHERE session_id = ? AND reason = 'CYCLE' AND status != 'done' AND batch_id != ?").all(id, bid).map((r) => r.bin));
  let back = 0, off = 0;
  const notBack = [];
  db.exec('BEGIN');
  try {
    // put on by the edit and not counted since: off again
    for (const r of nowOn) if (r.status === 'open' && !was.has(r.bin)) { db.prepare('DELETE FROM recounts WHERE id = ?').run(r.id); off++; }
    // taken off by the edit: back on, unless it is on another list now
    const ins = db.prepare(
      `INSERT INTO recounts (session_id, bin, reason, detail, source, team, for_team, batch_id, status, created_at)
       VALUES (?, ?, 'CYCLE', ?, 'cycle', ?, ?, ?, 'open', ?)`);
    for (const [bin, r] of was) {
      if (onNow.has(bin)) continue;
      if (elsewhere.has(bin)) { notBack.push(bin); continue; }
      ins.run(id, bin, `on the list ${snap.name}`, r.for_team || null, r.for_team || null, bid, now()); back++;
    }
    // counted bins taken off by the edit: the task back as it was, its lines back in
    for (const c of snap.counted || []) {
      if (onNow.has(c.row.bin) || elsewhere.has(c.row.bin)) { notBack.push(c.row.bin); continue; }
      const cols = Object.keys(c.row);
      const taken = db.prepare('SELECT 1 FROM recounts WHERE id = ?').get(c.row.id);
      const row = taken ? Object.fromEntries(Object.entries(c.row).filter(([k]) => k !== 'id')) : c.row;
      const names = taken ? cols.filter((k) => k !== 'id') : cols;
      const info = db.prepare(`INSERT INTO recounts (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((k) => row[k]));
      const rid = taken ? Number(info.lastInsertRowid) : c.row.id;
      const unvoid = db.prepare('UPDATE counts SET voided = 0, recount_id = ? WHERE id = ? AND session_id = ?');
      for (const lid of c.lines) unvoid.run(rid, lid, id);
      back++;
    }
    // who the waiting bins were for
    const setFor = db.prepare("UPDATE recounts SET team = ?, for_team = ? WHERE batch_id = ? AND bin = ? AND status = 'open'");
    for (const [bin, r] of was) setFor.run(r.status === 'open' ? (r.for_team || null) : r.team, r.for_team || null, bid, bin);
    db.prepare('UPDATE cycle_batches SET name = ?, scope = ?, undo = NULL, verdicts = NULL WHERE id = ?').run(snap.name, snap.scope, bid);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { batch: getBatch(id, bid), back, off, notBack };
}

/**
 * Fold the lists sent out on the same day into one - for lists made before
 * one-list-a-day. A send-again keeps its own list. Returns how many lists went.
 */
export function mergeSameDayLists(sessionId) {
  const id = Number(sessionId);
  const sess = getSession(id);
  if (sess && sess.cycle_separate) return 0;      // kept apart on purpose: one list per team
  const lists = db.prepare("SELECT * FROM cycle_batches WHERE session_id = ? AND strategy = 'list' ORDER BY id").all(id)
    .filter((b) => !scopeOf(b).again && !scopeOf(b).own && !/ — again\b/.test(b.name || ''));
  const byDay = new Map();
  for (const b of lists) { if (!byDay.has(b.due_date)) byDay.set(b.due_date, []); byDay.get(b.due_date).push(b); }
  let folded = 0;
  for (const [, group] of byDay) {
    if (group.length < 2) continue;
    const [keep, ...rest] = group;
    db.exec('BEGIN');
    try {
      for (const b of rest) {
        // the same bin twice on one day: the later task joins too - its count is kept either way
        db.prepare('UPDATE recounts SET batch_id = ? WHERE batch_id = ?').run(keep.id, b.id);
        if (isAutoName(keep.name, keep.due_date) && !isAutoName(b.name, b.due_date)) {
          db.prepare('UPDATE cycle_batches SET name = ? WHERE id = ?').run(b.name, keep.id);
          keep.name = b.name;
        }
        db.prepare('DELETE FROM cycle_batches WHERE id = ?').run(b.id);
        folded++;
      }
      settleList(id, keep.id);
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  return folded;
}

/**
 * What a list found: every line counted on it, and - when the program has an
 * inventory report - what the report says beside each, and the pallets the
 * report puts in a counted bin that were not found there.
 */
export function listResults(sessionId, batchId) {
  const id = Number(sessionId);
  const batch = getBatch(id, batchId);
  if (!batch) throw Object.assign(new Error('list not found'), { status: 404 });
  const hasReport = db.prepare('SELECT COUNT(*) n FROM pallets WHERE session_id = ?').get(id).n > 0;
  const names = new Map(db.prepare('SELECT badge, name FROM employees').all().map((e) => [e.badge, e.name]));
  const who = (team) => (names.has(team) ? `${names.get(team)} (${team})` : team || '');
  const teamNo = teamOfBadge(id);
  const tasks = db.prepare(
    `SELECT r.id, r.bin, r.status, r.team, r.done_by_team, r.done_at, l.aisle, l.level
       FROM recounts r LEFT JOIN locations l ON l.session_id = r.session_id AND l.code = r.bin
      WHERE r.session_id = ? AND r.batch_id = ? ORDER BY r.id`).all(id, Number(batchId));
  const lines = db.prepare(
    `SELECT c.recount_id, c.location_code AS bin, c.pallet_id, c.qty, c.empty_bin, c.team, c.scanned_at, c.label_issue,
            p.sku, p.description, p.uom, p.expected_qty, p.expected_location
       FROM counts c LEFT JOIN pallets p ON p.session_id = c.session_id AND p.pallet_id = c.pallet_id
      WHERE c.session_id = ? AND c.voided = 0
        AND c.recount_id IN (SELECT id FROM recounts WHERE session_id = ? AND batch_id = ?)
      ORDER BY c.scanned_at, c.id`).all(id, id, Number(batchId));
  const order = new Map(tasks.map((t, i) => [t.bin, i]));
  const rows = [];
  const countedIn = new Map();     // bin -> pallets counted there
  for (const l of lines) {
    if (!countedIn.has(l.bin)) countedIn.set(l.bin, new Set());
    const row = { bin: l.bin, pallet: l.empty_bin ? 'EMPTY' : l.pallet_id, qty: l.empty_bin ? 0 : Number(l.qty), countedBy: who(l.team), badge: l.team || '', team: teamNo[l.team] || '', at: l.scanned_at };
    if (l.empty_bin) { row.note = 'Bin empty'; rows.push(row); continue; }
    countedIn.get(l.bin).add(l.pallet_id);
    if (hasReport) {
      const onReport = l.expected_qty != null || l.sku != null;
      Object.assign(row, { item: l.sku || '', description: l.description || '', uom: l.uom || '',
        expected: onReport ? Number(l.expected_qty || 0) : null, expectedBin: l.expected_location || '',
        difference: onReport ? Number(l.qty) - Number(l.expected_qty || 0) : null });
      row.note = !onReport ? 'Not on the inventory report'
        : l.expected_location && l.expected_location !== l.bin ? `Report puts it in ${l.expected_location}`
        : row.difference ? 'Quantity differs' : '';
    }
    rows.push(row);
  }
  // pallets the report puts in a bin that was counted, and nobody found there
  if (hasReport) {
    const foundAnywhere = new Set([...countedIn.values()].flatMap((set) => [...set]));
    const doneBins = tasks.filter((t) => t.status === 'done').map((t) => t.bin);
    const exp = db.prepare('SELECT pallet_id, sku, description, uom, expected_qty FROM pallets WHERE session_id = ? AND expected_location = ?');
    for (const bin of doneBins) {
      for (const p of exp.all(id, bin)) {
        // found in this bin, or in another bin on the list - that line already says where the report had it
        if (countedIn.get(bin)?.has(p.pallet_id) || foundAnywhere.has(p.pallet_id)) continue;
        rows.push({ bin, pallet: p.pallet_id, qty: null, countedBy: '', at: '', item: p.sku || '', description: p.description || '', uom: p.uom || '',
          expected: Number(p.expected_qty || 0), expectedBin: bin, difference: -Number(p.expected_qty || 0), note: 'On the report in this bin - not found' });
      }
    }
  }
  rows.sort((a, b) => (order.get(a.bin) ?? 0) - (order.get(b.bin) ?? 0) || String(a.at || '~').localeCompare(String(b.at || '~')));
  /* every label found in a bin, numbered in the order it was scanned: 2 of 3 */
  const labelsIn = new Map();
  for (const r of rows) if (r.at && r.pallet !== 'EMPTY') labelsIn.set(r.bin, (labelsIn.get(r.bin) || 0) + 1);
  const seen = new Map();
  for (const r of rows) {
    if (!r.at || r.pallet === 'EMPTY') continue;
    seen.set(r.bin, (seen.get(r.bin) || 0) + 1);
    r.label = `${seen.get(r.bin)} of ${labelsIn.get(r.bin)}`;
  }
  const bins = tasks.map((t) => ({ bin: t.bin, aisle: t.aisle || '', level: t.level || '', status: t.status,
    by: who(t.done_by_team || t.team), doneAt: t.done_at || null, labels: labelsIn.get(t.bin) || 0 }));
  const counted = rows.filter((r) => r.at && r.pallet !== 'EMPTY');
  return {
    batch, hasReport, rows, bins,
    summary: {
      bins: tasks.length, done: tasks.filter((t) => t.status === 'done').length,
      pallets: counted.length, empty: rows.filter((r) => r.pallet === 'EMPTY').length,
      notOnReport: hasReport ? counted.filter((r) => r.expected == null).length : 0,
      differ: hasReport ? counted.filter((r) => r.difference).length : 0,
      wrongBin: hasReport ? counted.filter((r) => r.expectedBin && r.expectedBin !== r.bin).length : 0,
      notFound: rows.filter((r) => !r.at && r.pallet !== 'EMPTY').length,
    },
  };
}

/** Levels a team's open cycle bins sit on — what their equipment has to reach. */
export function levelsOnOpenTasks(sessionId, team) {
  const rows = db
    .prepare(
      `SELECT DISTINCT COALESCE(l.level, '') AS level
         FROM recounts r JOIN locations l ON l.session_id = r.session_id AND l.code = r.bin
        WHERE r.session_id = ? AND r.reason = 'CYCLE' AND r.status != 'done'
          AND (r.team IS NULL OR r.team = ?)`
    )
    .all(Number(sessionId), norm(team));
  return rows.map((r) => r.level).filter(Boolean).sort().join('');
}

/* ------------------------------------------------- after a list: again, what next, how accurate

   A bin on a list is "clean" when every pallet counted in it matched the
   inventory report - the quantity, and the bin the report has it in - and
   nothing the report put there went missing. Without a report there is nothing
   to be clean against, so the three below that judge bins need one. */
function binVerdicts(res) {
  const out = new Map();
  for (const b of res.bins) if (b.status === 'done') out.set(b.bin, { clean: true, score: 0 });
  for (const r of res.rows) {
    const v = out.get(r.bin);
    if (!v || !r.note || r.note === 'Bin empty') continue;
    v.clean = false;
    v.score += Math.abs(Number(r.difference) || 0) + 1;      // a miss of any kind counts, and a big one counts more
  }
  return out;
}

/**
 * Send a list out again as a new list: every bin on it, or only the ones that
 * did not come out clean (and the ones nobody got to).
 */
export function sendAgain(sessionId, batchId, { only = 'all', team = '', name = '' } = {}) {
  const id = Number(sessionId);
  const res = listResults(id, batchId);
  let bins = res.bins.map((b) => b.bin);
  if (only === 'differ') {
    if (!res.hasReport) throw Object.assign(new Error('there is no inventory report on this count, so nothing differs - send it all again instead'), { status: 400 });
    const v = binVerdicts(res);
    bins = res.bins.filter((b) => b.status !== 'done' || !v.get(b.bin)?.clean).map((b) => b.bin);
  }
  if (!bins.length) throw Object.assign(new Error('every bin on that list came out clean - nothing to send again'), { status: 400 });
  const base = res.batch.name || `List #${res.batch.id}`;
  return createList(id, { bins, team: team || undefined, keepOrder: true, again: true,
    name: name || `${base} — again${only === 'differ' ? ' (differences)' : ''}` });
}

/**
 * Bins to fill a new list from.
 *   stale   - the bins counted longest ago, or never: never first, then oldest
 *   differ  - the bins whose last count on a list did not match the report, biggest first
 * Bins already waiting on a list are left out. An aisle narrows either.
 */
export function suggestBins(sessionId, { by = 'stale', days = 30, limit = 50, aisle = '' } = {}) {
  const id = Number(sessionId);
  const n = Math.max(1, Math.min(5000, Number(limit) || 50));
  const waiting = new Set(db.prepare("SELECT bin FROM recounts WHERE session_id = ? AND reason = 'CYCLE' AND status != 'done'").all(id).map((r) => r.bin));
  const inAisle = (code, a) => !aisle || String(a || '').toUpperCase() === String(aisle).trim().toUpperCase();
  if (by === 'differ') {
    const r = differedBins(id, { aisle, limit: n });     // from each list's kept verdicts
    return { by, bins: r.bins, found: r.found, ...(r.note ? { note: r.note } : {}) };
  }
  const cutoff = new Date(Date.now() - Math.max(0, Number(days) || 0) * 86400000).toISOString();
  const rows = db.prepare(
    `SELECT l.code, l.aisle, (SELECT MAX(c.scanned_at) FROM counts c WHERE c.session_id = l.session_id AND c.location_code = l.code AND c.voided = 0) AS last
       FROM locations l WHERE l.session_id = ?`).all(id)
    .filter((r) => !waiting.has(r.code) && inAisle(r.code, r.aisle) && (!r.last || r.last < cutoff));
  rows.sort((a, b) => (a.last ? 1 : 0) - (b.last ? 1 : 0) || String(a.last || '').localeCompare(String(b.last || '')) || a.code.localeCompare(b.code, undefined, { numeric: true }));
  return { by, days: Number(days) || 0, bins: rows.slice(0, n).map((r) => r.code), found: rows.length };
}
