/* Shared editing page: anyone with the link can improve the letter, one section at a time.
   The page asks the server for the current state every few seconds, so edits, editor names
   and "is editing now" badges appear for everyone without reloading. */
(function () {
  'use strict';
  var A = window.App, C = A.C, esc = A.esc, renderBlocks = A.renderBlocks, fillPlaceholders = A.fillPlaceholders, rpc = A.rpc, openModal = A.openModal;
  function $(s, r) { return (r || document).querySelector(s); }

  var NAME_KEY = 'ucr_editor_name', POLL_MS = 3000;
  var client = (Math.random().toString(36).slice(2) + Date.now().toString(36)).slice(0, 24);
  var name = ''; try { name = (localStorage.getItem(NAME_KEY) || '').replace(/\s+/g, ' ').trim().slice(0, 40); } catch (e) {}
  var S = null;          // last state from the server
  var els = {};          // block id → element
  var editing = null;    // { id, baseRev, baseBody, el, box, ta, busy, gone }
  var inflight = null, firstRender = true, mineUntil = 0;
  var H = null;          // history dialog: { list, block, details }
  var PENCIL = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4"/></svg>';

  var BUBBLE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M4 5h16v11H10l-5 4v-4H4z"/></svg>';

  var MSG = {
    closed: 'Editing has just closed, so this change can no longer be saved. Copy your text if you want to keep it.',
    placeholder: 'Please keep {DATE} and {N} in this section. They are replaced by the date and the number of signatures.',
    body: 'This section is too long. Please keep it under 6,000 characters.',
    letter: 'The letter cannot be empty, and it cannot be longer than 20,000 characters.',
    busy: 'Many people are saving right now. Please try again in a minute.',
    full: 'The history is full. Please contact the organiser.',
    network: 'Could not reach the server. Your text is still here. Please try again.',
    not_found: 'That version could not be found.'
  };

  function toast(msg, isErr) {
    var t = $('#toast'); t.textContent = msg; t.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.className = 'toast'; }, 4500);
  }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function labelOf(body) { var l = String(body || '').split('\n')[0].replace(/\s+/g, ' ').trim(); return l.length > 48 ? l.slice(0, 46) + '…' : l; }
  function ago(at) {
    if (!at || !S) return '';
    var d = Math.max(0, S.now - at);
    if (d < 45) return 'just now';
    if (d < 3600) return Math.max(1, Math.round(d / 60)) + ' min ago';
    if (d < 86400) { var h = Math.round(d / 3600); return h + (h === 1 ? ' hour ago' : ' hours ago'); }
    var dd = Math.round(d / 86400); return dd + (dd === 1 ? ' day ago' : ' days ago');
  }
  // same clean-up as the server, to tell "nothing changed" apart from a real edit
  function norm(t) {
    return String(t || '').replace(/\r\n?/g, '\n').split('\n').map(function (l) { return l.replace(/[ \t]+$/, ''); }).join('\n')
      .split(/\n[ \t]*\n/).map(function (b) { return b.replace(/^[ \t\n]+|[ \t\n]+$/g, ''); }).filter(Boolean).join('\n\n');
  }
  function blockById(id) { return S ? S.blocks.filter(function (b) { return b.id === id; })[0] : null; }
  function dialog() { var d = document.getElementById('app-dialog'); return d && d.hasAttribute('open') ? d : null; }
  function setDlg(html, title) { var d = dialog(); if (!d) return; if (title) $('.dlg-title', d).textContent = title; $('.dlg-body', d).innerHTML = html; $('.dlg-panel', d).scrollTop = 0; }

  // ---- talking to the server -------------------------------------------
  function fetchState(extra) {
    var p = { client: client };
    if (editing && name) { p.editing = String(editing.id); p.name = name; }
    if (extra) Object.keys(extra).forEach(function (k) { p[k] = extra[k]; });
    return rpc('wiki_state', { p: p });
  }
  function refresh(extra) {
    return fetchState(extra).then(function (st) { S = st; $('#load-error').hidden = true; render(); return st; });
  }
  function tick() {
    if (document.hidden || inflight) return;
    inflight = refresh().catch(onLoadError).then(function () { inflight = null; });
  }
  function onLoadError(e) {
    if (S) { $('#live').textContent = 'Reconnecting…'; return; }
    var notReady = e && (e.status === 404 || /find the function|does not exist/i.test(String(e.message)));
    $('#load-error-title').textContent = notReady ? 'The editing page is being set up' : 'Could not load the letter';
    $('#load-error-text').textContent = notReady ? 'It will open shortly. Please try again in a few minutes.' : 'Please check your connection and reload. If it keeps happening, contact the organiser.';
    $('#load-error').hidden = false;
  }

  // ---- drawing -----------------------------------------------------------
  function flash(el) { el.classList.add('flash'); clearTimeout(el._f); el._f = setTimeout(function () { el.classList.remove('flash'); }, 2600); }

  function makeBlock(b) {
    var el = document.createElement('section');
    el.className = 'wb'; el.setAttribute('data-id', b.id);
    el.innerHTML = '<div class="wb-view"><div class="wb-body letter"></div><div class="wb-tools">' +
      '<button type="button" class="wb-edit">' + PENCIL + '</button>' +
      '<button type="button" class="wb-note" aria-expanded="false" hidden>' + BUBBLE + '<span class="wb-note-n" hidden></span></button></div></div>' +
      '<div class="wb-meta"><span class="wb-who"></span><button type="button" class="linklike wb-cbtn" hidden>Add a comment</button>' +
      '<span class="wb-live" hidden></span><button type="button" class="linklike wb-hist">History</button></div>' +
      '<div class="wb-thread" hidden></div>';
    return el;
  }

  function updateBlock(el, b, isNew) {
    var sig = [b.rev, S.count, S.today_nz, b.body].join('|');
    if (el._sig !== sig) {
      var changed = !isNew && el._body !== b.body;
      el._sig = sig; el._body = b.body;
      $('.wb-body', el).innerHTML = renderBlocks(fillPlaceholders(b.body, S.today_nz, S.count));
      $('.wb-edit', el).setAttribute('aria-label', 'Edit this section: ' + labelOf(b.body));
      if (changed || (isNew && !firstRender)) {
        if (editing && editing.id === b.id) conflictNotice(b);
        else {
          flash(el);
          if (b.by && Date.now() > mineUntil) toast(b.by + ' edited “' + labelOf(b.body) + '”');
        }
      }
    }
    var who = b.by ? 'Edited by <strong>' + esc(b.by) + '</strong> · ' + esc(ago(b.at)) : 'Original text';
    var others = b.editing || [];
    var live = others.length ? others.join(', ') + (others.length === 1 ? ' is' : ' are') + ' editing now' : '';
    // comments: a database that has not been upgraded yet sends no "notes", then the buttons stay hidden
    var hasNotes = typeof b.notes === 'number', n = hasNotes ? b.notes : 0;
    var msig = [who, live, n, hasNotes, S.open, b.body].join('|');
    if (el._meta !== msig) {
      el._meta = msig;
      $('.wb-who', el).innerHTML = who;
      var lv = $('.wb-live', el); lv.textContent = live; lv.hidden = !live;
      var nb = $('.wb-note', el), badge = $('.wb-note-n', el);
      nb.hidden = !hasNotes;
      badge.textContent = n ? String(n) : ''; badge.hidden = !n;
      nb.setAttribute('aria-label', (n ? plural(n, 'comment') : 'No comments yet') + ' on this section: ' + labelOf(b.body) + '. Show or hide the comments');
      var cb = $('.wb-cbtn', el);
      cb.hidden = !hasNotes || !S.open;
      cb.setAttribute('aria-label', 'Add a comment' + (b.by ? ' on the edit by ' + b.by : '') + ': ' + labelOf(b.body));
      $('.wb-hist', el).setAttribute('aria-label', 'History of this section: ' + labelOf(b.body));
    }
    $('.wb-edit', el).hidden = !S.open;
    if (el._thread && el._thread.open) syncThread(el, b);
  }

  function renderMe() { $('#me').hidden = !name; $('#me-name').textContent = name; }

  function render() {
    var st = S, status = $('#status');
    $('#paper').hidden = false;
    if (st.open) {
      status.className = 'wk-status';
      status.textContent = st.deadline_label ? 'Editing is open until signatures close on ' + st.deadline_label + ' (NZ time).' : 'Editing is open.';
    } else {
      status.className = 'wk-status closed';
      status.textContent = st.closed ? 'Editing is closed because signatures have closed. This is the final text.' : 'Editing is locked while the organiser prepares the letter.';
    }
    renderMe();
    var wrap = $('#blocks'), seen = {}, prev = null;
    st.blocks.forEach(function (b) {
      seen[b.id] = true;
      var el = els[b.id], isNew = !el;
      if (isNew) el = els[b.id] = makeBlock(b);
      var want = prev ? prev.nextSibling : wrap.firstChild;
      if (el !== want) wrap.insertBefore(el, want);
      updateBlock(el, b, isNew);
      prev = el;
    });
    Object.keys(els).forEach(function (id) {
      if (seen[id]) return;
      if (editing && String(editing.id) === id) {
        if (!editing.gone) { editing.gone = true; showWarn('This section was removed or replaced while you were editing. Copy your text if you want to keep it, then press Cancel.'); setBusy(true); }
        return;
      }
      els[id].remove(); delete els[id];
    });
    if (editing && !st.open && !editing.gone) { showWarn(esc(MSG.closed)); setBusy(true); }
    $('#live').textContent = 'Live: this page updates by itself · ' + plural(st.edits, 'edit') + ' so far · ' + plural(st.count, 'signature');
    firstRender = false;
  }

  // ---- name --------------------------------------------------------------
  function ensureName(force) {
    if (name && !force) return Promise.resolve(true);
    function ask(warn) {
      var p = openModal('Your name',
        (warn ? '<p class="error">' + esc(warn) + '</p>' : '') +
        '<div class="field" style="margin-top:0"><label for="wk-name">Name</label><input type="text" id="wk-name" maxlength="40" autocomplete="name" autocapitalize="words"></div>' +
        '<p class="hint">Your name is shown on this page beside your edits and comments and in the history, where anyone with the link can see it. You will only be asked once on this device.</p>',
        [{ label: 'Continue', value: 'ok', primary: true }, { label: 'Cancel', value: 'cancel' }]);
      var input = $('#wk-name'); input.value = name;
      setTimeout(function () { try { input.focus(); input.select(); } catch (e) {} }, 40);
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); var b = $('#app-dialog .dlg-actions .btn.primary'); if (b) b.click(); }
      });
      return p.then(function (res) {
        if (res !== 'ok') return false;
        var v = ($('#wk-name').value || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        if (!v) return ask('Please enter your name.');
        name = v; try { localStorage.setItem(NAME_KEY, name); } catch (e) {}
        renderMe();
        return true;
      });
    }
    return ask('');
  }

  // ---- editing one section ------------------------------------------------
  function showWarn(html, theirs) {
    if (!editing) return;
    var w = $('.wk-warn', editing.box);
    w.innerHTML = html + (theirs != null ? '<pre class="wk-theirs">' + esc(theirs) + '</pre>' : '');
    w.hidden = false;
  }
  function setBusy(on) { if (editing) { $('.wk-save', editing.box).disabled = on; } }
  function dirty() { return !!editing && norm(editing.ta.value) !== norm(editing.baseBody); }

  function conflictNotice(b) {
    var e = editing;
    if (!e || e.id !== b.id || b.rev === e.baseRev) return;
    e.baseRev = b.rev; e.baseBody = b.body;
    showWarn('<strong>' + esc(b.by || 'Someone') + '</strong> changed this section while you were editing. Their text is shown below. Bring what you want to keep into your own text, then save again.', b.body);
  }

  function confirmDiscard() {
    if (!dirty()) return Promise.resolve(true);
    return openModal('Discard your changes?', '<p>Your unsaved changes to this section will be lost.</p>',
      [{ label: 'Keep editing', value: 'keep', primary: true }, { label: 'Discard', value: 'discard', danger: true }])
      .then(function (r) { return r === 'discard'; });
  }

  function startEdit(id) {
    if (!S || !S.open) return;
    if (editing && editing.id === id) return;
    confirmDiscard().then(function (ok) {
      if (!ok) return;
      if (editing) closeEditor();
      return ensureName().then(function (has) { if (has) openEditor(id); });
    });
  }

  function openEditor(id) {
    var b = blockById(id), el = els[id];
    if (!b || !el || !S.open) return;
    var box = document.createElement('div');
    box.className = 'wb-editor';
    box.innerHTML = '<label class="sr-only" for="wk-ta">Text of this section</label><textarea id="wk-ta" spellcheck="true"></textarea>' +
      '<p class="hint">Leave a blank line between paragraphs. Lines that start with “1.” or “- ” become a list. {DATE} and {N} are filled in automatically, so please keep them.</p>' +
      '<div class="notice wk-warn" role="alert" hidden></div>' +
      '<div class="actions"><button type="button" class="btn primary wk-save">Save changes</button><button type="button" class="btn wk-cancel">Cancel</button></div>';
    $('.wb-view', el).hidden = true;
    el.insertBefore(box, $('.wb-meta', el));
    el.classList.add('is-editing');
    var ta = $('textarea', box);
    ta.value = b.body;
    editing = { id: id, baseRev: b.rev, baseBody: b.body, el: el, box: box, ta: ta, busy: false, gone: false };
    function grow() { ta.style.height = 'auto'; ta.style.height = Math.min(Math.max(ta.scrollHeight + 4, 120), Math.round(window.innerHeight * 0.7)) + 'px'; }
    ta.addEventListener('input', grow);
    ta.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); save(); } });
    grow();
    try { ta.focus({ preventScroll: true }); } catch (e) { ta.focus(); }
    try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
    tick();   // tell the others straight away
  }

  function closeEditor() {
    if (!editing) return;
    var e = editing; editing = null;
    e.box.remove();
    $('.wb-view', e.el).hidden = false;
    e.el.classList.remove('is-editing');
    if (e.gone) { e.el.remove(); delete els[e.id]; }
    refresh({ left: 'true' }).catch(function () {});
  }

  function cancelEdit() { confirmDiscard().then(function (ok) { if (ok) closeEditor(); }); }

  function save() {
    var e = editing;
    if (!e || e.busy || e.gone) return;
    if (!dirty()) { closeEditor(); toast('No changes to save.'); return; }
    e.busy = true; setBusy(true);
    rpc('wiki_save', { p: { block_id: e.id, base_rev: e.baseRev, body: e.ta.value, name: name } }).then(function (r) {
      mineUntil = Date.now() + 6000;
      var el = e.el;
      closeEditor();
      if (r && r.changed === false) { toast('No changes to save.'); return; }
      flash(el);
      celebrate(e.id);
    }).catch(function (err) {
      e.busy = false; setBusy(false);
      var m = String((err && err.message) || '');
      if (m === 'conflict') {
        refresh().then(function () { var b = blockById(e.id); if (b) conflictNotice(b); }).catch(function () { showWarn(esc(MSG.network)); });
      } else if (m === 'gone') {
        e.gone = true; setBusy(true);
        showWarn('This section was removed or replaced while you were editing. Copy your text if you want to keep it, then press Cancel.');
      } else if (m === 'name') {
        ensureName(true).then(function (has) { if (has) save(); });
      } else {
        if (m === 'closed') setBusy(true);
        showWarn(esc(MSG[m] || 'Sorry, your change could not be saved. Your text is still here. Please try again.'));
      }
    });
  }

  // ---- comments on a section ---------------------------------------------------
  function drawNoteForm(el) {
    var f = $('.th-form', el), id = el.getAttribute('data-id'), want = S.open ? 'open' : 'closed';
    if (f._mode === want) return;
    f._mode = want;
    f.innerHTML = S.open
      ? '<label class="sr-only" for="th-ta-' + id + '">Your comment</label>' +
        '<textarea id="th-ta-' + id + '" class="th-ta" maxlength="600" rows="2" placeholder="Write a comment on this section or its latest edit"></textarea>' +
        '<div class="actions"><button type="button" class="btn primary th-post">Post comment</button><button type="button" class="btn th-close">Close</button></div>'
      : '<p class="hint">Comments are closed.</p><div class="actions"><button type="button" class="btn th-close">Close</button></div>';
  }

  function loadNotes(el) {
    var t = el._thread, id = Number(el.getAttribute('data-id'));
    if (!t || t.loading) return;
    t.loading = true;
    rpc('wiki_notes', { p_block: id }).then(function (list) {
      list = list || [];
      t.loading = false; t.loaded = true; t.n = list.length;
      $('.th-list-wrap', el).innerHTML = list.length ? '<ol class="th-list">' + list.map(function (c) {
        return '<li><p class="th-head"><strong>' + esc(c.name) + '</strong> · ' + esc(ago(c.at)) + (c.about ? ' · on the edit by ' + esc(c.about) : '') + '</p>' +
          '<p class="th-body">' + esc(c.body) + '</p></li>';
      }).join('') + '</ol>' : '<p class="hint">No comments yet.</p>';
    }).catch(function () {
      t.loading = false;
      if (!t.loaded) $('.th-list-wrap', el).innerHTML = '<p class="error">Could not load the comments. Please try again.</p>';
    });
  }

  // called on every refresh while the comments of a block are open
  function syncThread(el, b) {
    drawNoteForm(el);
    if (typeof b.notes === 'number' && b.notes !== el._thread.n && !el._thread.loading) loadNotes(el);
  }

  function openThread(id, focus) {
    var el = els[id];
    if (!el || !S) return;
    var box = $('.wb-thread', el);
    if (!el._thread) {
      el._thread = { open: false, n: -1, loading: false, loaded: false };
      box.innerHTML = '<h3 class="th-title">Comments</h3><div class="th-list-wrap"><p class="hint">Loading…</p></div><div class="th-form"></div>';
    }
    el._thread.open = true; box.hidden = false;
    $('.wb-note', el).setAttribute('aria-expanded', 'true');
    drawNoteForm(el);
    loadNotes(el);
    if (focus) {
      var ta = $('.th-ta', el);
      if (ta) { try { ta.focus({ preventScroll: true }); } catch (e) { ta.focus(); } }
      try { box.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
    }
  }
  function closeThread(el) {
    if (el._thread) el._thread.open = false;
    $('.wb-thread', el).hidden = true;
    $('.wb-note', el).setAttribute('aria-expanded', 'false');
  }
  function toggleThread(id) {
    var el = els[id];
    if (!el) return;
    if (el._thread && el._thread.open) closeThread(el); else openThread(id, false);
  }
  // "Add a comment" beside the editor's name: the name is asked first (once), as for editing
  function addComment(id) { ensureName().then(function (has) { if (has) openThread(id, true); }); }

  function postNote(el) {
    var id = Number(el.getAttribute('data-id')), ta = $('.th-ta', el), btn = $('.th-post', el);
    if (!ta || !btn || btn.disabled) return;
    var body = ta.value.replace(/^\s+|\s+$/g, '');
    if (!body) { toast('Please write your comment first.', true); ta.focus(); return; }
    ensureName().then(function (has) {
      if (!has) return;
      btn.disabled = true;
      return rpc('wiki_note', { p: { block_id: id, name: name, body: body } }).then(function () {
        btn.disabled = false; ta.value = '';
        if (el._thread) el._thread.n = -1;
        loadNotes(el); tick();
        toast('Comment added. Thank you, ' + name + '.');
      }).catch(function (err) {
        btn.disabled = false;
        var m = String((err && err.message) || '');
        if (m === 'name') return ensureName(true).then(function (ok) { if (ok) postNote(el); });
        toast(m === 'closed' ? 'Comments are closed.'
          : m === 'gone' ? 'This section was removed, so the comment could not be added.'
          : m === 'note' ? 'Please keep the comment under 600 characters.'
          : m === 'network' ? 'Could not reach the server. Your comment is still in the box. Please try again.'
          : (MSG[m] || 'Sorry, the comment could not be added. Please try again.'), true);
      });
    });
  }

  // ---- thank-you with confetti ----------------------------------------------
  function confetti(canvas) {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var ctx = canvas.getContext('2d'); if (!ctx) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1), W = canvas.clientWidth, Hh = canvas.clientHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(Hh * dpr); ctx.scale(dpr, dpr);
    var colors = ['#2d5f9a', '#f2b632', '#1b7f4b', '#e4572e', '#8e6bbf', '#17a2b8'];
    var parts = [], n = Math.min(170, Math.round(W / 5) + 70), i;
    for (i = 0; i < n; i++) {
      var left = i % 2 === 0, ang = (left ? -Math.PI / 3 : -2 * Math.PI / 3) + (Math.random() - 0.5) * 1.0, sp = 7 + Math.random() * 10;
      parts.push({ x: left ? -10 : W + 10, y: Hh * 0.72, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp * 1.5, w: 6 + Math.random() * 6, h: 9 + Math.random() * 8,
        r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.45, c: colors[i % colors.length] });
    }
    var start = performance.now(), last = start, LIFE = 3400;
    function frame(now) {
      var dt = Math.min(40, now - last) / 16.7; last = now;
      ctx.clearRect(0, 0, W, Hh);
      var alpha = Math.max(0, Math.min(1, (LIFE - (now - start)) / 700));
      parts.forEach(function (p) {
        p.vy += 0.3 * dt; p.vx *= Math.pow(0.992, dt); p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt;
        ctx.save(); ctx.globalAlpha = alpha; ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * (0.35 + 0.65 * Math.abs(Math.cos(p.r * 1.7)))); ctx.restore();
      });
      if (now - start < LIFE && canvas.isConnected) requestAnimationFrame(frame); else ctx.clearRect(0, 0, W, Hh);
    }
    requestAnimationFrame(frame);
  }

  function celebrate(blockId) {
    var prevFocus = document.activeElement;
    var bb = blockById(blockId), canNote = !!bb && typeof bb.notes === 'number';
    var o = document.createElement('div');
    o.className = 'celebrate'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-labelledby', 'cel-title');
    o.innerHTML = '<canvas class="cel-canvas" aria-hidden="true"></canvas><div class="cel-card"><div class="cel-emoji" aria-hidden="true">🎉</div>' +
      '<h2 id="cel-title">Thank you, ' + esc(name) + '!</h2>' +
      '<p>Your contribution is saved. It is already part of the letter and of the PDF that will be sent. Ngā mihi nui.</p>' +
      '<div class="actions"><button type="button" class="btn primary" id="cel-ok">Keep editing</button>' +
      (canNote ? '<button type="button" class="btn" id="cel-note">Add a comment on your edit</button>' : '') +
      '<a class="btn" href="index.html">Sign the letter</a></div></div>';
    document.body.appendChild(o);
    function close() {
      document.removeEventListener('keydown', onKey);
      o.remove();
      if (prevFocus && prevFocus.focus && document.contains(prevFocus)) { try { prevFocus.focus({ preventScroll: true }); } catch (e) {} }
    }
    function onKey(ev) {
      if (ev.key === 'Escape') { close(); return; }
      if (ev.key !== 'Tab') return;
      var f = o.querySelectorAll('button, a[href]'), first = f[0], last = f[f.length - 1];
      if (!o.contains(document.activeElement)) { ev.preventDefault(); first.focus(); }
      else if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', onKey);
    o.addEventListener('click', function (ev) { if (ev.target === o || ev.target.classList.contains('cel-canvas')) close(); });
    $('#cel-ok', o).addEventListener('click', close);
    if (canNote) $('#cel-note', o).addEventListener('click', function () { close(); openThread(blockId, true); });
    $('#cel-ok', o).focus();
    confetti($('.cel-canvas', o));
  }

  // ---- history ----------------------------------------------------------------
  // Word-by-word comparison of two texts → [[-1|0|1, text], …]; null when the texts are too long.
  function diffWords(a, b) {
    var x = String(a || '').split(/(\s+)/), y = String(b || '').split(/(\s+)/), n = x.length, m = y.length;
    if (n * m > 2500000) return null;
    var w = m + 1, t = new Uint32Array((n + 1) * w), i, j;
    for (i = n - 1; i >= 0; i--) for (j = m - 1; j >= 0; j--) {
      t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
    var out = [];
    function push(k, s) { var l = out[out.length - 1]; if (l && l[0] === k) l[1] += s; else out.push([k, s]); }
    i = 0; j = 0;
    while (i < n && j < m) {
      if (x[i] === y[j]) { push(0, x[i]); i++; j++; }
      else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) { push(-1, x[i]); i++; }
      else { push(1, y[j]); j++; }
    }
    while (i < n) push(-1, x[i++]);
    while (j < m) push(1, y[j++]);
    return out;
  }
  function diffHtml(a, b) {
    var d = diffWords(a, b);
    if (!d) return '<p class="hint">Before</p><pre class="wk-theirs">' + esc(a) + '</pre><p class="hint">After</p><pre class="wk-theirs">' + esc(b) + '</pre>';
    return '<div class="diff">' + d.map(function (p) {
      return p[0] === 0 ? esc(p[1]) : p[0] < 0 ? '<del>' + esc(p[1]) + '</del>' : '<ins>' + esc(p[1]) + '</ins>';
    }).join('') + '</div>';
  }

  function histTitle(h) {
    if (h.kind === 'initial') return '<strong>Original text</strong>';
    var who = '<strong>' + esc(h.name || 'Someone') + '</strong>';
    if (h.kind === 'restore') return who + ' restored the version of ' + esc(String(h.label || '').replace(/^Restored the version of /, ''));
    if (h.kind === 'organiser') return who + ' changed the letter on the organiser page';
    return who + ' edited “' + esc(h.label || '') + '”';
  }

  function openHistory(blockId) {
    openModal('History', '<p class="hint">Loading…</p>');
    rpc('wiki_history', {}).then(function (list) {
      H = { list: list || [], block: blockId || null, details: {} };
      drawHistory();
    }).catch(function () { setDlg('<p class="error">Could not load the history. Please try again.</p>'); });
  }

  function drawHistory() {
    if (!H) return;
    var list = H.block ? H.list.filter(function (h) { return h.kind === 'edit' && h.block_id === H.block; }) : H.list;
    var intro = H.block
      ? '<p class="hint">Changes to this section, newest first. <button type="button" class="linklike" data-hall>Show the history of the whole letter</button></p>'
      : '<p class="hint">Every change to the letter, newest first. Open one to see what changed, to read the letter as it was then, or to bring that version back.</p>';
    var body = list.length ? '<ol class="hist-list">' + list.map(function (h) {
      return '<li class="hi" data-hid="' + h.id + '"><button type="button" class="hi-head" aria-expanded="false"><span class="hi-who">' + histTitle(h) + '</span><span class="hi-when">' + esc(h.when) + '</span></button><div class="hi-detail" hidden></div></li>';
    }).join('') + '</ol>' : '<p>No one has edited this section yet. It is still the original text.</p>';
    setDlg(intro + body, H.block ? 'History of this section' : 'History of the letter');
  }

  function toggleHist(li) {
    var head = $('.hi-head', li), det = $('.hi-detail', li), id = Number(li.getAttribute('data-hid'));
    var open = det.hidden;
    det.hidden = !open; head.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open || det._loaded) return;
    det.innerHTML = '<p class="hint">Loading…</p>';
    rpc('wiki_edit', { p_id: id }).then(function (d) {
      H.details[id] = d; det._loaded = true;
      var html = d.kind === 'initial' ? '<p class="hint">The letter as it was when shared editing opened.</p>' : diffHtml(d.old_body || '', d.new_body || '');
      html += '<div class="actions"><button type="button" class="btn" data-view="' + id + '">Read the letter as it was then</button>' +
        (d.is_current ? '<span class="hint hi-cur">This is the current text.</span>' : (S && S.open ? '<button type="button" class="btn" data-restore="' + id + '">Restore this version</button>' : '')) + '</div>';
      det.innerHTML = html;
    }).catch(function () { det.innerHTML = '<p class="error">Could not load this change. Please try again.</p>'; det._loaded = false; });
  }

  function viewVersion(id) {
    var d = H && H.details[id]; if (!d) return;
    setDlg('<p><button type="button" class="linklike" data-hback>← Back to the history</button></p><div class="letter">' +
      renderBlocks(fillPlaceholders(d.letter_after || '', S ? S.today_nz : '', S ? S.count : 0)) + '</div>', 'The letter at ' + d.when);
  }

  function restore(id) {
    var d = H && H.details[id]; if (!d) return;
    openModal('Restore this version?',
      '<p>The whole letter goes back to how it was at <strong>' + esc(d.when) + '</strong>' + (d.name ? ', after the change by <strong>' + esc(d.name) + '</strong>' : '') + '.</p>' +
      '<p class="hint">Nothing is lost. Changes made since then stay in the history and can be brought back the same way.</p>',
      [{ label: 'Restore', value: 'yes', primary: true }, { label: 'Cancel', value: 'no' }]
    ).then(function (ok) {
      if (ok !== 'yes') return;
      return ensureName().then(function (has) {
        if (!has) return;
        return rpc('wiki_restore', { p: { edit_id: id, name: name } }).then(function (r) {
          mineUntil = Date.now() + 6000;
          toast(r && r.changed === false ? 'That is already the current text.' : 'Restored. Thank you, ' + name + '.');
          return refresh();
        });
      });
    }).catch(function (err) {
      var m = String((err && err.message) || '');
      toast(m === 'closed' ? 'Editing is closed.' : (MSG[m] || 'Could not restore that version. Please try again.'), true);
    });
  }

  // ---- wiring ---------------------------------------------------------------------
  document.addEventListener('click', function (ev) {
    var t = ev.target, b;
    if (!t || !t.closest) return;
    if ((b = t.closest('.wb-edit'))) startEdit(Number(b.closest('.wb').getAttribute('data-id')));
    else if ((b = t.closest('.wb-hist'))) openHistory(Number(b.closest('.wb').getAttribute('data-id')));
    else if ((b = t.closest('.wb-note'))) toggleThread(Number(b.closest('.wb').getAttribute('data-id')));
    else if ((b = t.closest('.wb-cbtn'))) addComment(Number(b.closest('.wb').getAttribute('data-id')));
    else if ((b = t.closest('.th-post'))) postNote(b.closest('.wb'));
    else if ((b = t.closest('.th-close'))) closeThread(b.closest('.wb'));
    else if (t.closest('.wk-save')) save();
    else if (t.closest('.wk-cancel')) cancelEdit();
    else if ((b = t.closest('.hi-head'))) toggleHist(b.closest('.hi'));
    else if ((b = t.closest('[data-view]'))) viewVersion(Number(b.getAttribute('data-view')));
    else if ((b = t.closest('[data-restore]'))) restore(Number(b.getAttribute('data-restore')));
    else if (t.closest('[data-hback]')) drawHistory();
    else if (t.closest('[data-hall]')) { if (H) { H.block = null; drawHistory(); } }
  });
  $('#open-history').addEventListener('click', function () { openHistory(null); });
  document.addEventListener('keydown', function (ev) {
    var t = ev.target;
    if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey) && t && t.classList && t.classList.contains('th-ta')) { ev.preventDefault(); postNote(t.closest('.wb')); }
  });
  $('#me-change').addEventListener('click', function () { ensureName(true); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
  window.addEventListener('beforeunload', function (ev) { if (dirty()) { ev.preventDefault(); ev.returnValue = ''; } });

  if (!C.SUPABASE_URL || !C.SUPABASE_ANON_KEY) { $('#setup-note').hidden = false; return; }
  renderMe();
  tick();
  setInterval(tick, POLL_MS);
})();
