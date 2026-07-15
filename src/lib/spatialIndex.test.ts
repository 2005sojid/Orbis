import { describe, it, expect } from 'vitest';
import { buildGrid, cellsAround } from './spatialIndex';

/** Square footprints on a 0.01° lattice — far enough apart to land in different cells. */
const squares: [number, number][][] = [];
for (let i = 0; i < 40; i++) {
  const lng = 69.2 + (i % 8) * 0.01;
  const lat = 41.3 + Math.floor(i / 8) * 0.01;
  squares.push([
    [lng, lat],
    [lng + 0.0008, lat],
    [lng + 0.0008, lat + 0.0008],
    [lng, lat + 0.0008],
  ]);
}
const grid = buildGrid(squares.length, (i) => squares[i]);

describe('spatial index', () => {
  it('finds the object under a point', () => {
    const hits = [...cellsAround(grid, 69.2004, 41.3004)];
    expect(hits).toContain(0);
  });

  it('returns only nearby candidates, not the whole city', () => {
    const hits = [...cellsAround(grid, 69.2004, 41.3004)];
    expect(hits.length).toBeLessThan(squares.length / 4);
    expect(hits).not.toContain(39); // the far corner of the lattice
  });

  it('yields each candidate once even when it spans several cells', () => {
    // One big footprint covering many cells.
    const big = buildGrid(1, () => [
      [69.2, 41.3],
      [69.21, 41.3],
      [69.21, 41.31],
      [69.2, 41.31],
    ]);
    const hits = [...cellsAround(big, 69.205, 41.305, 2)];
    expect(hits).toEqual([0]);
  });

  it('finds nothing where nothing was indexed', () => {
    expect([...cellsAround(grid, 60, 30)]).toEqual([]);
  });

  it('widens the search with the ring parameter', () => {
    // A point one cell away from square 0 misses it at ring 0 but not at ring 1.
    const near = 69.2004 - 0.002;
    expect([...cellsAround(grid, near, 41.3004, 0)]).not.toContain(0);
    expect([...cellsAround(grid, near, 41.3004, 1)]).toContain(0);
  });
});
