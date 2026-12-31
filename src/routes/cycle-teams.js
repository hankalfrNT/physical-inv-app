import { db, norm, getSession } from '../db.js';
import { openSignons } from './idle.js';

/*
 * Teams for a cycle count: a roster of team numbers and who is on each.
 *
 * Several groups count at once, one gun each, and one person per group signs
 * in on it - the lead. The roster is the office's record of who is on which
 * team; the gun and the lists work as they always have (a list's For is the
 * lead's clock-in number). A person is on one team per program.
 */

const now = () => new Date().toISOString();
const byNum = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });
const fail = (status, message) => Object.assign(new Error(message), { status });
const nameOf = (badge) => (db.prepare('SELECT name FROM employees WHERE badge = ?').get(norm(badge)) || {}).name || '';
const label = (badge) => (nameOf(badge) ? `${nameOf(badge)} (${badge})` : badge);

function cycleProgram(sessionId) {
  const s = getSession(sessionId);
  if (!s || (s.mode || 'full') !== 'cycle') throw fail(404, 'that is not a cycle count');
  return s;
}
function teamOn(sessionId, teamId) {
  const t = db.prepare('SELECT * FROM cycle_teams WHERE id = ? AND session_id = ?').get(Number(teamId), Number(sessionId));
  if (!t) throw fail(404, 'team not found');
  return t;
}
const membersOf = (teamId) => db.prepare('SELECT badge FROM cycle_team_members WHERE team_id = ? ORDER BY rowid').all(teamId).map((r) => r.badge);

/** Every team on the program with its people, and the crew to pick from. */
export function listCycleTeams(sessionId) {
  const s = cycleProgram(sessionId);
  const on = new Set(openSignons(s.id).flatMap((r) => [r.team, ...(r.employees || [])].map(norm)));
  const teams = db.prepare('SELECT * FROM cycle_teams WHERE session_id = ?').all(s.id)
    .sort((a, b) => byNum(a.number, b.number))
    .map((t) => {
      const members = membersOf(t.id).map((badge) => ({ badge, name: nameOf(badge), signedOn: on.has(badge) }));
      return { id: t.id, number: t.number, lead: t.lead || '', leadName: t.lead ? nameOf(t.lead) : '', members, signedOn: members.some((m) => m.signedOn) };
    });
  const employees = db.prepare('SELECT badge, name FROM employees WHERE active = 1 ORDER BY name').all();
  return { teams, employees };
}

export function addCycleTeam(sessionId, number) {
  const s = cycleProgram(sessionId);
  const n = String(number == null ? '' : number).trim().replace(/^team\s+/i, '').slice(0, 20);
  if (!n) throw fail(400, 'type a team number');
  if (db.prepare('SELECT 1 FROM cycle_teams WHERE session_id = ? AND number = ? COLLATE NOCASE').get(s.id, n)) throw fail(409, `team ${n} is on the list already`);
  const id = db.prepare('INSERT INTO cycle_teams (session_id, number, created_at) VALUES (?, ?, ?)').run(s.id, n, now()).lastInsertRowid;
  return { id: Number(id), number: n };
}

export function removeCycleTeam(sessionId, teamId) {
  const t = teamOn(sessionId, teamId);
  const members = membersOf(t.id);
  db.prepare('DELETE FROM cycle_team_members WHERE team_id = ?').run(t.id);
  db.prepare('DELETE FROM cycle_teams WHERE id = ?').run(t.id);
  return { removed: true, number: t.number, members: members.length };
}

/** Put a person on a team. On another team of this program already: they move. */
export function addMember(sessionId, teamId, badge) {
  const t = teamOn(sessionId, teamId);
  const b = norm(badge);
  if (!b) throw fail(400, 'type or scan a clock-in number');
  if (!db.prepare('SELECT 1 FROM employees WHERE badge = ?').get(b)) throw fail(400, `${b} is not on the crew list - add them under Teams & crew first`);
  const was = db.prepare(
    `SELECT t.id, t.number FROM cycle_team_members m JOIN cycle_teams t ON t.id = m.team_id
      WHERE t.session_id = ? AND m.badge = ?`).get(t.session_id, b);
  if (was && was.id === t.id) throw fail(409, `${label(b)} is on team ${t.number} already`);
  db.exec('BEGIN');
  try {
    if (was) {
      db.prepare('DELETE FROM cycle_team_members WHERE team_id = ? AND badge = ?').run(was.id, b);
      fixLead(was.id);
    }
    db.prepare('INSERT INTO cycle_team_members (team_id, badge) VALUES (?, ?)').run(t.id, b);
    if (!t.lead) db.prepare('UPDATE cycle_teams SET lead = ? WHERE id = ?').run(b, t.id);
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  return { badge: b, name: nameOf(b), number: t.number, movedFrom: was ? was.number : null, lead: !t.lead };
}

/* the lead left: the next member signs in, or nobody */
function fixLead(teamId) {
  const t = db.prepare('SELECT * FROM cycle_teams WHERE id = ?').get(teamId);
  const members = membersOf(teamId);
  if (t && (!t.lead || !members.includes(t.lead))) db.prepare('UPDATE cycle_teams SET lead = ? WHERE id = ?').run(members[0] || null, teamId);
}

export function removeMember(sessionId, teamId, badge) {
  const t = teamOn(sessionId, teamId);
  const b = norm(badge);
  const gone = db.prepare('DELETE FROM cycle_team_members WHERE team_id = ? AND badge = ?').run(t.id, b).changes;
  if (!gone) throw fail(404, `${b} is not on team ${t.number}`);
  fixLead(t.id);
  const lead = db.prepare('SELECT lead FROM cycle_teams WHERE id = ?').get(t.id).lead || '';
  return { removed: true, badge: b, name: nameOf(b), number: t.number, lead };
}

/** Who signs in on the team's gun: one of its members. */
export function setLead(sessionId, teamId, badge) {
  const t = teamOn(sessionId, teamId);
  const b = norm(badge);
  if (!membersOf(t.id).includes(b)) throw fail(400, `${b} is not on team ${t.number} - add them first`);
  db.prepare('UPDATE cycle_teams SET lead = ? WHERE id = ?').run(b, t.id);
  return { number: t.number, lead: b, name: nameOf(b) };
}

/** Clock-in number -> team number, for showing the team beside a list's For. */
/** Everyone on the same cycle-count team as this clock-in number, it included - or null when it is on none. */
export function crewOf(sessionId, badge) {
  const b = norm(badge);
  if (!b) return null;
  const t = db.prepare(
    'SELECT m.team_id FROM cycle_team_members m JOIN cycle_teams t ON t.id = m.team_id WHERE t.session_id = ? AND m.badge = ?').get(Number(sessionId), b);
  if (!t) return null;
  return new Set([b, ...db.prepare('SELECT badge FROM cycle_team_members WHERE team_id = ?').all(t.team_id).map((r) => norm(r.badge))]);
}

export function teamOfBadge(sessionId) {
  const out = {};
  for (const r of db.prepare(
    `SELECT m.badge, t.number FROM cycle_team_members m JOIN cycle_teams t ON t.id = m.team_id WHERE t.session_id = ?`).all(Number(sessionId))) {
    out[r.badge] = r.number;
  }
  return out;
}

export const teamLabel = label;
