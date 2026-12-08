import { audit, backupPath, checkBackup, listAudit, listBackups, makeBackup } from '../routes/admin-ops.js';
import { cancelSignIn, disconnect, onedriveStatus, setOnedriveConfig, startSignIn, uploadNow } from '../routes/onedrive.js';
import { checkConnection, disconnectGdrive, gdriveStatus, setGdriveConfig, uploadToGdrive } from '../routes/gdrive.js';
import { disconnectTeamsBackup, sendTestFile, setTeamsBackupConfig, teamsBackupStatus, uploadToTeams } from '../routes/teams-backup.js';
import { readFile } from 'node:fs/promises';
import { readiness } from '../routes/readiness.js';
import { toCsv } from '../util/csv.js';
import { send, sendJson, sendCsv, readJson, httpError } from './respond.js';

/*
 * Copies of the database: the ones kept here (taken, checked, downloaded),
 * the record of who did what, and the off-site copies - Google Drive, a
 * Teams channel's Files, OneDrive.
 *
 * Each route answers and returns; a request none of them knows falls through
 * (the server checks res.headersSent).
 */
export async function backupRoutes(c) {
  const { req, res, url, p, method, actor, whoNow, origin } = c;
  let m;
  // --- housekeeping: the log, and copies of the database
  if (p === '/api/admin/audit' && method === 'GET') {
    return sendJson(req, res, 200, listAudit({
      limit: url.searchParams.get('limit'), sessionId: url.searchParams.get('session'),
      actor: url.searchParams.get('actor'), action: url.searchParams.get('action'),
    }));
  }
  if (p === '/api/admin/audit/export.csv') {
    return sendCsv(req, res, 'audit-log.csv', toCsv(listAudit({ limit: 5000 }), ['at', 'actor', 'action', 'detail', 'session_id']));
  }
  if (p === '/api/admin/backups' && method === 'GET') {
    return sendJson(req, res, 200, { backups: listBackups(), keep: Number(process.env.BACKUP_KEEP || 14) });
  }
  if (p === '/api/admin/backups' && method === 'POST') {
    const b = makeBackup('manual');
    audit(actor, 'took a backup', `${b.name} (${Math.round(b.bytes / 1024)} KB)`);
    return sendJson(req, res, 200, b);
  }
  // the site's settings, checked against what a count day needs (Settings → Count rules)
  if (p === '/api/admin/readiness' && method === 'GET') {
    if (whoNow.role !== 'admin') throw httpError(403, 'only an admin can see the count-day check');
    return sendJson(req, res, 200, readiness(url.searchParams.get('session')));
  }
  /* --- the off-site copy: Google Drive, through an Apps Script the admin
     deploys themselves. Admins only, reads included - the status carries the
     script with this server's key in it. */
  if (p === '/api/admin/gdrive' || p.startsWith('/api/admin/gdrive/')) {
    if (whoNow.role !== 'admin') throw httpError(403, 'only an admin can see or change where the backups go');
    if (p === '/api/admin/gdrive' && method === 'GET') return sendJson(req, res, 200, gdriveStatus());
    if (p === '/api/admin/gdrive/config' && method === 'POST') {
      const st = setGdriveConfig(await readJson(req));
      audit(actor, 'changed the Google Drive backup settings', `folder "${st.folder}", keeping ${st.keep}, every ${st.every} h${st.url ? '' : ', no address'}`);
      return sendJson(req, res, 200, st);
    }
    if (p === '/api/admin/gdrive/check' && method === 'POST') {
      const st = await checkConnection(actor);
      audit(actor, 'connected Google Drive for backups', st.account);
      return sendJson(req, res, 200, st);
    }
    if (p === '/api/admin/gdrive/disconnect' && method === 'POST') {
      const body = await readJson(req);
      audit(actor, body.newKey ? 'disconnected Google Drive backups and made a new key' : 'disconnected Google Drive backups', gdriveStatus().account);
      return sendJson(req, res, 200, disconnectGdrive({ newKey: !!body.newKey }));
    }
    if (p === '/api/admin/gdrive/upload' && method === 'POST') {
      const sent = await uploadToGdrive();
      audit(actor, 'sent a backup to Google Drive', `${sent.name} (${Math.round(sent.bytes / 1024)} KB)`);
      return sendJson(req, res, 200, { ...gdriveStatus(), sent });
    }
    throw httpError(404, 'unknown Google Drive endpoint');
  }
  /* --- the off-site copy: a Teams channel's Files, through a Workflow the
     admin builds in Teams. Admins only, reads included: it is where the
     database goes. The address is a key, so it is never sent back in full. */
  if (p === '/api/admin/teams-backup' || p.startsWith('/api/admin/teams-backup/')) {
    if (whoNow.role !== 'admin') throw httpError(403, 'only an admin can see or change where the backups go');
    if (p === '/api/admin/teams-backup' && method === 'GET') return sendJson(req, res, 200, teamsBackupStatus());
    if (p === '/api/admin/teams-backup/config' && method === 'POST') {
      const body = await readJson(req);
      const st = setTeamsBackupConfig(body, actor);
      audit(actor, 'changed the Teams backup settings', `${st.masked || 'no address'}, every ${st.every} h${st.on ? '' : ', paused'}${body.url ? ', new address' : ''}`);
      return sendJson(req, res, 200, st);
    }
    if (p === '/api/admin/teams-backup/test' && method === 'POST') {
      const st = await sendTestFile(actor);
      audit(actor, 'sent a test file to the Teams backup channel', st.lastTest ? st.lastTest.name : '');
      return sendJson(req, res, 200, st);
    }
    if (p === '/api/admin/teams-backup/disconnect' && method === 'POST') {
      audit(actor, 'stopped sending backups to Teams', teamsBackupStatus().masked);
      return sendJson(req, res, 200, disconnectTeamsBackup());
    }
    if (p === '/api/admin/teams-backup/upload' && method === 'POST') {
      const sent = await uploadToTeams();
      audit(actor, 'sent a backup to Teams', `${sent.name} (${Math.round(sent.bytes / 1024)} KB)`);
      return sendJson(req, res, 200, { ...teamsBackupStatus(), sent });
    }
    throw httpError(404, 'unknown Teams backup endpoint');
  }

  /* --- the off-site copy: OneDrive. Admins only, reads included - the
     status names the Microsoft account the backups go to. */
  if (p === '/api/admin/onedrive' || p.startsWith('/api/admin/onedrive/')) {
    if (whoNow.role !== 'admin') throw httpError(403, 'only an admin can see or change where the backups go');
    if (p === '/api/admin/onedrive' && method === 'GET') return sendJson(req, res, 200, onedriveStatus());
    if (p === '/api/admin/onedrive/config' && method === 'POST') {
      const st = setOnedriveConfig(await readJson(req));
      audit(actor, 'changed the OneDrive backup settings', `folder "${st.folder}", keeping ${st.keep}`);
      return sendJson(req, res, 200, st);
    }
    if (p === '/api/admin/onedrive/connect' && method === 'POST') {
      const st = await startSignIn(actor);
      audit(actor, 'started connecting OneDrive for backups', '');
      return sendJson(req, res, 200, st);
    }
    if (p === '/api/admin/onedrive/cancel' && method === 'POST') return sendJson(req, res, 200, cancelSignIn());
    if (p === '/api/admin/onedrive/disconnect' && method === 'POST') {
      audit(actor, 'disconnected OneDrive backups', onedriveStatus().account);
      return sendJson(req, res, 200, disconnect());
    }
    if (p === '/api/admin/onedrive/upload' && method === 'POST') {
      // a fresh backup, sent now: what someone pressing the button wants to see arrive
      const b = makeBackup('manual');
      audit(actor, 'took a backup', `${b.name} (${Math.round(b.bytes / 1024)} KB)`);
      const sent = await uploadNow(b.name);
      audit(actor, 'sent a backup to OneDrive', `${sent.name} (${Math.round(sent.bytes / 1024)} KB)`);
      return sendJson(req, res, 200, { ...onedriveStatus(), sent });
    }
    throw httpError(404, 'unknown OneDrive endpoint');
  }
  // open a backup the way a restore would, and say whether it holds up
  if ((m = p.match(/^\/api\/admin\/backups\/([A-Za-z0-9_.-]+\.db)\/check$/)) && method === 'POST') {
    const r = checkBackup(m[1]);
    audit(actor, 'checked a backup', `${m[1]}: ${r.ok ? 'restores' : r.problems.join(' | ')}`);
    return sendJson(req, res, 200, r);
  }
  if ((m = p.match(/^\/api\/admin\/backups\/([A-Za-z0-9_.-]+\.db)$/)) && method === 'GET') {
    const full = backupPath(m[1]);
    if (!full) throw httpError(400, 'bad backup name');
    audit(actor, 'downloaded a backup', m[1]);
    const body = await readFile(full).catch(() => { throw httpError(404, 'no such backup'); });
    return send(req, res, 200, body, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${m[1]}"` });
  }

}
