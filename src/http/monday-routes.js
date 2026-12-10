import { audit } from '../routes/admin-ops.js';
import { JOBS, mondayConfig, mondayPublic, saveMondayConfig, stampAccount, whoAmI, boardInfo, ensureColumns, autoMap, pickFilled, listUsers, boardIdOf } from '../util/monday.js';
import { syncEmployees, pushPlan, pullTasks, testResult, crewDay, mondayTick, resetMondayClock } from '../routes/monday.js';
import { db } from '../db.js';
import { sendJson, readJson, httpError } from './respond.js';

/*
 * Settings → Connections → Monday.com: the token, a board for each job, and
 * the buttons that run a job now. Admin only (src/routes/access.js).
 */
/* a board's column titles, kept with the job so the card can name them without asking Monday */
const names = (columns) => Object.fromEntries(columns.map((x) => [x.id, x.title]));

export async function mondayRoutes(c) {
  const { req, res, p, method, actor } = c;
  if (!p.startsWith('/api/admin/monday')) return;
  let m;
  const fail = (r) => { throw httpError(r.retry ? 503 : 502, r.why || 'Monday did not answer'); };

  if (p === '/api/admin/monday' && method === 'GET') {
    const cycles = db.prepare("SELECT id, name FROM sessions WHERE mode = 'cycle' AND status = 'open' AND practice = 0 ORDER BY id DESC").all();
    return sendJson(req, res, 200, { ...mondayPublic(), jobsSpec: Object.fromEntries(Object.entries(JOBS).map(([k, j]) => [k, { label: j.label, cols: j.cols, reads: !!j.reads }])), cycles });
  }
  if (p === '/api/admin/monday' && method === 'POST') {
    const body = await readJson(req);
    const was = mondayConfig();
    const out = saveMondayConfig(body);
    const what = [];
    if (body.token !== undefined && String(body.token).trim()) what.push(String(body.token).trim() === 'clear' ? 'took the token off' : 'saved a token');
    for (const [k, j] of Object.entries(body.jobs || {})) {
      if (!JOBS[k]) continue;
      const on = out.jobs[k].on; const before = was.jobs[k].on;
      what.push(`${JOBS[k].label}${on !== before ? (on ? ' on' : ' off') : ''}${out.jobs[k].boardId ? ` (board ${out.jobs[k].boardId})` : ''}`);
    }
    audit(actor, 'changed the Monday.com connection', what.join(', ') || 'no change');
    return sendJson(req, res, 200, out);
  }
  // the token: whose it is, which account - the card's "Connected to …"
  if (p === '/api/admin/monday/check' && method === 'POST') {
    const body = await readJson(req);
    if (body.token !== undefined && String(body.token).trim()) saveMondayConfig({ token: body.token });
    if (!mondayConfig().configured) throw httpError(400, 'paste a Monday API token first');
    const r = await whoAmI();
    if (!r.ok) fail(r);
    stampAccount({ account: r.account, user: r.user, checkedAt: new Date().toISOString() });
    audit(actor, 'checked the Monday.com connection', `${r.account} as ${r.user}`);
    return sendJson(req, res, 200, mondayPublic());
  }
  if (p === '/api/admin/monday/users' && method === 'GET') {
    const r = await listUsers();
    if (!r.ok) fail(r);
    return sendJson(req, res, 200, { users: r.users });
  }
  // a board's columns, mapped to what a job fills; with ?job=, the mapping is saved
  if ((m = p.match(/^\/api\/admin\/monday\/boards\/([^/]+)$/)) && method === 'GET') {
    const id = boardIdOf(decodeURIComponent(m[1]));
    if (!id) throw httpError(400, 'paste the board\'s address or its number');
    const r = await boardInfo(id);
    if (!r.ok) fail(r);
    const job = c.url.searchParams.get('job');
    const out = { board: { id: r.board.id, name: r.board.name, columns: r.board.columns, groups: r.board.groups } };
    if (JOBS[job]) {
      const cur = mondayConfig().jobs[job];
      out.cols = await pickFilled(job, id, r.board.columns, autoMap(job, r.board.columns, cur.boardId === id ? cur.cols : {}));
      saveMondayConfig({ jobs: { [job]: { boardId: id, boardName: r.board.name, cols: out.cols, colNames: names(r.board.columns) } } });
      out.settings = mondayPublic();
    }
    return sendJson(req, res, 200, out);
  }
  // the columns a job uses that the board has not got: made, and mapped
  if ((m = p.match(/^\/api\/admin\/monday\/boards\/([^/]+)\/columns$/)) && method === 'POST') {
    const id = boardIdOf(decodeURIComponent(m[1]));
    const { job } = await readJson(req);
    if (!id || !JOBS[job]) throw httpError(400, 'which board, for which job?');
    const cur = mondayConfig().jobs[job];
    const r = await ensureColumns(job, id, cur.boardId === id ? cur.cols : {});
    if (!r.ok) fail(r);
    const after = await boardInfo(id);
    saveMondayConfig({ jobs: { [job]: { boardId: id, boardName: r.board.name, cols: r.cols, colNames: after.ok ? names(after.board.columns) : {} } } });
    if (r.made.length) audit(actor, 'added columns to a Monday board', `${r.board.name}: ${r.made.join(', ')}`);
    return sendJson(req, res, 200, { made: r.made, cols: r.cols, settings: mondayPublic() });
  }
  if (p === '/api/admin/monday/employees/sync' && method === 'POST') {
    const apply = c.url.searchParams.get('apply') === '1';
    const r = await syncEmployees({ apply, actor });
    if (!r.ok) fail(r);
    return sendJson(req, res, 200, r);
  }
  if (p === '/api/admin/monday/plan' && method === 'GET') {
    const sid = Number(c.url.searchParams.get('session')) || null;
    const s = sid || (db.prepare("SELECT id FROM sessions WHERE status = 'open' AND (mode IS NULL OR mode = 'full') AND practice = 0 ORDER BY id DESC").get() || {}).id;
    return sendJson(req, res, 200, s ? crewDay(s) : { session: null, rows: [] });
  }
  if (p === '/api/admin/monday/plan/send' && method === 'POST') {
    const body = await readJson(req);
    const r = await pushPlan({ sessionId: body.session || null });
    if (!r.ok) fail(r);
    audit(actor, 'sent the crew plan to Monday', `${r.sent} people${r.session ? ` (${r.session.name})` : ''}`, r.session ? r.session.id : null);
    return sendJson(req, res, 200, r);
  }
  if (p === '/api/admin/monday/tasks/pull' && method === 'POST') {
    const r = await pullTasks({ actor });
    if (!r.ok) fail(r);
    return sendJson(req, res, 200, r);
  }
  if (p === '/api/admin/monday/results/test' && method === 'POST') {
    const r = await testResult();
    if (!r.ok) fail(r);
    return sendJson(req, res, 200, r);
  }
  // every job's sending and checking, now (the minute's tick, run by hand)
  if (p === '/api/admin/monday/run' && method === 'POST') {
    resetMondayClock();
    await mondayTick();
    return sendJson(req, res, 200, mondayPublic());
  }
}
