import { db, norm } from '../db.js';
import { localDate } from '../util/localtime.js';
import { mkdirSync, readdirSync, statSync, unlinkSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';

/*
 * Housekeeping a supervisor depends on but never thinks about: a record of who
 * changed what, and a copy of the database that is not the database.
 */

const BACKUP_DIR = resolve(process.env.BACKUP_DIR || join(dirname(resolve(process.env.DB_PATH || './data/inventory.db')), 'backups'));
const KEEP = Math.max(1, Number(process.env.BACKUP_KEEP || 14));

/* ------------------------------------------------------------------ audit */

/**
 * Record a change. Never throws: an audit failure must not take down the action
 * it was recording, and a half-written log is better than a lost count.
 */
export function audit(actor, action, detail = '', sessionId = null) {
  try {
    db.prepare('INSERT INTO audit (at, actor, action, detail, session_id) VALUES (?, ?, ?, ?, ?)')
      .run(new Date().toISOString(), String(actor || 'supervisor'), String(action), typeof detail === 'string' ? detail : JSON.stringify(detail), sessionId ? Number(sessionId) : null);
  } catch (err) {
    console.warn('[audit] could not record', action, err.message);
  }
}

export function listAudit({ limit = 200, sessionId = null, actor = '', action = '' } = {}) {
  const where = [];
  const args = [];
  if (sessionId) { where.push('session_id = ?'); args.push(Number(sessionId)); }
  if (actor) { where.push('UPPER(actor) LIKE ?'); args.push('%' + norm(actor) + '%'); }
  if (action) { where.push('action LIKE ?'); args.push('%' + String(action) + '%'); }
  const sql = `SELECT * FROM audit ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`;
  return db.prepare(sql).all(...args, Math.min(2000, Number(limit) || 200));
}

/* ---------------------------------------------------------------- backups */

export const backupPath = (name) => {
  if (!/^[A-Za-z0-9_.-]+\.db$/.test(String(name || ''))) return null;
  const full = join(BACKUP_DIR, name);
  return full.startsWith(BACKUP_DIR) ? full : null;
};

/* Whoever wants to hear about a new backup (the OneDrive copy). Told after
   the file is written, outside the request that asked for it. */
const listeners = [];
export function onBackup(fn) { listeners.push(fn); }

/**
 * VACUUM INTO writes a consistent copy while the app keeps running - copying
 * the file by hand mid-write would not be safe.
 */
export function makeBackup(reason = 'manual') {
  mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const base = `inventory-${localDate()}-${stamp.slice(11)}-${reason}`;
  /* The name is only accurate to the second, and VACUUM INTO refuses to write
     over a file that is already there - so two backups in the same second used
     to fail rather than both being kept. */
  let name = `${base}.db`;
  let target = join(BACKUP_DIR, name);
  for (let n = 2; existsSync(target) && n < 100; n++) {
    name = `${base}-${n}.db`;
    target = join(BACKUP_DIR, name);
  }
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  // what went into it, read in the same breath: what the check holds it to
  const expected = liveRows();
  try { writeFileSync(join(BACKUP_DIR, `${name}.rows.json`), JSON.stringify(expected)); } catch { /* checked without it */ }
  prune();
  const s = statSync(target);
  const made = { name, bytes: s.size, at: s.mtime.toISOString(), reason };
  for (const fn of listeners) setImmediate(() => { try { fn(made); } catch { /* a listener's trouble is its own */ } });
  // a backup nobody has opened is a hope: open it, once the request that asked for it is answered
  setImmediate(() => { try { checkBackup(name, { expected }); } catch (err) { console.warn('[backup] check failed:', err.message); } });
  return made;
}

/* ------------------------------------------------------- does it restore? */

/* The tables a restore has to bring back with rows in them, when the live
   database has rows in them: the counts, and what they were counted against. */
const MUST_HAVE = ['sessions', 'counts', 'locations', 'pallets', 'recounts', 'users', 'settings'];
const checkFile = (name) => join(BACKUP_DIR, `${name}.check.json`);
const rowsFile = (name) => join(BACKUP_DIR, `${name}.rows.json`);
function liveRows() {
  const out = {};
  for (const t of MUST_HAVE) { try { out[t] = db.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n; } catch { /* no such table */ } }
  return out;
}

/**
 * Open a backup the way a restore would - on its own, read-only - and check
 * it: SQLite's own integrity check, every table the app has, and the same rows
 * as the database had the moment the backup was taken (kept beside it then).
 * The answer is kept beside the file too.
 */
export function checkBackup(name, { expected = null } = {}) {
  const path = backupPath(name);
  if (!path || !existsSync(path)) throw Object.assign(new Error('no such backup'), { status: 404 });
  const problems = [];
  const rows = {};
  let copy = null;
  try {
    copy = new DatabaseSync(path, { readOnly: true });
    const integrity = copy.prepare('PRAGMA integrity_check').all().map((r) => Object.values(r)[0]);
    if (integrity.join() !== 'ok') problems.push(`integrity check: ${integrity.slice(0, 3).join('; ')}`);
    const theirs = new Set(copy.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    const ours = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
    const missing = ours.filter((t) => !theirs.has(t));
    if (missing.length) problems.push(`tables missing: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}`);
    let want = expected;
    if (!want) { try { want = JSON.parse(readFileSync(rowsFile(name), 'utf8')); } catch { want = null; } }
    for (const t of MUST_HAVE) {
      if (!theirs.has(t)) continue;
      rows[t] = copy.prepare(`SELECT COUNT(*) n FROM "${t}"`).get().n;
      // held to what was there when it was taken; a backup from before that was recorded is not compared
      if (want && want[t] != null && rows[t] !== want[t]) problems.push(`${t}: ${rows[t]} rows in the backup, ${want[t]} when it was taken`);
    }
  } catch (err) {
    problems.push(`would not open: ${err.message}`);
  } finally {
    try { copy && copy.close(); } catch { /* closed */ }
  }
  const out = { name, at: new Date().toISOString(), ok: !problems.length, problems, rows };
  try { writeFileSync(checkFile(name), JSON.stringify(out)); } catch { /* the answer is still returned */ }
  if (!out.ok) {
    console.warn(`[backup] ${name} does NOT restore cleanly: ${problems.join(' | ')}`);
    audit('system', 'found a backup that does not restore', `${name}: ${problems.join(' | ')}`);
  }
  return out;
}
const lastCheck = (name) => { try { return JSON.parse(readFileSync(checkFile(name), 'utf8')); } catch { return null; } };

function prune() {
  const files = listBackups();
  for (const f of files.slice(KEEP)) {
    try { unlinkSync(join(BACKUP_DIR, f.name)); } catch { /* it may already be gone */ }
    try { unlinkSync(checkFile(f.name)); } catch { /* never checked */ }
    try { unlinkSync(rowsFile(f.name)); } catch { /* none kept */ }
  }
}

export function listBackups() {
  try {
    return readdirSync(BACKUP_DIR)
      .filter((n) => n.endsWith('.db'))
      .map((name) => {
        const s = statSync(join(BACKUP_DIR, name));
        return { name, bytes: s.size, at: s.mtime.toISOString(), check: lastCheck(name) };
      })
      .sort((a, b) => (a.at < b.at ? 1 : -1));
  } catch { return []; }
}

/** One backup a day, taken the first time the app is up after the date rolls. */
export function startBackupSchedule() {
  let lastDate = listBackups().find((b) => b.name.includes('-daily'))?.name.slice(10, 20) || '';
  const tick = () => {
    const today = localDate();
    if (today === lastDate) return;
    try {
      const b = makeBackup('daily');
      lastDate = today;
      console.log(`[backup] ${b.name} (${Math.round(b.bytes / 1024)} KB), keeping ${KEEP}`);
    } catch (err) {
      console.warn('[backup] failed:', err.message);
    }
  };
  tick();
  return setInterval(tick, 30 * 60 * 1000);
}

