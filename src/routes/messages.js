import { randomBytes } from 'node:crypto';
import { db, norm, getSession, realSession } from '../db.js';
import { openSignons } from './idle.js';

/*
 * A word from the office to the floor.
 *
 * A supervisor watching the dashboard can see a team stalled in an aisle, or
 * needs everybody out of the freezer for twenty minutes, and the only way to
 * say so is to walk out there or shout on a radio nobody can hear through ear
 * defenders. A message is addressed to one team or to all of them, lands on the
 * handheld within a sync, and is acknowledged from the gun - so the dashboard
 * shows who has read it rather than who was hoped to have read it.
 */

const now = () => new Date().toISOString();
const MAX_BODY = 400;

export function sendMessage(sessionId, { team, body, sentBy, urgent, batch = null }) {
  const text = String(body == null ? '' : body).replace(/\s+/g, ' ').trim().slice(0, MAX_BODY);
  if (!text) throw Object.assign(new Error('a message needs something in it'), { status: 400 });
  const info = db
    .prepare('INSERT INTO messages (session_id, team, body, sent_by, urgent, created_at, batch) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(Number(sessionId), norm(team) || null, text, String(sentBy || 'supervisor'), urgent ? 1 : 0, now(), batch);
  return messageById(info.lastInsertRowid);
}

const messageById = (id) => db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(id));

/** What a supervisor sees: every message on this count, and who has read it. */
export function listMessages(sessionId, { limit = 50 } = {}) {
  const id = Number(sessionId);
  const rows = db
    .prepare(
      `SELECT m.*,
              (SELECT COUNT(*) FROM message_acks a WHERE a.message_id = m.id) AS acks,
              (SELECT GROUP_CONCAT(a.device_id, ', ') FROM message_acks a WHERE a.message_id = m.id) AS ack_devices
         FROM messages m WHERE m.session_id = ? ORDER BY m.id DESC LIMIT ?`
    )
    .all(id, Math.max(1, Math.min(500, Number(limit) || 50)));

  /* Who it was meant to reach: the scanners signed on to this count, by team,
     so "3 of 4 read it" means something. */
  const signedOn = db
    .prepare(
      `SELECT team, COUNT(DISTINCT device_id) AS devices FROM signons
        WHERE session_id = ? GROUP BY team`
    )
    .all(id);
  const perTeam = Object.fromEntries(signedOn.map((r) => [r.team, r.devices]));
  const everyone = signedOn.reduce((n, r) => n + r.devices, 0);

  return rows.map((m) => ({
    ...m,
    urgent: !!m.urgent,
    audience: m.team ? `team ${m.team}` : 'every team',
    sent_to: m.team ? (perTeam[m.team] || 0) : everyone,
  }));
}

/** What a handheld should be showing: live messages for its team, unacknowledged. */
export function messagesFor(sessionId, team, deviceId) {
  return db
    .prepare(
      `SELECT m.id, m.body, m.urgent, m.sent_by, m.created_at, m.team
         FROM messages m
        WHERE m.session_id = ? AND m.cleared_at IS NULL
          AND (m.team IS NULL OR m.team = ?)
          AND NOT EXISTS (SELECT 1 FROM message_acks a WHERE a.message_id = m.id AND a.device_id = ?)
        ORDER BY m.urgent DESC, m.id`
    )
    .all(Number(sessionId), norm(team), norm(deviceId))
    .map((m) => ({ ...m, urgent: !!m.urgent }));
}

export function ackMessage(sessionId, messageId, { deviceId, team }) {
  const m = db.prepare('SELECT * FROM messages WHERE id = ? AND session_id = ?').get(Number(messageId), Number(sessionId));
  if (!m) throw Object.assign(new Error('message not found'), { status: 404 });
  db.prepare(
    `INSERT INTO message_acks (message_id, device_id, team, at) VALUES (?, ?, ?, ?)
     ON CONFLICT(message_id, device_id) DO NOTHING`
  ).run(m.id, norm(deviceId) || 'UNKNOWN', norm(team) || null, now());
  return { id: m.id, acknowledged: true };
}

/** Take a message off the guns without deleting what was said. */
export function clearMessage(sessionId, messageId) {
  const changed = db
    .prepare('UPDATE messages SET cleared_at = ? WHERE id = ? AND session_id = ? AND cleared_at IS NULL')
    .run(now(), Number(messageId), Number(sessionId)).changes;
  return { cleared: changed > 0 };
}

/* ================================================== the whole floor at once
 *
 * A scanner only reads messages for the count it is signed on to, and a cycle
 * counter is on the cycle count while the Dashboard is usually showing the
 * full count. So "message the floor" writes one row into each count it has to
 * reach, and the rows of one send share a batch: the office sees, counts the
 * reads of, and takes down one message.
 */

const nameOf = (badge) => (db.prepare('SELECT name FROM employees WHERE badge = ?').get(norm(badge)) || {}).name || '';
const byNumber = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });

/** The counts a message can reach: every open real count, plus the one the Dashboard is on. */
function floorCounts(currentId) {
  const open = db.prepare("SELECT * FROM sessions WHERE status = 'open' ORDER BY id").all().filter(realSession);
  const cur = currentId ? getSession(currentId) : null;
  if (cur && !open.some((s) => s.id === cur.id)) open.push(cur);
  return open;
}

