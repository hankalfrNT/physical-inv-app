/*
 * npm test — runs every suite in a real browser against a freshly started app.
 *
 * Each suite gets its own server and its own database: they create sessions,
 * teams and scanners by name, and would otherwise trip over each other's.
 *
 * Suites run side by side, JOBS at a time (default: half the processor
 * cores, at least one), each on its own port. Their output is held back and
 * printed whole when each finishes, so it does not interleave. A suite that
 * fails while others ran beside it gets one more run on its own at the end:
 * if it passes then, it is listed as passing only alone, not as a failure.
 * JOBS=1 runs one at a time, as before, with output as it happens.
 *
 * The suites' fixed pauses end once the page has settled (fast-waits.mjs);
 * FAST_WAITS=0 waits them out in full. The second, solo run always does.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir, availableParallelism } from 'node:os';
import { join } from 'node:path';

const HERE = new URL('.', import.meta.url).pathname;
const BASE_PORT = Number(process.env.PORT || 3111);
const SUITES = process.argv.slice(2).length
  ? process.argv.slice(2).map((n) => (n.endsWith('.mjs') ? n : `${n}.mjs`))
  : ['full-count.mjs', 'cycle-count.mjs', 'roster.mjs', 'ops.mjs', 'scanner-auth.mjs', 'settings.mjs', 'board.mjs', 'search.mjs', 'barcodes.mjs', 'superadmin.mjs', 'setup-guide.mjs', 'recount-threshold.mjs', 'scanner-prompts.mjs', 'gun-guidance.mjs', 'gun-layout.mjs', 'gun-portrait.mjs', 'self-update.mjs', 'durability.mjs', 'delete-session.mjs', 'lot-expiry.mjs', 'multi-tag-bins.mjs', 'messages.mjs', 'sos.mjs', 'approvals.mjs', 'labels-notes.mjs', 'testing-tab.mjs', 'clocks-shifts.mjs', 'gun-floor.mjs', 'office-batch.mjs', 'auto-plan.mjs', 'moves.mjs', 'fix-list.mjs', 'missing.mjs', 'comment-timeout-upgrade.mjs', 'load-15-teams.mjs', 'access.mjs', 'sources.mjs', 'desk.mjs', 'practice-modes.mjs', 'site-report.mjs', 'guide.mjs', 'branding.mjs', 'scanner-jobs.mjs', 'archive.mjs', 'wrong-field.mjs', 'full-counts.mjs', 'login-limit.mjs', 'phone-app.mjs', 'onedrive.mjs', 'readiness.mjs', 'invites.mjs', 'features.mjs', 'practice-second.mjs', 'picker.mjs', 'erp-entries.mjs', 'tips-order.mjs', 'count-clock.mjs', 'practice-data.mjs', 'report-problem.mjs', 'team-sheet.mjs', 'gdrive.mjs', 'systems.mjs', 'count-rules.mjs','gear-sizes.mjs','fold-cards.mjs','employees.mjs','sign-in-flash.mjs','third-count.mjs','erp-aisles.mjs','howto-guides.mjs','recount-team.mjs','inventory-control.mjs','plan-release.mjs','crew-board.mjs','plan-file.mjs','multi-label.mjs','pallet-report.mjs','side-collapse.mjs','team-codes.mjs','teams-backup.mjs','crew-workbook.mjs', 'master-override.mjs', 'access-map.mjs', 'cost-value.mjs', 'training.mjs', 'history-void.mjs', 'queue-stuck.mjs', 'badge-labels.mjs', 'training-reset-gun.mjs', 'training-real-teams.mjs', 'readiness-countday.mjs', 'tablet-scanner.mjs', 'aisle-sheet.mjs', 'countday.mjs', 'autosave.mjs', 'login-case.mjs', 'floor-bins.mjs', 'second-counts-tab.mjs', 'clock-schedule.mjs', 'next-up.mjs', 'moved-pallets.mjs', 'assign-face.mjs', 'label-layouts.mjs', 'crew-metrics.mjs', 'one-team-per-gun.mjs', 'guide-forward.mjs', 'qty-typed.mjs', 'level-done.mjs', 'gap-assign.mjs', 'flagged-lines.mjs', 'closeout.mjs', 'value-recon.mjs', 'approve-key.mjs', 'ready-gate.mjs', 'walk-order.mjs', 'master-check.mjs', 'ux-cleanup.mjs', 'cycle-lists.mjs', 'cycle-more.mjs', 'phone-office.mjs', 'cycle-weekly.mjs', 'cycle-offline.mjs', 'backup-check.mjs', 'monday.mjs', 'cycle-split.mjs', 'cycle-teams.mjs', 'gun-fullscreen.mjs', 'cycle-labels.mjs', 'cycle-share.mjs', 'cycle-team-offer.mjs'];

mkdirSync(join(HERE, 'screenshots'), { recursive: true });

/* A suite that needs the server started differently says so here: the
   OneDrive suite points the app at a stand-in for Microsoft it runs itself. */
