/* Full Counts: every wall-to-wall on the site, in one place - which are open,
   how far each got, which one the scanners land on - with a new count started
   here. Getting it ready is the Get ready list on Settings. The dashboard stays the
   live view of whichever count the picker holds. */
(() => {
  'use strict';

  const api = window.appApi;
  const { $, msg, clearMsg, table, cell, tag, button } = window.appUi;
  const apiJson = (p, o) => api.json(p, o);
  const postJson = (p, body, method) => api.post(p, body, method);

  let sessions = [];
  let sessionId = null;
  let defaultId = null;          // the count every scanner opens on at sign-on

  function show(which) {
    $('scrLogin').classList.toggle('active', which === 'login');
    $('scrMain').classList.toggle('active', which === 'main');
  }

  const picker = api.sessionPicker('sessionPick', (id) => {
    sessionId = Number(id) || null;
    picker.render(sessions, sessionId);
    renderAll().catch(() => {});
  });

  const pct = (s) => (s.bins ? Math.round((s.bins_counted / s.bins) * 1000) / 10 : 0);
  const when = (iso) => (iso ? new Date(iso).toLocaleDateString() : '—');

  async function loadSessions() {
    sessions = (await apiJson('/api/admin/sessions')).filter((s) => (s.mode || 'full') === 'full' && !s.practice);
    try { defaultId = (await apiJson('/api/admin/default-session')).sessionId || null; } catch { defaultId = null; }
    if (!sessionId || !sessions.some((s) => s.id === sessionId)) {
      const open = api.defaultSession(sessions) || sessions[0];
      sessionId = open ? open.id : null;
    }
    picker.render(sessions, sessionId);
  }

  function renderCounts() {
    const mayAdmin = api.can('admin');
    table($('fcTable'),
      [{ label: 'Count' }, { label: 'State' }, { label: 'Bins', num: true }, { label: 'Counted', num: true }, { label: 'Lines', num: true }, { label: 'Second counts open', num: true }, { label: 'Created' }, { label: 'Closed' }, { label: '' }],
      sessions,
      (s) => {
        const tr = document.createElement('tr');
        if (s.id === sessionId) tr.className = 'current';
        const name = cell(s.name);
        if (s.id === defaultId) name.append(' ', tag('ok', 'scanners land here'));
        const st = document.createElement('td');
        st.appendChild(tag(s.status === 'closed' ? 'off' : s.trial ? 'starter' : 'open', s.status === 'closed' ? 'closed' : s.trial ? 'trial run' : 'open'));
        if (s.show_on_guns === 0 && s.status !== 'closed') st.append(' · hidden from scanners');
        const acts = document.createElement('td');
        const row = document.createElement('div');
        row.className = 'fc-actions';
        row.appendChild(button('Open on the dashboard', 'sm primary', () => api.goto({ page: '/admin', sub: 'progress', session: s.id })));
        if (s.status !== 'closed' && api.canTab('/settings', 'start')) row.appendChild(button('Get ready', 'sm', () => api.goto({ page: '/settings', sub: 'start', session: s.id })));
        if (mayAdmin && s.status !== 'closed') {
          row.appendChild(button('Scanners land here', 'sm', async () => {
            try { await postJson('/api/admin/default-session', { sessionId: s.id }); msg($('fcMsg'), 'ok', `Scanners open on “${s.name}” at sign-on now.`); await renderAll(); }
            catch (err) { msg($('fcMsg'), 'err', err.message); }
          }));
        }
        if (mayAdmin) {
          row.appendChild(button(s.status === 'closed' ? 'Reopen' : 'Close', 'sm' + (s.status === 'closed' ? '' : ' danger'), async () => {
            if (s.status !== 'closed' && !confirm(`Close “${s.name}”? Scanners stop sending counts to it; its reports stay.`)) return;
            try { await postJson(`/api/admin/sessions/${s.id}/status`, { status: s.status === 'closed' ? 'open' : 'closed' }); msg($('fcMsg'), 'ok', s.status === 'closed' ? 'Reopened.' : 'Closed. The reports and exports stay.'); await renderAll(); }
            catch (err) { msg($('fcMsg'), 'err', err.message); }
          }));
        }
        acts.appendChild(row);
        tr.append(name, st, cell(s.bins.toLocaleString(), 'num'), cell(s.bins ? `${s.bins_counted.toLocaleString()} (${pct(s)}%)` : '—', 'num'),
          cell((s.lines || 0).toLocaleString(), 'num'), cell((s.recounts_open || 0).toLocaleString(), 'num'), cell(when(s.created_at)), cell(when(s.closed_at)), acts);
        return tr;
      },
      'No full count yet — start one under New count.');
  }

  async function renderAll() {
    await loadSessions();
    renderCounts();
  }

  /* The lists can come with the count: both are optional, and the Get ready
     list on Settings tracks whatever is left. */
  $('btnCreate').onclick = async () => {
    const files = [['bins', $('fNewBins').files[0]], ['pallets', $('fNewPallets').files[0]]].filter(([, f]) => f);
    try {
      msg($('newMsg'), 'warn', 'Creating…');
      const s = await postJson('/api/admin/sessions', { name: $('fNewName').value, mode: 'full' });
      $('fNewName').value = '';
      sessionId = s.id;
      const loaded = [], failed = [];
      for (const [kind, file] of files) {
        msg($('newMsg'), 'warn', `Reading ${file.name}…`);
        try {
          const stats = await apiJson(`/api/admin/sessions/${s.id}/master?kind=${kind}`,
            { method: 'POST', headers: { 'content-type': 'text/csv' }, body: await window.appUi.fileToCsv(file) });
          loaded.push(`${stats.rows.toLocaleString()} rows from ${file.name}`);
        } catch (err) { failed.push(`${file.name}: ${err.message}`); }
      }
      $('fNewBins').value = ''; $('fNewPallets').value = '';
      const what = `Created “${s.name}”.`;
      if (failed.length) msg($('newMsg'), 'warn', what, `${loaded.length ? 'Imported ' + loaded.join(' and ') + '. ' : ''}Could not read ${failed.join('; ')}. Upload it under Settings → Lists & racking.`);
      else msg($('newMsg'), 'ok', what, `${loaded.length ? 'Imported ' + loaded.join(' and ') + '. ' : ''}Settings → Count rules has its Get ready list.`);
      await renderAll();
    } catch (err) { msg($('newMsg'), 'err', err.message); }
  };

  document.addEventListener('auth', (e) => {
    if (!e.detail) return show('login');
    show('main');
    if (!api.can('admin')) $('btnCreate').disabled = true;
    renderAll().catch(() => show('login'));
  });
  document.addEventListener('DOMContentLoaded', () => { api.start().catch(() => show('login')); });
  setInterval(() => { if (api.token && !document.hidden) renderAll().catch(() => {}); }, 20000);
})();