/** Who is on the floor now, count by count: what the To box offers. */
export function floorScanners(currentId) {
  return floorCounts(currentId).map((s) => {
    const mode = (s.mode || 'full') === 'cycle' ? 'cycle' : 'full';
    const on = openSignons(s.id);
    const teams = new Map();
    for (const r of on) {
      const t = teams.get(r.team) || { team: r.team, devices: 0, employees: [] };
      t.devices++;
      t.employees.push(...r.employees);
      teams.set(r.team, t);
    }
    // a full count's planned teams can be told something before they sign on
    if (mode === 'full') {
      for (const r of db.prepare('SELECT DISTINCT team FROM assignments WHERE session_id = ?').all(s.id)) {
        if (r.team && !teams.has(r.team)) teams.set(r.team, { team: r.team, devices: 0, employees: [] });
      }
    }
    const list = [...teams.values()].sort((a, b) => byNumber(a.team, b.team)).map((t) => ({
      ...t,
      label: mode === 'cycle'
        ? (nameOf(t.team) ? `${nameOf(t.team)} (${t.team})` : t.team)
        : `Team ${t.team}`,
    }));
    return { sessionId: s.id, sessionName: s.name, mode, current: Number(s.id) === Number(currentId), scanners: on.length, teams: list };
  });
}

/**
 * One message to the floor. `to` is '' for every scanner on every open count,
 * or "<sessionId>:<team>" for one team on a full count or one cycle counter.
 */
export function sendFloorMessage({ to = '', body, urgent, sentBy, currentId }) {
  const counts = floorCounts(currentId);
  const batch = 'b' + randomBytes(6).toString('hex');
  const reached = [];
  let targets;
  if (!to) {
    targets = counts.map((s) => ({ s, team: null }));
  } else {
    const [sid, ...rest] = String(to).split(':');
    const s = counts.find((c) => Number(c.id) === Number(sid));
    const team = norm(rest.join(':'));
    if (!s || !team) throw Object.assign(new Error('that scanner is not on an open count'), { status: 400 });
    targets = [{ s, team }];
  }
  if (!targets.length) throw Object.assign(new Error('no count is open, so there is nobody to message'), { status: 400 });
  let first = null;
  for (const { s, team } of targets) {
    const m = sendMessage(s.id, { team, body, urgent, sentBy, batch });
    first = first || m;
    reached.push({ sessionId: s.id, session: s.name, mode: s.mode || 'full', team, scanners: openSignons(s.id).filter((r) => !team || r.team === team).length });
  }
  return { batch, body: first.body, team: targets.length === 1 ? targets[0].team : null, every: !to, reached, audience: audienceOf(!to, reached) };
}

function audienceOf(every, reached) {
  if (every) return 'every scanner';
  const r = reached[0];
  const who = (r.mode || 'full') === 'cycle' ? (nameOf(r.team) ? `${nameOf(r.team)} (${r.team})` : r.team) : `team ${r.team}`;
  return `${who} · ${r.session}`;
}

/** What the office sees: every message on the counts in reach, one line per send. */
export function listFloorMessages(currentId, { limit = 50 } = {}) {
  const ids = floorCounts(currentId).map((s) => s.id);
  if (!ids.length) return [];
  const qs = ids.map(() => '?').join(',');
  const rows = db.prepare(
    `SELECT m.*, s.name AS session_name, s.mode AS session_mode,
            (SELECT COUNT(*) FROM message_acks a WHERE a.message_id = m.id) AS acks,
            (SELECT GROUP_CONCAT(a.device_id, ', ') FROM message_acks a WHERE a.message_id = m.id) AS ack_devices,
            (SELECT COUNT(DISTINCT g.device_id) FROM signons g WHERE g.session_id = m.session_id AND (m.team IS NULL OR g.team = m.team)) AS sent_to
       FROM messages m JOIN sessions s ON s.id = m.session_id
      WHERE m.session_id IN (${qs}) ORDER BY m.id DESC LIMIT ?`
  ).all(...ids, Math.max(1, Math.min(500, Number(limit) || 50)) * 4);

  const groups = new Map();
  for (const r of rows) {
    const key = r.batch || String(r.id);
    let g = groups.get(key);
    if (!g) {
      g = { key, id: r.id, batch: r.batch || null, body: r.body, urgent: !!r.urgent, sent_by: r.sent_by, created_at: r.created_at,
        cleared_at: r.cleared_at, acks: 0, sent_to: 0, ack_devices: [], rows: [] };
      groups.set(key, g);
    }
    g.rows.push(r);
    g.acks += r.acks;
    g.sent_to += r.sent_to;
    if (r.ack_devices) g.ack_devices.push(r.ack_devices);
    if (!r.cleared_at) g.cleared_at = null;
  }
  return [...groups.values()].slice(0, Number(limit) || 50).map((g) => {
    const one = g.rows.length === 1 ? g.rows[0] : null;
    let audience;
    if (g.batch && (!one || !one.team)) audience = 'every scanner';
    else if (!g.batch && !one.team) audience = `every team · ${one.session_name}`;
    else audience = audienceOf(false, [{ mode: one.session_mode, team: one.team, session: one.session_name }]);
    const counts = g.rows.map((r) => r.session_name);
    const { rows, ...rest } = g;
    return { ...rest, audience, counts, ack_devices: g.ack_devices.join(', ') };
  });
}

/** Take a send off every scanner it reached. The key is its batch, or an older message's id. */
export function clearFloorMessage(key) {
  const k = String(key || '');
  const where = /^\d+$/.test(k) ? 'id = ?' : 'batch = ?';
  const changed = db.prepare(`UPDATE messages SET cleared_at = ? WHERE ${where} AND cleared_at IS NULL`).run(now(), /^\d+$/.test(k) ? Number(k) : k).changes;
  return { cleared: changed > 0, rows: changed };
}
