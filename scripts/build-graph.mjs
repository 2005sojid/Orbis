/**
 * Turn the downloaded road topology into a routing graph.
 *
 *   .osm-cache/<city>/topology.json   ← written by scripts/download-offline.mjs
 *              ↓
 *   public/<city>/graph.json          nodes, edges, speeds, restrictions, controls
 *   public/<city>/graph-geom.json     the polyline of every edge
 *
 * The split is the point. Routing, isochrones and simulated traffic need the
 * first file only — who connects to whom, how long, how fast, what is forbidden
 * — and it is a fraction of the size. The geometry is fetched when something has
 * to be *drawn*: a route line, a car moving along a street.
 *
 * Usage:
 *   node scripts/build-graph.mjs [--city tashkent]
 *
 * It costs no network and a few seconds, so it is cheap to re-run while the cost
 * model in `scripts/lib/graph.mjs` is still being argued with.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { buildGraph, adjacency, largestComponent, CAR, FOOT } from './lib/graph.mjs';

const args = process.argv.slice(2);
const cityArg = args.indexOf('--city');
const config = JSON.parse(await readFile('cities.json', 'utf8'));
const CITY_ID = cityArg >= 0 ? args[cityArg + 1] : config.active;
const OUT = join('public', CITY_ID);
const TOPOLOGY = join('.osm-cache', CITY_ID, 'topology.json');

let topology;
try {
  topology = JSON.parse(await readFile(TOPOLOGY, 'utf8'));
} catch {
  console.error(
    `No topology for "${CITY_ID}" at ${TOPOLOGY}.\n` +
      'It is written by the download: run `npm run download-osm` first (cached boxes are reused, so it is cheap).',
  );
  process.exit(1);
}

const save = async (path, data) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(data));
};
const mb = (v) => `${(JSON.stringify(v).length / 1e6).toFixed(1)} MB`;

console.log(`City: ${CITY_ID}`);
console.log(
  `Topology: ${topology.ways.length} ways, ${topology.nodeIds.length} nodes, ` +
    `${topology.control.length} controls, ${topology.restrictions.length} restrictions, ${topology.routes.length} routes`,
);

const started = Date.now();
const graph = buildGraph(topology);
const s = graph.stats;

// Connectivity is the one property that says whether the graph is *usable*: a
// network in fragments still routes inside each fragment and fails everywhere
// else, and nothing about the counts above would show it.
const car = largestComponent(graph, CAR);
const foot = largestComponent(graph, FOOT);

const meta = {
  city: CITY_ID,
  bounds: topology.bounds,
  built: new Date().toISOString(),
  stats: {
    ...s,
    carNodes: car.total,
    carLargestComponent: car.size,
    footNodes: foot.total,
    footLargestComponent: foot.size,
  },
};

await save(join(OUT, 'graph.json'), {
  ...meta,
  nodes: graph.nodes,
  ways: graph.ways,
  edges: graph.edges,
  restrictions: graph.restrictions,
  control: graph.control,
  routes: graph.routes,
});
await save(join(OUT, 'graph-geom.json'), { city: CITY_ID, ...graph.geometry });

const carAdj = adjacency(graph, CAR);
const footAdj = adjacency(graph, FOOT);
const pct = (n, total) => (total ? `${((100 * n) / total).toFixed(1)}%` : '—');

console.log(`\nBuilt in ${((Date.now() - started) / 1000).toFixed(1)}s`);
console.log(`nodes: ${s.nodes}  edges: ${s.edges}  ways: ${s.ways}  network: ${(s.metres / 1000).toFixed(0)} km`);
console.log(`arcs: car ${carAdj.arcs.length}, foot ${footAdj.arcs.length}`);
console.log(`skipped: ${s.skippedAccess} ways nobody may travel, ${s.skippedArea} areas`);
console.log(
  `restrictions: ${s.restrictions} applied  (${s.restrictionsAmbiguous} ambiguous, ` +
    `${s.restrictionsViaWay} via-way skipped, ${s.restrictionsUnresolved} unresolved)`,
);
console.log(`controls on the network: ${s.control}   transport routes: ${s.routes}`);
console.log(
  `connected: car ${pct(car.size, car.total)} of ${car.total} nodes, foot ${pct(foot.size, foot.total)} of ${foot.total}`,
);
console.log(`\ngraph.json ${mb({ ...meta, nodes: graph.nodes, ways: graph.ways, edges: graph.edges, restrictions: graph.restrictions, control: graph.control, routes: graph.routes })}  ·  graph-geom.json ${mb(graph.geometry)}`);
console.log(`Wrote ${OUT}/graph.json and ${OUT}/graph-geom.json — check it with: npm run audit-graph`);
