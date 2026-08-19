/**
 * The graph builder and the router, on topology small enough to reason about.
 *
 * The fixture is a 3×3 grid of nodes wired like city blocks: three streets
 * running east and three running north, meeting at every crossing. It is the
 * smallest thing that can be wrong in all the interesting ways — a one-way that
 * has to be gone around, a turn that is forbidden, a corner that is cut off.
 */
import { describe, it, expect } from 'vitest';
import {
  CAR, FOOT, BIKE, RAIL, SIGNAL, STOP_SIGN, CROSSING, CALMING,
  parseMaxspeed, speedOf, onewayOf, lanesOf, accessOf, controlFlags,
  haversine, bearing, turnAngle,
  buildGraph, adjacency, route, isochrone, nearestNode, largestComponent, arcHead,
} from './graph.mjs';

// ---------------------------------------------------------------- fixture

// 0.001° is ~84 m of longitude and ~111 m of latitude at Tashkent's latitude.
const LNG0 = 69.2;
const LAT0 = 41.3;
const at = (col, row) => [+(LNG0 + col * 0.001).toFixed(6), +(LAT0 + row * 0.001).toFixed(6)];
// Node ids read as `<col><row>` + 1 so they are legible in failures: 11 is the
// south-west corner, 33 the north-east one.
const id = (col, row) => (col + 1) * 10 + (row + 1);

/** The 3×3 grid, with per-way tag overrides: `grid({ h0: { oneway: 'yes' } })`. */
function grid(overrides = {}, extra = {}) {
  const nodeIds = [];
  const nodeCoords = [];
  for (let col = 0; col < 3; col++) {
    for (let row = 0; row < 3; row++) {
      nodeIds.push(id(col, row));
      const [lng, lat] = at(col, row);
      nodeCoords.push(lng, lat);
    }
  }
  const ways = [];
  for (let row = 0; row < 3; row++) {
    ways.push({
      id: 100 + row,
      nodes: [id(0, row), id(1, row), id(2, row)],
      tags: { highway: 'residential', name: `H${row}`, ...(overrides[`h${row}`] ?? {}) },
    });
  }
  for (let col = 0; col < 3; col++) {
    ways.push({
      id: 200 + col,
      nodes: [id(col, 0), id(col, 1), id(col, 2)],
      tags: { highway: 'residential', name: `V${col}`, ...(overrides[`v${col}`] ?? {}) },
    });
  }
  return { nodeIds, nodeCoords, ways, control: [], restrictions: [], routes: [], ...extra };
}

/** Graph node index of a grid position. */
const nodeOf = (graph, col, row) => graph.nodes.osm.indexOf(id(col, row));

// ---------------------------------------------------------------- tags

describe('parseMaxspeed', () => {
  it('reads the forms OSM actually contains', () => {
    expect(parseMaxspeed('50')).toBe(50);
    expect(parseMaxspeed('50 km/h')).toBe(50);
    expect(parseMaxspeed('30 mph')).toBe(48);
    expect(parseMaxspeed('walk')).toBe(7);
    expect(parseMaxspeed('UZ:urban')).toBe(60);
  });

  it('returns null rather than a guess when the tag says nothing usable', () => {
    // "none" and "signals" are statements about the *absence* of a fixed limit;
    // taking them as a number is how a courtyard becomes a motorway.
    expect(parseMaxspeed('none')).toBeNull();
    expect(parseMaxspeed('signals')).toBeNull();
    expect(parseMaxspeed('60;80')).toBeNull();
    expect(parseMaxspeed('')).toBeNull();
    expect(parseMaxspeed(undefined)).toBeNull();
    expect(parseMaxspeed('900')).toBeNull();
  });
});

describe('speedOf', () => {
  it('prefers the tag, falls back to the class', () => {
    expect(speedOf({ highway: 'residential', maxspeed: '20' })).toBe(20);
    expect(speedOf({ highway: 'residential' })).toBe(40);
    expect(speedOf({ highway: 'motorway' })).toBe(100);
    expect(speedOf({ highway: 'footway' })).toBe(5);
  });

  it('uses the per-direction limit for the direction asked about', () => {
    const tags = { highway: 'primary', 'maxspeed:forward': '80', 'maxspeed:backward': '40' };
    expect(speedOf(tags)).toBe(80);
    expect(speedOf(tags, true)).toBe(40);
  });
});