const ONEDRIVE_MOCK = Number(process.env.ONEDRIVE_MOCK_PORT || 3989);
const GDRIVE_MOCK = Number(process.env.GDRIVE_MOCK_PORT || 3988);
const GEO_MOCK = Number(process.env.GEOIP_MOCK_PORT || 3987);
const MONDAY_MOCK = Number(process.env.MONDAY_MOCK_PORT || 3986);
const BACKUP_TEST_DIR = join(tmpdir(), `invtest-backups-${process.pid}`);
const SUITE_ENV = {
  // the stand-in for Monday.com's API, run by the suite itself
  'monday.mjs': { MONDAY_API_BASE: `http://127.0.0.1:${MONDAY_MOCK}/v2`, MONDAY_MOCK_PORT: String(MONDAY_MOCK) },
  // the backup check gets a folder of its own it can put a broken backup in
  'backup-check.mjs': { BACKUP_DIR: BACKUP_TEST_DIR },
  // these want the shipped step order (bin first), not the pallet-first one the other suites were written for
  'gun-layout.mjs': { KEEP_DEFAULT_ORDER: '1' },
  'qty-typed.mjs': { KEEP_DEFAULT_ORDER: '1' },
  // written against the order the gun used to ship with: the lot and expiry asked before the bin
  'lot-expiry.mjs': { ORDER: 'pallet,qty,lot,expiry,bin' },
  'wrong-field.mjs': { ORDER: 'pallet,qty,lot,expiry,bin' },
  'access-map.mjs': {
    KEEP_DEFAULT_ORDER: '1',                          // the harness's own login would be one more address on the map
    GEOIP_BASE: `http://127.0.0.1:${GEO_MOCK}`,      // the stand-in for the address lookup
    GEOIP_MOCK_PORT: String(GEO_MOCK),
  },
  'gdrive.mjs': {
    GDRIVE_ALLOW_URL_PREFIX: `http://127.0.0.1:${GDRIVE_MOCK}/macros/s/`,   // the stand-in for Google
    GDRIVE_MOCK_PORT: String(GDRIVE_MOCK),
  },
  'onedrive.mjs': {
    ONEDRIVE_LOGIN_BASE: `http://127.0.0.1:${ONEDRIVE_MOCK}`,
    ONEDRIVE_GRAPH_BASE: `http://127.0.0.1:${ONEDRIVE_MOCK}/v1.0`,
    ONEDRIVE_CHUNK_BYTES: '65536',
    ONEDRIVE_HOUR_MS: '4000',          // "every hour" is four seconds in the test
    ONEDRIVE_TICK_MS: '500',
    ONEDRIVE_MOCK_PORT: String(ONEDRIVE_MOCK),
  },
};

