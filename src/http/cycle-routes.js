import { STRATEGIES, binList, createList, createTeamLists, deleteBatch, editList, generateBatch, listBatches, listResults, previewBatch, sendAgain, setSeparateLists, splitList, suggestBins, undoEdit } from '../routes/cycles.js';
import { accuracyBreakdown, accuracyTrend, binHistory, cycleSchedule, dropDraft, lastCounts, repeatBins, resultsCsv, runSchedule, saveCycleSchedule, scheduleDraft, scheduledBins, sendWeekly, walkSheet, weeklySummary } from '../routes/cycle-more.js';
import { allowed } from '../routes/access.js';
import { listCycleTeams, addCycleTeam, removeCycleTeam, addMember, removeMember, setLead, teamOfBadge, teamLabel } from '../routes/cycle-teams.js';
import { audit } from '../routes/admin-ops.js';
import { db, getSession } from '../db.js';
import { localDate, localHour, siteTimezone } from '../util/localtime.js';
import { refreshAdjustments } from '../routes/adjustments.js';
import { toCsv } from '../util/csv.js';
import { send, sendJson, sendCsv, readJson, httpError } from './respond.js';

/*
 * Cycle counts, the office's side: the lists sent out, what each found, how
 * accurate they come out, the daily list and the weekly summary.
 *
 * Each route answers and returns; a request none of them knows falls through
 * to the next module (the server checks res.headersSent).
 */
