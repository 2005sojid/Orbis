import { describe, it, expect } from 'vitest';
import {
  inflate,
  fc,
  ringArea,
  ringPerimeter,
  segmentEntry,
  offsetFor,
  insidePoints,
  insideShare,
  OFFSET_M,
} from './buildingGeometry';

// A 0.001° square. At the equator (cos = 1) each side is 0.001 * 111320 ≈ 111.32 m,
// so its area is ≈ 12392 m² and its perimeter ≈ 445 m — clean numbers to pin.
const unitDeg = 0.001 * 111320; // metres per 0.001° of latitude
const square: [number, number][] = [
  [0, 0],
  [0.001, 0],
  [0.001, 0.001],
  [0, 0.001],
  [0, 0],
];

describe('ringArea', () => {
  it('measures a square footprint in square metres', () => {
    expect(ringArea(square)).toBeCloseTo(unitDeg * unitDeg, 0);
  });
  it('is zero for a degenerate ring', () => {
    expect(ringArea([[0, 0], [1, 0], [0, 0]])).toBe(0);
  });
});

describe('ringPerimeter', () => {
  it('sums the edge lengths in metres', () => {
    expect(ringPerimeter(square)).toBeCloseTo(4 * unitDeg, 0);
  });
});

describe('offsetFor', () => {
  it('uses the full offset for a wide building', () => {
    expect(offsetFor(square)).toBe(OFFSET_M);
  });
  it('shrinks the offset for a thin sliver so it cannot turn inside out', () => {
    // ~111 m long, ~1 m wide: half-width is well under a metre.
    const sliver: [number, number][] = [
      [0, 0],
      [0.001, 0],
      [0.001, 0.00001],
      [0, 0.00001],
      [0, 0],
    ];
    const off = offsetFor(sliver);
    expect(off).toBeLessThan(OFFSET_M);
    expect(off).toBeGreaterThanOrEqual(0.03);
  });
});

describe('segmentEntry', () => {
  const ring: [number, number][] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0, 0],
  ];
  it('returns 0 when the segment starts inside the ring', () => {
    expect(segmentEntry(ring, [0.5, 0.5], [2, 0.5])).toBe(0);
  });
  it('returns the fraction along the segment where it first enters', () => {
    // From x=-1 to x=2 at y=0.5; the ring's left wall is at x=0 → 1/3 of the way.
    expect(segmentEntry(ring, [-1, 0.5], [2, 0.5])).toBeCloseTo(1 / 3, 6);
  });
  it('returns null when the segment never enters', () => {
    expect(segmentEntry(ring, [-1, 2], [2, 2])).toBeNull();
  });
});

describe('inflate', () => {
  it('grows a polygon outward (area increases) and keeps its type', () => {
    const grown = inflate({ type: 'Polygon', coordinates: [square] }, 2) as GeoJSON.Polygon;
    expect(grown.type).toBe('Polygon');
    expect(ringArea(grown.coordinates[0])).toBeGreaterThan(ringArea(square));
  });
  it('inflates every polygon of a MultiPolygon', () => {
    const mp = inflate(
      { type: 'MultiPolygon', coordinates: [[square], [square]] },
      1,
    ) as GeoJSON.MultiPolygon;
    expect(mp.type).toBe('MultiPolygon');
    expect(mp.coordinates).toHaveLength(2);
  });
  it('leaves non-polygon geometry untouched', () => {
    const line: GeoJSON.Geometry = { type: 'LineString', coordinates: [[0, 0], [1, 1]] };
    expect(inflate(line)).toBe(line);
  });
});

describe('insidePoints', () => {
  it('returns points that all lie inside the ring', () => {
    const pts = insidePoints(square);
    expect(pts.length).toBeGreaterThan(0);
    for (const [x, y] of pts) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(0.001);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(0.001);
    }
  });
});

describe('insideShare', () => {
  const shapes = [{ poly: square }];
  it('is ~1 when the ring sits fully inside a shape', () => {
    const inner: [number, number][] = [
      [0.0002, 0.0002],
      [0.0008, 0.0002],
      [0.0008, 0.0008],
      [0.0002, 0.0008],
      [0.0002, 0.0002],
    ];
    expect(insideShare(inner, shapes)).toBe(1);
  });
  it('is 0 when the ring is outside every shape', () => {
    const away: [number, number][] = [
      [5, 5],
      [5.001, 5],
      [5.001, 5.001],
      [5, 5.001],
      [5, 5],
    ];
    expect(insideShare(away, shapes)).toBe(0);
  });
});

describe('fc', () => {
  it('wraps a single feature in a FeatureCollection', () => {
    const feature: GeoJSON.Feature = { type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: {} };
    const collection = fc(feature);
    expect(collection.type).toBe('FeatureCollection');
    expect(collection.features).toEqual([feature]);
  });
});
