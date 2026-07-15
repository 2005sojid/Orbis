import { describe, it, expect } from 'vitest';
import { buildShell, type TileFeature } from './buildShell';
import type { BuildingShape } from '../lib/osmBuilding';

const square: [number, number][] = [
  [0, 0],
  [0.001, 0],
  [0.001, 0.001],
  [0, 0.001],
  [0, 0],
];
const inside: [number, number] = [0.0005, 0.0005];

const tile = (poly: [number, number][], h: number, base = 0): TileFeature => ({
  geometry: { type: 'Polygon', coordinates: [poly] },
  properties: { render_height: h, render_min_height: base },
});

describe('buildShell', () => {
  it('returns nothing when there is neither a tile nor a vouched height', () => {
    // No tiles, no OSM height, no clicked tile height → nothing can vouch for a volume.
    const shapes: BuildingShape[] = [{ poly: square }];
    expect(buildShell([], shapes, null, inside).features).toHaveLength(0);
  });

  it('falls back to the OSM tag height when the tiles do not draw the footprint', () => {
    const shapes: BuildingShape[] = [{ poly: square, heightM: 50 }];
    const out = buildShell([], shapes, null, inside);
    expect(out.features).toHaveLength(1);
    expect(out.features[0].properties?.render_height).toBe(50);
  });

  it('uses the clicked tile height when the part itself has no OSM height', () => {
    const shapes: BuildingShape[] = [{ poly: square }];
    const out = buildShell([], shapes, { h: 30, base: 0 }, inside);
    expect(out.features[0].properties?.render_height).toBe(30);
  });

  it('adopts a tile that lies inside the building, at the height the tile draws', () => {
    // The tile draws 88 m where OSM's tag says 50 — the shell must sit on what
    // you can see, so the tile height wins for the geometry.
    const shapes: BuildingShape[] = [{ poly: square, heightM: 50 }];
    const out = buildShell([tile(square, 88)], shapes, null, inside);
    expect(out.features).toHaveLength(1);
    expect(out.features[0].properties?.render_height).toBe(88);
  });

  it('drops a footprint too small to be a real building', () => {
    const tiny: [number, number][] = [
      [0, 0],
      [0.000001, 0],
      [0.000001, 0.000001],
      [0, 0.000001],
      [0, 0],
    ];
    const shapes: BuildingShape[] = [{ poly: tiny, heightM: 10 }];
    expect(buildShell([], shapes, null, [0.0000005, 0.0000005]).features).toHaveLength(0);
  });
});
