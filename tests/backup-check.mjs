/*
 * A backup nobody has opened is a hope. Each one is opened after it is taken -
 * on its own, read-only, the way a restore would - and checked: SQLite's
 * integrity check, every table, the counts in it. Settings → Backups & log
 * says which restore, and warns about one that does not.
 */
import { chromium } from 'playwright-core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { signIn } from './helpers.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const DIR = process.env.BACKUP_DIR;
const results = [];
const check = (s, ok, d = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const hdr = { 'content-type': 'application/json' };
const j = (r) => r.json();
const { token } = await j(await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: hdr, body: JSON.stringify({ password: 'changeme' }) }));
const A = { ...hdr, authorization: 'Bearer ' + token };
const post = (p, b = {}) => fetch(BASE + p, { method: 'POST', headers: A, body: JSON.stringify(b) });
const get = (p) => fetch(BASE + p, { headers: A }).then(j);

/* something worth keeping */
const s = await j(await post('/api/admin/sessions', { name: 'Backed up' }));
await fetch(`${BASE}/api/admin/sessions/${s.id}/master?kind=bins`, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'text/csv' }, body: 'Bin Location\nK01A001\nK01A002\n' });

const made = await j(await post('/api/admin/backups'));
let b;
for (let i = 0; i < 30; i++) { b = (await get('/api/admin/backups')).backups.find((x) => x.name === made.name); if (b && b.check) break; await new Promise((r) => setTimeout(r, 200)); }
check('A backup is opened and checked by itself, just after it is taken', b && b.check && b.check.ok === true && b.check.rows.sessions >= 1 && b.check.rows.locations >= 2, JSON.stringify(b && b.check));

/* a broken one */
mkdirSync(DIR, { recursive: true });
writeFileSync(join(DIR, 'inventory-2026-01-01-broken.db'), 'SQLite format 3\u0000 this is not a database at all '.repeat(200));
const bad = await j(await post('/api/admin/backups/inventory-2026-01-01-broken.db/check'));
check('A file that is not a database: does not restore, and says why', bad.ok === false && bad.problems.length >= 1, JSON.stringify(bad.problems));
const log = await get('/api/admin/audit?limit=20');
check('…and it is in the log', log.some((a) => /does not restore|checked a backup/.test(a.action) && /broken/.test(a.detail)), log.slice(0, 3).map((a) => a.action).join(' | '));
check('A name that is not a backup is refused', (await post('/api/admin/backups/..%2Fsecret.db/check')).status >= 400);

/* the card */
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`${BASE}/settings#backups`);
await signIn(page); await page.waitForTimeout(1500);
const body = await page.textContent('#backupTable');
check('Settings → Backups & log: a Restores? column, yes with what is in it', /Restores\?/.test(body) && /yes — \d+ lines counted, in \d+ counts/.test(body), body.slice(0, 200));
check('…NO beside the broken one, and a warning over the table', /NO — would not open|NO — integrity/.test(body) && await page.isVisible('#backupWarn') && /does not restore cleanly/.test(await page.textContent('#backupWarn')));
await page.click(`#backupTable tr:has-text("${made.name}") button:has-text("Check it")`); await page.waitForTimeout(800);
check('Check it, on any backup, says so', /restores/.test(await page.textContent('#opsMsg')), await page.textContent('#opsMsg'));
check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} checks passed`);
process.exit(passed === results.length ? 0 : 1);