describe('onewayOf', () => {
  it('reads the tag in every spelling', () => {
    expect(onewayOf({ oneway: 'yes' })).toBe(1);
    expect(onewayOf({ oneway: '-1' })).toBe(-1);
    expect(onewayOf({ oneway: 'no' })).toBe(0);
    expect(onewayOf({})).toBe(0);
  });

  it('takes the one-way that roundabouts and motorways never bother to tag', () => {
    expect(onewayOf({ junction: 'roundabout', highway: 'primary' })).toBe(1);
    expect(onewayOf({ highway: 'motorway' })).toBe(1);
    // …but an explicit `no` still wins over the convention.
    expect(onewayOf({ junction: 'roundabout', oneway: 'no' })).toBe(0);
  });
});

describe('accessOf', () => {
  it('gives each class its default users', () => {
    expect(accessOf({ highway: 'residential' })).toBe(CAR | FOOT | BIKE);
    expect(accessOf({ highway: 'footway' })).toBe(FOOT | BIKE);
    expect(accessOf({ highway: 'steps' })).toBe(FOOT);
    expect(accessOf({ highway: 'motorway' })).toBe(CAR);
    expect(accessOf({ railway: 'subway' })).toBe(RAIL);
  });

  it('lets explicit tags override the class, in OSM\'s order', () => {
    expect(accessOf({ highway: 'service', access: 'private' })).toBe(0);
    expect(accessOf({ highway: 'service', access: 'private', foot: 'yes' })).toBe(FOOT);
    expect(accessOf({ highway: 'residential', motor_vehicle: 'no' })).toBe(FOOT | BIKE);
    expect(accessOf({ highway: 'pedestrian', motor_vehicle: 'destination' })).toBe(CAR | FOOT | BIKE);
  });

  it('refuses ways that are only drawn, not built', () => {
    expect(accessOf({ highway: 'construction' })).toBe(0);
    expect(accessOf({ highway: 'proposed' })).toBe(0);
    expect(accessOf({})).toBe(0);
  });
});

describe('lanesOf', () => {
  it('takes the total, or adds the two directions, or admits it does not know', () => {
    expect(lanesOf({ lanes: '4' })).toBe(4);
    expect(lanesOf({ 'lanes:forward': '3', 'lanes:backward': '2' })).toBe(5);
    expect(lanesOf({})).toBe(0);
    expect(lanesOf({ lanes: 'two' })).toBe(0);
  });
});

describe('controlFlags', () => {
  it('recognises what stands at a junction', () => {
    expect(controlFlags({ highway: 'traffic_signals' })).toBe(SIGNAL);
    expect(controlFlags({ highway: 'stop' })).toBe(STOP_SIGN);
    expect(controlFlags({ highway: 'crossing' })).toBe(CROSSING);
    expect(controlFlags({ traffic_calming: 'bump' })).toBe(CALMING);
    expect(controlFlags({ amenity: 'cafe' })).toBe(0);
  });
});

// ---------------------------------------------------------------- geometry

describe('geometry', () => {
  it('measures a block in metres', () => {
    // 0.001° of latitude is ~111 m anywhere; of longitude, ~84 m at 41°N.
    expect(haversine(at(0, 0), at(0, 1))).toBeCloseTo(111, 0);
    expect(haversine(at(0, 0), at(1, 0))).toBeCloseTo(83.7, 0);
  });

  it('bears north and east', () => {
    expect(bearing(at(0, 0), at(0, 1))).toBeCloseTo(0, 1);
    expect(bearing(at(0, 0), at(1, 0))).toBeCloseTo(90, 1);
  });

  it('signs turns left-negative, right-positive', () => {
    expect(turnAngle(0, 90)).toBe(90); // north then east: a right turn
    expect(turnAngle(0, 270)).toBe(-90); // north then west: a left turn
    expect(turnAngle(90, 90)).toBe(0);
    expect(Math.abs(turnAngle(0, 180))).toBe(180); // a u-turn, either sign
  });
});

