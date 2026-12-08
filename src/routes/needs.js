/*
 * Needs you now: the few things on a count that are waiting on a person, in
 * one read, for the strip at the top of the dashboard. Each says how many, how
 * urgent (red: somebody is stuck; amber: it holds the count up), and where it
 * is dealt with. The page leaves out what the login may not open.
 */
import { db, getSession } from '../db.js';
import { openIdleAlerts } from './idle.js';

export function needsYou(sessionId) {
  const id = Number(sessionId);
  const s = getSession(id);
  if (!s) throw Object.assign(new Error('session not found'), { status: 404 });
  const one = (sql, ...a) => db.prepare(sql).get(id, ...a).n;
  const items = [];
  const add = (key, level, n, text, goto) => { if (n > 0) items.push({ key, level, n, text, goto }); };
  const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;

  const sosOpen = one("SELECT COUNT(*) n FROM alerts WHERE session_id = ? AND status = 'open'");
  const sosSeen = one("SELECT COUNT(*) n FROM alerts WHERE session_id = ? AND status = 'seen'");
  add('sos', 'bad', sosOpen, `${plural(sosOpen, 'SOS', 'SOS calls')} nobody has answered`, { page: '/admin', sub: 'alerts' });
  add('sosSeen', 'warn', sosSeen, `${plural(sosSeen, 'SOS', 'SOS calls')} answered, not closed`, { page: '/admin', sub: 'alerts' });

  const idle = s.status === 'open' && !s.practice ? openIdleAlerts(id).length : 0;
  add('idle', 'warn', idle, `${plural(idle, 'team has', 'teams have')} stopped scanning`, { page: '/admin', sub: 'progress' });

  if (s.require_approval) {
    const pending = one("SELECT COUNT(*) n FROM adjustments WHERE session_id = ? AND status = 'pending'");
    add('approve', 'warn', pending, `${plural(pending, 'adjustment', 'adjustments')} waiting for approval`, { page: '/inventory', sub: 'adjust' });
  }

  const third = one("SELECT COUNT(*) n FROM recounts WHERE session_id = ? AND status != 'done' AND COALESCE(round, 2) = 3 AND reason != 'CYCLE'");
  const waiting = one("SELECT COUNT(*) n FROM recounts WHERE session_id = ? AND status = 'open' AND reason != 'CYCLE'");
  add('third', 'warn', third, `${plural(third, 'third count', 'third counts')} to settle`, { page: '/inventory', sub: 'second' });
  add('recounts', 'info', waiting, `${plural(waiting, 'second count', 'second counts')} not picked up yet`, { page: '/inventory', sub: 'second' });

  const fix = one("SELECT COUNT(*) n FROM issues WHERE session_id = ? AND status = 'open'");
  add('fix', 'info', fix, `${plural(fix, 'problem', 'problems')} on the fix list`, { page: '/inventory', sub: 'reports', card: 'fixCard' });

  const order = { bad: 0, warn: 1, info: 2 };
  items.sort((a, b) => order[a.level] - order[b.level]);
  return { session: { id, name: s.name, status: s.status }, items };
}
