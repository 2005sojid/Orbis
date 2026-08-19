/**
 * The road network as a graph: how OSM ways become edges, and how to travel them.
 *
 * OSM is a description of *shapes*, not of a network. A street is a handful of
 * ways that happen to share node ids; a crossroads is nothing but the same id
 * appearing in four of them. This module turns that into the thing a router and a
 * simulation both need — nodes, directed edges, speeds, and the turns that are
 * forbidden at each junction.
 *
 * Two decisions shape everything here:
 *
 *  - **Edges are cut at junctions, not at every point.** A way is split wherever
 *    another way touches it, wherever a signal or a crossing stands, and at its
 *    own ends. What lies between two cuts is one edge with a polyline; the sim
 *    drives along it without deciding anything.
 *
 *  - **The search walks arcs, not nodes.** A turn restriction is a statement
 *    about a *pair* of edges ("coming from this one you may not take that one"),
 *    and a node-based search cannot express it — by the time it stands on the
 *    junction it has forgotten how it got there. Costing arcs also makes turn
 *    delay a first-class thing: a left turn across traffic is genuinely slower
 *    than going straight, and a route that ignores that is not the route a driver
 *    would take.
 *
 * Everything in here is pure: the same topology in gives the same graph out, no
 * files and no network. `scripts/build-graph.mjs` wraps it, `scripts/lib/graph.test.mjs`
 * pins it down.
 */

// ---------------------------------------------------------------- flags

/** What may travel along an edge. */
export const CAR = 1;
export const FOOT = 2;
export const BIKE = 4;
export const RAIL = 8;

/** What stands at a node. */
export const SIGNAL = 1;
export const STOP_SIGN = 2;
export const GIVE_WAY = 4;
export const CROSSING = 8;
export const CALMING = 16;
export const BARRIER = 32;
export const MINI_ROUNDABOUT = 64;
export const STOP_POSITION = 128;
export const LEVEL_CROSSING = 256;

// ---------------------------------------------------------------- tags → numbers

/**
 * Free-flow speed by road class in km/h, used when `maxspeed` is missing — which
 * it is for four fifths of Tashkent. These are the speeds traffic actually
 * carries in an Uzbek city, not the legal maxima: a `residential` street is
 * signed 70 country-wide and is driven at 40.
 */
const CAR_SPEED = {
  motorway: 100, motorway_link: 60,
  trunk: 90, trunk_link: 50,
  primary: 70, primary_link: 50,
  secondary: 60, secondary_link: 40,
  tertiary: 60, tertiary_link: 40,
  unclassified: 50, residential: 40,
  living_street: 20, service: 20, track: 20, road: 40,
  busway: 40, bus_guideway: 40,
};
/** Walking and cycling are flat: the class of the path barely changes them. */
export const FOOT_SPEED = 5;
export const BIKE_SPEED = 15;
/** A metro train between two stations, door to door. */
const RAIL_SPEED = 45;

/** Ways that exist on paper only — they are drawn, but nothing travels them. */
const NON_ROUTABLE = new Set([
  'proposed', 'construction', 'planned', 'abandoned', 'razed', 'disused', 'escape', 'rest_area',
]);
/** Ways a person on foot has no business on. */
const NO_FOOT = new Set(['motorway', 'motorway_link', 'trunk_link']);
/** Ways a bicycle cannot use. */
const NO_BIKE = new Set(['motorway', 'motorway_link', 'steps', 'corridor']);

const lower = (v) => String(v ?? '').toLowerCase();
const DENIED = new Set(['no', 'private', 'destination_only']);
const denies = (v) => DENIED.has(lower(v));
const grants = (v) => v != null && v !== '' && !DENIED.has(lower(v));

/**
 * `maxspeed` as km/h, or null when OSM says nothing usable.
 *
 * The tag is free text in practice: a bare number, "50 km/h", "30 mph", "walk",
 * or a country code standing for an implicit limit ("UZ:urban"). Anything not
 * understood comes back null so the class default takes over — guessing a number
 * out of an unparsed string is how a router ends up believing a courtyard is a
 * motorway.
 */