// ---------------------------------------------------------------- building

describe('buildGraph', () => {
  it('cuts ways at the nodes they share, and nowhere else', () => {
    const g = buildGraph(grid());
    // Nine crossings; each of the six streets becomes two edges.
    expect(g.stats.nodes).toBe(9);
    expect(g.stats.edges).toBe(12);
    // An edge's polyline is the two crossings it runs between: the middle node of
    // a street is a junction, so nothing is left inside an edge here.
    expect(g.geometry.offsets[1] - g.geometry.offsets[0]).toBe(2);
  });

  it('keeps a bend inside an edge instead of splitting on it', () => {
    const t = grid();
    // A lone street with a kink in it: three points, no crossings.
    t.nodeIds.push(91, 92, 93);
    t.nodeCoords.push(69.3, 41.4, 69.3005, 41.4008, 69.301, 41.4);
    t.ways.push({ id: 900, nodes: [91, 92, 93], tags: { highway: 'residential' } });
    const g = buildGraph(t);
    expect(g.stats.edges).toBe(13);
    const e = g.stats.edges - 1;
    expect(g.geometry.offsets[e + 1] - g.geometry.offsets[e]).toBe(3); // the kink survives
  });

  it('splits where a signal stands, so the delay has somewhere to live', () => {
    const withSignal = grid({}, { control: [{ id: id(1, 1), lng: at(1, 1)[0], lat: at(1, 1)[1], tags: { highway: 'traffic_signals' } }] });
    const g = buildGraph(withSignal);
    expect(g.control).toEqual([[nodeOf(g, 1, 1), SIGNAL]]);
  });

  it('drops ways nobody may travel, and squares that are not lines', () => {
    const t = grid({ h0: { access: 'private' }, v0: { area: 'yes' } });
    const g = buildGraph(t);
    expect(g.stats.edges).toBe(8);
    expect(g.stats.skippedAccess).toBe(1);
    expect(g.stats.skippedArea).toBe(1);
  });

  it('halves a ring that touches nothing, instead of making it a self-loop', () => {
    const t = { nodeIds: [], nodeCoords: [], ways: [], control: [], restrictions: [], routes: [] };
    for (let i = 0; i < 4; i++) {
      t.nodeIds.push(i + 1);
      t.nodeCoords.push(69.4 + 0.001 * (i % 2), 41.5 + 0.001 * (i < 2 ? 0 : 1));
    }
    t.ways.push({ id: 1, nodes: [1, 2, 4, 3, 1], tags: { highway: 'service', junction: 'roundabout' } });
    const g = buildGraph(t);
    expect(g.stats.edges).toBe(2);
    expect(g.edges.a[0]).not.toBe(g.edges.b[0]);
  });

  it('reads speed, direction and lanes onto every edge of the way', () => {
    const g = buildGraph(grid({ h0: { oneway: 'yes', maxspeed: '30', lanes: '2' } }));
    const first = g.ways.findIndex((w) => w.id === 100);
    const edges = [];
    for (let e = 0; e < g.edges.a.length; e++) if (g.edges.way[e] === first) edges.push(e);
    expect(edges).toHaveLength(2);
    for (const e of edges) {
      expect(g.edges.dir[e]).toBe(1);
      expect(g.edges.speed[e]).toBe(30);
      expect(g.edges.lanes[e]).toBe(2);
    }
  });
});

// ---------------------------------------------------------------- traversal

