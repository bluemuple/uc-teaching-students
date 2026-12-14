/* Printable report (A4): the joint letter, a summary box, then names and signatures.
   Needs the admin secret; reuses the admin page's login. The same PDF goes to both organisations. */
(function () {
  'use strict';
  var A = window.App, esc = A.esc, renderBlocks = A.renderBlocks, fillPlaceholders = A.fillPlaceholders, rpc = A.rpc, FIELDS = A.FIELDS;
  function $(s) { return document.querySelector(s); }
  var KEY = 'ucr_admin_secret';
  var MT = 'Master of Teaching and Learning';
  var JAN = 'Yes, I start in January 2027';
  // Signature images are redrawn at this size before they go into the page, so that a long
  // list stays light in the print preview and the saved PDF stays small.
  var SIG_W = 360, SIG_H = 130;

  var printBtn = $('#print');
  printBtn.addEventListener('click', function () { window.print(); });

  var secret = sessionStorage.getItem(KEY) || '';
  $('#login-form').addEventListener('submit', function (e) { e.preventDefault(); secret = $('#secret').value; load(); });

  var current = null, loading = false;

  function load(quiet) {
    if (loading) return;
    loading = true;
    if (quiet !== true) $('#msg').textContent = 'Loading…';
    rpc('admin_report', { p_secret: secret }).then(function (d) {
      loading = false;
      sessionStorage.setItem(KEY, secret);
      $('#login').hidden = true; $('#msg').textContent = '';
      current = d;
      render(d);
      stamp();
    }).catch(function (e) {
      loading = false;
      if (quiet === true) return;
      var m = String((e && e.message) || '');
      if (m === 'unauthorised') { sessionStorage.removeItem(KEY); $('#login').hidden = false; $('#msg').textContent = secret ? 'Wrong secret.' : 'Please enter the admin secret.'; }
      else if (m === 'not_configured') $('#msg').textContent = 'assets/config.js has no Supabase URL / key yet.';
      else $('#msg').textContent = 'Could not load the report: ' + m;
    });
  }

  function tally(rows, k) { return rows.reduce(function (m, r) { var v = r[k] || 'Not given'; m[v] = (m[v] || 0) + 1; return m; }, {}); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  function shrink(b64) {
    var src = 'data:image/png;base64,' + b64;
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        try {
          var k = Math.min(1, SIG_W / img.naturalWidth, SIG_H / img.naturalHeight);
          if (k >= 1 && b64.length < 12000) return resolve(src);
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.naturalWidth * k));
          c.height = Math.max(1, Math.round(img.naturalHeight * k));
          var ctx = c.getContext('2d');
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/png'));
        } catch (e) { resolve(src); }
      };
      img.onerror = function () { resolve(src); };
      img.src = src;
    });
  }

  function fillSignatures(rows) {
    var imgs = Array.prototype.slice.call(document.querySelectorAll('.c-sig img'));
    var i = 0;
    printBtn.disabled = true;
    function step() {
      if (i >= imgs.length) { printBtn.disabled = false; $('#msg').textContent = ''; document.body.setAttribute('data-ready', '1'); return; }
      var img = imgs[i], row = rows[Number(img.getAttribute('data-i'))];
      return shrink(row.png).then(function (url) {
        img.src = url; row.png = null; i++;
        if (i % 10 === 0) $('#msg').textContent = 'Preparing signatures… ' + i + '/' + imgs.length;
        return step();
      });
    }
    return step();
  }

  function drawLetter() { $('#letter').innerHTML = renderBlocks(fillPlaceholders(current.letter || '', current.today_nz, current.count)); }
  function stamp() {
    var t = new Date(), p = function (x) { return (x < 10 ? '0' : '') + x; };
    $('#live').textContent = 'Live: follows edits to the letter and new signatures · checked ' + p(t.getHours()) + ':' + p(t.getMinutes()) + ':' + p(t.getSeconds());
  }
  // The letter text and the number of signatures are public, so the page can watch them cheaply
  // and only fetch the names and signatures again when the number changes.
  function watch() {
    if (document.hidden || !current || loading) return;
    rpc('public_state', {}).then(function (st) {
      var letter = st && st.content && st.content.letter;
      if (typeof st.count === 'number' && st.count !== current.count) { load(true); return; }
      if (letter && letter !== current.letter) { current.letter = letter; drawLetter(); }
      stamp();
    }).catch(function () {});
  }
  setInterval(watch, 5000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) watch(); });

  function render(d) {
    var s = d.settings || {};
    function on(k) { return s[k] && s[k] !== 'off'; }
    var n = d.count, rows = d.rows || [];
    rows.forEach(function (r, idx) { r._i = idx; });
    // the browser offers this as the file name when saving as PDF
    document.title = 'Joint letter from UC students - ' + (d.today_short || d.today_nz);

    drawLetter();

    var mt = rows.filter(function (r) { return r.programme === MT; }), others = rows.filter(function (r) { return r.programme !== MT; });
    var items = ['<li><strong>' + plural(n, 'student') + '</strong> ' + (n === 1 ? 'has' : 'have') + ' signed this letter' +
      (d.first_signed ? (d.first_signed === d.last_signed ? ' (signed on ' + esc(d.first_signed) + ')' : ' (signed between ' + esc(d.first_signed) + ' and ' + esc(d.last_signed) + ')') : '') + '</li>'];
    if (on('field_programme')) {
      items.push('<li>Master of Teaching and Learning (MTchgLn) students, directly affected: <strong>' + mt.length + '</strong> · signing in support: <strong>' + others.length + '</strong></li>');
      var tp = tally(rows, 'programme');
      items.push('<li>By programme: ' + (FIELDS.programme.options.filter(function (o) { return tp[o]; }).map(function (o) { return esc(o) + ' <strong>' + tp[o] + '</strong>'; }).concat(tp['Not given'] ? ['Not given <strong>' + tp['Not given'] + '</strong>'] : []).join(' · ') || '–') + '</li>');
    }
    if (on('field_endorsement')) {
      var te = tally(rows, 'endorsement');
      items.push('<li>By endorsement: ' + (FIELDS.endorsement.options.filter(function (o) { return te[o]; }).map(function (o) { return esc(o) + ' <strong>' + te[o] + '</strong>'; }).concat(te['Not given'] ? ['Not given <strong>' + te['Not given'] + '</strong>'] : []).join(' · ') || '–') + '</li>');
    }
    var answered = rows.filter(function (r) { return r.position; }).length;
    if (on('field_position') && answered) {
      items.push('<li>Starting a teaching position in January 2027: <strong>' + rows.filter(function (r) { return r.position === JAN; }).length + '</strong> (of ' + answered + ' who answered this question)</li>');
    }
    if (s.field_visa === 'on') items.push('<li>Visa application depends on registration: <strong>' + d.visa_total + '</strong> (reported as a total only)</li>');
    $('#summary').innerHTML = '<ul>' + items.join('') + '</ul>';

    var cols = [['no', 'No.'], ['name', 'Name']];
    if (on('field_programme')) cols.push(['programme', 'Programme']);
    if (on('field_endorsement')) cols.push(['endorsement', 'Endorsement']);
    if (on('field_position')) cols.push(['position', 'Teaching position']);
    cols.push(['sig', 'Signature'], ['signed', 'Date signed']);

    var groups = on('field_programme')
      ? [['Directly affected: Master of Teaching and Learning (MTchgLn)', mt], ['In support', others]].filter(function (g) { return g[1].length; })
      : [['Signatures', rows]];
    var i = 0;
    $('#sub').textContent = 'Joint letter to the University of Canterbury and the Teaching Council · ' + plural(n, 'signature') + ' · prepared ' + d.today_nz;
    $('#tables').innerHTML = groups.length ? groups.map(function (g) {
      return '<h2 class="group">' + esc(g[0]) + ' (' + g[1].length + ')</h2><table class="sigs"><thead><tr>' +
        cols.map(function (c) { return '<th class="c-' + c[0] + '" scope="col">' + esc(c[1]) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        g[1].map(function (r) {
          i++;
          return '<tr>' + cols.map(function (c) {
            var k = c[0];
            if (k === 'no') return '<td class="c-no">' + i + '</td>';
            if (k === 'sig') return '<td class="c-sig"><img data-i="' + r._i + '" alt="Signature of ' + esc(r.name) + '"></td>';
            return '<td class="c-' + k + '">' + esc(r[k] || '') + '</td>';
          }).join('') + '</tr>';
        }).join('') + '</tbody></table>';
    }).join('') : '<p>No signatures yet.</p>';

    $('#earlier').textContent = d.earlier
      ? d.earlier + ' further student' + (d.earlier === 1 ? '' : 's') + ' signed an earlier version of this letter and ' + (d.earlier === 1 ? 'has' : 'have') + ' been asked to re-confirm.'
      : '';

    var cm = d.comments || [];
    $('#comments').innerHTML = cm.length
      ? '<h2 class="group">In students’ own words</h2><p class="sub">Comments left by signatories, shown without names.</p><ul class="quotes">' +
        cm.map(function (c) { return '<li><p>“' + esc(c.comment) + '”</p><p class="who">' + esc([c.programme, c.endorsement].filter(Boolean).join(', ') || 'UC teaching student') + '</p></li>'; }).join('') + '</ul>'
      : '';
    $('#report').hidden = false;
    fillSignatures(rows);
  }

  if (secret) load(); else { $('#login').hidden = false; $('#msg').textContent = ''; }
})();
