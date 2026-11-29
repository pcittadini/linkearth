/* LinkEarth graph engine: a JavaScript port of the 2009 C code in ../Graph.
   No DOM in here, so it also runs under Node for testing. */
(function (G) {
  'use strict';
  var RAD = Math.PI / 180;

  // Great-circle distance in km (same job as Graph/GeoDist.c).
  function haversine(la1, lo1, la2, lo2) {
    var dLa = (la2 - la1) * RAD, dLo = (lo2 - lo1) * RAD;
    var s = Math.pow(Math.sin(dLa / 2), 2) +
            Math.cos(la1 * RAD) * Math.cos(la2 * RAD) * Math.pow(Math.sin(dLo / 2), 2);
    return 12742 * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  // Small seeded generator, so the same settings always give the same network.
  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Graph/LinkLOCALS.c: every node linked to the next one in alphabetical order.
  function ringPairs(n) {
    var p = [];
    for (var i = 0; i < n; i++) p.push(i, (i + 1) % n);
    return p;
  }

  // Geographic locals: each town linked to its k nearest towns, then land
  // fragments closer than JOIN km are stitched together.
  function nearPairs(lat, lon, n, k) {
    var CELL = 10, JOIN = 40, KX = 111.2 * Math.cos(42 * RAD), KY = 111.2;
    var x = new Float64Array(n), y = new Float64Array(n);
    var pairs = [], reps = [], seen = new Map(), keys = new Set(), cells = new Map();
    var uf = new Int32Array(n), i, u, v;
    for (i = 0; i < n; i++) uf[i] = i;
    function find(a) { while (uf[a] !== a) { uf[a] = uf[uf[a]]; a = uf[a]; } return a; }
    function add(a, b) {
      if (a === b) return;
      var lo = a < b ? a : b, hi = a < b ? b : a, key = lo * n + hi;
      if (keys.has(key)) return;
      keys.add(key); pairs.push(lo, hi); uf[find(lo)] = find(hi);
    }
    function cellKey(cx, cy) { return cx * 4096 + cy; }

    for (i = 0; i < n; i++) {
      x[i] = lon[i] * KX; y[i] = lat[i] * KY;
      // Places sharing exact coordinates hang off one representative.
      var ck = lat[i] + ',' + lon[i], r = seen.get(ck);
      if (r === undefined) {
        seen.set(ck, i); reps.push(i);
        var key = cellKey(Math.floor(x[i] / CELL), Math.floor(y[i] / CELL));
        var bucket = cells.get(key);
        if (!bucket) cells.set(key, bucket = []);
        bucket.push(i);
      } else add(r, i);
    }

    // Calls fn(v) for every representative in the square ring at distance r.
    function ring(cx, cy, r, fn) {
      for (var dx = -r; dx <= r; dx++) {
        for (var dy = -r; dy <= r; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          var b = cells.get(cellKey(cx + dx, cy + dy));
          if (b) for (var q = 0; q < b.length; q++) fn(b[q]);
        }
      }
    }

    reps.forEach(function (u) {
      var cx = Math.floor(x[u] / CELL), cy = Math.floor(y[u] / CELL), best = [];
      for (var r = 0; r <= 12; r++) {
        ring(cx, cy, r, function (v) {
          if (v === u) return;
          var d = Math.hypot(x[v] - x[u], y[v] - y[u]), j = best.length;
          if (j >= k && d >= best[k - 1].d) return;
          best.push({ d: d, v: v });
          while (j > 0 && best[j - 1].d > d) { best[j] = best[j - 1]; j--; }
          best[j] = { d: d, v: v };
          if (best.length > k) best.pop();
        });
        if (best.length >= k && best[k - 1].d <= r * CELL) break;
      }
      best.forEach(function (b) { add(u, b.v); });
    });

    for (var pass = 0; pass < 12; pass++) {
      var size = new Map(), big = -1, bigSize = 0, bridges = new Map();
      for (i = 0; i < n; i++) { var f = find(i); size.set(f, (size.get(f) || 0) + 1); }
      size.forEach(function (s, f) { if (s > bigSize) { bigSize = s; big = f; } });
      for (var ri = 0; ri < reps.length; ri++) {
        u = reps[ri];
        var ru = find(u);
        if (ru === big) continue;
        var cx = Math.floor(x[u] / CELL), cy = Math.floor(y[u] / CELL);
        for (var r2 = 0; r2 <= JOIN / CELL; r2++) {
          ring(cx, cy, r2, function (v) {
            if (find(v) === ru) return;
            var d = Math.hypot(x[v] - x[u], y[v] - y[u]), cur = bridges.get(ru);
            if (d <= JOIN && (!cur || d < cur.d)) bridges.set(ru, { d: d, u: u, v: v });
          });
        }
      }
      if (!bridges.size) break;
      bridges.forEach(function (b) { add(b.u, b.v); });
    }
    return pairs;
  }

  // Long-distance links. 'even' follows Graph/LinkLD.c (node j to node j + n/2,
  // evenly spaced); 'random' is the classic small-world shortcut.
  function ldPairs(n, count, mode) {
    var p = [], i, a, b;
    if (mode === 'even') {
      var half = Math.floor(n / 2);
      for (i = 0; i < count; i++) {
        a = Math.floor(i * half / count);
        p.push(a, (a + half) % n);
      }
    } else {
      var r = rng(20090205);
      for (i = 0; i < count; i++) {
        a = Math.floor(r() * n);
        do { b = Math.floor(r() * n); } while (b === a);
        p.push(a, b);
      }
    }
    return p;
  }

  // Graph/NewHUB.c: the hub is linked to nodes spread evenly through the list.
  function hubPairs(n, hubIds, rank) {
    var p = [], step = Math.max(1, Math.floor(n / rank));
    hubIds.forEach(function (h) {
      for (var i = 0; i < n; i += step) if (i !== h) p.push(h, i);
    });
    return p;
  }

  var LOCAL = 0, LD = 1, HUB = 2;

  // nodes: {n, lat, lon}. opts: {locals:'near'|'ring', ld, ldMode, hubIds, hubRank}
  function build(nodes, opts) {
    var n = nodes.n, lat = nodes.lat, lon = nodes.lon;
    var local;
    if (opts.locals === 'ring') local = ringPairs(n);
    else local = nodes._near || (nodes._near = nearPairs(lat, lon, n, 3));
    var ld = ldPairs(n, opts.ld, opts.ldMode);
    var hub = hubPairs(n, opts.hubIds || [], opts.hubRank || 24);
    var groups = [local, ld, hub], m = (local.length + ld.length + hub.length) / 2;
    var start = new Int32Array(n + 1), g, i;
    for (g = 0; g < 3; g++) for (i = 0; i < groups[g].length; i++) start[groups[g][i] + 1]++;
    for (i = 0; i < n; i++) start[i + 1] += start[i];
    var fill = start.slice(0, n), to = new Int32Array(2 * m), w = new Float32Array(2 * m), type = new Uint8Array(2 * m);
    for (g = 0; g < 3; g++) {
      var p = groups[g];
      for (i = 0; i < p.length; i += 2) {
        var a = p[i], b = p[i + 1], d = haversine(lat[a], lon[a], lat[b], lon[b]);
        to[fill[a]] = b; w[fill[a]] = d; type[fill[a]++] = g;
        to[fill[b]] = a; w[fill[b]] = d; type[fill[b]++] = g;
      }
    }
    return { n: n, start: start, to: to, w: w, type: type, local: local, ld: ld, hub: hub,
             hubIds: opts.hubIds || [], links: m };
  }

  // Breadth-first search, as Graph/Path.c: fewest hops, stops when dst is reached.
  // order[0..count) lists nodes in the order they were discovered.
  function bfs(net, src, dst) {
    var n = net.n, start = net.start, to = net.to;
    var dist = new Int32Array(n).fill(-1), parent = new Int32Array(n).fill(-1), order = new Int32Array(n);
    var head = 0, tail = 0, found = src === dst;
    dist[src] = 0; order[tail++] = src;
    while (head < tail && !found) {
      var u = order[head++];
      for (var e = start[u]; e < start[u + 1]; e++) {
        var v = to[e];
        if (dist[v] < 0) {
          dist[v] = dist[u] + 1; parent[v] = u; order[tail++] = v;
          if (v === dst) { found = true; break; }
        }
      }
    }
    return { dist: dist, parent: parent, order: order, count: tail, found: found };
  }

  // Dijkstra on the km weights: shortest distance rather than fewest hops.
  function dijkstra(net, src, dst) {
    var n = net.n, start = net.start, to = net.to, w = net.w;
    var dist = new Float64Array(n).fill(Infinity), parent = new Int32Array(n).fill(-1);
    var hk = [0], hv = [src];
    dist[src] = 0;
    function push(k, v) {
      var i = hk.length; hk.push(k); hv.push(v);
      while (i > 0) {
        var p = (i - 1) >> 1;
        if (hk[p] <= k) break;
        hk[i] = hk[p]; hv[i] = hv[p]; i = p;
      }
      hk[i] = k; hv[i] = v;
    }
    function pop() {
      var top = hv[0], k = hk.pop(), v = hv.pop(), len = hk.length, i = 0;
      if (len) {
        for (;;) {
          var c = 2 * i + 1;
          if (c >= len) break;
          if (c + 1 < len && hk[c + 1] < hk[c]) c++;
          if (hk[c] >= k) break;
          hk[i] = hk[c]; hv[i] = hv[c]; i = c;
        }
        hk[i] = k; hv[i] = v;
      }
      return top;
    }
    while (hk.length) {
      var d = hk[0], u = pop();
      if (d > dist[u]) continue;
      if (u === dst) break;
      for (var e = start[u]; e < start[u + 1]; e++) {
        var nd = d + w[e], v = to[e];
        if (nd < dist[v]) { dist[v] = nd; parent[v] = u; push(nd, v); }
      }
    }
    return { dist: dist, parent: parent, found: dist[dst] < Infinity };
  }

  function path(parent, src, dst) {
    var p = [dst];
    while (p[p.length - 1] !== src) p.push(parent[p[p.length - 1]]);
    return p.reverse();
  }

  // Mean hops between reachable pairs, estimated from a sample of start towns.
  function avgHops(net, samples) {
    var r = rng(38), n = net.n, sum = 0, pairsSeen = 0, s = Math.min(samples, n);
    for (var i = 0; i < s; i++) {
      var res = bfs(net, Math.floor(r() * n), -1);
      for (var q = 1; q < res.count; q++) sum += res.dist[res.order[q]];
      pairsSeen += res.count - 1;
    }
    return { avg: pairsSeen ? sum / pairsSeen : 0, reach: pairsSeen / (s * (n - 1)) };
  }

  G.LinkEarth = { haversine: haversine, build: build, bfs: bfs, dijkstra: dijkstra, path: path,
                  avgHops: avgHops, LOCAL: LOCAL, LD: LD, HUB: HUB };
})(typeof window !== 'undefined' ? window : globalThis);