export function parseMaxspeed(value) {
  const v = lower(value).trim();
  if (!v || v === 'none' || v === 'signals' || v === 'variable' || v === 'unknown') return null;
  if (v === 'walk' || v === 'walking') return 7;
  const mph = v.match(/^(\d+(?:\.\d+)?)\s*mph$/);
  if (mph) return Math.round(parseFloat(mph[1]) * 1.609344);
  const kmh = v.match(/^(\d+(?:\.\d+)?)\s*(?:km\/h|kmh|kph)?$/);
  if (kmh) {
    const n = parseFloat(kmh[1]);
    return n > 0 && n <= 200 ? Math.round(n) : null;
  }
  const zone = v.match(/^[a-z]{2}:(urban|rural|living_street|motorway|trunk|nsl_single|nsl_dual)$/);
  if (zone) {
    return { urban: 60, rural: 90, living_street: 20, motorway: 110, trunk: 90, nsl_single: 90, nsl_dual: 110 }[
      zone[1]
    ] ?? null;
  }
  return null;
}

/** Travel speed for the way, in km/h. Direction-specific limits win when set. */
export function speedOf(tags, backward = false) {
  const side = backward ? tags['maxspeed:backward'] : tags['maxspeed:forward'];
  const explicit = parseMaxspeed(side) ?? parseMaxspeed(tags.maxspeed);
  if (explicit) return explicit;
  const hw = lower(tags.highway);
  if (hw && CAR_SPEED[hw]) return CAR_SPEED[hw];
  if (!hw && tags.railway) return RAIL_SPEED;
  return FOOT_SPEED;
}

/**
 * Which way traffic runs: 1 along the node order, -1 against it, 0 both ways.
 *
 * Roundabouts and motorways carry an implicit one-way that mappers rely on and
 * rarely tag — take it as given, or the router will happily send a car the wrong
 * way around every circle in the city.
 */
export function onewayOf(tags) {
  const v = lower(tags.oneway);
  if (v === 'yes' || v === 'true' || v === '1') return 1;
  if (v === '-1' || v === 'reverse') return -1;
  if (v === 'no' || v === 'false' || v === '0') return 0;
  const junction = lower(tags.junction);
  if (junction === 'roundabout' || junction === 'circular') return 1;
  if (lower(tags.highway) === 'motorway') return 1;
  return 0;
}

/** Lane count if OSM states one (0 = unknown; the caller picks its own default). */
export function lanesOf(tags) {
  const total = parseInt(tags.lanes, 10);
  if (Number.isFinite(total) && total > 0 && total < 16) return total;
  const f = parseInt(tags['lanes:forward'], 10);
  const b = parseInt(tags['lanes:backward'], 10);
  const sum = (Number.isFinite(f) ? f : 0) + (Number.isFinite(b) ? b : 0);
  return sum > 0 && sum < 16 ? sum : 0;
}

/**
 * Who may use the way, as CAR|FOOT|BIKE|RAIL. The class decides the default and
 * explicit access tags override it, in OSM's order of specificity: a blanket
 * `access=no` closes the way to everyone, and `foot=yes` next to it re-opens it
 * for walkers only. A way nobody may use returns 0 and never becomes an edge.
 */
export function accessOf(tags) {
  const hw = lower(tags.highway);
  if (!hw) return tags.railway && !NON_ROUTABLE.has(lower(tags.railway)) ? RAIL : 0;
  if (NON_ROUTABLE.has(hw)) return 0;

  let flags = 0;
  if (CAR_SPEED[hw]) flags |= CAR;
  if (!NO_FOOT.has(hw)) flags |= FOOT;
  if (!NO_BIKE.has(hw)) flags |= BIKE;

  if (denies(tags.access)) flags = 0;
  if (denies(tags.motor_vehicle) || denies(tags.motorcar)) flags &= ~CAR;
  else if (grants(tags.motor_vehicle) || grants(tags.motorcar)) flags |= CAR;
  if (denies(tags.foot)) flags &= ~FOOT;
  else if (grants(tags.foot)) flags |= FOOT;
  if (denies(tags.bicycle)) flags &= ~BIKE;
  else if (grants(tags.bicycle)) flags |= BIKE;
  return flags;
}

