import { addMissing, closeMissing, deleteMissing, foundByHand, importMissing, listMissing, markFound } from '../routes/missing.js';
import { audit } from '../routes/admin-ops.js';
import { binList } from '../routes/cycles.js';
import { buildMoves, clearOpenMoves, finishMove, importMoves, listMoves, referenceSession } from '../routes/moves.js';
import { db, getSession } from '../db.js';
import { localDate } from '../util/localtime.js';
import { makeTicket, ticketCookie } from '../routes/pallet-proxy.js';
import { palletSystem, probePalletSystem, savePalletSystem } from '../routes/pallet-system.js';
import { toCsv } from '../util/csv.js';
import { sendJson, sendCsv, readBody, readJson, httpError } from './respond.js';
import { mondayNudge } from '../routes/monday.js';

/*
 * The warehouse jobs that are not a count: Not in Location (the pallets the
 * system has lost), the pallet system behind the desks, and pallets to move back.
 *
 * Each route answers and returns; a request none of them knows falls through
 * to the next module (the server checks res.headersSent).
 */
export async function warehouseRoutes(c) {
  const { req, res, url, p, method, actor, whoNow, origin, handleAdmin } = c;
  let m;
  // --- Not in Location: pallets the system has lost track of
  if (p === '/api/admin/missing' && method === 'GET') return sendJson(req, res, 200, listMissing({ status: url.searchParams.get('status') || '' }));
  if (p === '/api/admin/missing' && method === 'POST') {
    const out = addMissing(await readJson(req));
    audit(actor, 'added a pallet to Not in Location', '', null);
    mondayNudge();
    return sendJson(req, res, 200, out);
  }
  if (p === '/api/admin/missing/import' && method === 'POST') {
    const out = importMissing(await readBody(req), { label: url.searchParams.get('name') || '' });
    audit(actor, 'uploaded a Not in Location list', `${out.added} added, ${out.updated} updated (${out.batch})`);
    mondayNudge();
    return sendJson(req, res, 200, out);
  }
  if (p === '/api/admin/missing.csv' && method === 'GET') {
    const rows = listMissing().rows.map((r) => ({
      Pallet: r.pallet_id, Item: r.sku || '', Description: r.description || '', Qty: r.qty ?? '', UOM: r.uom || '', Lot: r.lot || '',
      'Last known location': r.last_location || '', Note: r.note || '', Status: r.status === 'found' ? 'Found' : r.status === 'closed' ? 'Closed' : 'Missing',
      'Found in': r.found_bin || '', 'Found by': r.found_team ? `team ${r.found_team}` : r.found_device || '', 'Found at': r.found_at || '', How: r.found_how || '',
      'Closed by': r.closed_by || '', Outcome: r.outcome || '', Uploaded: r.created_at, Batch: r.batch || '',
    }));
    return sendCsv(req, res, `not-in-location-${localDate()}.csv`, toCsv(rows, ['Pallet', 'Item', 'Description', 'Qty', 'UOM', 'Lot', 'Last known location', 'Note', 'Status', 'Found in', 'Found by', 'Found at', 'How', 'Closed by', 'Outcome', 'Uploaded', 'Batch']));
  }
  if ((m = p.match(/^\/api\/admin\/missing\/(\d+)\/found$/)) && method === 'POST') {
    const body = await readJson(req);
    const r = foundByHand(m[1], { bin: body.bin, by: actor });
    audit(actor, 'marked a Not in Location pallet found', `${r.pallet_id}${r.found_bin ? ' in ' + r.found_bin : ''}`);
    mondayNudge();
    return sendJson(req, res, 200, r);
  }
  if ((m = p.match(/^\/api\/admin\/missing\/(\d+)\/close$/)) && method === 'POST') {
    const body = await readJson(req);
    const r = closeMissing(m[1], { by: actor, outcome: body.outcome, reopen: !!body.reopen });
    audit(actor, body.reopen ? 'put a pallet back on Not in Location' : 'closed a Not in Location pallet', `${r.pallet_id}${r.outcome ? ': ' + r.outcome : ''}`);
    mondayNudge();
    return sendJson(req, res, 200, r);
  }
  if ((m = p.match(/^\/api\/admin\/missing\/(\d+)$/)) && method === 'DELETE') {
    return sendJson(req, res, 200, { deleted: deleteMissing(m[1]) });
  }

  // --- Front bins: a job on the warehouse, not on a count. The site's bin list
  //     is the newest real count's; the page never asks which.
  /* The pallet system's own web UI, framed under the move desk on Front bins.
     Its address is a site setting; the office side alone sees it. */
  if (p === '/api/admin/pallet-system' && method === 'GET') return sendJson(req, res, 200, palletSystem());
  if (p === '/api/admin/pallet-system' && method === 'POST') {
    const body = await readJson(req);
    const saved = savePalletSystem(body);
    audit(actor, saved.url ? 'set the pallet system address' : 'cleared the pallet system address', saved.url ? `${saved.url} (opens in its own ${saved.mode})` : '');
    return sendJson(req, res, 200, saved);
  }
  // the office's ticket to see the pallet system through this app (any signed-in login: the desks are theirs)
  if (p === '/api/admin/pallet-system/ticket' && method === 'POST') {
    const t = makeTicket(actor);
    res.setHeader('set-cookie', ticketCookie(t.ticket, t.maxAge, String(req.headers['x-forwarded-proto'] || '').split(',')[0] === 'https'));
    return sendJson(req, res, 200, { ok: true, until: new Date(Date.now() + t.maxAge * 1000).toISOString() });
  }
  // what the system's own headers say about framing and signing in
  if (p === '/api/admin/pallet-system/check' && method === 'POST') {
    const body = await readJson(req);
    return sendJson(req, res, 200, await probePalletSystem(body.url || palletSystem().url));
  }
  if (p.startsWith('/api/admin/front/')) {
    const ref = referenceSession();
    const sub = p.slice('/api/admin/front/'.length);
    if (sub === 'status' && method === 'GET') {
      return sendJson(req, res, 200, ref
        ? { ready: true, binList: { from: ref.name, sessionId: ref.id, bins: db.prepare('SELECT COUNT(*) n FROM locations WHERE session_id = ?').get(ref.id).n, pallets: db.prepare('SELECT COUNT(*) n FROM pallets WHERE session_id = ?').get(ref.id).n } }
        : { ready: false, why: 'no bin list yet - upload one under Settings → Lists & racking (or create a count and upload its bins)' });
    }
    if (!ref) throw httpError(409, 'no bin list yet - upload one under Settings → Lists & racking first');
    // the same routes as a count's, on the site's list
    url.pathname = `/api/admin/sessions/${ref.id}/${sub === 'bins' ? 'cycle/bins' : sub}`;
    return handleAdmin(req, res, url, null);
  }

  // --- pallets to move back
  /* A move finished from the office's desk rather than a gun: the person at the
     desk did it in the pallet system and ticks it off here. */
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/moves\/(\d+)\/(done|skip)$/)) && method === 'POST') {
    const body = await readJson(req);
    const out = finishMove(m[1], m[2], { team: 'desk', deviceId: actor, actualBin: body.actualBin, status: m[3] === 'skip' ? 'skipped' : 'done', reason: body.reason });
    if (!out.already && out.move.status === 'done' && markFound(out.move.pallet_id, { bin: out.move.actual_bin, team: 'desk', device: actor, sessionId: m[1], how: 'moved', owner: (getSession(m[1]) || {}).practice_owner || null })) mondayNudge();
    audit(actor, m[3] === 'skip' ? 'skipped a move from the desk' : 'finished a move from the desk', `${out.move.pallet_id} ${out.move.from_bin} → ${out.move.actual_bin || out.move.to_bin}`, m[1]);
    return sendJson(req, res, 200, out);
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/moves$/)) && method === 'GET') {
    return sendJson(req, res, 200, listMoves(m[1], { status: url.searchParams.get('status') || '', aisle: url.searchParams.get('aisle') || '' }));
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/moves\.csv$/)) && method === 'GET') {
    const rows = listMoves(m[1]).moves.map((r) => ({
      Pallet: r.pallet_id, 'From bin': r.from_bin, 'To bin': r.to_bin, Aisle: r.aisle, Level: r.level,
      Status: r.status === 'done' ? 'Moved' : r.status === 'skipped' ? 'Skipped' : 'To move', 'Put in': r.actual_bin || '', Reason: r.reason || '',
      Team: r.team || '', Scanner: r.device_id || '', When: r.done_at || '', Source: r.source === 'upload' ? 'Uploaded' : 'From the report',
    }));
    return sendCsv(req, res, `moves-session-${m[1]}.csv`, toCsv(rows, ['Pallet', 'From bin', 'To bin', 'Aisle', 'Level', 'Status', 'Put in', 'Reason', 'Team', 'Scanner', 'When', 'Source']));
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/moves\/build$/)) && method === 'POST') {
    const body = await readJson(req);
    const out = buildMoves(m[1], body);
    audit(actor, 'built the move list from the report', `${out.added} pallets to move back${body.aisle ? ' in ' + body.aisle : ''}`, m[1]);
    return sendJson(req, res, 200, out);
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/moves\/import$/)) && method === 'POST') {
    const out = importMoves(m[1], await readBody(req), { replace: url.searchParams.get('replace') === '1' });
    audit(actor, 'uploaded a move list', `${out.added} pallets to move back`, m[1]);
    return sendJson(req, res, 200, out);
  }
  if ((m = p.match(/^\/api\/admin\/sessions\/(\d+)\/moves$/)) && method === 'DELETE') {
    const n = clearOpenMoves(m[1]);
    audit(actor, 'cleared the open moves', `${n} taken off the list`, m[1]);
    return sendJson(req, res, 200, { cleared: n });
  }
}
