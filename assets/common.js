/* Shared helpers: config, escaping, plain-text rendering, API calls, modal, privacy notice. */
(function () {
  'use strict';

  var C = Object.assign({ SUPABASE_URL: '', SUPABASE_ANON_KEY: '', ORGANISER_NAME: '', ORGANISER_EMAIL: '', DELETE_BY: '' }, window.APP_CONFIG || {});

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // Plain text → HTML. Only blank lines, "1." numbered lines and "- " bullets are formatting.
  // Everything else, including HTML typed by an admin, is shown as literal text.
  function renderBlocks(text) {
    var lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    var out = [], para = [], list = null;
    function flushPara() { if (para.length) { out.push({ type: 'p', lines: para }); para = []; } }
    function flushList() { if (list) { out.push(list); list = null; } }
    lines.forEach(function (raw) {
      var line = raw.replace(/\s+$/, '');
      var ol = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
      var ul = /^\s*[-•*]\s+(.*)$/.exec(line);
      if (ol) {
        flushPara();
        if (!list || list.type !== 'ol') { flushList(); list = { type: 'ol', start: parseInt(ol[1], 10), items: [] }; }
        list.items.push(ol[2]);
      } else if (ul) {
        flushPara();
        if (!list || list.type !== 'ul') { flushList(); list = { type: 'ul', items: [] }; }
        list.items.push(ul[1]);
      } else if (!line.trim()) {
        flushPara(); flushList();
      } else {
        flushList(); para.push(line);
      }
    });
    flushPara(); flushList();
    return out.map(function (b, i) {
      if (b.type === 'p') {
        var next = out[i + 1];
        var first = b.lines[0], heading = first.length < 80 && !/[.:,;!?]$/.test(first);
        var lead = b.lines.length === 1 && next && next.type !== 'p' && heading;
        // a short heading line directly above its paragraph ("Our request")
        if (b.lines.length > 1 && heading && first.length <= 40 && first.indexOf(':') < 0) {
          return '<p class="lead">' + esc(first) + '</p><p>' + b.lines.slice(1).map(esc).join('<br>') + '</p>';
        }
        return '<p' + (lead ? ' class="lead"' : '') + '>' + b.lines.map(esc).join('<br>') + '</p>';
      }
      var start = b.type === 'ol' && b.start && b.start !== 1 ? ' start="' + b.start + '"' : '';
      return '<' + b.type + start + '>' + b.items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</' + b.type + '>';
    }).join('');
  }

  function fillPlaceholders(text, date, n) {
    return String(text == null ? '' : text).replace(/\{DATE\}/g, String(date)).replace(/\{N\}/g, String(n));
  }

  function ApiError(message, status, body) { this.name = 'ApiError'; this.message = message; this.status = status; this.body = body; }
  ApiError.prototype = Object.create(Error.prototype);

  function rpc(fn, params) {
    if (!C.SUPABASE_URL || !C.SUPABASE_ANON_KEY) return Promise.reject(new ApiError('not_configured', 0, null));
    var url = C.SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1/rpc/' + fn;
    return fetch(url, {
      method: 'POST',
      headers: {
        apikey: C.SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + C.SUPABASE_ANON_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(params || {})
    }).catch(function () { throw new ApiError('network', 0, null); })
      .then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
          if (!res.ok) throw new ApiError((data && (data.message || data.error)) || ('http_' + res.status), res.status, data);
          return data;
        });
      });
  }

  // ---- modal ---------------------------------------------------------
  var lastFocus = null;
  function ensureDialog() {
    var d = document.getElementById('app-dialog');
    if (d) return d;
    d = document.createElement('dialog');
    d.id = 'app-dialog';
    d.className = 'dlg' + (typeof d.showModal === 'function' ? '' : ' no-native');
    d.setAttribute('aria-labelledby', 'app-dialog-title');
    d.innerHTML = '<div class="dlg-panel"><div class="dlg-head"><h2 class="dlg-title" id="app-dialog-title"></h2>' +
      '<button type="button" class="dlg-close" aria-label="Close">&times;</button></div>' +
      '<div class="dlg-body"></div><div class="dlg-actions" hidden></div></div>';
    document.body.appendChild(d);
    d.querySelector('.dlg-close').addEventListener('click', function () { closeModal(); });
    d.addEventListener('click', function (e) { if (e.target === d) closeModal(); });
    d.addEventListener('close', function () {
      // The close event arrives asynchronously; if a newer modal is already showing, this one is stale.
      if (d.open) return;
      document.body.classList.remove('modal-open');
      if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch (e) {} }
      if (d._resolve) { var r = d._resolve; d._resolve = null; r(null); }
    });
    return d;
  }
  function doClose(d) {
    if (typeof d.close === 'function' && d.open) d.close();
    else { d.removeAttribute('open'); d.dispatchEvent(new Event('close')); }
  }
  // openModal(title, html[, actions]) → Promise resolving with the clicked action's value, or null.
  function openModal(title, html, actions) {
    var d = ensureDialog();
    if (d.open) { d._resolve = null; doClose(d); }
    lastFocus = document.activeElement;
    d.querySelector('.dlg-title').textContent = title;
    d.querySelector('.dlg-body').innerHTML = html;
    var act = d.querySelector('.dlg-actions');
    act.innerHTML = '';
    act.hidden = !(actions && actions.length);
    return new Promise(function (resolve) {
      d._resolve = resolve;
      (actions || []).forEach(function (a) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : '');
        b.textContent = a.label;
        b.addEventListener('click', function () { var r = d._resolve; d._resolve = null; doClose(d); if (r) r(a.value); });
        act.appendChild(b);
      });
      document.body.classList.add('modal-open');
      if (typeof d.showModal === 'function') { if (!d.open) d.showModal(); } else { d.setAttribute('open', ''); }
      d.querySelector('.dlg-panel').scrollTop = 0;
      var first = d.querySelector('.dlg-close');
      if (first) first.focus();
    });
  }
  function closeModal() { var d = document.getElementById('app-dialog'); if (d) doClose(d); }

  // ---- form fields (must match setup.sql) ------------------------------
  var FIELDS = {
    programme:   { key: 'field_programme',   label: 'Programme', options: ['Graduate Diploma in Teaching and Learning', 'Postgraduate Diploma in Teaching and Learning', 'Master of Teaching and Learning'] },
    endorsement: { key: 'field_endorsement', label: 'Endorsement', options: ['Primary Education', 'Secondary Education'] },
    position:    { key: 'field_position',    label: 'Teaching position for 2027', options: ['Yes, I start in January 2027', 'Yes, I start in February 2027 or later', 'Not yet, I am applying', 'Prefer not to say'] },
    email:       { key: 'field_email',       label: 'UC email' },
    visa:        { key: 'field_visa',        label: 'Visa tick' }
  };
  function isOn(settings, key) { return !!settings && !!settings[key] && settings[key] !== 'off'; }

  // ---- privacy notice (assembled from the live settings) ---------------
  function privacyHtml(s) {
    s = s || {};
    var items = ['your name'];
    if (isOn(s, 'field_programme')) items.push('your programme');
    if (isOn(s, 'field_endorsement')) items.push('your endorsement');
    if (isOn(s, 'field_position')) items.push('your teaching position for 2027');
    if (isOn(s, 'field_email')) items.push('your UC email');
    if (isOn(s, 'field_visa')) items.push('whether your visa application depends on registration');
    items.push('your drawn signature and the time you signed');
    var who = C.ORGANISER_NAME + (C.ORGANISER_EMAIL ? ' (' + C.ORGANISER_EMAIL + ')' : '');
    var details = isOn(s, 'field_programme') || isOn(s, 'field_endorsement') || isOn(s, 'field_position');
    var receives = 'the University of Canterbury and the Teaching Council receive your name, ' + (details ? 'the programme details you give and your signature.' : 'and your signature.');
    receives = receives.replace('your name, and', 'your name and');
    if (isOn(s, 'field_email')) receives += ' Your UC email is used only to keep one entry per person and is not included in the letter.';
    if (isOn(s, 'field_visa')) receives += ' The visa tick is only ever reported as a total.';
    receives += ' Names and signatures are never published on this website.';
    var comments = '';
    if (s.comments_mode && s.comments_mode !== 'off') {
      comments = '<p><strong>Comments:</strong> if you add a comment, it may be shown on this page and included with the letter without your name' +
        (s.comments_mode === 'approve' ? ', after the organiser has reviewed it' : '') + '.</p>';
    }
    return '<p><strong>Who collects this:</strong> ' + esc(who) + '.</p>' +
      '<p><strong>What is collected:</strong> ' + esc(items.join(', ')) + '.</p>' +
      '<p><strong>Why:</strong> to present this collective request to the University of Canterbury and the Teaching Council.</p>' +
      '<p><strong>Who receives it:</strong> ' + esc(receives) + '</p>' +
      comments +
      '<p><strong>Changes to the letter:</strong> students can improve the wording of the full letter on the shared editing page until signatures close, and the organiser checks the final text before sending it. Your signature applies only to the version of the requests you signed. If the requests are changed, you will be asked to sign again before your name is sent.</p>' +
      '<p><strong>If you edit the letter:</strong> the name you type on the editing page is shown there beside your changes and comments and in its history. That is separate from signing.</p>' +
      '<p><strong>Where it is kept:</strong> in a private database that only the organiser can open. It will be deleted by ' + esc(C.DELETE_BY) + '.</p>' +
      '<p><strong>Your choices:</strong> signing is voluntary. You can ask to see, correct or remove your entry at any time by contacting the organiser. Entries removed before the letter is sent will not appear in it.</p>';
  }

  window.App = { C: C, esc: esc, renderBlocks: renderBlocks, fillPlaceholders: fillPlaceholders, rpc: rpc, ApiError: ApiError,
    openModal: openModal, closeModal: closeModal, FIELDS: FIELDS, isOn: isOn, privacyHtml: privacyHtml };
})();
