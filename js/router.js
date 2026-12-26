// Walking router over OSM ways. Ways join only where they share an OSM node.
// Works as a plain <script> (window.CampusRouter) and in Node (module.exports) for the self-check.
(function (root) {
  const SNAP_LIMIT_M = 60;      // farther than this from any path counts as "no path data"
  const WALK_M_PER_MIN = 80;    // 4.8 km/h
  const M_LAT = 110574, M_LON = 111320 * Math.cos(17.544 * Math.PI / 180);
  const metres = (a, b) => Math.hypot((a[0] - b[0]) * M_LON, (a[1] - b[1]) * M_LAT);

  function buildGraph(paths) {
    const index = new Map(), nodes = [], adjacent = [], edges = [];
    const node = (osmId, at) => {
      if (!index.has(osmId)) { index.set(osmId, nodes.length); nodes.push(at); adjacent.push([]); }
      return index.get(osmId);
    };
    for (const way of paths) {
      for (let i = 1; i < way.nodes.length; i++) {
        const a = node(way.nodes[i - 1], way.coords[i - 1]), b = node(way.nodes[i], way.coords[i]);
        const edge = { a, b, length: metres(nodes[a], nodes[b]), steps: way.highway === 'steps' };
        adjacent[a].push({ to: b, edge }); adjacent[b].push({ to: a, edge });
        edges.push(edge);
      }
    }
    const component = new Array(nodes.length).fill(-1);
    let components = 0;
    for (let start = 0; start < nodes.length; start++) {
      if (component[start] >= 0) continue;
      const stack = [start];
      component[start] = components;
      while (stack.length) for (const { to } of adjacent[stack.pop()]) if (component[to] < 0) { component[to] = components; stack.push(to); }
      components++;
    }
    return { nodes, adjacent, edges, component, components };
  }

  // Closest path point in each connected component, so a tiny isolated path cannot hide the main network.
  function snap(graph, points) {
    const best = new Map();
    for (const edge of graph.edges) {
      const a = graph.nodes[edge.a], b = graph.nodes[edge.b];
      const dx = (b[0] - a[0]) * M_LON, dy = (b[1] - a[1]) * M_LAT, len2 = dx * dx + dy * dy;
      for (const p of points) {
        const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * M_LON * dx + (p[1] - a[1]) * M_LAT * dy) / len2)) : 0;
        const at = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], gap = metres(p, at);
        const c = graph.component[edge.a];
        if (gap <= SNAP_LIMIT_M && !(best.get(c)?.gap <= gap)) best.set(c, { edge, t, at, gap });
      }
    }
    return best;
  }

  class MinHeap {
    items = [];
    push(cost, value) {
      const h = this.items;
      let i = h.push([cost, value]) - 1;
      for (let up; i && h[up = (i - 1) >> 1][0] > h[i][0]; i = up) [h[up], h[i]] = [h[i], h[up]];
    }
    pop() {
      const h = this.items, top = h[0], last = h.pop();
      if (h.length) {
        h[0] = last;
        for (let i = 0, kid; (kid = 2 * i + 1) < h.length; i = kid) {
          if (h[kid + 1]?.[0] < h[kid][0]) kid++;
          if (h[i][0] <= h[kid][0]) break;
          [h[i], h[kid]] = [h[kid], h[i]];
        }
      }
      return top;
    }
    get size() { return this.items.length; }
  }

  // from and to are lists of candidate [lon, lat] points (a building outline, or one pin).
  function route(graph, from, to) {
    const starts = snap(graph, from), ends = snap(graph, to);
    if (!starts.size) return { ok: false, reason: 'from-too-far' };
    if (!ends.size) return { ok: false, reason: 'to-too-far' };
    const shared = [...starts.keys()].filter(c => ends.has(c))
      .sort((x, y) => starts.get(x).gap + ends.get(x).gap - starts.get(y).gap - ends.get(y).gap)[0];
    if (shared === undefined) return { ok: false, reason: 'disconnected' };
    const s = starts.get(shared), e = ends.get(shared);
    const done = (distance, coords, steps) => ({ ok: true, distance, coords, steps, minutes: distance / WALK_M_PER_MIN, gapFrom: s.gap, gapTo: e.gap });

    const direct = s.edge === e.edge ? Math.abs(s.t - e.t) * s.edge.length : Infinity;
    const cost = new Map([[s.edge.a, s.t * s.edge.length], [s.edge.b, (1 - s.t) * s.edge.length]]);
    const via = new Map(), settled = new Set(), heap = new MinHeap();
    for (const [n, c] of cost) heap.push(c, n);
    while (heap.size) {
      const [c, n] = heap.pop();
      if (settled.has(n)) continue;
      settled.add(n);
      for (const { to: next, edge } of graph.adjacent[n]) {
        const total = c + edge.length;
        if (total < (cost.get(next) ?? Infinity)) { cost.set(next, total); via.set(next, { n, edge }); heap.push(total, next); }
      }
    }
    const viaA = (cost.get(e.edge.a) ?? Infinity) + e.t * e.edge.length, viaB = (cost.get(e.edge.b) ?? Infinity) + (1 - e.t) * e.edge.length;
    const total = Math.min(viaA, viaB);
    if (direct <= total) return done(direct, [s.at, e.at], s.edge.steps);
    const coords = [e.at];
    let n = viaA <= viaB ? e.edge.a : e.edge.b, steps = s.edge.steps || e.edge.steps;
    for (;;) {
      coords.push(graph.nodes[n]);
      const step = via.get(n);
      if (!step) break;
      steps ||= step.edge.steps;
      n = step.n;
    }
    return done(total, [...coords, s.at].reverse(), steps);
  }

  const api = { buildGraph, route, metres, SNAP_LIMIT_M, WALK_M_PER_MIN };
  if (typeof module !== 'undefined') module.exports = api; else root.CampusRouter = api;
})(this);