export async function cycleRoutes(c) {
  const { req, res, url, p, method, actor, whoNow, origin, handleAdmin } = c;
  let m;
  // --- cycle counting
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/batches$/)) && method === 'GET') {
    return sendJson(req, res, 200, {
      batches: listBatches(m[1]),
      strategies: { ...STRATEGIES, list: 'A list of bins' },
      bins: db.prepare('SELECT COUNT(*) n FROM locations WHERE session_id = ?').get(Number(m[1])).n,
      pallets: db.prepare('SELECT COUNT(*) n FROM pallets WHERE session_id = ?').get(Number(m[1])).n,
      siteDate: localDate(), siteTimezone: siteTimezone(), siteHour: localHour(),
      separate: !!(db.prepare('SELECT cycle_separate FROM sessions WHERE id = ?').get(Number(m[1])) || {}).cycle_separate,
      teamOf: teamOfBadge(m[1]),
    });
  }
  /* --- teams for a cycle count: team numbers and who is on each */
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/teams$/)) && method === 'GET') {
    return sendJson(req, res, 200, listCycleTeams(m[1]));
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/teams$/)) && method === 'POST') {
    const body = await readJson(req);
    const r = addCycleTeam(m[1], body.number);
    audit(actor, 'added a cycle count team', `team ${r.number}`, m[1]);
    return sendJson(req, res, 200, r);
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/teams\/(\d+)$/)) && method === 'DELETE') {
    const r = removeCycleTeam(m[1], m[2]);
    audit(actor, 'removed a cycle count team', `team ${r.number} (${r.members} on it)`, m[1]);
    return sendJson(req, res, 200, r);
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/teams\/(\d+)$/)) && method === 'POST') {
    const body = await readJson(req);
    const r = setLead(m[1], m[2], body.lead);
    audit(actor, 'changed who signs in for a cycle count team', `team ${r.number}: ${teamLabel(r.lead)}`, m[1]);
    return sendJson(req, res, 200, r);
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/teams\/(\d+)\/members$/)) && method === 'POST') {
    const body = await readJson(req);
    const r = addMember(m[1], m[2], body.badge);
    audit(actor, 'added a person to a cycle count team', `${teamLabel(r.badge)} to team ${r.number}${r.movedFrom ? ` (moved from team ${r.movedFrom})` : ''}`, m[1]);
    return sendJson(req, res, 200, r);
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/teams\/(\d+)\/members\/([^/]+)$/)) && method === 'DELETE') {
    const r = removeMember(m[1], m[2], decodeURIComponent(m[3]));
    audit(actor, 'took a person off a cycle count team', `${teamLabel(r.badge)} off team ${r.number}`, m[1]);
    return sendJson(req, res, 200, r);
  }
  // one list per upload (a list per team), or one list a day
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/separate$/)) && method === 'POST') {
    const body = await readJson(req);
    const r = setSeparateLists(m[1], !!body.on);
    audit(actor, r.separate ? 'kept each cycle count upload as its own list' : 'went back to one cycle count list a day', '', m[1]);
    return sendJson(req, res, 200, r);
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/bins$/)) && method === 'GET') {
    const q = Object.fromEntries(url.searchParams);
    const list = binList(m[1], q);
    if (q.format === 'csv') {
      return sendCsv(req, res, `${list.face || 'all'}-bins-session-${m[1]}.csv`, toCsv(list.bins.map((b) => ({
        Bin: b.code, Zone: b.zone, Aisle: b.aisle, Level: b.level, Face: b.face ? b.face[0].toUpperCase() + b.face.slice(1) : '',
        'Last counted': b.last_counted ? b.last_counted.slice(0, 10) : 'never', 'Cycle task open': b.open_task ? 'Yes' : 'No',
      })), ['Bin', 'Zone', 'Aisle', 'Level', 'Face', 'Last counted', 'Cycle task open']));
    }
    return sendJson(req, res, 200, list);
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/preview$/)) && method === 'POST') {
    const body = await readJson(req);
    return sendJson(req, res, 200, previewBatch(m[1], body));
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/batches$/)) && method === 'POST') {
    const body = await readJson(req);
    const made = generateBatch(m[1], body);
    audit(actor, 'generated a cycle batch', `${made.created} bins, ${body.strategy || 'oldest'}, due ${made.batch.due_date}`, m[1]);
    return sendJson(req, res, 200, made);
  }
  /* A cycle count is a list of bins an admin sends out: typed, pasted, or a file */
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/lists$/)) && method === 'POST') {
    const body = await readJson(req);
    /* one upload shared between teams: a list each */
    if (Array.isArray(body.shares)) {
      const made = createTeamLists(m[1], body);
      audit(actor, 'sent out a cycle count list', `shared between ${made.lists.length} teams: ${made.lists.map((l) => `Team ${l.team} ${l.created} bins`).join(', ')}`, m[1]);
      return sendJson(req, res, 200, made);
    }
    const made = createList(m[1], body);
    if (made.preview) return sendJson(req, res, 200, made);       // a look before it goes out: nothing written
    audit(actor, made.merged ? 'added bins to the day\'s cycle count list' : 'sent out a cycle count list', `${made.batch.name}: ${made.created} bins${made.added ? `, ${made.added} new to the bin list` : ''}${made.skipped.length ? `, ${made.skipped.length} already on another list` : ''}${body.team ? ` for ${String(body.team).trim().toUpperCase()}` : ''}`, m[1]);
    return sendJson(req, res, 200, made);
  }
  // a list out again: every bin on it, or only the ones that did not come out clean
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/batches\/(\d+)\/again$/)) && method === 'POST') {
    const body = await readJson(req);
    const made = sendAgain(m[1], m[2], { only: body.only === 'differ' ? 'differ' : 'all', team: body.team || '' });
    audit(actor, 'sent a cycle count list out again', `${made.batch.name}: ${made.created} bins`, m[1]);
    return sendJson(req, res, 200, made);
  }
  // bins to fill a new list from: counted longest ago, or the last differences
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/suggest$/)) && method === 'GET') {
    const q = url.searchParams;
    return sendJson(req, res, 200, suggestBins(m[1], { by: q.get('by') || 'stale', days: q.get('days'), limit: q.get('limit'), aisle: q.get('aisle') || '' }));
  }
  // how accurate the lists came out, list by list
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/accuracy$/)) && method === 'GET') {
    return sendJson(req, res, 200, { ...accuracyTrend(m[1], { limit: url.searchParams.get('limit') }), breakdown: accuracyBreakdown(m[1]) });
  }
  // bins that missed on their last two lists in a row
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/repeats$/)) && method === 'GET') {
    return sendJson(req, res, 200, repeatBins(m[1], { aisle: url.searchParams.get('aisle') || '' }));
  }
  // the week's summary: what Teams gets, and send it now
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/weekly$/)) && method === 'GET') {
    return sendJson(req, res, 200, weeklySummary(m[1]));
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/weekly$/)) && method === 'POST') {
    const r = await sendWeekly(m[1], { dashboard: origin ? `${origin}/admin` : '' });
    audit(actor, 'sent the week\'s cycle count summary to Teams', r.sent ? 'sent' : `not sent: ${r.why}`, m[1]);
    return sendJson(req, res, 200, r);
  }
  // a bin's history: every time it was on a list, and what was found
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/history$/)) && method === 'GET') {
    return sendJson(req, res, 200, binHistory(m[1], url.searchParams.get('bin')));
  }
  // the day's list on paper, in walk order
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/print\/cycle-list\/(\d+)$/)) && method === 'GET') {
    return send(req, res, 200, walkSheet(m[1], m[2], { office: url.searchParams.get('office') === '1' }), { 'content-type': 'text/html; charset=utf-8' });
  }
  // share a list out between several counters, or share out what is left
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/batches\/(\d+)\/split$/)) && method === 'POST') {
    const body = await readJson(req);
    const r = splitList(m[1], m[2], { counters: body.counters, preview: !!body.preview });
    if (!r.preview) audit(actor, 'shared a cycle count list between counters', `${r.batch.name}: ${r.shares.map((x) => `${x.badge} ${x.aisles} (${x.bins})`).join(', ')}`, m[1]);
    return sendJson(req, res, 200, r);
  }
  // undo the last Edit on a list
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/batches\/(\d+)\/undo$/)) && method === 'POST') {
    const r = undoEdit(m[1], m[2]);
    audit(actor, 'undid a change to a cycle count list', `${r.batch.name}: ${r.back} bins back on, ${r.off} off`, m[1]);
    return sendJson(req, res, 200, r);
  }
  // the daily list, made by itself
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/schedule$/)) && method === 'GET') {
    const sch = cycleSchedule(m[1]);
    return sendJson(req, res, 200, { schedule: sch, preview: scheduledBins(m[1], sch).length, draft: scheduleDraft(m[1]) });
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/schedule$/)) && method === 'POST') {
    const sch = saveCycleSchedule(m[1], await readJson(req));
    audit(actor, 'changed the daily cycle count list', sch.on ? `${sch.differ ? `${sch.differ} that differed, ` : ''}${sch.limit} not counted in ${sch.stale} days, from ${sch.hour}:00, ${sch.send ? 'sent' : 'left to check'}` : 'off', m[1]);
    return sendJson(req, res, 200, { schedule: sch, preview: scheduledBins(m[1], sch).length });
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/schedule\/run$/)) && method === 'POST') {
    const r = runSchedule(m[1], { force: true });
    audit(actor, 'made today\'s cycle count list now', `${r.bins || 0} bins${r.sent ? ', sent' : ''}`, m[1]);
    return sendJson(req, res, 200, r);
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/schedule\/draft$/)) && method === 'DELETE') {
    dropDraft(m[1]);
    return sendJson(req, res, 200, { ok: true });
  }
  // a program's differences go to Inventory Control's Adjustments, for approval
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/adjustments$/)) && method === 'POST') {
    if (!allowed(whoNow, 'approve')) throw httpError(403, 'this login may not approve adjustments');
    const s = getSession(m[1]);
    if (!s || (s.mode || 'full') !== 'cycle') throw httpError(400, 'a cycle count program');
    db.prepare('UPDATE sessions SET require_approval = 1 WHERE id = ?').run(s.id);
    audit(actor, 'sent the cycle count differences to Adjustments for approval', '', m[1]);
    return sendJson(req, res, 200, { on: true });
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/batches\/(\d+)\/results(\.csv)?$/)) && method === 'GET') {
    const r = listResults(m[1], m[2]);
    // with approvals on for the program, each difference is an adjustment on Inventory Control: where it stands
    const sess = getSession(m[1]);
    r.adjust = { on: !!(sess && sess.require_approval), mayApprove: allowed(whoNow, 'approve') };
    if (r.adjust.on) {
      refreshAdjustments(m[1]);
      const st = new Map(db.prepare('SELECT pallet_id, status FROM adjustments WHERE session_id = ?').all(Number(m[1])).map((a) => [a.pallet_id, a.status]));
      for (const x of r.rows) if (x.difference) x.adjustment = st.get(x.pallet) || '';
    }
    if (!m[3]) return sendJson(req, res, 200, r);
    const { file, csv } = resultsCsv(m[1], m[2], r);
    return sendCsv(req, res, file, csv);
  }
  // a list that is out already: its name, who it is for, bins on and off
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/batches\/(\d+)$/)) && method === 'POST') {
    const body = await readJson(req);
    const r = editList(m[1], m[2], body);
    audit(actor, 'changed a cycle count list', `${r.batch.name}: ${[r.added ? `${r.added} bins on` : '', r.removed ? `${r.removed} off` : '', r.removedCounted && r.removedCounted.length ? `${r.removedCounted.length} of them counted (${r.voidedLines} lines voided: ${r.removedCounted.slice(0, 10).join(', ')})` : '', body.name != null ? 'renamed' : '', body.team != null ? `for ${String(body.team).trim().toUpperCase() || 'anyone'}` : ''].filter(Boolean).join(', ') || 'no change'}`, m[1]);
    return sendJson(req, res, 200, r);
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/batches\/(\d+)$/)) && method === 'DELETE') {
    audit(actor, 'removed a cycle count list', `list ${m[2]}`, m[1]);
    return sendJson(req, res, 200, { deleted: deleteBatch(m[1], m[2]) });
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/cycle\/open$/)) && method === 'GET') {
    const rows = db.prepare(
      `SELECT r.id, r.bin, r.team, r.status, r.detail, r.batch_id, b.due_date, b.name AS batch,
              l.aisle, l.level, COALESCE(l.zone, '') AS zone
         FROM recounts r
         LEFT JOIN cycle_batches b ON b.id = r.batch_id
         LEFT JOIN locations l ON l.session_id = r.session_id AND l.code = r.bin
        WHERE r.session_id = ? AND r.reason = 'CYCLE' AND r.status != 'done'
        ORDER BY b.due_date, r.bin LIMIT 500`).all(Number(m[1]));
    // the office sees what the bin held last time; the gun never does
    const last = lastCounts(m[1], rows.map((r) => r.bin));
    const teamNo = teamOfBadge(m[1]);
    for (const r of rows) { r.last = last.get(r.bin) || null; r.teamNo = teamNo[r.team] || ''; }
    return sendJson(req, res, 200, rows);
  }

}
