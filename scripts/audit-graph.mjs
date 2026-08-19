/**
 * Audit the routing graph: is it a network, or a heap of disconnected streets?
 *
 * Counts prove nothing here. A graph built from ways that never got stitched
 * together at their junctions has exactly the same number of nodes and edges as
 * a correct one — it simply cannot get anywhere. So this asks the questions that
 * can actually come back wrong:
 *
 *  - **Connectivity.** What share of the city can reach the rest of it? A correct
 *    city graph is one component with a few per cent of debris around it.
 *  - **Shape.** Degrees, lengths and speeds: a network of crossroads has a
 *    particular profile, and a broken one does not.
 *  - **Routes.** Drive between the city's landmarks and look at the answers.
 *    A route that exists but averages 4 km/h across town, or takes three times
 *    the straight-line distance, is a graph bug wearing a plausible face.
 *  - **Turn restrictions and controls**: how many made it onto the network.
 *
 * Usage: node scripts/audit-graph.mjs [--city tashkent]
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  adjacency, route, isochrone, nearestNode, largestComponent, prepare, haversine,
  CAR, FOOT, SIGNAL, STOP_SIGN, GIVE_WAY, CROSSING, CALMING, BARRIER, MINI_ROUNDABOUT,
  STOP_POSITION, LEVEL_CROSSING,
} from './lib/graph.mjs';

const args = process.argv.slice(2);
const cityArg = args.indexOf('--city');
const config = JSON.parse(await readFile('cities.json', 'utf8'));
const CITY_ID = cityArg >= 0 ? args[cityArg + 1] : config.active;
const city = config.cities[CITY_ID];
const DIR = join('public', CITY_ID);

let graph;
try {
  const [core, geom] = await Promise.all([
    readFile(join(DIR, 'graph.json'), 'utf8').then(JSON.parse),
    readFile(join(DIR, 'graph-geom.json'), 'utf8').then(JSON.parse),
  ]);
  graph = { ...core, geometry: { offsets: geom.offsets, coords: geom.coords } };
} catch {
  console.error(`No graph for "${CITY_ID}" in ${DIR}. Build it with: npm run build-graph`);
  process.exit(1);
}

const s = graph.stats;
const pct = (n, total) => (total ? `${((100 * n) / total).toFixed(1)}%` : '—');
const flag = (ok, bad = 'SUSPECT') => (ok ? 'OK  ' : `${bad}`);

console.log('=== GRAPH ===');
console.log(`city: ${graph.city}   built: ${graph.built}`);
console.log(`nodes: ${s.nodes}   edges: ${s.edges}   ways: ${s.ways}   network: ${(s.metres / 1000).toFixed(0)} km`);

// ---- shape ----------------------------------------------------------------
const { a, b, len, speed, dir, access, lanes } = graph.edges;
const xyRaw = graph.nodes.xy;
const degree = new Int32Array(s.nodes);
for (let e = 0; e < a.length; e++) {
  degree[a[e]]++;
  degree[b[e]]++;
}
const histogram = {};
for (let i = 0; i < degree.length; i++) {
  const d = Math.min(degree[i], 6);
  histogram[d] = (histogram[d] ?? 0) + 1;
}
// The bounding box is the only honest yardstick for "too long": an edge that
// outruns the diagonal of the downloaded area cannot be a street that simply had
// no crossings, it is a way that was never cut. Long-but-possible edges are real
// — a metro tunnel between stations, a farm track across a field — so they are
// reported, not accused.
const diagonal = haversine([graph.bounds[0], graph.bounds[1]], [graph.bounds[2], graph.bounds[3]]);
let zero = 0;
let tiny = 0;
let long = 0;
let impossible = 0;
let slow = 0;
let fast = 0;
for (let e = 0; e < len.length; e++) {
  if (len[e] === 0) zero++;
  else if (len[e] < 0.5) tiny++;
  if (len[e] > 5000) long++;
  if (len[e] > diagonal) impossible++;
  if (speed[e] < 4) slow++;
  if (speed[e] > 130) fast++;
}
const oneways = dir.filter((d) => d !== 0).length;
const withLanes = lanes.filter((l) => l > 0).length;

console.log('\n=== SHAPE ===');
console.log(
  'node degree:',
  Object.entries(histogram)
    .sort((x, y) => x[0] - y[0])
    .map(([d, n]) => `${d === '6' ? '6+' : d}:${n}`)
    .join('  '),
);
console.log(`dead ends (degree 1): ${histogram[1] ?? 0} (${pct(histogram[1] ?? 0, s.nodes)})`);
console.log(`one-way edges: ${oneways} (${pct(oneways, s.edges)})   with lane count: ${withLanes} (${pct(withLanes, s.edges)})`);
console.log(
  `edge length: median ${median(len).toFixed(0)} m   under 0.5 m: ${tiny} (${pct(tiny, s.edges)})   ` +
    `over 5 km: ${long}   longest possible here: ${(diagonal / 1000).toFixed(0)} km`,
);
console.log(`speeds: median ${median(speed)} km/h   under 4: ${slow}   over 130: ${fast}`);
console.log(`${flag(zero === 0)} edges of zero length: ${zero}`);
console.log(`${flag(impossible === 0)} edges longer than the whole area: ${impossible}`);
console.log(`${flag(fast === 0)} impossible speeds: ${fast}`);
// A node of degree 0 cannot exist (it was created by an edge); degree 2 is a
// bend or a control point, and a healthy street network is mostly 1, 2 and 3.
console.log(`${flag((histogram[0] ?? 0) === 0)} nodes with no edge: ${histogram[0] ?? 0}`);

// The failure this whole file exists to catch: two ways drawn crossing each other
// but sharing no node. On screen it is a junction; in the graph it is two roads
// passing through each other, and a route that should turn there cannot. It shows
// up as separate graph nodes sitting at the very same coordinate.
const joined = new Set();
for (let e = 0; e < a.length; e++) joined.add(a[e] < b[e] ? `${a[e]}|${b[e]}` : `${b[e]}|${a[e]}`);
let stacked = 0;
const byPoint = new Map();
for (let i = 0; i < s.nodes; i++) {
  const key = `${xyRaw[i * 2].toFixed(6)},${xyRaw[i * 2 + 1].toFixed(6)}`;
  const list = byPoint.get(key);
  if (list) list.push(i);
  else byPoint.set(key, [i]);
}
for (const list of byPoint.values()) {
  if (list.length < 2) continue;
  for (let x = 0; x < list.length; x++) {
    for (let y = x + 1; y < list.length; y++) {
      const key = list[x] < list[y] ? `${list[x]}|${list[y]}` : `${list[y]}|${list[x]}`;
      if (!joined.has(key)) stacked++;
    }
  }
}
console.log(`${flag(stacked < s.nodes * 0.001)} crossings that were never stitched (same point, no edge): ${stacked}`);

// ---- connectivity ---------------------------------------------------------
console.log('\n=== CONNECTIVITY ===');
const carComp = largestComponent(graph, CAR);
const footComp = largestComponent(graph, FOOT);
console.log(`car : ${carComp.size} of ${carComp.total} nodes in one piece (${pct(carComp.size, carComp.total)})`);
console.log(`foot: ${footComp.size} of ${footComp.total} nodes in one piece (${pct(footComp.size, footComp.total)})`);
// Below ~90% something structural is wrong — usually junctions that were never
// stitched, which leaves the city in islands that each route fine on their own.
console.log(`${flag(carComp.size / carComp.total > 0.9, 'BROKEN ')} the drivable city is one network`);

// ---- controls and restrictions --------------------------------------------
const KINDS = [
  ['traffic signals', SIGNAL], ['stop signs', STOP_SIGN], ['give way', GIVE_WAY],
  ['crossings', CROSSING], ['calming', CALMING], ['barriers', BARRIER],
  ['mini roundabouts', MINI_ROUNDABOUT], ['transport stops', STOP_POSITION], ['level crossings', LEVEL_CROSSING],
];
const counts = new Map(KINDS.map(([name]) => [name, 0]));
for (const [, f] of graph.control) for (const [name, bit] of KINDS) if (f & bit) counts.set(name, counts.get(name) + 1);

console.log('\n=== CONTROLS ===');
console.log([...counts].map(([k, v]) => `${k}: ${v}`).join('   '));
console.log('\n=== TURN RESTRICTIONS ===');
console.log(
  `applied: ${s.restrictions}   ambiguous: ${s.restrictionsAmbiguous}   ` +
    `via-way (skipped): ${s.restrictionsViaWay}   unresolved: ${s.restrictionsUnresolved}`,
);
const resolvable = s.restrictions + s.restrictionsUnresolved;
console.log(`${flag(s.restrictionsUnresolved < resolvable * 0.2)} most restrictions resolved onto the graph`);

// ---- transport routes -----------------------------------------------------
if (graph.routes.length) {
  const withStops = graph.routes.filter((r) => r.stops.length > 1).length;
  const onGraph = graph.routes.filter((r) => r.stops.some(([, idx]) => idx >= 0)).length;
  const kinds = {};
  for (const r of graph.routes) kinds[r.tags.route ?? '?'] = (kinds[r.tags.route ?? '?'] ?? 0) + 1;
  console.log('\n=== TRANSPORT ROUTES ===');
  console.log(Object.entries(kinds).map(([k, v]) => `${k}:${v}`).join('  '));
  console.log(`${withStops} of ${graph.routes.length} have a stop sequence; ${onGraph} land on graph nodes`);
}

// ---- routing --------------------------------------------------------------
const carAdj = adjacency(graph, CAR);
const footAdj = adjacency(graph, FOOT);
const prepared = prepare(graph);
const xy = graph.nodes.xy;
const pointOf = (i) => [xy[i * 2], xy[i * 2 + 1]];

console.log('\n=== ROUTING (car, between the city\'s landmarks) ===');
const landmarks = city.landmarks.map((lm) => ({ ...lm, node: nearestNode(graph, carAdj, lm.center[0], lm.center[1]) }));
const pairs = [];
for (let i = 0; i < landmarks.length - 1; i++) pairs.push([landmarks[i], landmarks[i + 1]]);
pairs.push([landmarks[landmarks.length - 1], landmarks[0]]);

let failures = 0;
let slowRoutes = 0;
let detours = 0;
const t0 = Date.now();
for (const [from, to] of pairs) {
  const r = route(graph, carAdj, from.node, to.node, { prepared });
  if (!r) {
    failures++;
    console.log(`FAIL  ${from.name} → ${to.name}: no route`);
    continue;
  }
  const air = haversine(pointOf(from.node), pointOf(to.node));
  const kmh = r.time > 0 ? (r.distance / r.time) * 3.6 : 0;
  const detour = air > 0 ? r.distance / air : 1;
  if (kmh < 10) slowRoutes++;
  if (detour > 2.5) detours++;
  console.log(
    `${flag(kmh >= 10 && detour <= 2.5)}  ${from.name} → ${to.name}: ` +
      `${(r.distance / 1000).toFixed(2)} km in ${Math.round(r.time / 60)} min ` +
      `(${kmh.toFixed(0)} km/h, ${r.edges.length} edges, detour ×${detour.toFixed(2)})`,
  );
}
console.log(`${pairs.length} routes in ${Date.now() - t0} ms`);
console.log(`${flag(failures === 0, 'BROKEN ')} every landmark reaches the next one`);
console.log(`${flag(slowRoutes === 0)} no route crawls (under 10 km/h across the city)`);
console.log(`${flag(detours === 0)} no route wanders (over 2.5× the straight line)`);

// A pedestrian route between two landmarks proves the walking network is stitched
// to itself — footpaths are mapped separately from roads and can float free.
const walk = route(graph, footAdj, landmarks[0].node, landmarks[6]?.node ?? landmarks[1].node, { prepared });
console.log(
  `\nwalk ${landmarks[0].name} → ${(landmarks[6] ?? landmarks[1]).name}: ` +
    (walk ? `${(walk.distance / 1000).toFixed(2)} km in ${Math.round(walk.time / 60)} min` : 'no route'),
);

// ---- isochrones -----------------------------------------------------------
console.log('\n=== REACH (drive time from the centre) ===');
const centre = nearestNode(graph, carAdj, city.center[0], city.center[1]);
for (const minutes of [5, 10, 20]) {
  const times = isochrone(graph, carAdj, centre, minutes * 60, { prepared });
  let reached = 0;
  let far = 0;
  for (let i = 0; i < times.length; i++) {
    if (!Number.isFinite(times[i])) continue;
    reached++;
    const d = haversine(pointOf(centre), pointOf(i));
    if (d > far) far = d;
  }
  console.log(
    `${String(minutes).padStart(2)} min: ${reached} nodes (${pct(reached, carComp.total)}), ` +
      `reaching ${(far / 1000).toFixed(1)} km out`,
  );
}

const problems = failures + slowRoutes + detours + zero + impossible + fast + (histogram[0] ?? 0);
console.log(
  `\n${problems === 0 && carComp.size / carComp.total > 0.9 ? 'The graph looks sound.' : `${problems} things above want a look.`}`,
);

function median(arr) {
  const sorted = [...arr].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}
