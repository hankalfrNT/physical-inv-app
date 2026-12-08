import { db, getSession } from '../db.js';
import { localDate, localHour } from '../util/localtime.js';
import { listResults, createList, suggestBins } from './cycles.js';
import { noticeCard, postToTeams, teamsConfig } from '../util/teams.js';

/*
 * What a cycle program does over a year of lists.
 *
 *  - Each list's verdicts - which bins came out clean against the report - are
 *    kept once the list is finished, so the accuracy chart and "the bins that
 *    differed last time" do not work out a year of daily lists on every look.
 *  - Accuracy by aisle and by counter, as well as by list.
 *  - A bin's history: every time it was on a list, and what was found.
 *  - The day's list on paper, in the order the gun walks it.
 *  - A schedule: each morning the day's list is filled from the bins counted
 *    longest ago (and, if asked, the ones that differed last time) - left for
 *    the office to check, or sent straight out.
 *  - A Teams message when a list is finished, warning when it came out below
 *    the accuracy the site asks for.
 */

const now = () => new Date().toISOString();
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const pct = (clean, done) => (done ? Math.round((clean / done) * 1000) / 10 : null);

/* ------------------------------------------------------------ verdicts, kept */

/* The same test as the Results tab: a bin is clean when every pallet counted in
   it matched the report - quantity and bin - and nothing the report put there
   went missing. */
function verdictsOf(res) {
  const out = new Map();
  for (const b of res.bins) if (b.status === 'done') out.set(b.bin, { clean: true, score: 0, aisle: b.aisle || '', by: b.by || '' });
  for (const r of res.rows) {
    const v = out.get(r.bin);
    if (!v || !r.note || r.note === 'Bin empty') continue;
    v.clean = false;
    v.score += Math.abs(Number(r.difference) || 0) + 1;
  }
  return out;
}

/* What a list's verdicts rest on: its bins, its counts, the report. When any of
   them changes, what was kept is worked out again. */
function signature(sessionId, batchId) {
  const b = db.prepare("SELECT COUNT(*) n, SUM(status = 'done') d FROM recounts WHERE batch_id = ?").get(batchId);
  const c = db.prepare('SELECT COUNT(*) n, COALESCE(MAX(id), 0) m FROM counts WHERE session_id = ? AND voided = 0 AND recount_id IN (SELECT id FROM recounts WHERE batch_id = ?)').get(sessionId, batchId);
  const v = db.prepare('SELECT COUNT(*) n FROM counts WHERE session_id = ? AND voided = 1 AND recount_id IN (SELECT id FROM recounts WHERE batch_id = ?)').get(sessionId, batchId);
  const p = db.prepare('SELECT COUNT(*) n, COALESCE(MAX(rowid), 0) m FROM pallets WHERE session_id = ?').get(sessionId);
  return `${b.n}|${b.d || 0}|${c.n}|${c.m}|${v.n}|${p.n}|${p.m}`;
}

/**
 * A list's verdicts: bin -> { clean, score, aisle, by }. Kept on the list once
 * every bin on it is done; worked out fresh while it is still being counted.
 */
export function listVerdicts(sessionId, batchId) {
  const id = Number(sessionId);
  const bid = Number(batchId);
  const row = db.prepare('SELECT verdicts FROM cycle_batches WHERE id = ? AND session_id = ?').get(bid, id);
  if (!row) return { hasReport: false, verdicts: new Map(), finished: false };
  const sig = signature(id, bid);
  if (row.verdicts) {
    try {
      const k = JSON.parse(row.verdicts);
      if (k.sig === sig) return { hasReport: k.hasReport, verdicts: new Map(k.v), finished: true, kept: true };
    } catch { /* work it out again */ }
  }
  const res = listResults(id, bid);
  const verdicts = verdictsOf(res);
  const finished = res.bins.length > 0 && res.bins.every((b) => b.status === 'done');
  if (finished) db.prepare('UPDATE cycle_batches SET verdicts = ? WHERE id = ?').run(JSON.stringify({ sig, hasReport: res.hasReport, v: [...verdicts] }), bid);
  return { hasReport: res.hasReport, verdicts, finished, kept: false };
}

const hasReportOn = (id) => db.prepare('SELECT COUNT(*) n FROM pallets WHERE session_id = ?').get(id).n > 0;
const listsOf = (id, limit) => db.prepare(
  "SELECT id, name, due_date, created_at FROM cycle_batches WHERE session_id = ? AND strategy = 'list' ORDER BY id DESC LIMIT ?").all(id, limit);