/** What kind of control stands at a node, as a bitmask (0 = nothing of interest). */
export function controlFlags(tags) {
  let f = 0;
  const hw = lower(tags.highway);
  if (hw === 'traffic_signals') f |= SIGNAL;
  if (hw === 'stop') f |= STOP_SIGN;
  if (hw === 'give_way') f |= GIVE_WAY;
  if (hw === 'crossing') f |= CROSSING;
  if (hw === 'mini_roundabout') f |= MINI_ROUNDABOUT;
  if (tags.traffic_calming) f |= CALMING;
  if (tags.barrier) f |= BARRIER;
  if (lower(tags.public_transport) === 'stop_position') f |= STOP_POSITION;
  const rail = lower(tags.railway);
  if (rail === 'level_crossing' || rail === 'crossing') f |= LEVEL_CROSSING;
  if (rail === 'tram_stop' || rail === 'halt' || rail === 'station') f |= STOP_POSITION;
  return f;
}

/** A `highway` way that is really a polygon (a square, a car park aisle block). */
const isArea = (tags) => lower(tags.area) === 'yes';

// ---------------------------------------------------------------- geometry

const R = 6371008.8; // mean Earth radius, metres
const rad = (d) => (d * Math.PI) / 180;

/** Great-circle distance between two [lng, lat] points, in metres. */
export function haversine(a, b) {
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(b[0] - a[0]);
  const la1 = rad(a[1]);
  const la2 = rad(b[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Compass bearing from a to b, in degrees (0 = north, clockwise). */
export function bearing(a, b) {
  const la1 = rad(a[1]);
  const la2 = rad(b[1]);
  const dLng = rad(b[0] - a[0]);
  const y = Math.sin(dLng) * Math.cos(la2);
  const x = Math.cos(la1) * Math.sin(la2) - Math.sin(la1) * Math.cos(la2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Signed turn between two bearings: -180..180, negative = left, positive = right. */
export function turnAngle(from, to) {
  let d = ((to - from + 540) % 360) - 180;
  if (d === -180) d = 180;
  return d;
}

// ---------------------------------------------------------------- build

/**
 * Build the graph from the topology `scripts/download-offline.mjs` wrote.
 *
 * Returns flat parallel arrays rather than objects per edge: a city is a hundred
 * thousand edges, and `{a, b, len, …}` repeated that many times costs several
 * times the JSON and turns into that many short-lived objects when it is read
 * back. The arrays load straight into typed arrays at runtime.
 */
export function buildGraph(topology) {
  const coord = new Map();
  const { nodeIds = [], nodeCoords = [] } = topology;
  for (let i = 0; i < nodeIds.length; i++) coord.set(nodeIds[i], [nodeCoords[i * 2], nodeCoords[i * 2 + 1]]);

  // What is worth keeping: a way somebody can travel, that is a line and not a
  // square, and whose nodes we actually have coordinates for.
  const ways = [];
  let skippedArea = 0;
  let skippedAccess = 0;
  for (const w of topology.ways ?? []) {
    const access = accessOf(w.tags ?? {});
    if (!access) {
      skippedAccess++;
      continue;
    }
    if (isArea(w.tags ?? {})) {
      skippedArea++;
      continue;
    }
    if ((w.nodes?.length ?? 0) >= 2) ways.push({ ...w, access });
  }

  const ctrlById = new Map();
  for (const c of topology.control ?? []) {
    const f = controlFlags(c.tags ?? {});
    if (f) ctrlById.set(c.id, f);
  }

  // A node shared by two ways is a junction. Anything else is a bend in a road.
  const usage = new Map();
  for (const w of ways) for (const id of w.nodes) usage.set(id, (usage.get(id) ?? 0) + 1);

  const nodeIdx = new Map();
  const nodeOsm = [];
  const nodeXY = [];
  const nodeAt = (id) => {
    let i = nodeIdx.get(id);
    if (i === undefined) {
      const xy = coord.get(id);
      if (!xy) return -1;
      i = nodeOsm.length;
      nodeIdx.set(id, i);
      nodeOsm.push(id);
      nodeXY.push(xy[0], xy[1]);
    }
    return i;
  };

  const ea = [], eb = [], eway = [], elen = [], edir = [], espeed = [], elanes = [], eaccess = [];
  const offsets = [0];
  const coords = [];
  const wayTable = [];
  const edgesOfWay = new Map();

  for (const w of ways) {
    const tags = w.tags ?? {};
    const wIdx = wayTable.length;
    wayTable.push({ id: w.id, tags });
    const dir = onewayOf(tags);
    const speed = speedOf(tags);
    const lanes = lanesOf(tags);
    const ids = w.nodes;

    const cut = [];
    for (let i = 0; i < ids.length; i++) {
      const junction = (usage.get(ids[i]) ?? 0) > 1 || ctrlById.has(ids[i]);
      if (i === 0 || i === ids.length - 1 || junction) cut.push(i);
    }
    // A ring nothing else touches — a lone roundabout, a loop inside a yard —
    // has its two cuts at the same node and would collapse into one self-edge
    // holding the whole circle. Halve it so it stays a pair of traversable edges.
    if (cut.length < 3 && ids.length > 3 && ids[0] === ids[ids.length - 1]) {
      cut.splice(1, 0, Math.floor(ids.length / 2));
    }

    const mine = [];
    for (let c = 0; c + 1 < cut.length; c++) {
      const i0 = cut[c];
      const i1 = cut[c + 1];
      const a = nodeAt(ids[i0]);
      const b = nodeAt(ids[i1]);
      if (a < 0 || b < 0 || a === b) continue;

      let len = 0;
      const pts = [];
      for (let i = i0; i <= i1; i++) {
        const xy = coord.get(ids[i]);
        if (!xy) continue;
        if (pts.length) len += haversine(pts[pts.length - 1], xy);
        pts.push(xy);
      }
      if (!(len > 0) || pts.length < 2) continue;

      mine.push(ea.length);
      ea.push(a);
      eb.push(b);
      eway.push(wIdx);
      elen.push(Math.round(len * 10) / 10);
      edir.push(dir);
      espeed.push(speed);
      elanes.push(lanes);
      eaccess.push(w.access);
      for (const p of pts) coords.push(p[0], p[1]);
      offsets.push(coords.length / 2);
    }
    if (mine.length) edgesOfWay.set(w.id, mine);
  }

  // ---- turn restrictions ----
  const restrictions = [];
  let viaWay = 0;
  let unresolved = 0;
  let ambiguous = 0;
  for (const r of topology.restrictions ?? []) {
    const tags = r.tags ?? {};
    const kind = lower(tags.restriction || tags['restriction:conditional']);
    if (!kind) {
      unresolved++;
      continue;
    }
    const members = r.members ?? [];
    const from = members.find((m) => m.role === 'from' && m.type === 'way');
    const to = members.find((m) => m.role === 'to' && m.type === 'way');
    const via = members.find((m) => m.role === 'via');
    if (!from || !to || !via) {
      unresolved++;
      continue;
    }
    // Restrictions whose via is a *way* (a slip road between two junctions) block
    // a path, not a turn. They are a small minority and are counted, not guessed
    // at: half-applying one forbids a turn that is legal.
    if (via.type !== 'node') {
      viaWay++;
      continue;
    }
    const viaIdx = nodeIdx.get(via.ref);
    const fromEdges = edgesOfWay.get(from.ref);
    const toEdges = edgesOfWay.get(to.ref);
    if (viaIdx === undefined || !fromEdges || !toEdges) {
      unresolved++;
      continue;
    }
    const touches = (e) => ea[e] === viaIdx || eb[e] === viaIdx;
    const f = fromEdges.filter(touches);
    const t = toEdges.filter(touches);
    if (!f.length || !t.length) {
      unresolved++;
      continue;
    }
    // A way that *passes through* the via node instead of ending at it leaves two
    // candidate edges on that side, and the relation does not say which approach
    // it meant. The two kinds of restriction fail in opposite directions, so they
    // are treated differently: a `no_` turn is applied to every candidate (at
    // worst a legal turn is refused and the route is a block longer), while an
    // `only_` turn is dropped unless it is unambiguous — applying that one to the
    // wrong approach would *force* traffic into a turn nobody asked for.
    const only = kind.startsWith('only');
    if (f.length > 1 || t.length > 1) {
      ambiguous++;
      if (only) continue;
    }
    const except = lower(tags.except);
    for (const fe of f) for (const te of t) restrictions.push([viaIdx, fe, te, only ? 1 : 0, except]);
  }

  // ---- controls that landed on the network ----
  const control = [];
  for (const [id, f] of ctrlById) {
    const i = nodeIdx.get(id);
    if (i !== undefined) control.push([i, f]);
  }

  // ---- transport routes, resolved to what the graph knows ----
  const routes = [];
  let routeWaysMissing = 0;
  for (const rt of topology.routes ?? []) {
    const stops = [];
    const wayRefs = [];
    for (const m of rt.members ?? []) {
      if (m.type === 'node' && /stop|platform/.test(m.role ?? '')) {
        stops.push([m.ref, nodeIdx.get(m.ref) ?? -1]);
      } else if (m.type === 'way' && !/platform/.test(m.role ?? '')) {
        const edges = edgesOfWay.get(m.ref);
        if (edges) wayRefs.push(eway[edges[0]]);
        else routeWaysMissing++;
      }
    }
    routes.push({ id: rt.id, tags: rt.tags ?? {}, stops, ways: wayRefs });
  }

  return {
    nodes: { osm: nodeOsm, xy: nodeXY },
    ways: wayTable,
    edges: { a: ea, b: eb, way: eway, len: elen, dir: edir, speed: espeed, lanes: elanes, access: eaccess },
    geometry: { offsets, coords },
    restrictions,
    control,
    routes,
    stats: {
      nodes: nodeOsm.length,
      edges: ea.length,
      ways: wayTable.length,
      skippedArea,
      skippedAccess,
      restrictions: restrictions.length,
      restrictionsViaWay: viaWay,
      restrictionsUnresolved: unresolved,
      restrictionsAmbiguous: ambiguous,
      control: control.length,
      routes: routes.length,
      routeWaysMissing,
      metres: Math.round(elen.reduce((s, v) => s + v, 0)),
    },
  };
}

// ---------------------------------------------------------------- traversal

/**
 * Directed arcs out of every node, as CSR (`arcs[offset[n] … offset[n+1]]`).
 *
 * An arc is `edge * 2 + (backward ? 1 : 0)`, so it carries both the edge and the
 * direction of travel in one integer — which is what the search keeps as its
 * state. One-way rules are applied here, per mode: they bind cars and bicycles,
 * and not people on foot, who walk up a one-way street without breaking anything.
 */
export function adjacency(graph, mode = CAR) {
  const { a, b, dir, access } = graph.edges;
  const n = graph.nodes.osm.length;
  const m = a.length;
  const ignoreOneway = mode === FOOT;

  const count = new Int32Array(n + 1);
  const usable = new Uint8Array(m);
  for (let e = 0; e < m; e++) {
    if (!(access[e] & mode)) continue;
    usable[e] = 1;
    const d = ignoreOneway ? 0 : dir[e];
    if (d >= 0) count[a[e]]++;
    if (d <= 0) count[b[e]]++;
  }
  const offset = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) offset[i + 1] = offset[i] + count[i];
  const fill = offset.slice(0, n);
  const arcs = new Int32Array(offset[n]);
  for (let e = 0; e < m; e++) {
    if (!usable[e]) continue;
    const d = ignoreOneway ? 0 : dir[e];
    if (d >= 0) arcs[fill[a[e]]++] = e * 2;
    if (d <= 0) arcs[fill[b[e]]++] = e * 2 + 1;
  }
  return { offset, arcs, mode };
}

/** The node an arc runs into. */
export const arcHead = (graph, arc) => ((arc & 1) ? graph.edges.a : graph.edges.b)[arc >> 1];
/** The node an arc starts from. */
export const arcTail = (graph, arc) => ((arc & 1) ? graph.edges.b : graph.edges.a)[arc >> 1];

/** Pack a (node, edge) pair into one key. Edge indices stay well under 1e7 — a
 * city of ten million edges would need a wider key. */
const pairKey = (node, edge) => node * 1e7 + edge;

/** Turn restrictions keyed by the pair they speak about: `via|fromEdge`. */
export function restrictionIndex(graph) {
  const index = new Map();
  for (const [via, from, to, only, except] of graph.restrictions) {
    const key = pairKey(via, from);
    let entry = index.get(key);
    if (!entry) index.set(key, (entry = { no: new Set(), only: new Set(), except }));
    if (only) entry.only.add(to);
    else entry.no.add(to);
  }
  return index;
}

/** Node flags, from the control list, as a lookup by node index. */
export function controlIndex(graph) {
  const flags = new Int32Array(graph.nodes.osm.length);
  for (const [node, f] of graph.control) flags[node] |= f;
  return flags;
}

/** The lookups every search needs. Build once and hand it to `search` when you
 * are asking many questions of the same graph — rebuilding them per route is the
 * difference between a hundred routes in a second and in a minute. */
export function prepare(graph) {
  return { restrictions: restrictionIndex(graph), ctrl: controlIndex(graph) };
}

/** The bearing an arc arrives at / leaves with, from its own polyline. */
function arcBearing(graph, arc, atEnd) {
  const e = arc >> 1;
  const backward = (arc & 1) === 1;
  const { offsets, coords } = graph.geometry;
  const start = offsets[e];
  const end = offsets[e + 1] - 1;
  if (end <= start) return 0;
  const at = (i) => [coords[i * 2], coords[i * 2 + 1]];
  // Read the polyline in the direction of travel, then take its first or last leg.
  if (!backward) {
    return atEnd ? bearing(at(end - 1), at(end)) : bearing(at(start), at(start + 1));
  }
  return atEnd ? bearing(at(start + 1), at(start)) : bearing(at(end), at(end - 1));
}

/** Seconds a turn costs beyond the distance: waiting, giving way, crossing. */
function turnCost(graph, inArc, outArc, node, ctrl, opts) {
  if (inArc < 0) return 0;
  if ((inArc >> 1) === (outArc >> 1)) return opts.uturn; // back down the same edge
  let cost = 0;
  const f = ctrl[node];
  if (f & SIGNAL) cost += opts.signal;
  else if (f & (STOP_SIGN | LEVEL_CROSSING)) cost += opts.stop;
  else if (f & (GIVE_WAY | MINI_ROUNDABOUT | CALMING)) cost += opts.giveWay;

  const angle = turnAngle(arcBearing(graph, inArc, true), arcBearing(graph, outArc, false));
  if (angle < -opts.turnThreshold) cost += opts.left; // across oncoming traffic
  else if (angle > opts.turnThreshold) cost += opts.right;
  return cost;
}

/** Costs in seconds. Uzbekistan drives on the right, so a left turn is the one
 * that waits for a gap; the numbers are ordinary urban-traffic estimates. */
export const DEFAULT_COSTS = {
  signal: 14,
  stop: 6,
  giveWay: 3,
  left: 6,
  right: 2,
  uturn: 25,
  turnThreshold: 40, // degrees before a bend counts as a turn
  restrictions: true,
};

/**
 * Dijkstra / A* over arcs.
 *
 * With a `target` it runs A* (the heuristic is the straight-line time at the
 * network's top speed, which never overestimates, so the first arrival is
 * optimal). With a `budget` and no target it is plain Dijkstra and settles every
 * node inside the time budget — an isochrone.
 *
 * Returns arrival time per node in seconds and the arc each node was first
 * reached by, which is enough to walk any path back.
 */
export function search(graph, adj, from, { target = -1, budget = Infinity, costs = {}, speedCap = 0, prepared } = {}) {
  const opts = { ...DEFAULT_COSTS, ...costs };
  const { len, speed } = graph.edges;
  const n = graph.nodes.osm.length;
  const arcCount = graph.edges.a.length * 2;
  const ready = prepared ?? prepare(graph);
  const restrictions = opts.restrictions ? ready.restrictions : null;
  const ctrl = ready.ctrl;
  const xy = graph.nodes.xy;

  const cap = speedCap || (adj.mode === FOOT ? FOOT_SPEED : adj.mode === BIKE ? BIKE_SPEED : 0);
  const cost = new Float64Array(arcCount).fill(Infinity);
  const cameFrom = new Int32Array(arcCount).fill(-1);
  const nodeTime = new Float64Array(n).fill(Infinity);
  const nodeArc = new Int32Array(n).fill(-1);

  let top = 0;
  for (let e = 0; e < len.length; e++) {
    const v = cap ? Math.min(speed[e], cap) : speed[e];
    if (v > top) top = v;
  }
  const best = top / 3.6 || 1; // m/s, for the heuristic
  const goal = target >= 0 ? [xy[target * 2], xy[target * 2 + 1]] : null;
  const h = (node) => (goal ? haversine([xy[node * 2], xy[node * 2 + 1]], goal) / best : 0);

  const heap = new Heap();
  nodeTime[from] = 0;
  for (let i = adj.offset[from]; i < adj.offset[from + 1]; i++) {
    const arc = adj.arcs[i];
    const e = arc >> 1;
    const v = (cap ? Math.min(speed[e], cap) : speed[e]) / 3.6;
    const t = len[e] / v;
    if (t > budget) continue;
    cost[arc] = t;
    heap.push(arc, t + h(arcHead(graph, arc)));
  }

  let reached = target < 0;
  while (heap.size) {
    const arc = heap.pop();
    const t = cost[arc];
    const node = arcHead(graph, arc);
    if (t < nodeTime[node]) {
      nodeTime[node] = t;
      nodeArc[node] = arc;
    }
    if (target >= 0 && node === target) {
      reached = true;
      break;
    }
    const rule = restrictions?.get(pairKey(node, arc >> 1));
    for (let i = adj.offset[node]; i < adj.offset[node + 1]; i++) {
      const next = adj.arcs[i];
      const e = next >> 1;
      if (rule) {
        if (rule.no.has(e)) continue;
        if (rule.only.size && !rule.only.has(e)) continue;
      }
      const v = (cap ? Math.min(speed[e], cap) : speed[e]) / 3.6;
      const step = len[e] / v + turnCost(graph, arc, next, node, ctrl, opts);
      const nt = t + step;
      if (nt > budget || nt >= cost[next]) continue;
      cost[next] = nt;
      cameFrom[next] = arc;
      heap.push(next, nt + h(arcHead(graph, next)));
    }
  }
  return { nodeTime, nodeArc, cameFrom, cost, reached };
}

/**
 * The fastest way from one node to another. Returns null when the two are not
 * connected for this mode — which is an answer, not a failure: half the point of
 * auditing a graph is finding the places that are cut off.
 */
export function route(graph, adj, from, to, opts = {}) {
  if (from === to) return { edges: [], nodes: [from], distance: 0, time: 0 };
  const found = search(graph, adj, from, { ...opts, target: to });
  if (!found.reached || !Number.isFinite(found.nodeTime[to])) return null;

  const edges = [];
  const nodes = [to];
  let arc = found.nodeArc[to];
  let distance = 0;
  while (arc >= 0) {
    edges.push(arc >> 1);
    distance += graph.edges.len[arc >> 1];
    const tail = arcTail(graph, arc);
    nodes.push(tail);
    if (tail === from) break;
    arc = found.cameFrom[arc];
  }
  edges.reverse();
  nodes.reverse();
  return { edges, nodes, distance: Math.round(distance), time: Math.round(found.nodeTime[to]) };
}

/** Every node reachable within `seconds`, as arrival times (Infinity = outside). */
export function isochrone(graph, adj, from, seconds, opts = {}) {
  return search(graph, adj, from, { ...opts, budget: seconds }).nodeTime;
}

/**
 * The graph node nearest a point that this mode can actually leave from. A node
 * with no usable arc is no use as a start: it exists for a road the mode may not
 * travel.
 */
export function nearestNode(graph, adj, lng, lat) {
  const xy = graph.nodes.xy;
  // A degree of longitude is three quarters of a degree of latitude at Tashkent's
  // 41°N; without the scale the "nearest" node is pulled sideways.
  const kx = Math.cos(rad(lat));
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < xy.length / 2; i++) {
    if (adj.offset[i + 1] === adj.offset[i]) continue;
    const dx = (xy[i * 2] - lng) * kx;
    const dy = xy[i * 2 + 1] - lat;
    const d = dx * dx + dy * dy; // squared degrees: monotonic, and cheap
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/**
 * The largest set of nodes that can all reach each other, as a Uint8Array mask.
 *
 * Built from undirected reachability, which is the honest question to ask of a
 * *map*: a component hanging off the network by a one-way stub is a mapping
 * accident, while a component floating free is usually a road drawn without
 * being connected to anything — and that is what this is meant to find.
 */
export function largestComponent(graph, mode = CAR) {
  const { a, b, access } = graph.edges;
  const n = graph.nodes.osm.length;
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x) => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  for (let e = 0; e < a.length; e++) {
    if (!(access[e] & mode)) continue;
    const ra = find(a[e]);
    const rb = find(b[e]);
    if (ra !== rb) parent[ra] = rb;
  }
  const size = new Int32Array(n);
  const touched = new Uint8Array(n);
  for (let e = 0; e < a.length; e++) {
    if (!(access[e] & mode)) continue;
    touched[a[e]] = touched[b[e]] = 1;
  }
  let bestRoot = -1;
  let bestSize = 0;
  for (let i = 0; i < n; i++) {
    if (!touched[i]) continue;
    const r = find(i);
    if (++size[r] > bestSize) {
      bestSize = size[r];
      bestRoot = r;
    }
  }
  const mask = new Uint8Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    if (!touched[i]) continue;
    total++;
    if (find(i) === bestRoot) mask[i] = 1;
  }
  return { mask, size: bestSize, total };
}

// ---------------------------------------------------------------- heap

/** Binary min-heap over integer items with float priorities. */
class Heap {
  constructor() {
    this.items = [];
    this.prio = [];
  }
  get size() {
    return this.items.length;
  }
  push(item, priority) {
    const { items, prio } = this;
    let i = items.length;
    items.push(item);
    prio.push(priority);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (prio[parent] <= priority) break;
      items[i] = items[parent];
      prio[i] = prio[parent];
      items[parent] = item;
      prio[parent] = priority;
      i = parent;
    }
  }
  pop() {
    const { items, prio } = this;
    const top = items[0];
    const item = items.pop();
    const priority = prio.pop();
    if (items.length) {
      items[0] = item;
      prio[0] = priority;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let small = i;
        if (l < items.length && prio[l] < prio[small]) small = l;
        if (r < items.length && prio[r] < prio[small]) small = r;
        if (small === i) break;
        const ti = items[i];
        const tp = prio[i];
        items[i] = items[small];
        prio[i] = prio[small];
        items[small] = ti;
        prio[small] = tp;
        i = small;
      }
    }
    return top;
  }
}
