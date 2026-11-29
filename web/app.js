/* LinkEarth map page: drawing, animation and controls. The graph logic is in core.js. */
(function () {
  'use strict';
  var LE = window.LinkEarth, RAW = window.CITIES;
  var $ = function (id) { return document.getElementById(id); };

  var LDV = [0, 1, 2, 3, 5, 8, 12, 20, 35, 60, 100, 200, 400, 800];   // slider steps
  var MAJORS = [['roma', 41.9, 12.48], ['milano', 45.47, 9.2], ['napoli', 40.83, 14.25],
    ['torino', 45.05, 7.67], ['palermo', 38.12, 13.37], ['genova', 44.42, 8.95],
    ['bologna', 44.48, 11.33], ['firenze', 43.77, 11.25], ['bari', 41.13, 16.85],
    ['venezia', 45.44, 12.33], ['cagliari', 39.22, 9.12], ['catania', 37.5, 15.09]];
  var HUBS = ['roma', 'milano', 'napoli', 'palermo', 'cagliari', 'bologna'];
  var HUB_RANK = 24, SAMPLES = 32;
  var KX = Math.cos(42 * Math.PI / 180);
  var REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var state = { count: '4000', locals: 'near', ld: 6, ldMode: 'random', hubs: 0, showLocals: true };
  var nodes, net, stats, sweep = null, sweepTimer = 0;
  var a = -1, b = -1, trip = null, anim = null;

  var canvas = $('map'), ctx = canvas.getContext('2d');
  var base = document.createElement('canvas'), bctx = base.getContext('2d');
  var W = 0, H = 0, dpr = 1, view = { s: 1, tx: 0, ty: 0 }, fit = { s: 1, tx: 0, ty: 0 };
  var colors = {}, dirtyBase = true, queued = false;

  function cap(s) { return s.replace(/(^|[\s'-])([a-zà-ü])/g, function (m, p, c) { return p + c.toUpperCase(); }); }
  function fmt(v) { return Math.round(v).toLocaleString('en-US'); }
  function hops(v) { return v >= 100 ? fmt(v) : v.toFixed(1); }

  /* ---------- data ---------- */
  var minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity, i;
  for (i = 0; i < RAW.length; i++) {
    minLat = Math.min(minLat, RAW[i][1]); maxLat = Math.max(maxLat, RAW[i][1]);
    minLon = Math.min(minLon, RAW[i][2]); maxLon = Math.max(maxLon, RAW[i][2]);
  }
  var worldW = (maxLon - minLon) * KX, worldH = maxLat - minLat;
  var allX = new Float32Array(RAW.length), allY = new Float32Array(RAW.length);
  for (i = 0; i < RAW.length; i++) { allX[i] = (RAW[i][2] - minLon) * KX; allY[i] = maxLat - RAW[i][1]; }

  var majorIdx = {};
  MAJORS.forEach(function (m) {
    var best = -1, bd = Infinity;
    for (var j = 0; j < RAW.length; j++) {
      if (RAW[j][0] !== m[0]) continue;
      var d = Math.abs(RAW[j][1] - m[1]) + Math.abs(RAW[j][2] - m[2]);
      if (d < bd) { bd = d; best = j; }
    }
    if (best >= 0) majorIdx[m[0]] = best;
  });

  // The network uses an evenly spaced slice of the alphabetical list (the C
  // program took one level of its balanced tree), plus the big cities.
  function makeNodes() {
    var total = RAW.length, count = state.count === 'all' ? total : +state.count, set = new Set(), k;
    for (k = 0; k < count; k++) set.add(Math.floor(k * total / count));
    Object.keys(majorIdx).forEach(function (m) { set.add(majorIdx[m]); });
    var idx = Array.from(set).sort(function (p, q) { return p - q; }), n = idx.length;
    nodes = { n: n, idx: idx, lat: new Float64Array(n), lon: new Float64Array(n),
              x: new Float32Array(n), y: new Float32Array(n), name: [], major: {} };
    for (k = 0; k < n; k++) {
      var c = RAW[idx[k]];
      nodes.name.push(cap(c[0])); nodes.lat[k] = c[1]; nodes.lon[k] = c[2];
      nodes.x[k] = allX[idx[k]]; nodes.y[k] = allY[idx[k]];
    }
    Object.keys(majorIdx).forEach(function (m) { nodes.major[m] = idx.indexOf(majorIdx[m]); });
  }

  function options(ld) {
    return { locals: state.locals, ld: ld, ldMode: state.ldMode, hubRank: HUB_RANK,
             hubIds: HUBS.slice(0, state.hubs).map(function (h) { return nodes.major[h]; }) };
  }

  function rebuildNet(baseChanged) {
    net = LE.build(nodes, options(LDV[state.ld]));
    stats = LE.avgHops(net, SAMPLES);
    syncControls();
    computeTrip(true);
    if (baseChanged) {
      sweep = null;
      clearTimeout(sweepTimer);
      sweepTimer = setTimeout(function () {
        sweep = LDV.map(function (L) { return LE.avgHops(LE.build(nodes, options(L)), SAMPLES); });
        renderChart();
      }, 80);
    }
    renderChart();
    invalidate(true);
  }

  /* ---------- trip ---------- */
  function pathKm(p) {
    var s = 0;
    for (var j = 1; j < p.length; j++) s += LE.haversine(nodes.lat[p[j - 1]], nodes.lon[p[j - 1]], nodes.lat[p[j]], nodes.lon[p[j]]);
    return s;
  }

  function computeTrip(animate) {
    trip = null; anim = null;
    if (a >= 0 && b >= 0 && a !== b) {
      var bf = LE.bfs(net, a, b), dj = LE.dijkstra(net, a, b);
      var last = bf.dist[bf.order[bf.count - 1]], levelEnd = new Int32Array(last + 1);
      for (var q = 0; q < bf.count; q++) levelEnd[bf.dist[bf.order[q]]] = q + 1;
      trip = { bf: bf, found: bf.found, levels: last, levelEnd: levelEnd,
               hop: bf.found ? LE.path(bf.parent, a, b) : null,
               km: dj.found ? LE.path(dj.parent, a, b) : null };
      if (animate && !REDUCED) {
        anim = { t0: performance.now(), wave: Math.max(700, Math.min(2600, last * 25)), route: 700 };
      }
    }
    renderResult();
    invalidate(false);
  }

  function renderResult() {
    var el = $('result');
    $('from').value = a >= 0 ? nodes.name[a] : '';
    $('to').value = b >= 0 ? nodes.name[b] : '';
    $('hint').textContent = a < 0 ? 'Click a town to set the start, then another for the destination.'
      : b < 0 ? 'Start: ' + nodes.name[a] + '. Now click the destination.'
      : 'Click any town to start a new trip. Scroll to zoom, drag to move.';
    if (!trip) { el.innerHTML = '<p class="note">' + (a < 0 ? 'Pick a start town.' : 'Now pick a destination.') + '</p>'; return; }
    if (!trip.found) {
      el.innerHTML = '<p class="note"><strong>No route from ' + nodes.name[a] + ' to ' + nodes.name[b] +
        '.</strong> The search visited ' + fmt(trip.bf.count) + ' towns and ran out of links. ' +
        'Add long-distance links or a hub to connect the two pieces.</p>';
      return;
    }
    var direct = LE.haversine(nodes.lat[a], nodes.lon[a], nodes.lat[b], nodes.lon[b]);
    el.innerHTML =
      '<dl class="routes">' +
      '<div class="route"><span class="sw hop"></span><dt>Fewest hops</dt><dd>' + fmt(trip.hop.length - 1) + ' hops &middot; ' + fmt(pathKm(trip.hop)) + ' km</dd></div>' +
      '<div class="route"><span class="sw km"></span><dt>Fewest km</dt><dd>' + fmt(trip.km.length - 1) + ' hops &middot; ' + fmt(pathKm(trip.km)) + ' km</dd></div>' +
      '</dl>' +
      '<p class="note">Straight line: ' + fmt(direct) + ' km. The search visited ' + fmt(trip.bf.count) + ' of ' +
      fmt(nodes.n) + ' towns before reaching ' + nodes.name[b] + '.</p>';
  }

  function randomTrip() {
    for (var t = 0; t < 40; t++) {
      var p = Math.floor(Math.random() * nodes.n), q = Math.floor(Math.random() * nodes.n);
      if (p === q) continue;
      if (LE.haversine(nodes.lat[p], nodes.lon[p], nodes.lat[q], nodes.lon[q]) < 350 && t < 30) continue;
      if (!LE.bfs(net, p, q).found && t < 39) continue;
      a = p; b = q; break;
    }
    computeTrip(true);
  }

  /* ---------- drawing ---------- */
  function readColors() {
    var cs = getComputedStyle(document.documentElement);
    ['sea', 'dot', 'local', 'ld', 'hop', 'km', 'fg', 'muted'].forEach(function (k) {
      colors[k] = cs.getPropertyValue('--' + k).trim();
    });
  }
  function X(k) { return nodes.x[k] * view.s + view.tx; }
  function Y(k) { return nodes.y[k] * view.s + view.ty; }
  function dotSize() { return Math.max(1.1, Math.min(3.2, 0.9 * view.s / fit.s)); }

  // Long links are drawn as arcs that always bow north, so a link looks the
  // same whichever end it is drawn from.
  function arcTo(c, x1, y1, x2, y2) {
    var nx = -(y2 - y1), ny = x2 - x1;
    if (ny > 0) { nx = -nx; ny = -ny; }
    c.quadraticCurveTo((x1 + x2) / 2 + nx * 0.18, (y1 + y2) / 2 + ny * 0.18, x2, y2);
  }
  function strokePairs(c, pairs, curved) {
    c.beginPath();
    for (var j = 0; j < pairs.length; j += 2) {
      var x1 = X(pairs[j]), y1 = Y(pairs[j]), x2 = X(pairs[j + 1]), y2 = Y(pairs[j + 1]);
      c.moveTo(x1, y1);
      if (curved) arcTo(c, x1, y1, x2, y2); else c.lineTo(x2, y2);
    }
    c.stroke();
  }
  function label(c, text, x, y, bold) {
    c.font = (bold ? '600 12px' : '500 11px') + ' "IBM Plex Sans", system-ui, sans-serif';
    c.lineJoin = 'round'; c.lineWidth = 3; c.strokeStyle = colors.sea; c.fillStyle = colors.fg;
    c.strokeText(text, x, y); c.fillText(text, x, y);
  }

  function drawBase() {
    var c = bctx, j, sz = dotSize(), subset = nodes.n < RAW.length;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);

    c.fillStyle = colors.dot; c.globalAlpha = subset ? 0.3 : 0.6;
    for (j = 0; j < RAW.length; j++) {
      var x = allX[j] * view.s + view.tx, y = allY[j] * view.s + view.ty;
      if (x < -2 || y < -2 || x > W + 2 || y > H + 2) continue;
      c.fillRect(x - sz / 2, y - sz / 2, sz, sz);
    }
    if (subset) {
      c.globalAlpha = 0.85;
      for (j = 0; j < nodes.n; j++) c.fillRect(X(j) - sz / 2 - 0.3, Y(j) - sz / 2 - 0.3, sz + 0.6, sz + 0.6);
    }

    if (state.showLocals) {
      c.strokeStyle = colors.local; c.lineWidth = 0.7;
      c.globalAlpha = state.locals === 'near' ? 0.6 : (nodes.n > 5000 ? 0.04 : nodes.n > 2000 ? 0.08 : 0.16);
      strokePairs(c, net.local, false);
    }
    c.strokeStyle = colors.ld;
    c.globalAlpha = 0.28; c.lineWidth = 0.8; strokePairs(c, net.hub, true);
    c.globalAlpha = net.ld.length > 400 ? 0.35 : 0.8; c.lineWidth = 1.2; strokePairs(c, net.ld, true);

    c.globalAlpha = 1;
    MAJORS.forEach(function (m) {
      var k = nodes.major[m[0]];
      if (k === undefined || k < 0) return;
      var hub = net.hubIds.indexOf(k) >= 0;
      if (hub) {
        c.fillStyle = colors.ld; c.globalAlpha = 0.25;
        c.beginPath(); c.arc(X(k), Y(k), 11, 0, 7); c.fill();
        c.globalAlpha = 1;
        c.beginPath(); c.arc(X(k), Y(k), 4.5, 0, 7); c.fill();
      } else {
        c.fillStyle = colors.fg;
        c.beginPath(); c.arc(X(k), Y(k), 2, 0, 7); c.fill();
      }
      if (k !== a && k !== b) { c.globalAlpha = hub ? 1 : 0.75; label(c, nodes.name[k], X(k) + 7, Y(k) - 5, hub); c.globalAlpha = 1; }
    });
  }

  function isLong(u, v) {
    var long = false;
    for (var e = net.start[u]; e < net.start[u + 1]; e++) {
      if (net.to[e] !== v) continue;
      if (net.type[e] === LE.LOCAL) return false;
      long = true;
    }
    return long;
  }
  function drawPath(p, frac, color, dash) {
    var segs = Math.ceil(frac * (p.length - 1)), j;
    if (segs <= 0) return;
    ctx.beginPath(); ctx.moveTo(X(p[0]), Y(p[0]));
    for (j = 1; j <= segs; j++) {
      if (isLong(p[j - 1], p[j])) arcTo(ctx, X(p[j - 1]), Y(p[j - 1]), X(p[j]), Y(p[j]));
      else ctx.lineTo(X(p[j]), Y(p[j]));
    }
    // Routes with many long hops criss-cross the map, so they get a thinner line.
    var thin = p.length > 40 && state.locals === 'ring';
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.setLineDash([]); ctx.strokeStyle = colors.sea; ctx.lineWidth = 6;
    if (!dash && !thin) ctx.stroke();
    ctx.setLineDash(dash ? [7, 6] : []); ctx.strokeStyle = color; ctx.lineWidth = thin ? 1.2 : 3; ctx.stroke();
    ctx.setLineDash([]);
  }
  function drawEnd(k, name) {
    ctx.fillStyle = colors.sea; ctx.beginPath(); ctx.arc(X(k), Y(k), 7.5, 0, 7); ctx.fill();
    ctx.fillStyle = colors.fg; ctx.beginPath(); ctx.arc(X(k), Y(k), 5.5, 0, 7); ctx.fill();
    ctx.fillStyle = colors.sea; ctx.beginPath(); ctx.arc(X(k), Y(k), 2, 0, 7); ctx.fill();
    label(ctx, name, X(k) + 10, Y(k) + 4, true);
  }

  function drawFrame(now) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(base, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var waveP = 1, routeP = 1;
    if (anim) {
      waveP = Math.min(1, (now - anim.t0) / anim.wave);
      routeP = Math.max(0, Math.min(1, (now - anim.t0 - anim.wave) / anim.route));
      if (routeP >= 1) anim = null;
    }
    if (trip) {
      var o = trip.bf.order, L = Math.floor(waveP * trip.levels), end = trip.levelEnd[L];
      var band = Math.max(1, Math.round(trip.levels * 0.04));
      var front = waveP < 1 ? trip.levelEnd[Math.max(0, L - band)] : end;
      var sz = dotSize() + 1, j;
      ctx.fillStyle = colors.hop; ctx.globalAlpha = 0.45;
      for (j = 0; j < front; j++) ctx.fillRect(X(o[j]) - sz / 2, Y(o[j]) - sz / 2, sz, sz);
      ctx.globalAlpha = 1;
      for (j = front; j < end; j++) ctx.fillRect(X(o[j]) - sz / 2 - 0.5, Y(o[j]) - sz / 2 - 0.5, sz + 1, sz + 1);
      if (trip.found && routeP > 0) {
        drawPath(trip.hop, routeP, colors.hop, false);
        drawPath(trip.km, routeP, colors.km, true);
      }
    }
    if (a >= 0) drawEnd(a, nodes.name[a]);
    if (b >= 0) drawEnd(b, nodes.name[b]);
  }

  function invalidate(baseToo) {
    if (baseToo) dirtyBase = true;
    if (queued) return;
    queued = true;
    requestAnimationFrame(function frame(now) {
      queued = false;
      if (!W) return;
      if (dirtyBase) { drawBase(); dirtyBase = false; }
      drawFrame(now);
      if (anim) invalidate(false);
    });
  }

  function resize() {
    var r = $('mapbox').getBoundingClientRect();
    W = Math.round(r.width); H = Math.round(r.height); dpr = Math.min(2, window.devicePixelRatio || 1);
    [canvas, base].forEach(function (c) { c.width = W * dpr; c.height = H * dpr; });
    var pad = 22, s = Math.min((W - 2 * pad) / worldW, (H - 2 * pad) / worldH);
    fit = { s: s, tx: (W - worldW * s) / 2, ty: (H - worldH * s) / 2 };
    view = { s: fit.s, tx: fit.tx, ty: fit.ty };
    invalidate(true);
  }
  function zoomAt(px, py, f) {
    var s = Math.max(fit.s * 0.8, Math.min(fit.s * 40, view.s * f)), k = s / view.s;
    view.tx = px - (px - view.tx) * k; view.ty = py - (py - view.ty) * k; view.s = s;
    invalidate(true);
  }

  /* ---------- chart ---------- */
  function nice(v) {
    var p = Math.pow(10, Math.floor(Math.log10(v))), m = v / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
  }
  var CH = { w: 340, h: 176, l: 38, r: 14, t: 18, b: 24 };
  function chartX(j) { return CH.l + j * (CH.w - CH.l - CH.r) / (LDV.length - 1); }

  function renderChart() {
    $('t-avg').textContent = hops(stats.avg);
    $('t-reach').textContent = (stats.reach >= 0.9995 ? '100' : (stats.reach * 100).toFixed(1)) + '%';
    $('t-links').textContent = fmt(net.links);
    var box = $('chart'), tbl = $('chart-table');
    if (!sweep) {
      box.innerHTML = '<svg viewBox="0 0 ' + CH.w + ' ' + CH.h + '"><text x="' + CH.w / 2 + '" y="' + CH.h / 2 + '" text-anchor="middle">Calculating…</text></svg>';
      tbl.innerHTML = '';
      return;
    }
    var max = nice(Math.max.apply(null, sweep.map(function (p) { return p.avg; })) || 1);
    var y = function (v) { return CH.t + (1 - v / max) * (CH.h - CH.t - CH.b); };
    var s = '<svg viewBox="0 0 ' + CH.w + ' ' + CH.h + '" role="img" aria-label="Line chart of average hops against the number of long-distance links">';
    [0, 0.5, 1].forEach(function (f) {
      s += '<line x1="' + CH.l + '" x2="' + (CH.w - CH.r) + '" y1="' + y(max * f) + '" y2="' + y(max * f) + '" style="stroke:var(--line)" stroke-width="1"/>' +
           '<text x="' + (CH.l - 6) + '" y="' + (y(max * f) + 3) + '" text-anchor="end">' + fmt(max * f) + '</text>';
    });
    LDV.forEach(function (v, j) {
      if (j % 2 === 0 || j === LDV.length - 1) s += '<text x="' + chartX(j) + '" y="' + (CH.h - 6) + '" text-anchor="middle">' + v + '</text>';
    });
    s += '<path fill="none" style="stroke:var(--hop)" stroke-width="2" stroke-linejoin="round" d="' +
      sweep.map(function (p, j) { return (j ? 'L' : 'M') + chartX(j).toFixed(1) + ' ' + y(p.avg).toFixed(1); }).join('') + '"/>';
    s += '<line id="ch-cross" y1="' + CH.t + '" y2="' + (CH.h - CH.b) + '" style="stroke:var(--muted)" stroke-width="1" visibility="hidden"/>';
    var cur = sweep[state.ld], cx = chartX(state.ld), cy = y(cur.avg);
    s += '<circle cx="' + cx + '" cy="' + cy + '" r="5" style="fill:var(--hop);stroke:var(--surface)" stroke-width="2"/>';
    var anchor = state.ld < 2 ? 'start' : state.ld > LDV.length - 3 ? 'end' : 'middle';
    s += '<text class="val" x="' + (state.ld < 2 ? cx + 9 : cx) + '" y="' + (state.ld < 2 ? cy + 4 : cy - 10) + '" text-anchor="' + anchor + '" style="paint-order:stroke;stroke:var(--surface);stroke-width:4px">' + hops(cur.avg) + ' hops</text>';
    s += '</svg><div class="tip" id="ch-tip" hidden></div>';
    box.innerHTML = s;
    tbl.innerHTML = '<table><thead><tr><th>Links</th><th>Avg hops</th><th>Pairs connected</th></tr></thead><tbody>' +
      sweep.map(function (p, j) { return '<tr><td>' + LDV[j] + '</td><td>' + hops(p.avg) + '</td><td>' + (p.reach * 100).toFixed(1) + '%</td></tr>'; }).join('') +
      '</tbody></table>';
  }
  function chartIndex(ev) {
    var svg = $('chart').querySelector('svg'), r = svg.getBoundingClientRect();
    var px = (ev.clientX - r.left) * CH.w / r.width;
    var j = Math.round((px - CH.l) / ((CH.w - CH.l - CH.r) / (LDV.length - 1)));
    return { j: Math.max(0, Math.min(LDV.length - 1, j)), r: r };
  }
  $('chart').addEventListener('pointermove', function (ev) {
    if (!sweep) return;
    var h = chartIndex(ev), tip = $('ch-tip'), cross = $('ch-cross');
    cross.setAttribute('x1', chartX(h.j)); cross.setAttribute('x2', chartX(h.j)); cross.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.textContent = LDV[h.j] + ' links: ' + hops(sweep[h.j].avg) + ' hops';
    var left = chartX(h.j) * h.r.width / CH.w;
    tip.style.left = Math.min(left, h.r.width - 150) + 'px'; tip.style.top = '8px';
  });
  $('chart').addEventListener('pointerleave', function () {
    var tip = $('ch-tip'), cross = $('ch-cross');
    if (tip) tip.hidden = true;
    if (cross) cross.setAttribute('visibility', 'hidden');
  });
  $('chart').addEventListener('click', function (ev) {
    if (!sweep) return;
    state.ld = chartIndex(ev).j;
    rebuildNet(false);
  });

  /* ---------- controls ---------- */
  function syncControls() {
    document.querySelectorAll('.seg').forEach(function (seg) {
      seg.querySelectorAll('button').forEach(function (btn) {
        btn.setAttribute('aria-pressed', String(state[seg.dataset.key] === btn.dataset.v));
      });
    });
    $('ld').value = state.ld; $('ld-out').textContent = LDV[state.ld];
    $('hubs').value = state.hubs;
    $('hubs-out').textContent = state.hubs ? HUBS.slice(0, state.hubs).map(cap).join(', ') : 'none';
    $('show-locals').checked = state.showLocals;
    $('locals-note').textContent = state.locals === 'near'
      ? 'Land within 40 km is joined up. Islands farther out, like Sardinia, need a long-distance link.'
      : 'How the 2009 original did it: alphabetical neighbours can sit at opposite ends of the country.';
  }
  document.querySelectorAll('.seg button').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var key = btn.parentNode.dataset.key;
      if (state[key] === btn.dataset.v) return;
      state[key] = btn.dataset.v;
      if (key === 'count') { makeNodes(); a = nodes.major.torino; b = nodes.major.palermo; }
      rebuildNet(true);
    });
  });
  $('ld').addEventListener('input', function () { state.ld = +this.value; rebuildNet(false); });
  $('hubs').addEventListener('input', function () { state.hubs = +this.value; rebuildNet(true); });
  $('show-locals').addEventListener('change', function () { state.showLocals = this.checked; invalidate(true); });
  $('random').addEventListener('click', randomTrip);
  $('replay').addEventListener('click', function () { computeTrip(true); });

  function lookup(text) {
    var q = text.trim().toLowerCase(), first = -1;
    if (!q) return -1;
    for (var j = 0; j < nodes.n; j++) {
      var nm = nodes.name[j].toLowerCase();
      if (nm === q) return j;
      if (first < 0 && nm.indexOf(q) === 0) first = j;
    }
    return first;
  }
  ['from', 'to'].forEach(function (id) {
    var input = $(id), list = $(id + '-list');
    input.addEventListener('input', function () {
      var q = input.value.trim().toLowerCase(), out = '', found = 0;
      for (var j = 0; q && j < nodes.n && found < 8; j++) {
        if (nodes.name[j].toLowerCase().indexOf(q) === 0) { out += '<option value="' + nodes.name[j].replace(/"/g, '&quot;') + '">'; found++; }
      }
      list.innerHTML = out;
    });
    input.addEventListener('change', function () {
      var k = lookup(input.value);
      if (k < 0) { renderResult(); return; }
      if (id === 'from') a = k; else b = k;
      computeTrip(true);
    });
    input.addEventListener('focus', function () { input.select(); });
  });

  /* ---------- map interaction ---------- */
  function nearest(px, py, maxPx) {
    var best = -1, bd = maxPx * maxPx;
    for (var j = 0; j < nodes.n; j++) {
      var dx = X(j) - px, dy = Y(j) - py, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = j; }
    }
    return best;
  }
  function pos(ev) { var r = canvas.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; }
  var drag = null;
  canvas.addEventListener('pointerdown', function (ev) {
    var p = pos(ev);
    drag = { x: p.x, y: p.y, moved: false, mouse: ev.pointerType === 'mouse' };
    if (drag.mouse) canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener('pointermove', function (ev) {
    var p = pos(ev), tip = $('tip');
    if (drag && drag.mouse) {
      if (!drag.moved && Math.hypot(p.x - drag.x, p.y - drag.y) < 4) return;
      drag.moved = true; tip.hidden = true;
      view.tx += p.x - drag.x; view.ty += p.y - drag.y; drag.x = p.x; drag.y = p.y;
      invalidate(true);
      return;
    }
    if (ev.pointerType !== 'mouse') return;
    var k = nearest(p.x, p.y, 14);
    tip.hidden = k < 0;
    if (k >= 0) {
      tip.textContent = nodes.name[k];
      tip.style.left = Math.min(X(k), W - 160) + 'px'; tip.style.top = Y(k) + 'px';
    }
  });
  canvas.addEventListener('pointerup', function (ev) {
    var d = drag, p = pos(ev);
    drag = null;
    if (!d || d.moved || Math.hypot(p.x - d.x, p.y - d.y) > 8) return;
    var k = nearest(p.x, p.y, 26);
    if (k < 0) return;
    if (a >= 0 && b < 0 && k !== a) b = k; else { a = k; b = -1; }
    computeTrip(true);
  });
  canvas.addEventListener('pointercancel', function () { drag = null; });
  canvas.addEventListener('pointerleave', function () { $('tip').hidden = true; });
  canvas.addEventListener('wheel', function (ev) {
    ev.preventDefault();
    var p = pos(ev);
    zoomAt(p.x, p.y, Math.exp(-ev.deltaY * 0.0015));
  }, { passive: false });
  $('zin').addEventListener('click', function () { zoomAt(W / 2, H / 2, 1.6); });
  $('zout').addEventListener('click', function () { zoomAt(W / 2, H / 2, 1 / 1.6); });
  $('zfit').addEventListener('click', function () { view = { s: fit.s, tx: fit.tx, ty: fit.ty }; invalidate(true); });

  /* ---------- start ---------- */
  function retheme() { readColors(); invalidate(true); }
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', retheme);
  new MutationObserver(retheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { invalidate(true); });

  $('total').textContent = fmt(RAW.length);
  readColors();
  makeNodes();
  a = nodes.major.torino; b = nodes.major.palermo;
  resize();
  new ResizeObserver(resize).observe($('mapbox'));
  rebuildNet(true);
})();