async function withServer(port, fn, extra = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'invtest-'));
  const server = spawn(process.execPath, ['--no-warnings=ExperimentalWarning', join(HERE, '..', 'src', 'server.js')], {
    env: { ...process.env, ...extra, PORT: String(port), DB_PATH: join(dataDir, 'test.db'), SUPERADMIN_USER: 'DANA-WHITFIELD', SUPERADMIN_NAME: 'Dana Whitfield', SUPERADMIN_PASSWORD: 'changeme', SITE_TIMEZONE: 'America/New_York' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });

  const base = `http://127.0.0.1:${port}`;
  try {
    let up = false;
    for (let i = 0; i < 100 && !up; i++) {
      if (server.exitCode !== null) throw new Error(`the server exited with ${server.exitCode}:\n${log}`);
      try { up = (await fetch(`${base}/api/health`)).ok; } catch { /* not up yet */ }
      if (!up) await new Promise((r) => setTimeout(r, 200));
    }
    if (!up) throw new Error(`the server never answered on ${base}\n${log}`);
    /* The shipped step order is bin → pallet → quantity. Most suites here were
       written pallet-first (pallet, quantity, bin) and count that way, so each
       starts with that order saved - unless it says it wants the shipped one. */
    if (!extra.KEEP_DEFAULT_ORDER) {
      const tok = (await (await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'changeme' }) })).json()).token;
      await fetch(`${base}/api/admin/scanner-layout`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: JSON.stringify({ order: extra.ORDER ? extra.ORDER.split(',') : ['pallet', 'qty', 'bin', 'lot', 'expiry'] }) });
    }
    return await fn(base);
  } finally {
    server.kill();
    await new Promise((r) => setTimeout(r, 250));
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

const JOBS = Math.max(1, Number(process.env.JOBS) || Math.floor(availableParallelism() / 2) || 1);

/* Pauses in the suites end once the page has settled (fast-waits.mjs), unless
   FAST_WAITS=0 - and always on a suite's second, solo run. */
const FAST = process.env.FAST_WAITS !== '0';
const run = (file, base, extra = {}, quiet = false, fast = FAST) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, [...(fast ? ['--import', join(HERE, 'fast-waits.mjs')] : []), join(HERE, file)], { env: { ...process.env, ...extra, BASE_URL: base }, stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let out = '';
    if (quiet) { p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; }); }
    p.on('exit', (code) => resolve({ ok: code === 0, out }));
  });

let nextPort = BASE_PORT;
const times = [];
async function runSuite(suite, quiet, fast = FAST) {
  const port = nextPort++;
  const t0 = Date.now();
  let head = `\n──────── ${suite} ────────`;
  if (!quiet) console.log(head);
  try {
    const r = await withServer(port, (base) => run(suite, base, SUITE_ENV[suite], quiet, fast), SUITE_ENV[suite]);
    times.push([suite, (Date.now() - t0) / 1000]);
    if (quiet) console.log(`${head} ${((Date.now() - t0) / 1000).toFixed(0)}s\n${r.out.trimEnd()}`);
    return r.ok;
  } catch (err) {
    if (quiet) console.log(head);
    console.error(err.message);
    return false;
  }
}

const started = Date.now();
const failed = [];
const queue = [...SUITES];
const quiet = JOBS > 1 && SUITES.length > 1;
await Promise.all(Array.from({ length: Math.min(JOBS, queue.length) }, async () => {
  while (queue.length) {
    const suite = queue.shift();
    if (!(await runSuite(suite, quiet))) failed.push(suite);
  }
}));

/* Run side by side, a suite with tight timings can lose a race it would win
   alone. Give each one that failed a second run on its own. */
const aloneOnly = [];
if ((quiet || FAST) && failed.length) {
  console.log(`\n${failed.length} suite(s) failed; running each again on its own, with the full pauses…`);
  for (const suite of [...failed]) {
    if (await runSuite(suite, false, false)) { aloneOnly.push(suite); failed.splice(failed.indexOf(suite), 1); }
  }
}

try { rmSync(BACKUP_TEST_DIR, { recursive: true, force: true }); } catch { /* best effort */ }
const mins = ((Date.now() - started) / 60000).toFixed(1);
if (process.env.SHOW_TIMES) console.log('\nSlowest: ' + [...times].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([n, t]) => `${n} ${t.toFixed(0)}s`).join(' · ') + `  (total ${times.reduce((t, x) => t + x[1], 0).toFixed(0)}s)`);
if (aloneOnly.length) console.log(`\nPassed only on their own, with the full pauses: ${aloneOnly.join(', ')}`);
if (failed.length) {
  console.error(`\nFAILED: ${failed.join(', ')}  (${mins} min, ${JOBS} at a time)`);
  process.exit(1);
}
console.log(`\nAll suites passed.  (${SUITES.length} suites, ${mins} min, ${JOBS} at a time)`);