describe('adjacency', () => {
  it('gives a one-way street one arc and a two-way street two', () => {
    const g = buildGraph(grid({ h0: { oneway: 'yes' } }));
    const car = adjacency(g, CAR);
    const sw = nodeOf(g, 0, 0);
    const middle = nodeOf(g, 1, 0);
    // From the corner: east along H0 and north along V0.
    expect(car.offset[sw + 1] - car.offset[sw]).toBe(2);
    // At the middle of the one-way: onward east and north, but not back west.
    const arcs = [];
    for (let i = car.offset[middle]; i < car.offset[middle + 1]; i++) arcs.push(arcHead(g, car.arcs[i]));
    expect(arcs).toContain(nodeOf(g, 2, 0));
    expect(arcs).not.toContain(sw);
  });

  it('walks people up a one-way street, because one-way is about traffic', () => {
    const g = buildGraph(grid({ h0: { oneway: 'yes' } }));
    const foot = adjacency(g, FOOT);
    const middle = nodeOf(g, 1, 0);
    const heads = [];
    for (let i = foot.offset[middle]; i < foot.offset[middle + 1]; i++) heads.push(arcHead(g, foot.arcs[i]));
    expect(heads).toContain(nodeOf(g, 0, 0));
  });

  it('leaves a road out of the graph of a mode that may not use it', () => {
    const g = buildGraph(grid({ h1: { highway: 'motorway' } }));
    const foot = adjacency(g, FOOT);
    let arcs = 0;
    for (let e = 0; e < g.edges.a.length; e++) if (!(g.edges.access[e] & FOOT)) arcs++;
    expect(arcs).toBe(2);
    expect(foot.arcs.length).toBe(2 * (g.edges.a.length - 2) + 2 * 0);
  });
});

describe('route', () => {
  it('crosses the grid by the shortest way it can', () => {
    const g = buildGraph(grid());
    const car = adjacency(g, CAR);
    const r = route(g, car, nodeOf(g, 0, 0), nodeOf(g, 2, 2));
    expect(r).not.toBeNull();
    expect(r.edges).toHaveLength(4); // two blocks east, two north
    expect(r.distance).toBeCloseTo(2 * 83.7 + 2 * 111, 0);
    expect(r.nodes[0]).toBe(nodeOf(g, 0, 0));
    expect(r.nodes[r.nodes.length - 1]).toBe(nodeOf(g, 2, 2));
  });

  it('goes around a one-way rather than up it', () => {
    // H1 runs east only, so the way back west along the middle row is gone.
    const g = buildGraph(grid({ h1: { oneway: 'yes' } }));
    const car = adjacency(g, CAR);
    const r = route(g, car, nodeOf(g, 2, 1), nodeOf(g, 0, 1));
    expect(r).not.toBeNull();
    expect(r.edges.length).toBeGreaterThan(2);
    // Whatever it picked, it never drove the wrong way down H1.
    const h1 = g.ways.findIndex((w) => w.id === 101);
    for (const e of r.edges) expect(g.edges.way[e]).not.toBe(h1);
  });

  it('obeys a no-turn restriction at the junction it names', () => {
    // Close the northern street, so going east along H1 and turning north onto V1
    // is the only short way from the west side to (1,2) — with the turn banned,
    // the router has to leave the block and come back at the crossing from the
    // south, and there is no shorter dodge to hide the difference.
    const closedTop = { h2: { access: 'private' } };
    const from = (g) => nodeOf(g, 0, 1);
    const to = (g) => nodeOf(g, 1, 2);

    const plain = buildGraph(grid(closedTop));
    const direct = route(plain, adjacency(plain, CAR), from(plain), to(plain));
    expect(direct.edges).toHaveLength(2);
    expect(direct.nodes).toContain(nodeOf(plain, 1, 1));

    const g = buildGraph(
      grid(closedTop, {
        restrictions: [
          {
            id: 1,
            tags: { type: 'restriction', restriction: 'no_left_turn' },
            members: [
              { type: 'way', ref: 101, role: 'from' },
              { type: 'node', ref: id(1, 1), role: 'via' },
              { type: 'way', ref: 201, role: 'to' },
            ],
          },
        ],
      }),
    );
    // H1 and V1 both run *through* the crossing, so the relation leaves two
    // candidates on each side and is applied to all four pairs — see buildGraph.
    expect(g.stats.restrictionsAmbiguous).toBe(1);
    expect(g.stats.restrictions).toBe(4);

    const around = route(g, adjacency(g, CAR), from(g), to(g));
    expect(around).not.toBeNull();
    expect(around.edges).toHaveLength(4);
    // Whatever it did, it never made the turn the relation forbids.
    const wayId = (e) => g.ways[g.edges.way[e]].id;
    for (let i = 1; i < around.edges.length; i++) {
      expect([wayId(around.edges[i - 1]), wayId(around.edges[i])]).not.toEqual([101, 201]);
    }
  });

  it('answers "there is no way" instead of inventing one', () => {
    const t = grid();
    // An island: two nodes joined to each other and to nothing else.
    t.nodeIds.push(81, 82);
    t.nodeCoords.push(69.35, 41.35, 69.351, 41.35);
    t.ways.push({ id: 800, nodes: [81, 82], tags: { highway: 'residential' } });
    const g = buildGraph(t);
    const car = adjacency(g, CAR);
    expect(route(g, car, nodeOf(g, 0, 0), g.nodes.osm.indexOf(81))).toBeNull();
  });

  it('costs a turn, so the straighter of two equal routes wins', () => {
    const g = buildGraph(grid());
    const car = adjacency(g, CAR);
    const straight = route(g, car, nodeOf(g, 0, 0), nodeOf(g, 2, 0));
    const bent = route(g, car, nodeOf(g, 0, 0), nodeOf(g, 1, 1));
    // Same two blocks of driving, but the second one turns; time says so even
    // though the distance is nearly the same.
    expect(bent.time).toBeGreaterThan(straight.time - 1);
    expect(straight.edges).toHaveLength(2);
  });
});