/** How accurate each list came out, oldest first - from the kept verdicts. */
export function accuracyTrend(sessionId, { limit = 30 } = {}) {
  const id = Number(sessionId);
  const hasReport = hasReportOn(id);
  if (!hasReport) return { hasReport, lists: [] };
  const lists = [];
  for (const b of listsOf(id, Math.max(1, Math.min(400, Number(limit) || 30))).reverse()) {
    const v = [...listVerdicts(id, b.id).verdicts.values()];
    if (!v.length) continue;
    const clean = v.filter((x) => x.clean).length;
    lists.push({ id: b.id, name: b.name || `List #${b.id}`, at: b.created_at || null, done: v.length, clean, pct: pct(clean, v.length) });
  }
  const done = lists.reduce((t, l) => t + l.done, 0), clean = lists.reduce((t, l) => t + l.clean, 0);
  return { hasReport, lists, overall: pct(clean, done) };
}

/**
 * Accuracy by aisle and by counter, over the program's lists (the last
 * `limit` of them): where the stock is off, and who is counting it.
 */
export function accuracyBreakdown(sessionId, { limit = 90 } = {}) {
  const id = Number(sessionId);
  if (!hasReportOn(id)) return { hasReport: false, byAisle: [], byCounter: [] };
  const aisles = new Map(), counters = new Map();
  const add = (m, k, v) => { const x = m.get(k) || { key: k, done: 0, clean: 0, misses: 0 }; x.done++; if (v.clean) x.clean++; else x.misses += v.score; m.set(k, x); };
  for (const b of listsOf(id, Math.max(1, Math.min(400, Number(limit) || 90)))) {
    for (const [, v] of listVerdicts(id, b.id).verdicts) {
      add(aisles, v.aisle || '—', v);
      add(counters, v.by || '—', v);
    }
  }
  const out = (m) => [...m.values()].map((x) => ({ ...x, pct: pct(x.clean, x.done) }))
    .sort((a, b) => a.pct - b.pct || b.done - a.done || String(a.key).localeCompare(String(b.key), undefined, { numeric: true }));
  return { hasReport: true, byAisle: out(aisles), byCounter: out(counters) };
}

/**
 * Bins whose last count on a list did not come out clean, biggest miss first -
 * what "Fill from: bins that differed last time" offers.
 */
export function differedBins(sessionId, { aisle = '', limit = 50 } = {}) {
  const id = Number(sessionId);
  if (!hasReportOn(id)) return { bins: [], found: 0, note: 'there is no inventory report on this count, so nothing differs' };
  const waiting = new Set(db.prepare("SELECT bin FROM recounts WHERE session_id = ? AND reason = 'CYCLE' AND status != 'done'").all(id).map((r) => r.bin));
  const seen = new Set();
  const out = [];
  for (const b of listsOf(id, 120)) {
    for (const [bin, v] of listVerdicts(id, b.id).verdicts) {
      if (seen.has(bin)) continue;                       // the newest count of a bin is the one that says
      seen.add(bin);
      if (!v.clean && !waiting.has(bin) && (!aisle || String(v.aisle).toUpperCase() === String(aisle).trim().toUpperCase())) out.push({ bin, score: v.score });
    }
  }
  out.sort((a, b) => b.score - a.score || a.bin.localeCompare(b.bin));
  return { bins: out.slice(0, Math.max(1, Math.min(5000, Number(limit) || 50))).map((x) => x.bin), found: out.length };
}

/* ------------------------------------------------------------ a bin's history */

/** Every time a bin was on a list of this program, newest first, with what was found. */
export function binHistory(sessionId, bin) {
  const id = Number(sessionId);
  const code = String(bin || '').trim().toUpperCase();
  if (!code) throw Object.assign(new Error('which bin?'), { status: 400 });
  const loc = db.prepare('SELECT code, aisle, level, description FROM locations WHERE session_id = ? AND code = ?').get(id, code);
  const tasks = db.prepare(
    `SELECT r.id, r.batch_id, r.status, r.done_at, r.created_at, r.done_by_team, r.team, b.name, b.due_date
       FROM recounts r LEFT JOIN cycle_batches b ON b.id = r.batch_id
      WHERE r.session_id = ? AND r.bin = ? AND r.reason = 'CYCLE' ORDER BY r.id DESC`).all(id, code);
  const names = new Map(db.prepare('SELECT badge, name FROM employees').all().map((e) => [e.badge, e.name]));
  const who = (t) => (names.has(t) ? `${names.get(t)} (${t})` : t || '');
  const hasReport = hasReportOn(id);
  const visits = [];
  for (const t of tasks) {
    const res = t.batch_id ? listResults(id, t.batch_id) : null;
    const rows = res ? res.rows.filter((r) => r.bin === code && (!r.at || r.at >= (t.created_at || ''))) : [];
    const v = res ? verdictsOf(res).get(code) : null;
    visits.push({
      list: t.name || '', listId: t.batch_id, date: t.due_date || String(t.created_at || '').slice(0, 10),
      status: t.status, by: who(t.done_by_team || t.team), doneAt: t.done_at || null,
      verdict: t.status !== 'done' ? 'not counted yet' : !hasReport ? 'counted' : v && v.clean ? 'matched' : 'differed',
      lines: rows.map((r) => ({ pallet: r.pallet, qty: r.qty, expected: r.expected ?? null, difference: r.difference ?? null, note: r.note || '', at: r.at || '' })),
    });
  }
  // what the report says is in it now
  const onReport = hasReport ? db.prepare('SELECT pallet_id, sku, description, expected_qty FROM pallets WHERE session_id = ? AND expected_location = ? ORDER BY pallet_id').all(id, code) : [];
  return { bin: code, known: !!loc, aisle: loc?.aisle || '', level: loc?.level || '', description: loc?.description || '', hasReport, onReport, visits };
}

