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
  let share = null;      // the teams an upload is shared between, once reviewed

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
    for (const id of ['dataCard', 'listCard', 'batchCard', 'openCard', 'resultsCard', 'scheduleCard', 'teamsCard']) $(id).hidden = !has;
    if (!has) $('teamCards').innerHTML = '';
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
    teamOf = data.teamOf || {};
    loadTeams().catch(() => {});
    $('fSeparate').checked = !!data.separate;
    $('mergeNote').textContent = data.separate
      ? 'Each upload is its own list (one per team): lists sent the same day are not merged.'
      : 'Everything sent out on the same day goes on that day\'s one list.';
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
        tr.append(tdName, cell(scope.team === 'several' ? 'several' : scope.team ? (teamOf[scope.team] ? `${scope.team} · Team ${teamOf[scope.team]}` : scope.team) : 'anyone'), cell(b.bins, 'num'), cell(b.done, 'num'));
        const td = document.createElement('td');
        const bar = document.createElement('div'); bar.className = 'bar';
        const i = document.createElement('i'); i.style.width = (b.bins ? Math.round((b.done / b.bins) * 100) : 0) + '%';
        bar.appendChild(i); td.appendChild(bar); tr.appendChild(td);
        tr.append(cell(b.teams ? b.teams.split(',').map((x) => (teamOf[x] ? `${x} · Team ${teamOf[x]}` : x)).join(', ') : '—'));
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
        const edit = document.createElement('button');
        edit.className = 'sm'; edit.textContent = 'Edit'; edit.style.marginLeft = '6px';
        edit.title = 'Rename it, change who it is for, put bins on or take them off';
        edit.onclick = () => openEditor(b);
        if (b.strategy !== 'list') edit.style.display = 'none';
        const split = document.createElement('button');
        split.className = 'sm'; split.textContent = 'Split'; split.style.marginLeft = '6px';
        split.title = 'Share the bins still waiting between several counters, a block of aisles each';
        split.onclick = () => openSplit(b);
        if (b.strategy !== 'list' || b.done >= b.bins) split.style.display = 'none';
        const print = document.createElement('button');
        print.className = 'sm'; print.textContent = 'Print'; print.style.marginLeft = '6px';
        print.title = 'The bins still to count, on paper, in the order the gun walks them';
        print.onclick = () => window.open(`/api/admin/sessions/${sessionId}/print/cycle-list/${b.id}?${new URLSearchParams({ t: api.token })}`, '_blank');
        if (b.done >= b.bins) print.style.display = 'none';
        const office = document.createElement('button');
        office.className = 'sm ghost'; office.textContent = 'Office copy'; office.style.marginLeft = '6px';
        office.title = 'The same walk sheet with each bin\'s last count beside it - for the office, not the counter: the count is blind';
        office.onclick = () => window.open(`/api/admin/sessions/${sessionId}/print/cycle-list/${b.id}?${new URLSearchParams({ t: api.token, office: '1' })}`, '_blank');
        if (b.done >= b.bins) office.style.display = 'none';
        tdAct.append(res, edit, split, print, office, again);
        if (b.undo) {
          const undo = document.createElement('button');
          undo.className = 'sm ghost'; undo.textContent = 'Undo edit'; undo.style.marginLeft = '6px';
          undo.title = 'Put the list back as it was before the last Edit (bins counted since stay)';
          undo.onclick = async () => {
            try {
              const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/batches/${b.id}/undo`, {});
              msg($('cycleMsg'), 'ok', `Undone: “${r.batch.name}” is back as it was — ${r.batch.bins} bin${r.batch.bins === 1 ? '' : 's'}.`,
                r.notBack.length ? `${r.notBack.length} went onto another list since, so stay there (${r.notBack.slice(0, 8).join(', ')}).` : '');
              await refresh();
            } catch (err) { msg($('cycleMsg'), 'err', 'Not undone', err.message); }
          };
          tdAct.append(undo);
        }
        tdAct.append(del); tr.appendChild(tdAct);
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
      [{ label: 'Bin' }, { label: 'Aisle' }, { label: 'Level' }, { label: 'List' }, { label: 'Sent' }, { label: 'For / taken by' }, { label: 'Team' }, { label: 'Status' }, { label: 'Last counted' }],
      open.slice(0, 500),
      (r) => {
        const tr = document.createElement('tr');
        // what the bin held last time - the office's, never the gun's
        const l = r.last;
        const last = cell(!l ? 'never' : `${l.date} · ${l.pallets} pallet${l.pallets === 1 ? '' : 's'}, ${l.qty}${l.matched === false ? ' · differed' : l.matched === true ? ' · matched' : ''}`);
        if (l && l.matched === false) last.classList.add('diff-neg');
        if (l) last.title = `Counted by ${l.by || '—'}`;
        tr.append(binCell(r.bin), cell(r.aisle || '—'), cell(r.level || '—'), cell(r.batch || '—'), cell(r.due_date || '—'),
          cell(r.team || 'anyone'), cell(r.teamNo ? `Team ${r.teamNo}` : '—'), cell(r.status === 'taken' ? 'being counted' : 'waiting'), last);
        return tr;
      }, 'Every bin that was sent out has been counted.');
    await loadResults();
    await loadAccuracy().catch(() => {});
    await loadRepeats().catch(() => {});
    await loadSchedule().catch(() => {});
  }

  const openTab = (sub) => api.showSub(sub);

  /* ------------------------------------------------------------ changing a list that is out */
  let editing = null;      // { b, bins: [{bin, status}], remove: Set, add: [] }
  async function openEditor(b) {
    splitting = null; $('listSplit').hidden = true;
    clearMsg($('editMsg'));
    const r = await apiJson(`/api/admin/sessions/${sessionId}/cycle/batches/${b.id}/results`);
    let scope = {};
    try { scope = JSON.parse(b.scope || '{}'); } catch { /* none */ }
    editing = { b, scope, bins: r.bins.map((x) => ({ bin: x.bin, status: x.status })), remove: new Set(), add: [] };
    $('editTitle').textContent = `Change “${b.name}” — sent ${b.due_date}`;
    $('fEditName').value = b.name;
    $('fEditFor').value = scope.team && scope.team !== 'several' ? scope.team : '';
    $('fEditFor').placeholder = scope.team === 'several' ? 'several — type one to give them all to one' : 'anyone — or a clock-in number';
    $('listEdit').hidden = false;
    renderEditChips();
    $('listEdit').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    $('fEditAdd').focus();
  }
  function renderEditChips() {
    const box = $('editChips');
    box.innerHTML = '';
    const e = editing;
    const all = [...e.bins.map((x) => ({ ...x, added: false })), ...e.add.map((bin) => ({ bin, status: 'new', added: true }))];
    for (const x of all.slice(0, CHIP_MAX)) {
      if (x.added) { box.appendChild(chip(x.bin, { cls: 'new', title: 'New on the list', onAction: () => { e.add = e.add.filter((y) => y !== x.bin); renderEditChips(); } })); continue; }
      const gone = e.remove.has(x.bin);
      const done = x.status === 'done';
      box.appendChild(chip(done ? '✓ ' + x.bin : x.bin, { cls: [done ? 'done' : '', gone ? 'gone' : ''].filter(Boolean).join(' '),
        title: done ? 'Counted — taking it off takes its counts out of this list\'s results' : x.status === 'taken' ? 'Being counted right now' : 'Waiting to be counted',
        action: gone ? '↺' : '✕', onAction: () => { if (gone) e.remove.delete(x.bin); else e.remove.add(x.bin); renderEditChips(); } }));
    }
    moreChip(box, all.length);
    const done = e.bins.filter((x) => x.status === 'done').length;
    const left = e.bins.length - e.remove.size + e.add.length;
    const doneOff = e.bins.filter((x) => x.status === 'done' && e.remove.has(x.bin)).length;
    $('editCountHint').textContent = `${left} bin${left === 1 ? '' : 's'}${done ? ` · ${done} counted` : ''}${e.add.length ? ` · ${e.add.length} to add` : ''}${e.remove.size ? ` · ${e.remove.size} to take off` : ''}${doneOff ? ` (${doneOff} counted)` : ''}`;
  }
  wireEntry($('fEditAdd'), $('btnEditAdd'), (bins) => {
    const e = editing;
    if (!e) return;
    const on = new Set(e.bins.map((x) => x.bin));
    let fresh = 0;
    for (const b of bins) {
      if (e.remove.has(b)) { e.remove.delete(b); fresh++; continue; }     // it was coming off: it stays
      if (on.has(b) || e.add.includes(b)) continue;
      e.add.push(b); fresh++;
    }
    renderEditChips();
    if (!fresh) { flashChip($('editChips'), bins[0]); msg($('editMsg'), 'warn', `${bins[0]} is on the list already`); }
    else { clearMsg($('editMsg')); $('editChips').scrollTop = $('editChips').scrollHeight; }
  });
  $('btnEditCancel').onclick = () => { editing = null; $('listEdit').hidden = true; };
  $('btnEditSave').onclick = async () => {
    const e = editing;
    if (!e) return;
    const body = {};
    const name = $('fEditName').value.trim();
    if (name && name !== e.b.name) body.name = name;
    const team = $('fEditFor').value.trim().toUpperCase();
    const wasTeam = e.scope.team && e.scope.team !== 'several' ? e.scope.team : '';
    if (team !== wasTeam && !(e.scope.team === 'several' && !team)) body.team = team;
    if (e.add.length) body.add = e.add;
    if (e.remove.size) body.remove = [...e.remove];
    if (!Object.keys(body).length) return msg($('editMsg'), 'warn', 'Nothing changed');
    const doneOff = e.bins.filter((x) => x.status === 'done' && e.remove.has(x.bin)).map((x) => x.bin);
    if (doneOff.length && !confirm(`Take ${doneOff.length} counted bin${doneOff.length === 1 ? '' : 's'} off (${doneOff.slice(0, 6).join(', ')}${doneOff.length > 6 ? '…' : ''})? `
      + 'Their counts come out of this list\'s results, its accuracy and the adjustments. Undo puts them back.')) return;
    $('btnEditSave').disabled = true;
    try {
      const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/batches/${e.b.id}`, body);
      const notes = [
        r.skipped.length ? `${r.skipped.length} already waiting on another list, left there (${r.skipped.slice(0, 8).join(', ')})` : '',
        r.removedCounted && r.removedCounted.length ? `${r.removedCounted.length} counted bin${r.removedCounted.length === 1 ? '' : 's'} taken off — ${r.voidedLines} line${r.voidedLines === 1 ? '' : 's'} out of the results` : '',
        r.approvedHit && r.approvedHit.length ? `${r.approvedHit.length} of those pallets had an approved adjustment — check Inventory Control → Adjustments` : '',
      ].filter(Boolean);
      editing = null; $('listEdit').hidden = true;
      msg($('cycleMsg'), 'ok', `Saved “${r.batch.name}”: ${r.batch.bins} bin${r.batch.bins === 1 ? '' : 's'}${r.added ? `, ${r.added} put on` : ''}${r.removed ? `, ${r.removed} taken off` : ''}.`,
        (notes.length ? notes.join(' · ') + '. ' : '') + 'The scanners have the change at their next refresh.');
      await refresh();
    } catch (err) { msg($('editMsg'), 'err', 'Not saved', err.message); }
    finally { $('btnEditSave').disabled = false; }
  };

  /* ------------------------------------------------------------ teams for the cycle count
     A roster: team numbers, who is on each, and who signs in on the team's gun. */
  let teamOf = {};          // clock-in number -> team number, for the For column
  const who = (p) => (p.name ? `${p.name} (${p.badge})` : p.badge);
  async function loadTeams() {
    if (!sessionId) return;
    const sid = sessionId;
    const data = await apiJson(`/api/admin/sessions/${sid}/cycle/teams`);
    if (sid !== sessionId) return;
    const dl = $('crewList');
    dl.innerHTML = '';
    for (const e of data.employees) { const o = document.createElement('option'); o.value = e.badge; o.label = e.name; o.textContent = e.name; dl.appendChild(o); }
    const byName = new Map(data.employees.map((e) => [e.name.toUpperCase(), e.badge]));
    $('teamsSub').textContent = data.teams.length
      ? `${data.teams.length} team${data.teams.length === 1 ? '' : 's'} · ${data.teams.reduce((n, t) => n + t.members.length, 0)} people`
      : '';
    const box = $('teamCards');
    box.innerHTML = '';
    if (!data.teams.length) {
      const e = document.createElement('div'); e.className = 'card muted'; e.id = 'teamsEmpty';
      e.textContent = 'No teams yet — add team numbers above.';
      box.appendChild(e);
      return;
    }
    for (const t of data.teams) {
      const card = document.createElement('div');
      card.className = 'card cteam';
      card.dataset.team = t.number;
      const h = document.createElement('h3');
      h.append(`Team ${t.number}`);
      if (t.signedOn) { const tg = document.createElement('span'); tg.className = 'tag MATCH'; tg.textContent = 'signed on'; tg.style.marginLeft = '8px'; h.appendChild(tg); }
      const people = document.createElement('div');
      people.className = 'bin-chips';
      for (const p of t.members) {
        people.appendChild(chip(who(p) + (p.badge === t.lead ? ' · signs in' : ''), { cls: p.badge === t.lead ? 'new' : '', title: p.badge === t.lead ? 'Signs in on the team\'s gun' : 'On this team',
          onAction: async () => {
            try { await apiJson(`/api/admin/sessions/${sessionId}/cycle/teams/${t.id}/members/${encodeURIComponent(p.badge)}`, { method: 'DELETE' }); await loadTeams(); await refresh(); }
            catch (err) { msg($('teamsMsg'), 'err', err.message); }
          } }));
      }
      const none = document.createElement('div'); none.className = 'muted'; none.textContent = t.members.length ? '' : 'Nobody on this team yet.';
      // add a person: clock-in number, or a name from the crew list
      const add = document.createElement('div'); add.className = 'bin-entry'; add.style.marginTop = '8px';
      const inp = document.createElement('input'); inp.setAttribute('list', 'crewList'); inp.placeholder = 'Clock-in number or name'; inp.title = 'Type or scan, then Enter'; inp.autocomplete = 'off'; inp.className = 'cteam-add';
      const go = document.createElement('button'); go.className = 'fit'; go.textContent = 'Add';
      const doAdd = async () => {
        const raw = inp.value.trim();
        if (!raw) return;
        const badge = byName.get(raw.toUpperCase()) || raw.toUpperCase();
        try {
          const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/teams/${t.id}/members`, { badge });
          msg($('teamsMsg'), 'ok', `${r.name || r.badge} is on team ${r.number}.`, r.movedFrom ? `Moved from team ${r.movedFrom}.` : r.lead ? 'They sign in on the team\'s gun.' : '');
          await loadTeams();
          const again = document.querySelector(`.cteam[data-team="${CSS.escape(t.number)}"] .cteam-add`);
          if (again) again.focus();
          await refresh();
        } catch (err) { msg($('teamsMsg'), 'err', err.message); }
      };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doAdd(); } });
      go.onclick = doAdd;
      add.append(inp, go);
      // who signs in on the gun
      const leadRow = document.createElement('div'); leadRow.className = 'inline'; leadRow.style.marginTop = '10px'; leadRow.style.alignItems = 'flex-end';
      const lw = document.createElement('div'); lw.className = 'auto';
      const ll = document.createElement('label'); ll.textContent = 'Signs in on the gun';
      const sel = document.createElement('select'); sel.className = 'cteam-lead';
      for (const p of t.members) { const o = document.createElement('option'); o.value = p.badge; o.textContent = who(p); sel.appendChild(o); }
      if (!t.members.length) { const o = document.createElement('option'); o.value = ''; o.textContent = '— add someone first'; sel.appendChild(o); sel.disabled = true; }
      sel.value = t.lead;
      sel.onchange = async () => {
        try { await postJson(`/api/admin/sessions/${sessionId}/cycle/teams/${t.id}`, { lead: sel.value }); await loadTeams(); }
        catch (err) { msg($('teamsMsg'), 'err', err.message); }
      };
      lw.append(ll, sel);
      leadRow.appendChild(lw);
      if (t.lead) {
        const use = document.createElement('div'); use.className = 'auto muted cteam-use';
        use.append('Use ');
        const b = document.createElement('b'); b.textContent = t.lead; use.appendChild(b);
        use.append(' in a list\'s For box ');
        const cp = document.createElement('button'); cp.className = 'sm ghost'; cp.textContent = 'Copy';
        cp.onclick = () => { navigator.clipboard && navigator.clipboard.writeText(t.lead).catch(() => {}); cp.textContent = 'Copied'; setTimeout(() => { cp.textContent = 'Copy'; }, 1200); };
        use.appendChild(cp);
        leadRow.appendChild(use);
      }
      const rmw = document.createElement('div'); rmw.className = 'auto'; rmw.style.marginLeft = 'auto';
      const rm = document.createElement('button'); rm.className = 'sm danger'; rm.textContent = 'Remove team';
      rm.onclick = async () => {
        if (!confirm(`Remove team ${t.number}${t.members.length ? ` and its ${t.members.length} ${t.members.length === 1 ? 'person' : 'people'}` : ''}? Counts already made are kept.`)) return;
        try { await apiJson(`/api/admin/sessions/${sessionId}/cycle/teams/${t.id}`, { method: 'DELETE' }); msg($('teamsMsg'), 'ok', `Team ${t.number} removed.`); await loadTeams(); await refresh(); }
        catch (err) { msg($('teamsMsg'), 'err', err.message); }
      };
      rmw.appendChild(rm);
      leadRow.appendChild(rmw);
      card.append(h, people, none, add, leadRow);
      box.appendChild(card);
    }
  }
  const addTeam = async () => {
    if (!needSession($('teamsMsg'))) return;
    const n = $('fTeamNo').value.trim();
    if (!n) return msg($('teamsMsg'), 'warn', 'Type a team number first');
    try {
      const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/teams`, { number: n });
      $('fTeamNo').value = '';
      msg($('teamsMsg'), 'ok', `Team ${r.number} added.`, 'Now add the people on it.');
      await loadTeams();
      const inp = document.querySelector(`.cteam[data-team="${CSS.escape(r.number)}"] .cteam-add`);
      if (inp) inp.focus();
    } catch (err) { msg($('teamsMsg'), 'err', err.message); }
  };
  $('btnTeamAdd').onclick = addTeam;
  $('fTeamNo').addEventListener('keydown', (e) => { if (e.key === 'Enter') addTeam(); });

  /* one list per team: lists sent the same day stay apart */
  $('fSeparate').onchange = async () => {
    const on = $('fSeparate').checked;
    try {
      await postJson(`/api/admin/sessions/${sessionId}/cycle/separate`, { on });
      msg($('separateMsg'), 'ok', on ? 'Each upload is now its own list.' : 'Back to one list a day.',
        on ? 'Send one list per team, with For set to that team\'s clock-in number.' : 'Lists sent from now on join the day\'s list. Lists already apart stay apart.');
      await refresh();
    } catch (err) { $('fSeparate').checked = !on; msg($('separateMsg'), 'err', err.message); }
  };

  /* ------------------------------------------------------------ several groups on one list
     Six groups on one list sent to anyone all walk it in the same order and
     leapfrog each other down one aisle. Split gives each a block of aisles. */
  let splitting = null;      // the list being shared out
  let splitTimer = null;
  const splitWho = () => [...new Set($('fSplitWho').value.toUpperCase().split(/[\s,;]+/).filter(Boolean))];
  async function splitPreview() {
    const b = splitting;
    if (!b) return;
    const who = splitWho();
    try {
      const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/batches/${b.id}/split`, { counters: who, preview: true });
      if (b !== splitting) return;
      const on = $('splitOn');
      on.innerHTML = '';
      for (const p of r.signedOn) {
        const c = chip(p.name ? `${p.name} (${p.badge})` : p.badge, { cls: who.includes(p.badge) ? 'done' : '', title: who.includes(p.badge) ? 'Added' : 'Add to the counters',
          action: who.includes(p.badge) ? '✓' : '+',
          onAction: () => { if (!splitWho().includes(p.badge)) { $('fSplitWho').value = [...splitWho(), p.badge].join(' '); splitPreview(); } } });
        on.appendChild(c);
      }
      $('splitOnLabel').hidden = !r.signedOn.length;
      $('btnSplitGo').textContent = r.counted || r.kept.length ? "Share out what's left" : 'Split';
      const box = $('splitPreview');
      box.innerHTML = '';
      const head = document.createElement('div');
      head.className = 'muted';
      head.textContent = `${r.waiting} bin${r.waiting === 1 ? '' : 's'} waiting to share out`
        + (r.counted ? ` · ${r.counted} counted already` : '') + (r.kept.length ? ` · ${r.kept.length} being counted, left with whoever has them` : '');
      box.appendChild(head);
      for (const sh of r.shares) {
        const row = document.createElement('div');
        row.className = 'split-row';
        const who1 = document.createElement('b'); who1.textContent = sh.name ? `${sh.name} (${sh.badge})` : sh.badge;
        row.append(who1, ` — ${sh.aisles || 'nothing'} · ${sh.bins} bin${sh.bins === 1 ? '' : 's'}`);
        box.appendChild(row);
      }
      clearMsg($('splitMsg'));
    } catch (err) {
      if (b === splitting) { $('splitPreview').innerHTML = ''; msg($('splitMsg'), 'warn', err.message); }
    }
  }
  async function openSplit(b) {
    editing = null; $('listEdit').hidden = true;
    splitting = b;
    $('splitTitle').textContent = `Share “${b.name}” between counters`;
    $('fSplitWho').value = '';
    $('splitPreview').innerHTML = '';
    clearMsg($('splitMsg'));
    $('listSplit').hidden = false;
    await splitPreview();
    $('listSplit').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    $('fSplitWho').focus();
  }
  $('fSplitWho').addEventListener('input', () => { clearTimeout(splitTimer); splitTimer = setTimeout(splitPreview, 300); });
  $('btnSplitCancel').onclick = () => { splitting = null; $('listSplit').hidden = true; };
  $('btnSplitGo').onclick = async () => {
    const b = splitting;
    if (!b) return;
    const who = splitWho();
    if (who.length < 2) return msg($('splitMsg'), 'warn', 'Type at least two clock-in numbers', 'One per group, with a space between them — or tap the people signed on.');
    $('btnSplitGo').disabled = true;
    try {
      const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/batches/${b.id}/split`, { counters: who });
      splitting = null; $('listSplit').hidden = true;
      msg($('cycleMsg'), 'ok', `Shared “${r.batch.name}” between ${r.shares.length} counters.`,
        r.shares.map((x) => `${x.name || x.badge}: ${x.aisles} (${x.bins})`).join(' · ') + '. Each gun has its share at its next refresh. Undo puts it back.');
      await refresh();
    } catch (err) { msg($('splitMsg'), 'err', 'Not shared out', err.message); }
    finally { $('btnSplitGo').disabled = false; }
  };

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
  $('btnAdjustOn').onclick = async () => {
    if (!confirm('Send this program\'s differences to Inventory Control → Adjustments? Each one waits there to be approved, with a reason, before it goes to the ERP.')) return;
    try { await postJson(`/api/admin/sessions/${sessionId}/cycle/adjustments`, {}); await loadResults(); msg($('resultsMsg'), 'ok', 'The differences are on Inventory Control → Adjustments, waiting to be approved.'); }
    catch (err) { msg($('resultsMsg'), 'err', err.message); }
  };
  $('btnAdjustGo').onclick = () => api.goto({ page: '/inventory', sub: 'adjust', session: sessionId });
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

  /* bins that missed on their last two lists in a row */
  let repeats = [];
  async function loadRepeats() {
    const r = await apiJson(`/api/admin/sessions/${sessionId}/cycle/repeats`);
    repeats = r.bins || [];
    $('repeatCard').hidden = !r.hasReport || !repeats.length;
    if ($('repeatCard').hidden) return;
    $('repeatSub').textContent = `${repeats.length} bin${repeats.length === 1 ? '' : 's'}`;
    $('btnRepeatFill').hidden = !repeats.some((x) => !x.waiting);
    table($('repeatTable'), [{ label: 'Bin' }, { label: 'Aisle' }, { label: 'Missed in a row', num: true }, { label: 'Last list' }, { label: 'Sent' }, { label: 'Now' }], repeats, (x) => {
      const tr = document.createElement('tr');
      tr.append(binCell(x.bin), cell(x.aisle || '—'), cell(x.inARow, 'num'), cell(x.lastList), cell(x.lastDate || '—'), cell(x.waiting ? 'on a list now' : ''));
      return tr;
    }, 'None.');
  }
  $('btnRepeatFill').onclick = () => {
    const have = typedBins();
    const add = repeats.filter((x) => !x.waiting).map((x) => x.bin).filter((b) => !have.includes(b));
    $('fListBins').value = [...have, ...add].join('\n');
    if (!$('fListName').value.trim()) $('fListName').value = 'Missed twice';
    countHint();
    api.showSub('today');
    msg($('cycleMsg'), 'ok', `${add.length} bin${add.length === 1 ? '' : 's'} in the box.`, 'Check them over, then Send to the scanners.');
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
    // where the stock is off, and who is counting it
    const br = a.breakdown || { byAisle: [], byCounter: [] };
    $('accSplit').hidden = !br.byAisle.length;
    const part = (el, label, rows) => table(el, [{ label }, { label: 'Bins counted', num: true }, { label: 'Matched', num: true }, { label: 'Accuracy', num: true }], rows, (x) => {
      const tr = document.createElement('tr');
      const p = cell(`${x.pct}%`, 'num');
      p.classList.add(x.pct >= 95 ? 'acc-good' : x.pct >= 80 ? 'acc-fair' : 'acc-poor');
      tr.append(cell(x.key), cell(x.done, 'num'), cell(x.clean, 'num'), p);
      return tr;
    }, 'Nothing counted yet.');
    part($('accAisleTable'), 'Aisle', br.byAisle);
    part($('accCounterTable'), 'Counted by', br.byCounter);
  }

  /* ------------------------------------------------------------ a bin's history */
  function binCell(bin) {
    const td = document.createElement('td');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'binlink'; b.textContent = bin;
    b.title = `Every time ${bin} was on a list, and what was found`;
    b.onclick = () => showHistory(bin);
    td.appendChild(b);
    return td;
  }
  async function showHistory(bin) {
    if (!sessionId || !bin) return;
    let h;
    try { h = await apiJson(`/api/admin/sessions/${sessionId}/cycle/history?${new URLSearchParams({ bin })}`); }
    catch (err) { return msg($('resultsMsg'), 'err', err.message); }
    $('histTitle').textContent = h.bin;
    $('histSub').textContent = [h.aisle && `aisle ${h.aisle}`, h.level && `level ${h.level}`, h.description, !h.known && 'not on the bin list',
      `${h.visits.length} time${h.visits.length === 1 ? '' : 's'} on a list`].filter(Boolean).join(' · ');
    const body = $('histBody');
    body.replaceChildren();
    if (h.hasReport) {
      const now = document.createElement('div');
      now.className = 'hint'; now.style.marginTop = '0';
      now.textContent = h.onReport.length ? `The inventory report has here now: ${h.onReport.map((p) => `${p.pallet_id} (${p.sku || '—'}, ${p.expected_qty})`).join(', ')}` : 'The inventory report has nothing in this bin now.';
      body.appendChild(now);
    }
    if (!h.visits.length) body.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'This bin has not been on a list.' }));
    for (const v of h.visits) {
      const d = document.createElement('div');
      d.className = 'hist-visit';
      const head = document.createElement('div');
      const b = document.createElement('b'); b.textContent = `${v.date} — ${v.list || 'list'}`;
      const tag = Object.assign(document.createElement('span'), { className: 'tag ' + ({ matched: 'ok', differed: 'MISSING', counted: 'done' }[v.verdict] || 'open'), textContent: v.verdict });
      head.append(b, tag);
      if (v.by) head.append(Object.assign(document.createElement('span'), { className: 'muted', textContent: ` · ${v.by}` }));
      d.appendChild(head);
      if (v.lines.length) {
        const t = document.createElement('table');
        t.dataset.tools = 'off';
        table(t, [{ label: 'Pallet' }, { label: 'Counted', num: true }, ...(h.hasReport ? [{ label: 'Report', num: true }, { label: 'Difference', num: true }] : []), { label: 'Note' }], v.lines, (x) => {
          const tr = document.createElement('tr');
          tr.append(cell(x.pallet), cell(x.qty == null ? '—' : x.qty, 'num'));
          if (h.hasReport) tr.append(cell(x.expected == null ? '—' : x.expected, 'num'), cell(x.difference == null ? '—' : (x.difference > 0 ? '+' : '') + x.difference, 'num'));
          tr.append(cell(x.note || ''));
          return tr;
        }, '');
        d.appendChild(t);
      }
      body.appendChild(d);
    }
    $('histModal').hidden = false;
  }
  $('btnHistClose').onclick = () => { $('histModal').hidden = true; };
  $('histModal').onclick = (e) => { if (e.target === $('histModal')) $('histModal').hidden = true; };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('histModal').hidden = true; });
  $('fHistBin').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); showHistory($('fHistBin').value.trim().toUpperCase()); } });

  /* ------------------------------------------------------------ the daily list */
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  (() => {
    const box = $('fSchDays');
    DAYS.forEach((d, i) => {
      const l = document.createElement('label');
      const c = Object.assign(document.createElement('input'), { type: 'checkbox', value: String(i) });
      l.append(c, d); box.appendChild(l);
    });
    for (let d = 0; d < 7; d++) $('fSchWeekDay').appendChild(Object.assign(document.createElement('option'), { value: String(d), textContent: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d] }));
    for (let h = 0; h < 24; h++) $('fSchWeekHour').appendChild(Object.assign(document.createElement('option'), { value: String(h), textContent: `${String(h).padStart(2, '0')}:00` }));
    for (let h = 0; h < 24; h++) $('fSchHour').appendChild(Object.assign(document.createElement('option'), { value: String(h), textContent: `${String(h).padStart(2, '0')}:00` }));
  })();
  let draft = null;
  async function loadSchedule() {
    const r = await apiJson(`/api/admin/sessions/${sessionId}/cycle/schedule`);
    const s = r.schedule;
    $('fSchOn').checked = s.on;
    for (const c of $('fSchDays').querySelectorAll('input')) c.checked = s.days.includes(Number(c.value));
    $('fSchHour').value = String(s.hour);
    $('fSchDiffer').value = s.differ; $('fSchLimit').value = s.limit; $('fSchStale').value = s.stale; $('fSchAisle').value = s.aisle || '';
    $('fSchSend').value = s.send ? '1' : '0'; $('fSchTeam').value = s.team || '';
    $('fSchNotify').checked = s.notify; $('fSchBelow').value = s.below || 0;
    $('fSchRepeat').checked = s.repeat !== false;
    $('fSchWeekly').checked = !!s.weekly; $('fSchWeekDay').value = String(s.weekDay ?? 1); $('fSchWeekHour').value = String(s.weekHour ?? 7);
    apiJson(`/api/admin/sessions/${sessionId}/cycle/weekly`).then((w) => {
      $('weeklyPreview').textContent = `The last seven days: ${w.lists} list${w.lists === 1 ? '' : 's'}, ${w.bins} bins counted${w.pct != null ? `, ${w.pct}% matched` : ''}${w.lastWeek.pct != null ? ` (week before ${w.lastWeek.pct}%)` : ''}${w.repeats ? `, ${w.repeats} missed twice in a row` : ''}.${s.lastWeekly ? ` Last sent ${s.lastWeekly}.` : ''}`;
    }).catch(() => {});
    $('schPreview').textContent = `Today that would be ${r.preview} bin${r.preview === 1 ? '' : 's'}.${s.lastRun ? ` Last made ${s.lastRun}.` : ''}`;
    draft = r.draft;
    $('draftBanner').hidden = !draft;
    if (draft) $('draftText').textContent = `Today's list is ready to check: ${draft.bins.length} bin${draft.bins.length === 1 ? '' : 's'}, made by the daily list.`;
  }
  $('btnSchSave').onclick = async () => {
    const body = {
      on: $('fSchOn').checked, days: [...$('fSchDays').querySelectorAll('input:checked')].map((c) => Number(c.value)), hour: Number($('fSchHour').value),
      differ: $('fSchDiffer').value, limit: $('fSchLimit').value, stale: $('fSchStale').value, aisle: $('fSchAisle').value,
      send: $('fSchSend').value === '1', team: $('fSchTeam').value, notify: $('fSchNotify').checked, below: $('fSchBelow').value,
      repeat: $('fSchRepeat').checked, weekly: $('fSchWeekly').checked, weekDay: Number($('fSchWeekDay').value), weekHour: Number($('fSchWeekHour').value),
    };
    try {
      const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/schedule`, body);
      msg($('schMsg'), 'ok', r.schedule.on ? `Saved. From ${String(r.schedule.hour).padStart(2, '0')}:00 on ${r.schedule.days.map((d) => DAYS[d]).join(', ')} the day's list is ${r.schedule.send ? 'sent out' : 'left in the box'} — ${r.preview} bins if it were today.` : 'Saved — the daily list is off.');
      await loadSchedule();
    } catch (err) { msg($('schMsg'), 'err', 'Not saved', err.message); }
  };
  $('btnWeeklyNow').onclick = async () => {
    try {
      const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/weekly`, {});
      msg($('schMsg'), r.sent ? 'ok' : 'err', r.sent ? 'This week\'s summary is on the Teams channel.' : `Not sent: ${r.why}`);
    } catch (err) { msg($('schMsg'), 'err', err.message); }
  };
  $('btnSchRun').onclick = async () => {
    try {
      const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/schedule/run`, {});
      msg($('schMsg'), 'ok', !r.bins ? 'No bins are due — nothing to put on a list today.' : r.sent ? `Sent today's list: ${r.bins} bins.` : `Today's list is in the box on Lists: ${r.bins} bins.`);
      await refresh();
      if (r.draft) { api.showSub('today'); }
    } catch (err) { msg($('schMsg'), 'err', err.message); }
  };
  $('btnDraftUse').onclick = () => {
    if (!draft) return;
    const have = typedBins();
    $('fListBins').value = [...have, ...draft.bins.filter((b) => !have.includes(b))].join('\n');
    if (!$('fListName').value.trim()) $('fListName').value = 'Daily list';
    countHint();
    msg($('cycleMsg'), 'ok', `${draft.bins.length} bins in the box.`, 'Check them over, then Send to the scanners.');
  };
  $('btnDraftDrop').onclick = async () => {
    try { await apiJson(`/api/admin/sessions/${sessionId}/cycle/schedule/draft`, { method: 'DELETE' }); } catch { /* the banner goes anyway */ }
    draft = null; $('draftBanner').hidden = true;
  };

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
    // the differences, as adjustments on Inventory Control
    const adj = r.adjust || {};
    $('adjustLine').hidden = !r.hasReport || !s.differ && !s.notFound && !s.notOnReport;
    $('btnAdjustOn').hidden = !!adj.on || !adj.mayApprove;
    $('btnAdjustGo').hidden = !adj.on;
    $('adjustText').textContent = adj.on
      ? 'Each difference is an adjustment on Inventory Control, waiting there to be approved — its state is beside it.'
      : adj.mayApprove ? 'Turn the differences into adjustments, approved on Inventory Control before they go to the ERP:'
        : 'An admin can send these differences to Inventory Control → Adjustments for approval.';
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
    const cols = [{ label: 'Bin' }, { label: 'Pallet' }, { label: 'Label' }, { label: 'Counted', num: true },
      ...(r.hasReport ? [{ label: 'Item' }, { label: 'Report qty', num: true }, { label: 'Report bin' }, { label: 'Difference', num: true }] : []),
      { label: 'Note' }, ...(adj.on ? [{ label: 'Adjustment' }] : []), { label: 'Counted by' }, { label: 'Team' }, { label: 'When' }];
    const when = (t) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
    // the team picker: every team that counted on this list; it narrows the rows, not the totals
    const tSel = $('fResultsTeam');
    const keepTeam = tSel.value;
    const teamsHere = [...new Set(r.rows.map((x) => x.team).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true }));
    tSel.innerHTML = '<option value="">All teams</option>' + teamsHere.map((t) => `<option value="${String(t).replace(/"/g, '&quot;')}">Team ${String(t).replace(/</g, '&lt;')}</option>`).join('');
    tSel.value = teamsHere.includes(keepTeam) ? keepTeam : '';
    const shown = tSel.value ? r.rows.filter((x) => x.team === tSel.value) : r.rows;
    table($('resultsTable'), cols, shown, (x) => {
      const tr = document.createElement('tr');
      tr.append(binCell(x.bin), cell(x.pallet), cell(x.label || '—'), cell(x.qty == null ? '—' : x.qty, 'num'));
      if (r.hasReport) {
        tr.append(cell(x.item ? `${x.item}${x.description ? ' — ' + x.description : ''}` : '—'), cell(x.expected == null ? '—' : x.expected, 'num'), cell(x.expectedBin || '—'));
        const d = cell(x.difference == null ? '—' : (x.difference > 0 ? '+' : '') + x.difference, 'num');
        if (x.difference < 0) d.classList.add('diff-neg'); else if (x.difference > 0) d.classList.add('diff-pos');
        tr.append(d);
      }
      tr.append(cell(x.note || ''));
      if (adj.on) {
        const td = document.createElement('td');
        if (x.adjustment) td.appendChild(Object.assign(document.createElement('span'), { className: 'tag ' + ({ approved: 'ok', rejected: 'off', auto: 'auto', pending: 'open' }[x.adjustment] || ''), textContent: x.adjustment }));
        tr.appendChild(td);
      }
      tr.append(cell(x.countedBy || '—'), cell(x.team ? `Team ${x.team}` : '—'), cell(when(x.at)));
      return tr;
    }, 'Nothing counted on this list yet.');
  }

  /* ------------------------------------------------------------ making a list */
  /* A bin a line: typed or scanned into the box, Enter (or the scanner's own
     Enter, or Tab) puts it on the list and empties the box for the next. A paste
     of many goes on all at once. The text box underneath is the same list. */
  const splitBins = (t) => String(t || '').split(/[\s,;]+/).map((b) => b.trim().toUpperCase()).filter(Boolean);
  const typedBins = () => [...new Set(splitBins($('fListBins').value))];
  const CHIP_MAX = 400;
  function chip(text, { cls = '', title = '', action = '', onAction = null } = {}) {
    const c = document.createElement('span');
    c.className = 'bin-chip' + (cls ? ' ' + cls : '');
    c.dataset.bin = text;
    c.append(text);
    if (title) c.title = title;
    if (onAction) {
      const x = document.createElement('button');
      x.type = 'button'; x.textContent = action || '✕';
      x.title = action === '↺' ? 'Put it back' : action === '+' ? `Add ${text}` : action === '✓' ? 'Added' : `Take ${text} off`;
      x.setAttribute('aria-label', x.title);
      x.onclick = onAction;
      c.appendChild(x);
    }
    return c;
  }
  function moreChip(box, n) {
    if (n > CHIP_MAX) { const m = document.createElement('span'); m.className = 'bin-chip more'; m.textContent = `+${(n - CHIP_MAX).toLocaleString()} more — see them as text`; box.appendChild(m); }
  }
  function flashChip(box, bin) {
    const c = [...box.querySelectorAll('.bin-chip')].find((x) => x.dataset.bin === bin);
    if (c) { c.classList.remove('flash'); void c.offsetWidth; c.classList.add('flash'); c.scrollIntoView({ block: 'nearest' }); }
  }
  /* the entry box: Enter, Tab with something typed, or a paste of several */
  function wireEntry(input, button, take) {
    const go = () => { const bins = splitBins(input.value); input.value = ''; if (bins.length) take(bins); input.focus(); };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || (e.key === 'Tab' && input.value.trim())) { e.preventDefault(); go(); }
    });
    // a one-line box drops the line breaks of a pasted column, so the paste is read here, whole
    input.addEventListener('paste', (e) => {
      const text = e.clipboardData && e.clipboardData.getData('text');
      if (!text || splitBins(text).length < 2) return;
      e.preventDefault();
      const bins = splitBins(input.value + ' ' + text);
      input.value = '';
      take(bins); input.focus();
    });
    button.onclick = go;
  }

  function renderListChips() {
    const box = $('binChips');
    box.innerHTML = '';
    const bins = typedBins();
    for (const b of bins.slice(0, CHIP_MAX)) {
      box.appendChild(chip(b, { onAction: () => {
        $('fListBins').value = typedBins().filter((x) => x !== b).join('\n');
        countHint();
      } }));
    }
    moreChip(box, bins.length);
  }
  wireEntry($('fBinAdd'), $('btnBinAdd'), (bins) => {
    const have = typedBins();
    const fresh = bins.filter((b) => !have.includes(b));
    $('fListBins').value = [...have, ...fresh].join('\n');
    countHint();
    const box = $('binChips');
    if (fresh.length) box.scrollTop = box.scrollHeight;
    else flashChip(box, bins[0]);       // already on it: show where
    if (!fresh.length) msg($('cycleMsg'), 'warn', `${bins[0]} is on the list already`);
    else clearMsg($('cycleMsg'));
  });

  function countHint() {
    const n = typedBins().length;
    $('listCountHint').textContent = fileBins ? `From ${fileBins.name}${n ? ` — and ${n} typed bin${n === 1 ? '' : 's'} are ignored while a file is chosen` : ''}`
      : n ? `${n} bin${n === 1 ? '' : 's'}` : 'No bins yet';
    renderListChips();
    if (share && $('fShareOn').checked) renderShare();      // a bin taken off or added: the teams' shares again
  }

  async function loadXlsx() {
    if (!window.XLSX) {
      await new Promise((res, rej) => {
        const sc = document.createElement('script');
        sc.src = '/vendor/xlsx.full.min.js';
        sc.onload = res; sc.onerror = () => rej(new Error('Could not load the Excel reader. Save the sheet as CSV instead.'));
        document.head.appendChild(sc);
      });
    }
  }
  async function fileToCsv(file) {
    if (!/\.xls[xm]?$/i.test(file.name)) return file.text();
    await loadXlsx();
    const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
    return window.XLSX.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]]);
  }

  /* A file to start from: the Bin column the uploader reads, a bin a row, and how to use it */
  async function downloadSample(e) {
    e.preventDefault();
    try { await loadXlsx(); } catch (err) { return msg($('cycleMsg'), 'err', err.message); }
    const X = window.XLSX;
    const bins = ['F01A001', 'F01A002', 'F01A003', 'F01B001', 'F01B002', 'F02A001', 'F02A002', 'F02B001', 'F03A001', 'F03A002'];
    const sheet = X.utils.aoa_to_sheet([['Bin', 'Team'], ...bins.map((b) => [b, ''])]);
    sheet['!cols'] = [{ wch: 14 }, { wch: 8 }];
    const how = X.utils.aoa_to_sheet([
      ['How to use this file'],
      ['1. Replace the example bins in the Bins sheet with yours: one bin code a row, under the Bin heading. Keep the heading.'],
      ['2. Team is optional. Leave it blank and set how many bins each team gets on the page, after Upload to review. Or put a team number (as on Cycle counts → Teams) beside each bin: each team then gets a list of its own with its bins.'],
      ['3. Save it, then on Cycle counts → Lists choose it under "2 Upload a file" and press Upload to review.'],
      ['4. Check it. Several teams: tick Share between teams and set how many bins each gets (or let the Team column say). One team: put the clock-in number that signs in on its gun in For. Then Send to the scanners.'],
      ['Only the first sheet is read, and only its Bin and Team columns; other columns are ignored. A bin listed twice is counted once.'],
    ]);
    how['!cols'] = [{ wch: 110 }];
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, sheet, 'Bins');
    X.utils.book_append_sheet(wb, how, 'How to');
    X.writeFile(wb, 'cycle-count-list-sample.xlsx');
  }
  $('btnSampleXlsx').onclick = downloadSample;
  $('btnSampleXlsx2').onclick = downloadSample;

  $('fListBins').addEventListener('input', countHint);
  $('fListFile').onchange = async () => {
    const file = $('fListFile').files[0];
    if (!file) { fileBins = null; countHint(); return; }
    try { fileBins = { name: file.name, csv: await fileToCsv(file) }; countHint(); }
    catch (err) { fileBins = null; $('fListFile').value = ''; msg($('cycleMsg'), 'err', 'Could not read that file', err.message); }
    syncUploadBtn();
  };
  const syncUploadBtn = () => { $('btnUploadReview').disabled = !fileBins; $('btnUploadReview').title = fileBins ? `Load ${fileBins.name} to check it before it goes out` : 'Choose a file first'; };

  /* Upload to review: the file's bins into the box, and what sending them would do -
     nothing goes to the scanners until Send. A thousand bins or more at once is fine. */
  const fmt = (n) => Number(n).toLocaleString();
  const some = (list, n = 20) => list.slice(0, n).join(', ') + (list.length > n ? ` …and ${fmt(list.length - n)} more` : '');
  function hideReview() { $('reviewBox').hidden = true; $('reviewLines').innerHTML = ''; share = null; $('shareBox').hidden = true; $('shareNoTeams').hidden = true; $('fShareOn').checked = false; $('shareBody').hidden = true; $('fListFor').disabled = false; }

  /* ---- one upload shared between teams: each team's bins, a list of its own.
     By count: the bins in walk order, a block for each team in turn. Or, when the
     file has a Team column, the file says which team counts which bin. */
  // share: { teams: [{number, signsIn, name, people}], fileTeams: {bin: team} | null, counts: {team: n}, off: Set }
  const walkOrder = (bins) => ($('fListKeepOrder').checked ? bins : [...bins].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
  function shareSetup(r) {
    // a second look (For changed, Share ticked) reads the box, not the file: the file's teams stay
    const fresh = r.fileTeams && Object.keys(r.fileTeams).length ? r.fileTeams : null;
    const fileTeams = fresh || (share && share.fileTeams) || null;
    const keep = share;
    share = { teams: r.teams || [], fileTeams, counts: keep ? keep.counts : {}, off: keep ? keep.off : new Set() };
    $('shareBox').hidden = !share.teams.length && !fileTeams;
    $('shareNoTeams').hidden = !!(share.teams.length || fileTeams);
    if (fresh) { $('fShareOn').checked = true; }
    if ($('fShareOn').checked && !Object.keys(share.counts).length) shareEven();
    renderShare();
  }
  function shareEven() {
    if (!share || share.fileTeams) return;
    const on = share.teams.filter((t) => !share.off.has(t.number));
    const n = typedBins().length;
    on.forEach((t, i) => { share.counts[t.number] = Math.floor(n / on.length) + (i < n % on.length ? 1 : 0); });
    share.teams.filter((t) => share.off.has(t.number)).forEach((t) => { share.counts[t.number] = 0; });
  }
  /* what each team would be sent now: [{team, bins}], and what is wrong, if anything */
  function sharePlan() {
    const bins = walkOrder(typedBins());
    if (share.fileTeams) {
      const by = new Map();
      const none = [];
      for (const b of bins) { const t = share.fileTeams[b]; if (!t) none.push(b); else { if (!by.has(t)) by.set(t, []); by.get(t).push(b); } }
      const known = new Set(share.teams.map((t) => String(t.number).toUpperCase()));
      const unknown = [...by.keys()].filter((t) => !known.has(String(t).toUpperCase()));
      const problem = unknown.length ? `Team ${unknown.join(', ')} in the file ${unknown.length === 1 ? 'is' : 'are'} not on Cycle counts → Teams — add ${unknown.length === 1 ? 'it' : 'them'} there first.`
        : none.length ? `${fmt(none.length)} bin${none.length === 1 ? ' has' : 's have'} no team in the file (${some(none, 8)}) — give ${none.length === 1 ? 'it' : 'them'} one, or take ${none.length === 1 ? 'it' : 'them'} off the list.` : '';
      return { shares: [...by].map(([team, b]) => ({ team, bins: b })), total: bins.length, given: bins.length - none.length, problem };
    }
    const shares = [];
    let at = 0;
    for (const t of share.teams) {
      if (share.off.has(t.number)) continue;
      const n = Math.max(0, Math.floor(Number(share.counts[t.number]) || 0));
      shares.push({ team: t.number, bins: bins.slice(at, at + n) });
      at += n;
    }
    const given = Math.min(at, bins.length);
    const problem = at > bins.length ? `That is ${fmt(at)} bins given out, and the list has ${fmt(bins.length)} — take ${fmt(at - bins.length)} off.`
      : at < bins.length ? `${fmt(bins.length - at)} bin${bins.length - at === 1 ? ' is' : 's are'} not given to a team yet — add ${bins.length - at === 1 ? 'it' : 'them'}, or Share evenly.` : '';
    return { shares: shares.filter((x) => x.bins.length), total: bins.length, given, problem };
  }
  function renderShare() {
    if (!share) return;
    const on = $('fShareOn').checked;
    $('shareBody').hidden = !on;
    $('fListFor').disabled = on;
    if (!on) return;
    const file = !!share.fileTeams;
    const fileCount = {};
    if (file) for (const b of typedBins()) { const t = share.fileTeams[b]; if (t) fileCount[t] = (fileCount[t] || 0) + 1; }
    $('shareFrom').textContent = file ? 'From the file’s Team column: each bin goes to the team the file gives it.'
      : 'The bins in walk order, a block for each team in turn — so each team keeps to its own aisles.';
    const rows = file
      ? [...new Set([...Object.keys(fileCount), ...share.teams.map((t) => t.number)])].filter((n) => fileCount[n])
        .map((n) => share.teams.find((t) => String(t.number).toUpperCase() === String(n).toUpperCase()) || { number: n, signsIn: '', name: '', missing: true })
      : share.teams;
    $('shareRows').innerHTML = '';
    for (const t of rows) {
      const tr = document.createElement('tr');
      const off = !file && share.off.has(t.number);
      tr.className = off ? 'off' : '';
      tr.dataset.team = t.number;
      const c0 = document.createElement('td');
      if (!file) {
        const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: !off, title: 'Give this team a share' });
        cb.onchange = () => { if (cb.checked) share.off.delete(t.number); else share.off.add(t.number); shareEven(); renderShare(); };
        c0.appendChild(cb);
      }
      const c1 = document.createElement('td'); c1.textContent = `Team ${t.number}`;
      const c2 = document.createElement('td');
      c2.textContent = t.missing ? 'not on the Teams tab' : t.signsIn ? `${t.name ? `${t.name} (${t.signsIn})` : t.signsIn}` : 'nobody on it yet';
      if (t.missing || !t.signsIn) c2.className = 'bad';
      const c3 = document.createElement('td'); c3.className = 'num';
      if (file) c3.textContent = fmt(fileCount[t.number] || 0);
      else {
        const inp = Object.assign(document.createElement('input'), { type: 'number', min: 0, step: 1, value: off ? 0 : (share.counts[t.number] ?? 0), disabled: off });
        inp.oninput = () => { share.counts[t.number] = Number(inp.value) || 0; shareTotal(); };
        c3.appendChild(inp);
      }
      tr.append(c0, c1, c2, c3);
      $('shareRows').appendChild(tr);
    }
    $('btnShareEven').hidden = file;
    shareTotal();
  }
  function shareTotal() {
    const p = sharePlan();
    const el = $('shareTotal');
    el.textContent = p.problem || `All ${fmt(p.total)} bins given out — ${p.shares.length} list${p.shares.length === 1 ? '' : 's'} on Send: ${p.shares.map((x) => `Team ${x.team} ${fmt(x.bins.length)}`).join(' · ')}.`;
    el.className = 'auto share-total ' + (p.problem ? 'bad' : 'good');
  }
  $('fShareOn').onchange = () => {
    if ($('fShareOn').checked && share && !share.fileTeams && !Object.keys(share.counts).length) shareEven();
    renderShare();
    if (typedBins().length) reviewNow(null).catch(() => {});      // the review's For and today's-list lines follow
  };
  $('btnShareEven').onclick = () => { shareEven(); renderShare(); };
  async function reviewNow(fromFile) {
    const body = { name: $('fListName').value, team: $('fListFor').value.trim(), keepOrder: $('fListKeepOrder').checked, preview: true };
    if (fromFile) body.csv = fromFile.csv; else body.text = $('fListBins').value;
    const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/lists`, body);
    const lines = [];
    const add = (text, cls = '') => lines.push([text, cls]);
    add(`${fmt(r.bins.length)} bin${r.bins.length === 1 ? '' : 's'} to send${body.keepOrder ? ', walked in the order given' : ', walked in bin order'}.`, r.bins.length ? 'ok' : 'err');
    if (r.newBins.length) add(`${fmt(r.newBins.length)} new to the program — they join its bin list (${some(r.newBins, 10)}).`);
    if (r.skipped.length) add(`${fmt(r.skipped.length)} already waiting on another list — left off: ${some(r.skipped)}.`, 'warn');
    if (r.already.length) add(`${fmt(r.already.length)} on today's list already — left off: ${some(r.already)}.`, 'warn');
    if (r.repeats) add(`${fmt(r.repeats)} listed twice — counted once.`);
    const shared = (r.fileTeams && Object.keys(r.fileTeams).length) || (share && share.fileTeams && $('fShareOn').checked) || $('fShareOn').checked;
    if (shared) add('Shared between teams: each team’s bins go out as a list of its own, for the person who signs in for it.', 'ok');
    else if (!r.forBadge) add('For is blank: anyone signed on to the cycle count can take these bins. Put a clock-in number in For to give them to one team.', 'warn');
    else if (!r.forKnown) add(`For ${r.forBadge} is not on the crew list — check the clock-in number.`, 'err');
    else add(`For ${r.forName ? `${r.forName} (${r.forBadge})` : r.forBadge}${r.forTeam ? ` · Team ${r.forTeam}` : ' — not on a team (Cycle counts → Teams)'}.`, 'ok');
    if (!shared) add(r.joins ? `Joins today's list “${r.joins}”.` : 'Goes out as its own list.');
    if (r.fileTeams && Object.keys(r.fileTeams).length) add(`The file has a Team column: ${fmt(new Set(Object.values(r.fileTeams)).size)} team${new Set(Object.values(r.fileTeams)).size === 1 ? '' : 's'} — each gets a list of its own (below).`, 'ok');
    $('reviewLines').innerHTML = '';
    for (const [t, cls] of lines) { const li = document.createElement('li'); li.textContent = t; if (cls) li.className = cls; $('reviewLines').appendChild(li); }
    $('reviewFile').textContent = fromFile ? `from ${fromFile.name}` : '';
    $('reviewBox').hidden = false;
    shareSetup(r);
    return r;
  }
  $('btnUploadReview').onclick = async () => {
    if (!needSession($('cycleMsg')) || !fileBins) return;
    const f = fileBins;
    $('btnUploadReview').disabled = true;
    share = null; $('fShareOn').checked = false;          // a new file: its own teams, if it has any
    try {
      const r = await reviewNow(f);
      // the reviewed bins are what gets sent: into the box, the file let go
      $('fListBins').value = r.bins.join('\n');
      $('fListFile').value = ''; fileBins = null;
      if (!$('fListName').value.trim()) $('fListName').value = f.name.replace(/\.(xlsx|xlsm|xls|csv|tsv|txt)$/i, '');
      countHint();
      msg($('cycleMsg'), r.bins.length ? 'ok' : 'warn', r.bins.length ? `${fmt(r.bins.length)} bins loaded from ${f.name} — check them, then Send to the scanners.` : `Nothing to send from ${f.name}`,
        r.bins.length ? '' : 'Every bin in it is already waiting on a list.');
      $('reviewBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (err) { msg($('cycleMsg'), 'err', 'Could not review that file', err.message); }
    finally { syncUploadBtn(); }
  };
  // a change to For, after a review, is checked again
  $('fListFor').addEventListener('change', () => { if (!$('reviewBox').hidden && typedBins().length) reviewNow(null).catch(() => {}); });
  $('btnClearList').onclick = () => {
    $('fListBins').value = ''; $('fListFile').value = ''; fileBins = null;
    $('fListName').value = ''; $('fListFor').value = ''; $('fListKeepOrder').checked = false;
    countHint(); clearMsg($('cycleMsg')); hideReview(); syncUploadBtn();
  };
  $('btnSendList').onclick = async () => {
    if (!needSession($('cycleMsg'))) return;
    const body = { name: $('fListName').value, team: $('fListFor').value.trim(), keepOrder: $('fListKeepOrder').checked };
    if (fileBins) body.csv = fileBins.csv; else body.text = $('fListBins').value;
    if (!fileBins && !typedBins().length) return msg($('cycleMsg'), 'err', 'No bins to send', 'Type or paste the bin codes, or choose a file.');
    /* shared between teams: a list each */
    if (share && $('fShareOn').checked && !$('reviewBox').hidden && !fileBins) {
      const p = sharePlan();
      if (p.problem) return msg($('cycleMsg'), 'err', 'Not sent — the teams’ shares do not add up', p.problem);
      $('btnSendList').disabled = true;
      try {
        const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/lists`, { name: $('fListName').value, keepOrder: $('fListKeepOrder').checked, shares: p.shares });
        const skipped = r.lists.reduce((n, l) => n + (l.skipped || []).length, 0);
        msg($('cycleMsg'), 'ok', `Sent ${r.lists.length} list${r.lists.length === 1 ? '' : 's'}, one per team: ${r.lists.map((l) => `Team ${l.team} — ${fmt(l.created)} bins for ${l.for}`).join(' · ')}.`,
          (skipped ? `${fmt(skipped)} already waiting on another list, left there. ` : '') + 'Each team’s gun is offered only its own list.');
        $('fListBins').value = ''; $('fListFile').value = ''; fileBins = null; $('fListName').value = ''; countHint(); hideReview(); syncUploadBtn();
        await refresh();
      } catch (err) { msg($('cycleMsg'), 'err', 'Not sent', err.message); }
      finally { $('btnSendList').disabled = false; renderShare(); }
      return;
    }
    $('btnSendList').disabled = true;
    try {
      const r = await postJson(`/api/admin/sessions/${sessionId}/cycle/lists`, body);
      const notes = [
        r.added ? `${r.added} bin${r.added === 1 ? ' was' : 's were'} new to the program and joined its bin list${r.added <= 10 ? ` (${r.addedBins.join(', ')})` : ''}` : '',
        r.skipped.length ? `${r.skipped.length} already waiting on another list, left there (${r.skipped.slice(0, 8).join(', ')}${r.skipped.length > 8 ? ' …' : ''})` : '',
        r.already && r.already.length ? `${r.already.length} on today's list already (${r.already.slice(0, 8).join(', ')}${r.already.length > 8 ? ' …' : ''})` : '',
        r.repeats ? `${r.repeats} repeated bin${r.repeats === 1 ? '' : 's'} counted once` : '',
      ].filter(Boolean);
      msg($('cycleMsg'), 'ok', r.merged
          ? `Added ${r.created} bin${r.created === 1 ? '' : 's'} to today's list “${r.batch.name}” — ${r.batch.bins} on it now${body.team ? `; these for ${body.team.toUpperCase()}` : ''}.`
          : `Sent “${r.batch.name}”: ${r.created} bin${r.created === 1 ? '' : 's'} to count${body.team ? ` for ${body.team.toUpperCase()}` : ''}.`,
        (notes.length ? notes.join(' · ') + '. ' : '') + 'They are on the scanners now — a counter sees them at sign-on, or after Refresh.');
      $('fListBins').value = ''; $('fListFile').value = ''; fileBins = null; $('fListName').value = ''; countHint(); hideReview(); syncUploadBtn();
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
  $('fResultsTeam').onchange = () => loadResults().catch((err) => msg($('resultsMsg'), 'err', err.message));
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
