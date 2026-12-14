/* Public sign-up page */
(function () {
  'use strict';
  var A = window.App, C = A.C, esc = A.esc, renderBlocks = A.renderBlocks, fillPlaceholders = A.fillPlaceholders, rpc = A.rpc, openModal = A.openModal, FIELDS = A.FIELDS;
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }

  var S = null, busy = false, done = false;

  ['programme', 'endorsement', 'position'].forEach(function (f) {
    var sel = $('#' + f);
    FIELDS[f].options.forEach(function (o) { var op = document.createElement('option'); op.value = o; op.textContent = o; sel.appendChild(op); });
  });

  var pad = new window.SignPad($('#signpad'), { onChange: function () { setErr('signature', ''); } });

  function mode(f) { return (S && S.settings && S.settings[FIELDS[f].key]) || 'off'; }

  function setErr(key, msg) {
    var el = document.getElementById('err-' + key);
    if (!el) return;
    el.textContent = msg || '';
    el.hidden = !msg;
    var input = document.getElementById(key);
    if (input) { if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid'); }
  }
  function clearErrors() {
    $$('.error').forEach(function (e) { e.textContent = ''; e.hidden = true; });
    $$('[aria-invalid]').forEach(function (e) { e.removeAttribute('aria-invalid'); });
  }

  function render() {
    var s = S.settings || {}, c = S.content || {};
    if (c.title) { document.title = c.title; $('#title').textContent = c.title; }
    $('#intro').innerHTML = renderBlocks(c.intro || '');
    $('#count').textContent = String(S.count);
    $('#count-word').textContent = S.count === 1 ? 'student has signed' : 'students have signed';
    $('#summary').innerHTML = renderBlocks(c.summary || '');
    var v = S.letter || {};
    $('#version').textContent = 'Version ' + (v.version || 1) + (v.updated_label ? ', updated ' + v.updated_label : '');
    // shared editing page: open until signatures close (or until the organiser locks it)
    // (a database that has not been upgraded yet does not send wiki_open: then the link stays hidden)
    var wikiOpen = S.wiki_open === true && !S.closed;
    $('#edit-invite').hidden = typeof S.wiki_open !== 'boolean';
    $('#edit-link-text').textContent = wikiOpen ? 'Edit the letter together' : 'See how the letter was written';
    $('#edit-hint').textContent = wikiOpen ? 'Students are improving the wording of the full letter together until signatures close.' : 'Editing is closed. Every change and who made it is in the history.';
    ['programme', 'endorsement', 'position', 'email'].forEach(function (f) {
      var m = mode(f), wrap = $('[data-field="' + f + '"]');
      wrap.hidden = m === 'off';
      $('.req', wrap).textContent = m === 'required' ? 'Required' : 'Optional';
      $('#' + f).required = m === 'required';
    });
    $('[data-field="visa"]').hidden = mode('visa') !== 'on';
    var commentsOn = !!s.comments_mode && s.comments_mode !== 'off';
    $('[data-field="comment"]').hidden = !commentsOn;
    $('#comments-link-wrap').hidden = !commentsOn;
    $('#ccount').textContent = String((S.comments || []).length);
    $('#deadline-note').textContent = S.deadline_label ? 'Signatures close on ' + S.deadline_label + ' (NZ time).' : '';
    $('#closed').hidden = !S.closed;
    $('#form').hidden = !!S.closed || done;
  }

  function load() {
    if (!C.SUPABASE_URL || !C.SUPABASE_ANON_KEY) { $('#setup-note').hidden = false; return Promise.resolve(); }
    return rpc('public_state', {}).then(function (st) { S = st; $('#load-error').hidden = true; render(); })
      .catch(function () { if (!S) $('#load-error').hidden = false; });
  }

  // modals
  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-modal]') : null;
    if (!b) return;
    e.preventDefault();
    if (b.getAttribute('data-modal') === 'letter') openLetter();
    else if (b.getAttribute('data-modal') === 'privacy') openModal('Privacy notice', A.privacyHtml(S ? S.settings : {}));
    else if (b.getAttribute('data-modal') === 'comments') openComments();
  });
  function openLetter() {
    if (!S) return;
    function body() { return '<div class="letter">' + renderBlocks(fillPlaceholders(S.content.letter || '', S.today_nz || '', S.count)) + '</div>'; }
    openModal('The full letter', body());
    // the letter can change on the shared editing page: show the text as it is right now
    var before = S.content.letter;
    load().then(function () {
      var d = document.getElementById('app-dialog');
      if (d && d.hasAttribute('open') && S.content.letter !== before && d.querySelector('.dlg-title').textContent === 'The full letter') d.querySelector('.dlg-body').innerHTML = body();
    });
  }
  function openComments() {
    var list = (S && S.comments) || [];
    var html = list.length
      ? '<ul class="comment-list">' + list.map(function (cm) {
          var who = [cm.programme, cm.endorsement].filter(Boolean).join(', ') || 'UC teaching student';
          return '<li><p>' + esc(cm.comment) + '</p><p class="meta">' + esc(who) + (cm.when ? ' · ' + esc(cm.when) : '') + '</p></li>';
        }).join('') + '</ul>'
      : '<p>No comments yet.</p>';
    openModal('Comments from students (' + list.length + ')', html);
  }

  $('#comment').addEventListener('input', function (e) { $('#comment-count').textContent = String(e.target.value.length); });
  $$('#form input, #form select, #form textarea').forEach(function (el) {
    el.addEventListener('input', function () { setErr(el.id, ''); });
    el.addEventListener('change', function () { setErr(el.id, ''); });
  });

  var EMAIL_RE = /^[a-z0-9][a-z0-9._%+-]*@uclive\.ac\.nz$/;

  function validate() {
    var errs = [];
    var name = $('#name').value.replace(/\s+/g, ' ').trim();
    if (!name) errs.push(['name', 'Please enter your full name.']);
    else if (name.length > 100) errs.push(['name', 'Please use 100 characters or fewer.']);
    ['programme', 'endorsement', 'position'].forEach(function (f) {
      if (mode(f) === 'required' && !$('#' + f).value) errs.push([f, 'Please choose an option.']);
    });
    var email = '';
    if (mode('email') !== 'off') {
      email = $('#email').value.trim().toLowerCase();
      if (!email && mode('email') === 'required') errs.push(['email', 'Please enter your UC email address.']);
      else if (email && !EMAIL_RE.test(email)) errs.push(['email', 'Please use your @uclive.ac.nz address.']);
    }
    var commentsOn = S.settings.comments_mode && S.settings.comments_mode !== 'off';
    var comment = commentsOn ? $('#comment').value.trim() : '';
    if (comment.length > 300) errs.push(['comment', 'Please keep your comment under 300 characters.']);
    var signature = pad.toDataURL();
    if (pad.state !== 'done' || !signature) errs.push(['signature', pad.state === 'signing' ? 'Please tap Done under your signature.' : 'Please sign in the box.']);
    if (!$('#consent').checked) errs.push(['consent', 'Please tick the box to agree.']);
    return {
      errs: errs,
      payload: {
        name: name,
        programme: mode('programme') === 'off' ? '' : $('#programme').value,
        endorsement: mode('endorsement') === 'off' ? '' : $('#endorsement').value,
        position: mode('position') === 'off' ? '' : $('#position').value,
        email: email,
        visa: mode('visa') === 'on' ? $('#visa').checked : false,
        comment: comment,
        consent: $('#consent').checked,
        signature: signature || '',
        website: $('#website').value
      }
    };
  }

  function focusError(key) {
    var el = key === 'signature' ? $('#signpad .sp-box') : key === 'form' ? $('#submit') : document.getElementById(key);
    var target = el || document.getElementById('err-' + key);
    if (!target) return;
    try { target.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { target.scrollIntoView(); }
    if (el && el.focus && key !== 'signature') setTimeout(function () { try { el.focus({ preventScroll: true }); } catch (e) {} }, 350);
  }

  var SERVER_MSG = {
    name: 'Please enter your full name.', programme: 'Please choose your programme.', endorsement: 'Please choose your endorsement.',
    position: 'Please choose an option.', email: 'Please use your @uclive.ac.nz address.', comment: 'Please keep your comment under 300 characters.',
    signature: 'Please sign in the box and tap Done.', consent: 'Please tick the box to agree.'
  };

  $('#form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy || !S) return;
    clearErrors();
    var v = validate();
    if (v.errs.length) { v.errs.forEach(function (x) { setErr(x[0], x[1]); }); focusError(v.errs[0][0]); return; }
    busy = true;
    var btn = $('#submit'); btn.disabled = true; btn.textContent = 'Sending…';
    rpc('submit_signature', { p: v.payload }).then(function (r) {
      done = true;
      return load().then(function () { showThanks((r && r.first_name) || v.payload.name.split(' ')[0]); });
    }).catch(function (err) {
      var m = String((err && err.message) || '');
      if (SERVER_MSG[m]) { setErr(m, SERVER_MSG[m]); focusError(m); }
      else if (m === 'closed') { load().then(function () { if (S) { S.closed = true; render(); } }); }
      else if (m === 'network') { setErr('form', 'Could not reach the server. Please check your connection and try again.'); }
      else { setErr('form', 'Sorry, your submission could not be saved. Please try again.'); }
    }).then(function () { busy = false; btn.disabled = false; btn.textContent = 'Submit'; });
  });

  function showThanks(first) {
    var send = ((S && S.settings && S.settings.send_date) || '').trim();
    var email = (C.ORGANISER_EMAIL || '').trim();
    $('#thanks-text').innerHTML = 'Thank you, <strong>' + esc(first) + '</strong>. Your signature has been recorded. ' +
      'The organiser will send the letter to UC and the Teaching Council ' + (send ? esc(send) : 'shortly') + '. ' +
      'To change or remove your entry, ' + (email ? 'email <a href="mailto:' + esc(email) + '">' + esc(email) + '</a>' : 'contact the organiser') + '. ' +
      'Please share this page with other UC teaching students.';
    $('#form').hidden = true;
    $('#thanks').hidden = false;
    try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
    $('#thanks').focus({ preventScroll: true });
  }

  $('#share').addEventListener('click', function () {
    var url = location.href.split('#')[0], title = document.title;
    if (navigator.share) { navigator.share({ title: title, url: url }).catch(function () {}); return; }
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).then(function () { $('#share-msg').textContent = 'Link copied.'; }, function () { $('#share-msg').textContent = url; });
    } else { $('#share-msg').textContent = url; }
  });

  load();
})();
