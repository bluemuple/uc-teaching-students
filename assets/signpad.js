/* Inline signature pad: idle → signing → done. Pointer Events, DPR aware, survives resize/rotation. */
(function () {
  'use strict';
  var LINE = 2.4;

  function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }

  function SignPad(root, opts) {
    opts = opts || {};
    this.root = root;
    this.onChange = opts.onChange || function () {};
    this.strokes = [];
    this.state = 'idle';
    this.baseW = 0;
    this.drawing = null;
    this.dpr = 1;
    root.classList.add('sp');
    root.innerHTML =
      '<div class="sp-box" tabindex="0" role="button" aria-label="Signature box. Tap to start signing.">' +
        '<canvas class="sp-canvas" aria-hidden="true"></canvas>' +
        '<div class="sp-hint" aria-hidden="true">Tap here to sign</div>' +
        '<div class="sp-badge" hidden>Signed</div>' +
      '</div>' +
      '<div class="sp-tools" hidden>' +
        '<button type="button" class="btn sp-clear">Clear</button>' +
        '<button type="button" class="btn primary sp-done">Done</button>' +
      '</div>' +
      '<div class="sp-tools sp-tools-done" hidden>' +
        '<button type="button" class="btn sp-again">Sign again</button>' +
      '</div>' +
      '<p class="sp-msg" aria-live="polite"></p>';
    this.box = root.querySelector('.sp-box');
    this.canvas = root.querySelector('.sp-canvas');
    this.ctx = this.canvas.getContext('2d');
    this.hint = root.querySelector('.sp-hint');
    this.badge = root.querySelector('.sp-badge');
    this.tools = root.querySelector('.sp-tools');
    this.toolsDone = root.querySelector('.sp-tools-done');
    this.msg = root.querySelector('.sp-msg');
    this.btnClear = root.querySelector('.sp-clear');
    this.btnDone = root.querySelector('.sp-done');
    this.btnAgain = root.querySelector('.sp-again');
    this._bind();
    this._resize();
    this._setState('idle');
    var self = this;
    if (window.ResizeObserver) new ResizeObserver(function () { self._resize(); }).observe(this.box);
    else window.addEventListener('resize', function () { self._resize(); });
  }

  SignPad.prototype._bind = function () {
    var self = this, c = this.canvas;
    this.box.addEventListener('click', function () { if (self.state === 'idle') self.activate(); });
    this.box.addEventListener('keydown', function (e) {
      if (self.state === 'idle' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); self.activate(); }
    });
    c.addEventListener('pointerdown', function (e) { self._down(e); });
    c.addEventListener('pointermove', function (e) { self._move(e); });
    c.addEventListener('pointerup', function (e) { self._up(e); });
    c.addEventListener('pointercancel', function (e) { self._up(e); });
    this.btnClear.addEventListener('click', function () { self.clear(); });
    this.btnDone.addEventListener('click', function () { self.done(); });
    this.btnAgain.addEventListener('click', function () { self.clear(); self.activate(); });
  };

  SignPad.prototype._setState = function (s) {
    this.state = s;
    this.root.setAttribute('data-state', s);
    this.hint.hidden = s !== 'idle' || this.strokes.length > 0;
    this.badge.hidden = s !== 'done';
    this.tools.hidden = s !== 'signing';
    this.toolsDone.hidden = s !== 'done';
    this.canvas.style.touchAction = s === 'signing' ? 'none' : 'auto';
    this.canvas.style.pointerEvents = s === 'signing' ? 'auto' : 'none';
    if (s === 'idle') {
      this.box.setAttribute('role', 'button'); this.box.setAttribute('tabindex', '0');
      this.box.setAttribute('aria-label', 'Signature box. Tap to start signing.');
    } else {
      this.box.removeAttribute('role'); this.box.removeAttribute('tabindex');
      this.box.setAttribute('aria-label', s === 'signing' ? 'Signature box. Draw your signature here.' : 'Signature box. Signed.');
    }
    this._updateDone();
    this.onChange(s);
  };

  SignPad.prototype.activate = function () { this.msg.textContent = ''; this._setState('signing'); };

  SignPad.prototype.clear = function () {
    this.strokes = []; this.drawing = null; this.baseW = this._cssW();
    this._redraw(); this.msg.textContent = ''; this._updateDone();
    this.hint.hidden = this.state !== 'idle';
  };

  SignPad.prototype.done = function () {
    if (!this.isValid()) { this.msg.textContent = 'Please sign in the box before tapping Done.'; return; }
    this.msg.textContent = ''; this._setState('done');
  };

  SignPad.prototype.reset = function () { this.clear(); this._setState('idle'); };

  SignPad.prototype._cssW = function () { return this.box.clientWidth || 300; };
  SignPad.prototype._scale = function () { return this.baseW ? Math.min(1, this._cssW() / this.baseW) : 1; };

  SignPad.prototype._resize = function () {
    var w = this._cssW(), h = this.box.clientHeight || 180;
    var dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    var W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (this.canvas.width === W && this.canvas.height === H) return;
    this.dpr = dpr; this.canvas.width = W; this.canvas.height = H;
    this._redraw();
  };

  SignPad.prototype._pt = function (e) {
    var r = this.canvas.getBoundingClientRect(), s = this._scale();
    return { x: (e.clientX - r.left) / s, y: (e.clientY - r.top) / s };
  };

  SignPad.prototype._setup = function (ctx, s) {
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111827'; ctx.fillStyle = '#111827'; ctx.lineWidth = LINE * s;
  };

  SignPad.prototype._down = function (e) {
    if (this.state !== 'signing' || !e.isPrimary) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    if (!this.strokes.length || !this.baseW) this.baseW = this._cssW();
    try { this.canvas.setPointerCapture(e.pointerId); } catch (err) {}
    var p = this._pt(e);
    this.drawing = { id: e.pointerId, pts: [p] };
    this.strokes.push(this.drawing.pts);
    this.hint.hidden = true;
    var ctx = this.ctx, s = this._scale(), k = this.dpr;
    ctx.save(); ctx.setTransform(k, 0, 0, k, 0, 0); this._setup(ctx, s);
    ctx.beginPath(); ctx.arc(p.x * s, p.y * s, LINE * s / 2, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  };

  SignPad.prototype._move = function (e) {
    if (!this.drawing || e.pointerId !== this.drawing.id) return;
    e.preventDefault();
    var evs = (e.getCoalescedEvents && e.getCoalescedEvents().length) ? e.getCoalescedEvents() : [e];
    var pts = this.drawing.pts, ctx = this.ctx, s = this._scale(), k = this.dpr;
    ctx.save(); ctx.setTransform(k, 0, 0, k, 0, 0); this._setup(ctx, s);
    for (var i = 0; i < evs.length; i++) {
      var p = this._pt(evs[i]), last = pts[pts.length - 1];
      if (Math.abs(p.x - last.x) + Math.abs(p.y - last.y) < 0.5) continue;
      pts.push(p);
      var n = pts.length;
      ctx.beginPath();
      if (n === 2) {
        var m = mid(pts[0], pts[1]);
        ctx.moveTo(pts[0].x * s, pts[0].y * s); ctx.lineTo(m.x * s, m.y * s);
      } else {
        var m1 = mid(pts[n - 3], pts[n - 2]), m2 = mid(pts[n - 2], pts[n - 1]);
        ctx.moveTo(m1.x * s, m1.y * s);
        ctx.quadraticCurveTo(pts[n - 2].x * s, pts[n - 2].y * s, m2.x * s, m2.y * s);
      }
      ctx.stroke();
    }
    ctx.restore();
  };

  SignPad.prototype._up = function (e) {
    if (!this.drawing || e.pointerId !== this.drawing.id) return;
    var pts = this.drawing.pts, n = pts.length;
    if (n >= 2) {
      var ctx = this.ctx, s = this._scale(), k = this.dpr, m = mid(pts[n - 2], pts[n - 1]);
      ctx.save(); ctx.setTransform(k, 0, 0, k, 0, 0); this._setup(ctx, s);
      ctx.beginPath(); ctx.moveTo(m.x * s, m.y * s); ctx.lineTo(pts[n - 1].x * s, pts[n - 1].y * s); ctx.stroke(); ctx.restore();
    }
    this.drawing = null;
    this._updateDone();
  };

  SignPad.path = function (ctx, pts, s) {
    var n = pts.length;
    if (n === 1) { ctx.beginPath(); ctx.arc(pts[0].x * s, pts[0].y * s, ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill(); return; }
    ctx.beginPath(); ctx.moveTo(pts[0].x * s, pts[0].y * s);
    for (var i = 1; i < n - 1; i++) {
      var m = mid(pts[i], pts[i + 1]);
      ctx.quadraticCurveTo(pts[i].x * s, pts[i].y * s, m.x * s, m.y * s);
    }
    ctx.lineTo(pts[n - 1].x * s, pts[n - 1].y * s); ctx.stroke();
  };

  SignPad.prototype._redraw = function () {
    var ctx = this.ctx, k = this.dpr, s = this._scale();
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.save(); ctx.setTransform(k, 0, 0, k, 0, 0); this._setup(ctx, s);
    for (var i = 0; i < this.strokes.length; i++) SignPad.path(ctx, this.strokes[i], s);
    ctx.restore();
  };

  SignPad.prototype._metrics = function () {
    var len = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    this.strokes.forEach(function (pts) {
      for (var i = 0; i < pts.length; i++) {
        var p = pts[i];
        if (i) len += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
        if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
      }
    });
    return { len: len, minX: minX, minY: minY, maxX: maxX, maxY: maxY, w: maxX - minX, h: maxY - minY };
  };

  SignPad.prototype.isValid = function () {
    if (!this.strokes.length) return false;
    var m = this._metrics();
    return m.len >= 50 && Math.max(m.w, m.h) >= 20;
  };

  SignPad.prototype._updateDone = function () {
    var v = this.isValid();
    this.btnDone.setAttribute('aria-disabled', v ? 'false' : 'true');
    this.btnDone.classList.toggle('is-disabled', !v);
  };

  // Trimmed PNG, longest side ≤ 600px, ≤ 50 KB. Null unless the pad is in the "done" state.
  SignPad.prototype.toDataURL = function () {
    if (this.state !== 'done' || !this.isValid()) return null;
    var m = this._metrics(), pad = LINE * 2;
    var w = m.w + pad * 2, h = m.h + pad * 2;
    var scale = Math.min(2, 600 / Math.max(w, h));
    for (var i = 0; i < 6; i++) {
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
      var ctx = c.getContext('2d');
      ctx.setTransform(scale, 0, 0, scale, (pad - m.minX) * scale, (pad - m.minY) * scale);
      this._setup(ctx, 1);
      for (var j = 0; j < this.strokes.length; j++) SignPad.path(ctx, this.strokes[j], 1);
      var url = c.toDataURL('image/png');
      var bytes = Math.floor((url.length - 'data:image/png;base64,'.length) * 3 / 4);
      if (bytes <= 50 * 1024 || c.width <= 150) return url;
      scale *= 0.75;
    }
    return null;
  };

  window.SignPad = SignPad;
})();
