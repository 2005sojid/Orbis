import { describe, it, expect } from 'vitest';
import {
  pointInRing,
  subPolygonAt,
  subLineAt,
  nearestOnLine,
  pickPolygon,
  polygonCentroid,
} from './pickGeometry';

const squareA: number[][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0, 0],
];
const squareB: number[][] = [
  [5, 5],
  [6, 5],
  [6, 6],
  [5, 6],
  [5, 5],
];

describe('pointInRing', () => {
  it('is true inside, false outside', () => {
    expect(pointInRing(squareA, 0.5, 0.5)).toBe(true);
    expect(pointInRing(squareA, 3, 3)).toBe(false);
  });
});

describe('subPolygonAt', () => {
  const multi: GeoJSON.Geometry = { type: 'MultiPolygon', coordinates: [[squareA], [squareB]] };

  it('returns only the polygon under the point (not the whole batch)', () => {
    const a = subPolygonAt(multi, 0.5, 0.5);
    expect(a?.type).toBe('Polygon');
    expect(a?.coordinates[0]).toEqual(squareA);

    const b = subPolygonAt(multi, 5.5, 5.5);
    expect(b?.coordinates[0]).toEqual(squareB);
  });

  it('returns null when the point is in no polygon', () => {
    expect(subPolygonAt(multi, 3, 3)).toBeNull();
  });
});

describe('pickPolygon', () => {
  const multi: GeoJSON.Geometry = { type: 'MultiPolygon', coordinates: [[squareA], [squareB]] };

  it('returns the containing polygon when the point is inside one', () => {
    expect(pickPolygon(multi, 0.5, 0.5)?.coordinates[0]).toEqual(squareA);
  });

  it('falls back to the nearest polygon when the point is outside all (3D parallax)', () => {
    expect(pickPolygon(multi, -0.3, 0.5)?.coordinates[0]).toEqual(squareA);
    expect(pickPolygon(multi, 5.5, 7)?.coordinates[0]).toEqual(squareB);
  });
});

describe('polygonCentroid', () => {
  it('returns a point inside the polygon', () => {
    const c = polygonCentroid({ type: 'Polygon', coordinates: [squareA] });
    expect(pointInRing(squareA, c[0], c[1])).toBe(true);
  });
});

describe('subLineAt', () => {
  const multi: GeoJSON.Geometry = {
    type: 'MultiLineString',
    coordinates: [
      [
        [0, 0],
        [10, 0],
      ],
      [
        [0, 5],
        [10, 5],
      ],
    ],
  };

  it('picks the nearest line component', () => {
    const near0 = subLineAt(multi, 5, 0.2);
    expect(near0?.coordinates[0][1]).toBe(0);
    const near5 = subLineAt(multi, 5, 4.8);
    expect(near5?.coordinates[0][1]).toBe(5);
  });
});

describe('nearestOnLine', () => {
  const horizontal: GeoJSON.Geometry = {
    type: 'LineString',
    coordinates: [
      [0, 0],
      [10, 0],
    ],
  };

  it('projects the point onto the segment (not just onto a vertex)', () => {
    // Point above the middle of the line snaps straight down to it.
    expect(nearestOnLine(horizontal, 4, 3)).toEqual([4, 0]);
  });

  it('clamps to the segment endpoints', () => {
    expect(nearestOnLine(horizontal, -5, 2)).toEqual([0, 0]);
    expect(nearestOnLine(horizontal, 99, -2)).toEqual([10, 0]);
  });

  it('snaps to the closest of several line components', () => {
    const multi: GeoJSON.Geometry = {
      type: 'MultiLineString',
      coordinates: [
        [
          [0, 0],
          [10, 0],
        ],
        [
          [0, 5],
          [10, 5],
        ],
      ],
    };
    // Nearer the y=5 line: snaps onto it, not the y=0 one.
    expect(nearestOnLine(multi, 5, 4.8)).toEqual([5, 5]);
  });

  it('returns null for non-line geometry', () => {
    expect(nearestOnLine({ type: 'Point', coordinates: [1, 1] }, 0, 0)).toBeNull();
  });
});