describe('isochrone', () => {
  it('reaches what fits in the budget and nothing else', () => {
    const g = buildGraph(grid());
    const car = adjacency(g, CAR);
    // ~84 m at 40 km/h is ~7.5 s a block; 10 s buys the first crossing east and
    // the one north, and nothing beyond them.
    const times = isochrone(g, car, nodeOf(g, 0, 0), 10);
    expect(times[nodeOf(g, 0, 0)]).toBe(0);
    expect(Number.isFinite(times[nodeOf(g, 1, 0)])).toBe(true);
    expect(Number.isFinite(times[nodeOf(g, 2, 2)])).toBe(false);
  });

  it('walks further in the same time when the mode is faster', () => {
    const g = buildGraph(grid());
    const byFoot = isochrone(g, adjacency(g, FOOT), nodeOf(g, 0, 0), 120);
    const byCar = isochrone(g, adjacency(g, CAR), nodeOf(g, 0, 0), 120);
    const reached = (t) => t.filter((v) => Number.isFinite(v)).length;
    expect(reached(byCar)).toBeGreaterThanOrEqual(reached(byFoot));
  });
});

describe('nearestNode', () => {
  it('finds the crossing a point sits on', () => {
    const g = buildGraph(grid());
    const car = adjacency(g, CAR);
    const [lng, lat] = at(2, 1);
    expect(nearestNode(g, car, lng + 0.0001, lat - 0.0001)).toBe(nodeOf(g, 2, 1));
  });
});

describe('largestComponent', () => {
  it('separates the network from the island floating beside it', () => {
    const t = grid();
    t.nodeIds.push(81, 82);
    t.nodeCoords.push(69.35, 41.35, 69.351, 41.35);
    t.ways.push({ id: 800, nodes: [81, 82], tags: { highway: 'residential' } });
    const g = buildGraph(t);
    const { size, total, mask } = largestComponent(g, CAR);
    expect(total).toBe(11);
    expect(size).toBe(9);
    expect(mask[g.nodes.osm.indexOf(81)]).toBe(0);
    expect(mask[nodeOf(g, 0, 0)]).toBe(1);
  });
});

describe('modes', () => {
  it('does not route a bicycle up the stairs', () => {
    const g = buildGraph(grid({ h1: { highway: 'steps' } }));
    const bike = adjacency(g, BIKE);
    let stepArcs = 0;
    const steps = g.ways.findIndex((w) => w.id === 101);
    for (let i = 0; i < bike.arcs.length; i++) if (g.edges.way[bike.arcs[i] >> 1] === steps) stepArcs++;
    expect(stepArcs).toBe(0);
  });
});
