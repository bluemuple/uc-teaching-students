/* Printable report (A4). Needs the admin secret; reuses the admin page's login. */
(function () {
  'use strict';
  var A = window.App, esc = A.esc, renderBlocks = A.renderBlocks, fillPlaceholders = A.fillPlaceholders, rpc = A.rpc, FIELDS = A.FIELDS;
  function $(s) { return document.querySelector(s); }
  var KEY = 'ucr_admin_secret';
  var org = new URLSearchParams(location.search).get('org');
  var ORG_NAMES = { uc: 'University of Canterbury', tc: 'Teaching Council of Aotearoa New Zealand' };
  var MT = 'Master of Teaching and Learning';
  var JAN = 'Yes, I start in January 2027';

  $('#print').addEventListener('click', function () { window.print(); });
  if (!ORG_NAMES[org]) { $('#msg').textContent = 'Add ?org=uc or ?org=tc to the address.'; return; }

  var secret = sessionStorage.getItem(KEY) || '';
  $('#login-form').addEventListener('submit', function (e) { e.preventDefault(); secret = $('#secret').value; load(); });

  function load() {
    $('#msg').textContent = 'Loading…';
    rpc('admin_report', { p_secret: secret, p_org: org }).then(function (d) {
      sessionStorage.setItem(KEY, secret);
      $('#login').hidden = true; $('#msg').textContent = '';
      render(d);
    }).catch(function (e) {
      var m = String((e && e.message) || '');
      if (m === 'unauthorised') { sessionStorage.removeItem(KEY); $('#login').hidden = false; $('#msg').textContent = secret ? 'Wrong secret.' : 'Please enter the admin secret.'; }
      else if (m === 'not_configured') $('#msg').textContent = 'assets/config.js has no Supabase URL / key yet.';
      else $('#msg').textContent = 'Could not load the report: ' + m;
    });
  }

  function tally(rows, k) { return rows.reduce(function (m, r) { var v = r[k] || 'Not given'; m[v] = (m[v] || 0) + 1; return m; }, {}); }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  function render(d) {
    var s = d.settings || {};
    function on(k) { return s[k] && s[k] !== 'off'; }
    var date = (s.send_date || '').trim() || d.today_nz;
    var n = d.count, rows = d.rows || [];
    document.title = 'Request to the ' + ORG_NAMES[org] + ' - ' + plural(n, 'signature') + ' (v' + d.version + ')';

    $('#letter').innerHTML = renderBlocks(fillPlaceholders(d.letter || '', date, n));

    var items = ['<li><strong>' + plural(n, 'signature') + '</strong> on version ' + d.version + ' of this letter' +
      (d.first_signed ? (d.first_signed === d.last_signed ? ' (signed on ' + esc(d.first_signed) + ')' : ' (signed between ' + esc(d.first_signed) + ' and ' + esc(d.last_signed) + ')') : '') + '</li>'];
    if (on('field_programme')) {
      var tp = tally(rows, 'programme');
      items.push('<li>By programme: ' + FIELDS.programme.options.filter(function (o) { return tp[o]; }).map(function (o) { return esc(o) + ' <strong>' + tp[o] + '</strong>'; }).join(' · ') + (tp['Not given'] ? ' · Not given <strong>' + tp['Not given'] + '</strong>' : '') + '</li>');
      items.push('<li>Directly affected (MTchgLn): <strong>' + rows.filter(function (r) { return r.programme === MT; }).length + '</strong> · In support: <strong>' + rows.filter(function (r) { return r.programme !== MT; }).length + '</strong></li>');
    }
    if (on('field_endorsement')) {
      var te = tally(rows, 'endorsement');
      items.push('<li>By endorsement: ' + FIELDS.endorsement.options.filter(function (o) { return te[o]; }).map(function (o) { return esc(o) + ' <strong>' + te[o] + '</strong>'; }).join(' · ') + (te['Not given'] ? ' · Not given <strong>' + te['Not given'] + '</strong>' : '') + '</li>');
    }
    if (on('field_position')) items.push('<li>Starting a teaching position in January 2027: <strong>' + rows.filter(function (r) { return r.position === JAN; }).length + '</strong></li>');
    if (s.field_visa === 'on') items.push('<li>Visa application depends on registration: <strong>' + d.visa_total + '</strong> (reported as a total only)</li>');
    $('#summary').innerHTML = '<ul>' + items.join('') + '</ul>';

    var cols = [['no', 'No.'], ['name', 'Name']];
    if (on('field_programme')) cols.push(['programme', 'Programme']);
    if (on('field_endorsement')) cols.push(['endorsement', 'Endorsement']);
    if (on('field_position')) cols.push(['position', 'Teaching position']);
    if (d.email_column) cols.push(['email', 'UC email']);
    cols.push(['sig', 'Signature'], ['signed', 'Date signed']);

    var groups = on('field_programme')
      ? [['Directly affected — Master of Teaching and Learning', rows.filter(function (r) { return r.programme === MT; })],
         ['In support', rows.filter(function (r) { return r.programme !== MT; })]].filter(function (g) { return g[1].length; })
      : [['Signatures', rows]];
    var i = 0;
    $('#sub').textContent = 'Request to the ' + ORG_NAMES[org] + ' · version ' + d.version + ' · ' + plural(n, 'signature') + ' · prepared ' + date;
    $('#tables').innerHTML = groups.length ? groups.map(function (g) {
      return '<h2 class="group">' + esc(g[0]) + ' (' + g[1].length + ')</h2><table class="sigs"><thead><tr>' +
        cols.map(function (c) { return '<th class="c-' + c[0] + '" scope="col">' + esc(c[1]) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        g[1].map(function (r) {
          i++;
          return '<tr>' + cols.map(function (c) {
            var k = c[0];
            if (k === 'no') return '<td class="c-no">' + i + '</td>';
            if (k === 'sig') return '<td class="c-sig"><img src="data:image/png;base64,' + r.png + '" alt="Signature of ' + esc(r.name) + '"></td>';
            return '<td class="c-' + k + '">' + esc(r[k] || '') + '</td>';
          }).join('') + '</tr>';
        }).join('') + '</tbody></table>';
    }).join('') : '<p>No signatures on the current version yet.</p>';

    $('#earlier').textContent = d.earlier
      ? d.earlier + ' further student' + (d.earlier === 1 ? '' : 's') + ' signed an earlier version of this letter and ' + (d.earlier === 1 ? 'has' : 'have') + ' been asked to re-confirm.'
      : '';

    var cm = d.comments || [];
    $('#comments').innerHTML = cm.length
      ? '<h2 class="group">In students’ own words</h2><p class="sub">Comments left by signatories, shown without names.</p><ul class="quotes">' +
        cm.map(function (c) { return '<li><p>“' + esc(c.comment) + '”</p><p class="who">— ' + esc([c.programme, c.endorsement].filter(Boolean).join(', ') || 'UC teaching student') + '</p></li>'; }).join('') + '</ul>'
      : '';
    $('#report').hidden = false;
  }

  if (secret) load(); else { $('#login').hidden = false; $('#msg').textContent = ''; }
})();
