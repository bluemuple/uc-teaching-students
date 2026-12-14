/* Organiser admin page */
(function () {
  'use strict';
  var A = window.App, C = A.C, esc = A.esc, renderBlocks = A.renderBlocks, fillPlaceholders = A.fillPlaceholders, rpc = A.rpc, openModal = A.openModal, FIELDS = A.FIELDS;
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }

  var KEY = 'ucr_admin_secret';
  var secret = sessionStorage.getItem(KEY) || '';
  var OV = null;
  var ORG_NAMES = { uc: 'University of Canterbury', tc: 'Teaching Council' };
  var FIELD_ROWS = [['programme', 'Programme'], ['endorsement', 'Endorsement'], ['position', 'Teaching position for 2027'], ['email', 'UC email'], ['visa', 'Visa tick']];

  function toast(msg, isErr) {
    var t = $('#toast'); t.textContent = msg; t.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.className = 'toast'; }, 4000);
  }
  function call(fn, params) { return rpc(fn, Object.assign({ p_secret: secret }, params || {})); }
  function errText(e) {
    var m = String((e && e.message) || '');
    var map = {
      unauthorised: 'Wrong secret. Please log in again.',
      not_configured: 'assets/config.js has no Supabase URL / key yet.',
      network: 'Could not reach Supabase. Check your connection and the URL in assets/config.js.',
      requests_lines: 'Requests: at most 3 lines.', requests_line: 'Requests: each line must be 160 characters or fewer.',
      requests_empty: 'Requests: please enter at least one line.', letter: 'The full letter cannot be empty.',
      heading: 'The organisation name cannot be empty.', title: 'The title cannot be empty.'
    };
    return map[m] || ('Error: ' + m);
  }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

  function login(s) {
    secret = s;
    return call('admin_overview').then(function (ov) {
      OV = ov; sessionStorage.setItem(KEY, secret);
      $('#login').hidden = true; $('#admin').hidden = false; $('#login-err').hidden = true;
      render();
    }).catch(function (e) {
      secret = ''; sessionStorage.removeItem(KEY);
      $('#login-err').textContent = errText(e); $('#login-err').hidden = false;
    });
  }
  function logout() { secret = ''; sessionStorage.removeItem(KEY); $('#admin').hidden = true; $('#login').hidden = false; $('#secret').value = ''; }
  function reload() {
    return call('admin_overview').then(function (ov) { OV = ov; render(); }).catch(function (e) {
      toast(errText(e), true); if (String(e.message) === 'unauthorised') logout();
    });
  }

  // ---- wording panels ------------------------------------------------
  function orgPanel(org) {
    return '<details class="panel" open data-org="' + org + '">' +
      '<summary>' + esc(ORG_NAMES[org]) + ' — <span class="v"></span></summary>' +
      '<div class="field"><label for="w-' + org + '-heading">Organisation name shown on the page</label><input id="w-' + org + '-heading" type="text" maxlength="160"></div>' +
      '<div class="field"><label for="w-' + org + '-requests">Requests (B) — up to 3 lines, 160 characters per line</label><textarea id="w-' + org + '-requests" rows="4"></textarea><p class="hint lines-info"></p></div>' +
      '<div class="field"><label for="w-' + org + '-letter">Full letter (C) — {DATE} and {N} are filled in automatically</label><textarea id="w-' + org + '-letter" rows="22"></textarea></div>' +
      '<div class="preview"><div class="preview-label">Preview — as shown on the public page</div>' +
        '<div class="org"><p class="org-head" style="cursor:default"><span class="pv-heading"></span></p><div class="org-body"><div class="pv-requests"></div></div></div>' +
        '<div class="preview-label">Preview — full letter</div><div class="letter pv-letter"></div></div>' +
      '<div class="actions"><button type="button" class="btn primary save-org" data-org="' + org + '">Save…</button></div>' +
      '</details>';
  }
  function previewIntro() { $('#pv-title').textContent = $('#w-title').value; $('#pv-intro').innerHTML = renderBlocks($('#w-intro').value); }
  function previewOrg(org) {
    var p = $('[data-org="' + org + '"]');
    $('.pv-heading', p).textContent = $('#w-' + org + '-heading').value;
    var req = $('#w-' + org + '-requests').value;
    $('.pv-requests', p).innerHTML = renderBlocks(req);
    var lines = req.split(/\r?\n/).filter(function (l) { return l.trim(); });
    var longest = lines.reduce(function (m, l) { return Math.max(m, l.length); }, 0);
    var info = $('.lines-info', p);
    info.textContent = lines.length + '/3 lines · longest line ' + longest + '/160 characters';
    info.className = 'lines-info ' + (lines.length > 3 || longest > 160 ? 'error' : 'hint');
    var n = (OV && OV.orgs && OV.orgs[org]) ? OV.orgs[org].current : 0;
    $('.pv-letter', p).innerHTML = renderBlocks(fillPlaceholders($('#w-' + org + '-letter').value, (OV && OV.today_nz) || '{DATE}', n));
  }
  function wirePanels() {
    ['w-title', 'w-intro'].forEach(function (id) { $('#' + id).addEventListener('input', previewIntro); });
    ['uc', 'tc'].forEach(function (org) {
      ['heading', 'requests', 'letter'].forEach(function (k) { $('#w-' + org + '-' + k).addEventListener('input', function () { previewOrg(org); }); });
      $('.save-org[data-org="' + org + '"]').addEventListener('click', function () { saveOrg(org); });
    });
  }

  function saveIntro() {
    call('admin_save_intro', { p_title: $('#w-title').value, p_intro: $('#w-intro').value })
      .then(function () { toast('Title and introduction saved.'); return reload(); })
      .catch(function (e) { toast(errText(e), true); });
  }

  function saveOrg(org) {
    var heading = $('#w-' + org + '-heading').value, requests = $('#w-' + org + '-requests').value, letter = $('#w-' + org + '-letter').value;
    var lines = requests.split(/\r?\n/).filter(function (l) { return l.trim(); });
    if (!heading.trim()) return toast('The organisation name cannot be empty.', true);
    if (!lines.length) return toast('Requests: enter at least one line.', true);
    if (lines.length > 3) return toast('Requests: at most 3 lines.', true);
    if (lines.some(function (l) { return l.length > 160; })) return toast('Requests: each line must be 160 characters or fewer.', true);
    if (!letter.trim()) return toast('The full letter cannot be empty.', true);
    var o = OV.orgs[org], warn = '';

    function ask() {
      return openModal('Save changes — ' + ORG_NAMES[org],
        (warn ? '<p class="error">' + esc(warn) + '</p>' : '') +
        '<p>Did the meaning of the requests change?</p>' +
        '<label class="check"><input type="radio" name="vchoice" value="wording"><span><strong>Wording only (meaning unchanged)</strong><br><small class="hint">Stays at version ' + o.version + '. Existing signatures remain valid.</small></span></label>' +
        '<label class="check"><input type="radio" name="vchoice" value="requests"><span><strong>Requests changed</strong><br><small class="hint">Becomes version ' + (o.version + 1) + '. ' +
          (o.current ? plural(o.current, 'signature') + ' will need to be re-confirmed.' : 'No signatures are affected yet.') + '</small></span></label>',
        [{ label: 'Save', value: 'save', primary: true }, { label: 'Cancel', value: 'cancel' }]
      ).then(function (res) {
        if (res !== 'save') return null;
        var picked = $('#app-dialog input[name=vchoice]:checked');
        if (!picked) { warn = 'Please choose one of the two options.'; return ask(); }
        return picked.value;
      });
    }

    ask().then(function (choice) {
      if (!choice) return;
      var confirmStep = Promise.resolve('yes');
      if (choice === 'requests' && o.current > 0) {
        confirmStep = openModal('Please confirm',
          '<p><strong>' + plural(o.current, 'signature') + ' will need to be re-confirmed.</strong></p>' +
          '<p>They are left out of the ' + esc(ORG_NAMES[org]) + ' report until each person signs again on the public page. Continue?</p>',
          [{ label: 'Save and raise version', value: 'yes', primary: true }, { label: 'Cancel', value: 'no' }]);
      }
      return confirmStep.then(function (ok) {
        if (ok !== 'yes') return;
        return call('admin_save_org', { p_org: org, p_heading: heading, p_requests: requests, p_letter: letter, p_bump: choice === 'requests' })
          .then(function (r) { toast('Saved. ' + ORG_NAMES[org] + ' is now version ' + r.version + '.'); return reload(); });
      });
    }).catch(function (e) { toast(errText(e), true); });
  }

  // ---- fields ----------------------------------------------------------
  function saveFields() {
    var p = {}, turnedOff = [];
    FIELD_ROWS.forEach(function (row) {
      var f = row[0], label = row[1];
      var el = $('input[name="m-' + f + '"]:checked');
      if (!el) return;
      p[FIELDS[f].key] = el.value;
      var old = OV.settings[FIELDS[f].key];
      if (el.value === 'off' && old !== 'off' && (OV.counts[f] || 0) > 0) turnedOff.push([f, label, OV.counts[f]]);
    });
    p.deadline_nz = $('#f-deadline').value || '';
    p.send_date = $('#f-senddate').value || '';
    call('admin_save_settings', { p: p }).then(function () {
      var chain = Promise.resolve();
      turnedOff.forEach(function (t) {
        var f = t[0], label = t[1], n = t[2];
        chain = chain.then(function () {
          return openModal(label + ' is now off',
            '<p>Also delete the <strong>' + plural(n, 'value') + '</strong> already collected for “' + esc(label) + '”?</p>' +
            '<p class="hint">Delete removes them from the database for good. Keep leaves them stored but hidden everywhere.</p>',
            [{ label: 'Delete', value: 'delete', danger: true }, { label: 'Keep', value: 'keep', primary: true }]
          ).then(function (r) {
            if (r !== 'delete') return;
            return call('admin_delete_field_values', { p_field: f }).then(function (d) { toast('Deleted ' + plural(d.deleted, 'value') + '.'); });
          });
        });
      });
      return chain;
    }).then(function () { toast('Settings saved.'); return reload(); })
      .catch(function (e) { toast(errText(e), true); });
  }

  // ---- comments --------------------------------------------------------
  function saveComments() {
    var cm = ($('input[name=cm]:checked') || {}).value, cr = ($('input[name=cr]:checked') || {}).value;
    call('admin_save_settings', { p: { comments_mode: cm, comments_in_report: cr } })
      .then(function () { toast('Comment settings saved.'); return reload(); })
      .catch(function (e) { toast(errText(e), true); });
  }
  $('#c-list').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var id = Number(b.closest('.c-item').getAttribute('data-id'));
    var p;
    if (b.classList.contains('c-approve')) {
      p = call('admin_set_comment', { p_id: id, p_action: 'approve' }).then(function () { toast('Approved.'); });
    } else if (b.classList.contains('c-delete')) {
      p = openModal('Delete this comment?', '<p>The text is removed from the database. This cannot be undone.</p>',
        [{ label: 'Delete', value: 'yes', danger: true }, { label: 'Cancel', value: 'no' }]).then(function (ok) {
          if (ok !== 'yes') return 'skip';
          return call('admin_set_comment', { p_id: id, p_action: 'delete' }).then(function () { toast('Deleted.'); });
        });
    } else return;
    p.then(function (r) { if (r !== 'skip') return reload(); }).catch(function (err) { toast(errText(err), true); });
  });

  // ---- render ----------------------------------------------------------
  function render() {
    var s = OV.settings, c = OV.content, k = OV.counts;
    if (!$('#org-panels').children.length) { $('#org-panels').innerHTML = orgPanel('uc') + orgPanel('tc'); wirePanels(); }
    $('#w-title').value = c.title || ''; $('#w-intro').value = c.intro || ''; previewIntro();
    ['uc', 'tc'].forEach(function (org) {
      var o = OV.orgs[org];
      $('#w-' + org + '-heading').value = c[org + '_heading'] || '';
      $('#w-' + org + '-requests').value = c[org + '_requests'] || '';
      $('#w-' + org + '-letter').value = c[org + '_letter'] || '';
      $('[data-org="' + org + '"] .v').textContent = 'Version ' + o.version + ', updated ' + o.updated_label + ' · ' + plural(o.current, 'current signature') + (o.earlier ? ', ' + o.earlier + ' on earlier versions' : '');
      previewOrg(org);
    });

    $('#modes').innerHTML = '<thead><tr><th scope="col">Field</th><th scope="col">Setting</th><th scope="col">Values collected</th></tr></thead><tbody>' +
      FIELD_ROWS.map(function (row) {
        var f = row[0], cur = s[FIELDS[f].key];
        var opts = f === 'visa' ? ['off', 'on'] : ['off', 'optional', 'required'];
        return '<tr><th scope="row">' + esc(row[1]) + '</th><td><div class="seg" role="radiogroup" aria-label="' + esc(row[1]) + '">' +
          opts.map(function (o) { return '<label><input type="radio" name="m-' + f + '" value="' + o + '"' + (o === cur ? ' checked' : '') + '><span>' + o.charAt(0).toUpperCase() + o.slice(1) + '</span></label>'; }).join('') +
          '</div></td><td>' + (k[f] || 0) + '</td></tr>';
      }).join('') + '</tbody>';
    $('#f-deadline').value = s.deadline_nz || '';
    $('#f-deadline-now').textContent = s.deadline_label ? 'Currently closes ' + s.deadline_label + ' NZ time.' : 'Currently no closing time: the form stays open.';
    $('#f-senddate').value = s.send_date || '';

    $$('input[name=cm]').forEach(function (r) { r.checked = r.value === s.comments_mode; });
    $$('input[name=cr]').forEach(function (r) { r.checked = r.value === s.comments_in_report; });
    var list = OV.comments || [];
    $('#c-count').textContent = String(list.length);
    $('#c-list').innerHTML = list.length ? list.map(function (cm) {
      var who = [cm.programme, cm.endorsement].filter(Boolean).join(', ') || '—';
      return '<li class="c-item" data-id="' + cm.id + '"><div class="c-meta"><strong>' + esc(cm.name) + '</strong> · ' + esc(who) + ' · ' + esc(cm.when) +
        ' <span class="badge ' + esc(cm.status || '') + '">' + esc(cm.status || '') + '</span>' + (cm.excluded ? ' <span class="badge">excluded</span>' : '') + '</div>' +
        '<p class="c-text">' + esc(cm.comment) + '</p><div class="c-actions">' +
        (cm.status !== 'approved' ? '<button type="button" class="btn small c-approve">Approve</button>' : '') +
        '<button type="button" class="btn small danger c-delete">Delete</button></div></li>';
    }).join('') : '<li class="hint">No comments yet.</li>';

    function orgLine(org, name) { var o = OV.orgs[org]; return '<li>' + name + ': <strong>' + o.current + '</strong> at version ' + o.version + (o.earlier ? ' (+' + o.earlier + ' on earlier versions, asked to re-confirm)' : '') + '</li>'; }
    $('#r-summary').innerHTML = '<ul class="stats"><li><strong>' + k.total + '</strong> current signatures</li>' +
      orgLine('uc', 'University of Canterbury letter') + orgLine('tc', 'Teaching Council letter') +
      '<li>' + k.excluded + ' excluded · ' + k.replaced + ' replaced by a newer entry · ' + k.pending + ' comments waiting for approval</li></ul>';
    var ref = (C.SUPABASE_URL.match(/^https?:\/\/([^.\/]+)\./) || [])[1];
    $('#r-table').innerHTML = ref
      ? 'Table view: <a href="https://supabase.com/dashboard/project/' + esc(ref) + '/editor" target="_blank" rel="noopener">Supabase Table Editor</a> → <code>signatures</code>. Tick <code>excluded</code> on a row to leave that person out of the count and the reports.'
      : '';
    $('#hist').innerHTML = (OV.history || []).map(function (h) { return '<li>' + esc(h.at) + ' — ' + esc(h.target) + (h.version ? ' (v' + h.version + ')' : '') + '</li>'; }).join('') || '<li class="hint">Nothing yet.</li>';
  }

  // ---- wiring ------------------------------------------------------------
  $('#login-form').addEventListener('submit', function (e) { e.preventDefault(); login($('#secret').value); });
  $('#logout').addEventListener('click', logout);
  $('#save-intro').addEventListener('click', saveIntro);
  $('#save-fields').addEventListener('click', saveFields);
  $('#save-comments').addEventListener('click', saveComments);
  $('#f-deadline-clear').addEventListener('click', function () { $('#f-deadline').value = ''; });
  if (!C.SUPABASE_URL || !C.SUPABASE_ANON_KEY) { $('#login-err').textContent = 'assets/config.js has no Supabase URL / key yet.'; $('#login-err').hidden = false; }
  else if (secret) login(secret);
})();