/* ------------------------------------------------------------ the list on paper */

/** The list in the order the gun walks it, with lines to write on. */
export function walkSheet(sessionId, batchId) {
  const id = Number(sessionId);
  const s = getSession(id);
  const b = db.prepare('SELECT * FROM cycle_batches WHERE id = ? AND session_id = ?').get(Number(batchId), id);
  if (!s || !b) return '<!doctype html><title>No list</title><p>No such list.';
  const names = new Map(db.prepare('SELECT badge, name FROM employees').all().map((e) => [e.badge, e.name]));
  const rows = db.prepare(
    `SELECT r.bin, r.status, r.for_team, l.aisle, l.level, l.description
       FROM recounts r LEFT JOIN locations l ON l.session_id = r.session_id AND l.code = r.bin
      WHERE r.batch_id = ? ORDER BY r.id`).all(b.id);
  const open = rows.filter((r) => r.status !== 'done');
  const done = rows.length - open.length;
  const blank = '<tr class="ln"><td></td><td></td><td></td><td></td></tr>';
  const body = open.map((r, i) => `
  <tbody class="bin">
    <tr class="hd"><td class="n">${i + 1}</td><td colspan="2"><b class="code">${esc(r.bin)}</b> <span class="muted">${esc([r.aisle && `aisle ${r.aisle}`, r.level && `level ${r.level}`].filter(Boolean).join(' · '))}${r.description ? ' — ' + esc(r.description) : ''}</span>${r.for_team ? ` <span class="for">for ${esc(names.get(r.for_team) || r.for_team)}</span>` : ''}</td><td class="box">☐ empty</td></tr>
    <tr class="cols"><td></td><td>Pallet ID</td><td>Quantity</td><td>Lot / expiry · note</td></tr>
    ${blank}${blank}${blank}
  </tbody>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Walk sheet — ${esc(b.name)}</title>
<style>
  @page { size: letter portrait; margin: 11mm; }
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #000; background: #fff; margin: 0; padding: 10px; font-size: 10pt; }
  h1 { font-size: 15pt; margin: 0; } .sub { font-size: 9pt; color: #333; margin: 2px 0 10px; }
  table { width: 100%; border-collapse: collapse; }
  tbody.bin { break-inside: avoid; }
  tr.hd td { border-top: 2px solid #000; padding: 6px 4px 2px; }
  td.n { width: 26px; font-weight: 700; } .code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12.5pt; }
  td.box { width: 70px; text-align: right; white-space: nowrap; }
  tr.cols td { font-size: 8pt; color: #555; padding: 0 4px; }
  tr.ln td { border-bottom: 1px solid #999; height: 22px; }
  tr.ln td:first-child, tr.cols td:first-child { border: 0; }
  td:nth-child(2) { width: 34%; } td:nth-child(3) { width: 16%; }
  .muted { color: #555; font-size: 9pt; } .for { font-size: 8.5pt; border: 1px solid #000; padding: 0 4px; border-radius: 3px; }
  .sign { margin-top: 16px; font-size: 9.5pt; } .sign span { display: inline-block; width: 180px; border-bottom: 1px solid #000; margin: 0 14px 0 4px; }
  .noprint { margin-bottom: 8px; padding: 6px 14px; font-weight: 700; }
  @media print { .noprint { display: none; } }
</style></head><body>
<h1>Walk sheet — ${esc(b.name)}</h1>
<div class="sub">${esc(s.name)} · sent ${esc(b.due_date)} · ${open.length} bin${open.length === 1 ? '' : 's'} to count${done ? ` (${done} already counted, left off)` : ''} · in the order the gun walks them · printed ${esc(new Date().toLocaleString())}</div>
<button class="noprint" onclick="window.print()">Print</button>
${open.length ? `<table>${body}</table>` : '<p>Every bin on this list has been counted.</p>'}
<div class="sign">Counted by<span></span> Date<span></span></div>
</body></html>`;
}

/* ------------------------------------------------------------ the schedule */

const DEFAULT_SCHEDULE = {
  on: false,            // make a list by itself each morning
  days: [1, 2, 3, 4, 5],// the weekdays it runs (0 Sunday)
  hour: 6,              // from this hour, site time
  stale: 30,            // bins not counted in this many days ...
  limit: 40,            // ... this many of them
  differ: 0,            // and this many of the bins that differed last time, first
  aisle: '',            // one aisle, or all
  send: false,          // straight to the scanners, or left in the box for the office
  team: '',             // for one person, or anyone
  notify: false,        // Teams when a list is finished
  below: 0,             // ... and warn when it came out under this accuracy (%)
};

export function cycleSchedule(sessionId) {
  const s = getSession(Number(sessionId));
  if (!s) throw Object.assign(new Error('session not found'), { status: 404 });
  let saved = {};
  try { saved = JSON.parse(s.cycle_schedule || '{}') || {}; } catch { saved = {}; }
  // an older schedule (the batches of old) is not this one
  if (saved.strategy || saved.every) saved = {};
  return { ...DEFAULT_SCHEDULE, ...saved };
}

export function saveCycleSchedule(sessionId, body = {}) {
  const id = Number(sessionId);
  const s = getSession(id);
  if (!s) throw Object.assign(new Error('session not found'), { status: 404 });
  if ((s.mode || 'full') !== 'cycle') throw Object.assign(new Error('a schedule is for a cycle count'), { status: 400 });
  const was = cycleSchedule(id);
  const n = (v, lo, hi, d) => (v == null || v === '' ? d : Math.max(lo, Math.min(hi, Math.round(Number(v)) || 0)));
  const next = {
    ...was,
    on: body.on != null ? !!body.on : was.on,
    days: Array.isArray(body.days) ? [...new Set(body.days.map(Number).filter((d) => d >= 0 && d <= 6))].sort() : was.days,
    hour: n(body.hour, 0, 23, was.hour),
    stale: n(body.stale, 0, 3650, was.stale),
    limit: n(body.limit, 0, 5000, was.limit),
    differ: n(body.differ, 0, 5000, was.differ),
    aisle: body.aisle != null ? String(body.aisle).trim().toUpperCase().slice(0, 12) : was.aisle,
    send: body.send != null ? !!body.send : was.send,
    team: body.team != null ? String(body.team).trim().toUpperCase().slice(0, 20) : was.team,
    notify: body.notify != null ? !!body.notify : was.notify,
    below: n(body.below, 0, 100, was.below),
  };
  if (next.on && !next.days.length) throw Object.assign(new Error('pick at least one day for the list to be made'), { status: 400 });
  if (next.on && !next.limit && !next.differ) throw Object.assign(new Error('the list needs some bins - how many not counted lately, or how many that differed'), { status: 400 });
  db.prepare('UPDATE sessions SET cycle_schedule = ? WHERE id = ?').run(JSON.stringify(next), id);
  return next;
}

/** The bins the schedule would put on today's list: the ones that differed first, then the stale ones. */
export function scheduledBins(sessionId, sch = cycleSchedule(sessionId)) {
  const id = Number(sessionId);
  const out = [];
  if (sch.differ) out.push(...differedBins(id, { aisle: sch.aisle, limit: sch.differ }).bins);
  if (sch.limit) {
    const stale = suggestBins(id, { by: 'stale', days: sch.stale, limit: sch.limit + out.length, aisle: sch.aisle }).bins;
    for (const b of stale) { if (out.length >= sch.differ + sch.limit) break; if (!out.includes(b)) out.push(b); }
  }
  return out;
}

/* Kept in the schedule: the day it last ran, and a list it left for the office */
function stamp(id, patch) {
  const s = getSession(id);
  let cur = {};
  try { cur = JSON.parse(s.cycle_schedule || '{}') || {}; } catch { cur = {}; }
  db.prepare('UPDATE sessions SET cycle_schedule = ? WHERE id = ?').run(JSON.stringify({ ...cur, ...patch }), id);
}

/**
 * Run the schedule for one program, if today is one of its days, the hour has
 * come, and it has not run today. `force` runs it now whatever the clock says.
 */
export function runSchedule(sessionId, { force = false, today = localDate(), hour = localHour(), weekday = new Date(`${localDate()}T12:00:00`).getDay() } = {}) {
  const id = Number(sessionId);
  const s = getSession(id);
  if (!s || s.status !== 'open' || (s.mode || 'full') !== 'cycle') return { ran: false, why: 'not an open cycle count' };
  const sch = cycleSchedule(id);
  if (!force) {
    if (!sch.on) return { ran: false, why: 'off' };
    if (sch.lastRun === today) return { ran: false, why: 'ran today already' };
    if (!sch.days.includes(weekday)) return { ran: false, why: 'not one of its days' };
    if (hour < sch.hour) return { ran: false, why: 'too early' };
  }
  const bins = scheduledBins(id, sch);
  if (!bins.length) { stamp(id, { lastRun: today, draft: null }); return { ran: true, bins: 0, why: 'no bins due' }; }
  if (sch.send) {
    const made = createList(id, { bins, team: sch.team || undefined, keepOrder: sch.differ > 0, name: '' });
    stamp(id, { lastRun: today, draft: null });
    return { ran: true, sent: true, bins: made.created, batch: made.batch };
  }
  stamp(id, { lastRun: today, draft: { date: today, bins } });
  return { ran: true, sent: false, bins: bins.length, draft: bins };
}

/** The list the schedule left for the office today, if it is still there. */
export function scheduleDraft(sessionId) {
  const sch = cycleSchedule(sessionId);
  return sch.draft && sch.draft.date === localDate() && sch.draft.bins?.length ? sch.draft : null;
}
export const dropDraft = (sessionId) => stamp(Number(sessionId), { draft: null });

/* ------------------------------------------------------------ Teams */

/**
 * Lists finished since the last look: a Teams message for each, on programs
 * that ask for one, warning when it came out under the accuracy asked for.
 */
export async function notifyFinished({ dashboard = '' } = {}) {
  const sent = [];
  const cfg = teamsConfig();
  for (const s of db.prepare("SELECT id, name FROM sessions WHERE mode = 'cycle' AND status = 'open'").all()) {
    const sch = cycleSchedule(s.id);
    if (!sch.notify) continue;
    const lists = db.prepare(
      `SELECT b.id, b.name, b.due_date,
              (SELECT COUNT(*) FROM recounts r WHERE r.batch_id = b.id) AS bins,
              (SELECT COUNT(*) FROM recounts r WHERE r.batch_id = b.id AND r.status = 'done') AS done
         FROM cycle_batches b WHERE b.session_id = ? AND b.strategy = 'list' AND b.notified_at IS NULL`).all(s.id)
      .filter((b) => b.bins > 0 && b.done === b.bins);
    for (const b of lists) {
      const v = [...listVerdicts(s.id, b.id).verdicts.values()];
      const clean = v.filter((x) => x.clean).length;
      const p = hasReportOn(s.id) && v.length ? pct(clean, v.length) : null;
      const low = p != null && sch.below && p < sch.below;
      const card = noticeCard({
        title: low ? `Cycle count list finished — ${p}% matched, under ${sch.below}%` : 'Cycle count list finished',
        subtitle: `${b.name} · ${s.name}`,
        tone: low ? 'Warning' : 'Good',
        facts: [['Bins', String(b.bins)], ...(p != null ? [['Matched the report', `${clean} of ${v.length} (${p}%)`]] : []), ['Sent', b.due_date]],
        site: s.name,
        dashboard: dashboard ? dashboard.replace(/\/admin$/, '/cycle#results') : '',
      });
      // marked first: a Teams outage must not send it twice, and the dashboard has it anyway
      db.prepare('UPDATE cycle_batches SET notified_at = ? WHERE id = ?').run(now(), b.id);
      const r = cfg.on ? await postToTeams(card) : { sent: false, why: 'the Teams channel is off' };
      sent.push({ session: s.id, list: b.id, low, pct: p, ...r });
    }
  }
  return sent;
}

/** Once a minute: the schedules that are due, then the lists that finished. */
export async function cycleTick({ dashboard = '' } = {}) {
  const ran = [];
  for (const s of db.prepare("SELECT id FROM sessions WHERE mode = 'cycle' AND status = 'open' AND cycle_schedule IS NOT NULL").all()) {
    try { const r = runSchedule(s.id); if (r.ran) ran.push({ session: s.id, ...r }); }
    catch (err) { console.warn(`[cycle] schedule for count ${s.id} failed:`, err.message); }
  }
  const told = await notifyFinished({ dashboard }).catch((err) => { console.warn('[cycle] could not tell Teams:', err.message); return []; });
  return { ran, told };
}
