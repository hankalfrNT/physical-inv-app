/* Cycle counts: lists of bins an admin sends out to be counted blind, what is
   still open on them, and what each list found. */
(() => {
  'use strict';

  const api = window.appApi;
  const { $, msg, clearMsg, table, cell } = window.appUi;
  const apiJson = (p, o) => api.json(p, o);
  const postJson = (p, body, method) => api.post(p, body, method);

  let sessions = [];
  let sessionId = null;
  let batches = [];
  let fileBins = null;      // the bins read from a chosen file: { name, csv }

  function show(which) {
    $('scrLogin').classList.toggle('active', which === 'login');
    $('scrMain').classList.toggle('active', which === 'main');
    $('clockChip').hidden = which !== 'main';
  }
  const needSession = (el) => {
    if (sessionId) return true;
    msg(el, 'err', 'Create a cycle-count program first', 'Program & data → New program. One program runs for the year; you send lists of bins out of it.');
    return false;
  };

  /* ------------------------------------------------------------ sessions */
  async function loadSessions() {
    const all = await apiJson('/api/admin/sessions');
    sessions = all.filter((s) => s.mode === 'cycle');
    const sel = $('fSessionPick');
    const prior = sessionId;
    sel.innerHTML = '';
    for (const s of sessions) {
      const o = document.createElement('option');
      o.value = s.id;
      o.textContent = `#${s.id} — ${s.name}${s.status === 'closed' ? ' (closed)' : ''}`;
      sel.appendChild(o);
    }
    const has = sessions.length > 0;
    $('noSessions').hidden = has;
    for (const id of ['dataCard', 'listCard', 'batchCard', 'openCard', 'resultsCard']) $(id).hidden = !has;
    if (!has) { sessionId = null; sel.innerHTML = '<option value="">No cycle-count program yet</option>'; return; }
    sessionId = sessions.some((s) => s.id === prior) ? prior : sessions[0].id;
    sel.value = String(sessionId);
    const s = sessions.find((x) => x.id === sessionId);
    $('btnCloseSession').textContent = s.status === 'closed' ? 'Reopen' : 'Close';
    await refresh();
  }

  /* ------------------------------------------------------------ the lists */
  async function refresh() {
    if (!sessionId) return;
    const data = await apiJson(`/api/admin/sessions/${sessionId}/cycle/batches`);
    batches = data.batches;
    $('clockChip').textContent = `${data.siteTimezone} · ${data.siteDate}`;
    $('cycleSub').textContent = batches.length ? `${batches.length} sent out` : 'none sent out yet';
    $('dataNow').textContent = `On this program now: ${data.bins.toLocaleString()} bins · ${data.pallets ? `${data.pallets.toLocaleString()} pallets on the inventory report` : 'no inventory report'}`;

    table($('batchTable'),
      [{ label: 'Sent' }, { label: 'List' }, { label: 'For' }, { label: 'Bins', num: true }, { label: 'Done', num: true }, { label: 'Progress' }, { label: 'Counted by' }, { label: '' }],
      batches,
      (b) => {
        const tr = document.createElement('tr');
        let scope = {};
        try { scope = JSON.parse(b.scope || '{}'); } catch { /* keep default */ }
        tr.append(cell(b.due_date));
        const tdName = document.createElement('td');
        tdName.append(b.name);
        if (b.strategy !== 'list') { const t = document.createElement('span'); t.className = 'tag auto'; t.textContent = data.strategies[b.strategy] || b.strategy; t.style.marginLeft = '6px'; tdName.appendChild(t); }
        tr.append(tdName, cell(scope.team || 'anyone'), cell(b.bins, 'num'), cell(b.done, 'num'));
        const td = document.createElement('td');
        const bar = document.createElement('div'); bar.className = 'bar';
        const i = document.createElement('i'); i.style.width = (b.bins ? Math.round((b.done / b.bins) * 100) : 0) + '%';
        bar.appendChild(i); td.appendChild(bar); tr.appendChild(td);
        tr.append(cell(b.teams || '—'));
        const tdAct = document.createElement('td');
        tdAct.style.whiteSpace = 'nowrap';
        const res = document.createElement('button');
        res.className = 'sm'; res.textContent = 'Results';
        res.onclick = () => { $('fResultsList').value = String(b.id); openTab('results'); loadResults(); };
        const del = document.createElement('button');
        del.className = 'sm danger'; del.textContent = b.done ? 'Clear rest' : 'Remove'; del.style.marginLeft = '6px';
        if (b.done >= b.bins) del.style.display = 'none';   // nothing left on it to take off
        del.onclick = async () => {
          if (!confirm(`${b.done ? 'Take the bins still open off' : 'Remove'} "${b.name}"? Counts already recorded are kept.`)) return;
          try { await apiJson(`/api/admin/sessions/${sessionId}/cycle/batches/${b.id}`, { method: 'DELETE' }); await refresh(); }
          catch (err) { msg($('cycleMsg'), 'err', err.message); }
        };
        const again = document.createElement('button');
        again.className = 'sm'; again.textContent = 'Send again'; again.style.marginLeft = '6px';
        again.title = 'Every bin on this list, out again as a new list';
        again.onclick = () => sendAgain(b, 'all');
        tdAct.append(res, again, del); tr.appendChild(tdAct);
        return tr;
      }, 'No lists yet — send one out above.');

    // the Results picker: every list, newest first, keeping the one on screen
    const pick = $('fResultsList');
    const was = pick.value;
    pick.innerHTML = '';
    for (const b of batches) {
      const o = document.createElement('option');
      o.value = b.id; o.textContent = `${b.due_date} — ${b.name} (${b.done}/${b.bins})`;
      pick.appendChild(o);
    }
    if (!batches.length) pick.innerHTML = '<option value="">No lists yet</option>';
    else pick.value = batches.some((b) => String(b.id) === was) ? was : String(batches[0].id);

    const open = await apiJson(`/api/admin/sessions/${sessionId}/cycle/open`);
    $('openSub').textContent = open.length ? `${open.length} waiting to be counted` : 'nothing outstanding';
    table($('openTable'),
      [{ label: 'Bin' }, { label: 'Aisle' }, { label: 'Level' }, { label: 'List' }, { label: 'Sent' }, { label: 'For / taken by' }, { label: 'Status' }],
      open.slice(0, 500),
      (r) => {
        const tr = document.createElement('tr');
        tr.append(cell(r.bin), cell(r.aisle || '—'), cell(r.level || '—'), cell(r.batch || '—'), cell(r.due_date || '—'),
          cell(r.team || 'anyone'), cell(r.status === 'taken' ? 'being counted' : 'waiting'));
        return tr;
      }, 'Every bin that was sent out has been counted.');
    await loadResults();
    await loadAccuracy().catch(() => {});
  }

  const openTab = (sub) => api.showSub(sub);

  /* ------------------------------------------------------------ again, fill, accuracy */
  async function sendAgain(b, only) {
    const what = only === 'differ' ? `the bins on "${b.name}" that did not match the report` : `every bin on "${b.name}"`;
    if (!confirm(`Send ${what} out again as a new list?`)) return;
    const out = only === 'differ' ? $('resultsMsg') : $('cycleMsg');
    try {
      const made = await apiJson(`/api/admin/sessions/${sessionId}/cycle/batches/${b.id}/again`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ only }) });
      msg(out, 'ok', `Sent "${made.batch.name}" — ${made.created} bin${made.created === 1 ? '' : 's'}.`, made.skipped && made.skipped.length ? `${made.skipped.length} already waiting on another list were left off.` : '');
      await refresh();
    } catch (err) { msg(out, 'err', err.message); }
  }
  $('btnAgainDiffer').onclick = () => {
    const b = batches.find((x) => String(x.id) === $('fResultsList').value);
    if (b) sendAgain(b, 'differ');
  };
  $('fFillBy').onchange = () => { $('fillDaysWrap').hidden = $('fFillBy').value !== 'stale'; };
  $('btnFill').onclick = async () => {
    if (!sessionId) return;
    const q = new URLSearchParams({ by: $('fFillBy').value, days: $('fFillDays').value || '0', limit: $('fFillLimit').value || '50', aisle: $('fFillAisle').value.trim() });
    try {
      const r = await apiJson(`/api/admin/sessions/${sessionId}/cycle/suggest?${q}`);
      if (!r.bins.length) return msg($('cycleMsg'), 'warn', 'No bins to fill it with', r.note || (r.by === 'stale' ? 'Every bin was counted in that time, or is already on a list.' : 'Nothing differed on the lists so far.'));
      $('fListBins').value = r.bins.join('\n');
      $('fListFile').value = ''; fileBins = null;
      if (!$('fListName').value.trim()) $('fListName').value = r.by === 'stale' ? `Not counted in ${r.days} days` : 'Differences again';
      $('fListKeepOrder').checked = r.by === 'differ';
      countHint();
      msg($('cycleMsg'), 'ok', `${r.bins.length} bin${r.bins.length === 1 ? '' : 's'} in the box${r.found > r.bins.length ? ` — the first ${r.bins.length} of ${r.found}` : ''}.`, 'Check them over, then Send to the scanners.');
    } catch (err) { msg($('cycleMsg'), 'err', err.message); }
  };

  async function loadAccuracy() {
    const a = await apiJson(`/api/admin/sessions/${sessionId}/cycle/accuracy`);
    const chart = $('accuracyChart');
    chart.replaceChildren();
    $('accuracyCard').hidden = !a.hasReport;
    if (!a.hasReport) return;
    $('accuracySub').textContent = a.overall == null ? 'once a list has bins counted, how many matched the report shows here'
      : `${a.overall}% of counted bins matched the report, over ${a.lists.length} list${a.lists.length === 1 ? '' : 's'}`;
    for (const l of a.lists) {
      const col = document.createElement('div');
      col.className = 'acc-col';
      col.title = `${l.name}: ${l.clean} of ${l.done} bins matched (${l.pct}%)`;
      const bar = document.createElement('i');
      bar.style.height = Math.max(2, l.pct) + '%';
      bar.className = l.pct >= 95 ? 'good' : l.pct >= 80 ? 'fair' : 'poor';
      const v = Object.assign(document.createElement('span'), { className: 'acc-v', textContent: `${Math.round(l.pct)}%` });
      col.append(v, bar);
      chart.appendChild(col);
    }
    table($('accuracyTable'), [{ label: 'List' }, { label: 'Sent' }, { label: 'Bins counted', num: true }, { label: 'Matched', num: true }, { label: 'Accuracy', num: true }],
      [...a.lists].reverse(), (l) => {
        const tr = document.createElement('tr');
        tr.append(cell(l.name), cell(l.at ? new Date(l.at).toLocaleDateString() : '—'), cell(l.done, 'num'), cell(l.clean, 'num'), cell(`${l.pct}%`, 'num'));
        return tr;
      }, 'No list has counted bins yet.');
  }

  /* ------------------------------------------------------------ results */
  async function loadResults() {
    const id = $('fResultsList').value;
    if (!sessionId || !id) {
      $('resultsSub').textContent = ''; $('resultsStats').innerHTML = ''; $('resultsReportHint').textContent = '';
      table($('resultsTable'), [{ label: 'Bin' }], [], () => document.createElement('tr'), 'Send out a list to see what it finds.');
      return;
    }
    const r = await apiJson(`/api/admin/sessions/${sessionId}/cycle/batches/${id}/results`);
    const s = r.summary;
    $('btnAgainDiffer').hidden = !r.hasReport || !s.done;
    $('resultsSub').textContent = `${s.done} of ${s.bins} bins done`;
    $('resultsReportHint').textContent = r.hasReport
      ? 'Compared with the inventory report on this program: what it says beside each count, and the pallets it puts in a counted bin that were not found there.'
      : 'No inventory report on this program, so these are the counts as found. Upload one under Program & data to compare.';
    $('resultsStats').innerHTML = '';
    const stats = [
      [`${s.done} / ${s.bins}`, 'Bins done'], [s.pallets, 'Pallets counted'], [s.empty, 'Bins empty'],
      ...(r.hasReport ? [[s.differ, 'Quantity differs'], [s.wrongBin, 'In another bin on the report'], [s.notOnReport, 'Not on the report'], [s.notFound, 'On the report, not found']] : []),
    ];
    for (const [n, l] of stats) {
      const d = document.createElement('div');
      d.className = 'stat';
      d.innerHTML = '<div class="n"></div><div class="l"></div>';
      d.querySelector('.n').textContent = typeof n === 'number' ? n.toLocaleString() : n;
      d.querySelector('.l').textContent = l;
      $('resultsStats').appendChild(d);
    }
    const cols = [{ label: 'Bin' }, { label: 'Pallet' }, { label: 'Counted', num: true },
      ...(r.hasReport ? [{ label: 'Item' }, { label: 'Report qty', num: true }, { label: 'Report bin' }, { label: 'Difference', num: true }] : []),
      { label: 'Note' }, { label: 'Counted by' }, { label: 'When' }];
    const when = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
    table($('resultsTable'), cols, r.rows, (x) => {
      const tr = document.createElement('tr');
      tr.append(cell(x.bin), cell(x.pallet), cell(x.qty == null ? '—' : x.qty, 'num'));
      if (r.hasReport) {
        tr.append(cell(x.item ? `${x.item}${x.description ? ' — ' + x.description : ''}` : '—'), cell(x.expected == null ? '—' : x.expected, 'num'), cell(x.expectedBin || '—'));
        const d = cell(x.difference == null ? '—' : (x.difference > 0 ? '+' : '') + x.difference, 'num');
        if (x.difference < 0) d.classList.add('diff-neg'); else if (x.difference > 0) d.classList.add('diff-pos');
        tr.append(d);
      }
      tr.append(cell(x.note || ''), cell(x.countedBy || '—'), cell(when(x.at)));
      return tr;
    }, 'Nothing counted on this list yet.');
  }

  /* ------------------------------------------------------------ making a list */
  const typedBins = () => $('fListBins').value.split(/[\s,;]+/).map((b) => b.trim()).filter(Boolean);
  function countHint() {
    const n = new Set(typedBins().map((b) => b.toUpperCase())).size;
    $('listCountHint').textContent = fileBins ? `From ${fileBins.name}${n ? ` — and ${n} typed bin${n === 1 ? '' : 's'} are ignored while a file is chosen` : ''}`
      : n ? `${n} bin${n === 1 ? '' : 's'}` : 'No bins yet';
  }

  async function fileToCsv(file) {
    if (!/\.xls[xm]?$/i.test(file.name)) return file.text();
    if (!window.XLSX) {
      await new Promise((res, rej) => {
        const sc = document.createElement('script');
        sc.src = '/vendor/xlsx.full.min.js';
        sc.onload = res; sc.onerror = () => rej(new Error('Could not load the Excel reader. Save the sheet as CSV instead.'));
        document.head.appendChild(sc);
      });
    }
    const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
    return window.XLSX.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]]);
  }

  $('fListBins').addEventListener('input', countHint);
  $('fListFile').onchange = async () => {
    const file = $('fListFile').files[0];
    if (!file) { fileBins = null; countHint(); return; }
    try { fileBins = { name: file.name, csv: await fileToCsv(file) }; countHint(); }
    catch (err) { fileBins = null; $('fListFile').value = ''; msg($('cycleMsg'), 'err', 'Could not read that file', err.message); }
  };
  $('btnClearList').onclick = () => {
    $('fListBins').value = ''; $('fListFile').value = ''; fileBins = null;
    $('fListName').value = ''; $('fListFor').value = ''; $('fListKeepOrder').checked = false;
    countHint(); clearMsg($('cycleMsg'));
  };
  $('btnSendList').onclick = async () => {
    if (!needSession($('cycleMsg'))) return;
    const body = { name: $('fListName').value, team: $('fListFor').value.trim(), keepOrder: $('fListKeepOrder').checked };
    if (fileBins) body.csv = fileBins.csv; else body.text = $('fListBins').value;
    if (!fileBins && !typedBins().length) return msg($('cycleMsg'), 'err', 'No bins to send', 'Type or paste the bin codes, or choose a file.');
    $('btnSendList').disabled = true;
    try {
      const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/lists`, body);
      const notes = [
        r.added ? `${r.added} bin${r.added === 1 ? ' was' : 's were'} new to the program and joined its bin list${r.added <= 10 ? ` (${r.addedBins.join(', ')})` : ''}` : '',
        r.skipped.length ? `${r.skipped.length} already waiting on another list, left there (${r.skipped.slice(0, 8).join(', ')}${r.skipped.length > 8 ? ' …' : ''})` : '',
        r.repeats ? `${r.repeats} repeated bin${r.repeats === 1 ? '' : 's'} counted once` : '',
      ].filter(Boolean);
      msg($('cycleMsg'), 'ok', `Sent “${r.batch.name}”: ${r.created} bin${r.created === 1 ? '' : 's'} to count${body.team ? ` for ${body.team.toUpperCase()}` : ''}.`,
        (notes.length ? notes.join(' · ') + '. ' : '') + 'They are on the scanners now — a counter sees them at sign-on, or after Refresh.');
      $('fListBins').value = ''; $('fListFile').value = ''; fileBins = null; $('fListName').value = ''; countHint();
      await refresh();
    } catch (err) { msg($('cycleMsg'), 'err', 'Not sent', err.message); }
    finally { $('btnSendList').disabled = false; }
  };

  /* ------------------------------------------------------------ program & data */
  async function upload(kind, text, label) {
    msg($('uploadMsg'), 'warn', `Uploading ${label}…`);
    try {
      const stats = await apiJson(`/api/admin/sessions/${sessionId}/master?kind=${kind}&replace=${$('fReplace').checked ? 1 : 0}`,
        { method: 'POST', headers: { 'content-type': 'text/csv' }, body: text });
      const t = stats.totals;
      msg($('uploadMsg'), 'ok', `Imported ${stats.rows.toLocaleString()} rows from ${label}`,
        `${t.bins.toLocaleString()} bins in ${t.aisles} aisles · ${t.pallets.toLocaleString()} pallets on the report` +
        (stats.excluded ? ` · ${stats.excluded} counted-by-hand bins left out` : ''));
      await refresh();
    } catch (err) { msg($('uploadMsg'), 'err', 'Upload failed', err.message); }
  }

  $('fSessionPick').onchange = (e) => { sessionId = Number(e.target.value) || null; loadSessions(); };
  $('fResultsList').onchange = () => loadResults().catch((err) => msg($('resultsMsg'), 'err', err.message));
  $('btnResultsCsv').onclick = () => {
    const id = $('fResultsList').value;
    if (!sessionId || !id) return msg($('resultsMsg'), 'err', 'No list to download');
    const b = batches.find((x) => String(x.id) === id);
    api.download(`/api/admin/sessions/${sessionId}/cycle/batches/${id}/results.csv`, `cycle-count-${(b ? b.name : id).replace(/[^A-Za-z0-9-]+/g, '-')}.csv`)
      .catch((err) => msg($('resultsMsg'), 'err', err.message));
  };

  $('btnCreate').onclick = async () => {
    try {
      const s = await postJson('/api/admin/sessions', { name: $('fNewName').value, mode: 'cycle' });
      $('fNewName').value = '';
      sessionId = s.id;
      msg($('sessionMsg'), 'ok', `Created “${s.name}”.`, 'Send out a list of bins under Lists. The bin list and the inventory report are optional.');
      await loadSessions();
    } catch (err) { msg($('sessionMsg'), 'err', err.message); }
  };
  $('btnCloseSession').onclick = async () => {
    const s = sessions.find((x) => x.id === sessionId);
    if (!s) return;
    const next = s.status === 'closed' ? 'open' : 'closed';
    if (next === 'closed' && !confirm('Close this program? Scanners will stop being able to send counts.')) return;
    try { await postJson(`/api/admin/sessions/${sessionId}/status`, { status: next }); await loadSessions(); }
    catch (err) { msg($('sessionMsg'), 'err', err.message); }
  };

  $('btnUpload').onclick = async () => {
    const file = $('fFile').files[0];
    if (!file) return msg($('uploadMsg'), 'err', 'Choose a file first');
    if (!needSession($('uploadMsg'))) return;
    try { await upload($('fKind').value, await fileToCsv(file), file.name); $('fFile').value = ''; }
    catch (err) { msg($('uploadMsg'), 'err', 'Upload failed', err.message); }
  };

  document.addEventListener('auth', (e) => {
    if (!e.detail) return show('login');
    show('main');
    loadSessions().catch(() => show('login'));
  });
  document.addEventListener('DOMContentLoaded', () => { api.start().catch(() => show('login')); });
  setInterval(() => { if (api.token && sessionId) refresh().catch(() => {}); }, 30000);
})();
