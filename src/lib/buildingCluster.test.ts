import { describe, it, expect } from 'vitest';
import { clusterBuildings, principalPart, partsTouch, type Part } from './buildingCluster';

/** A square with its lower-left corner at (x, y). */
const square = (id: number, x: number, y: number, size = 0.0004, tags: Record<string, string> = {}): Part => ({
  id,
  tags,
  poly: [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
  ],
});

const BUILDING = { building: 'yes' };
const PART = { 'building:part': 'yes' };

describe('partsTouch', () => {
  it('sees two footprints that share a wall', () => {
    expect(partsTouch(square(1, 69.28, 41.33).poly, square(2, 69.2804, 41.33).poly)).toBe(true);
  });
  it('keeps distant footprints apart', () => {
    expect(partsTouch(square(1, 69.28, 41.33).poly, square(2, 69.282, 41.33).poly)).toBe(false);
  });
});

describe('clusterBuildings', () => {
  it('never merges neighbouring buildings — a terrace is six houses, not one', () => {
    const terrace = [0, 1, 2, 3, 4, 5].map((i) => square(i + 1, 69.28 + i * 0.0004, 41.33, 0.0004, BUILDING));
    const cluster = clusterBuildings(terrace, terrace[2]);
    expect(cluster.map((p) => p.id)).toEqual([3]);
  });

  it('gathers a building with its parts — a tower is an outline plus its slabs', () => {
    const outline = square(1, 69.28, 41.33, 0.0006, { building: 'tower', name: 'Телебашня' });
    const slabA = square(2, 69.2801, 41.3301, 0.0002, PART);
    const slabB = square(3, 69.2803, 41.3301, 0.0002, PART); // touches slabA, sticks out of the outline
    const neighbour = square(9, 69.2806, 41.33, 0.0004, BUILDING);
    const cluster = clusterBuildings([outline, slabA, slabB, neighbour], slabA);
    expect(cluster.map((p) => p.id).sort()).toEqual([1, 2, 3]);
    expect(cluster.some((p) => p.id === 9)).toBe(false);
  });

  it('clicking the outline still selects its parts', () => {
    const outline = square(1, 69.28, 41.33, 0.0006, BUILDING);
    const slab = square(2, 69.2801, 41.3301, 0.0002, PART);
    expect(clusterBuildings([outline, slab], outline).map((p) => p.id).sort()).toEqual([1, 2]);
  });

  it('a lone building stays alone', () => {
    const b = square(1, 69.28, 41.33, 0.0004, BUILDING);
    expect(clusterBuildings([b], b)).toEqual([b]);
  });
});

describe('principalPart', () => {
  it('describes the structure by its named part, not the slab you clicked', () => {
    const slab = square(1, 69.28, 41.33, 0.0004, PART);
    const named = square(2, 69.2804, 41.33, 0.0004, { building: 'yes', name: 'Телебашня', height: '375' });
    expect(principalPart([slab, named]).id).toBe(2);
  });

  it('falls back to the richest part when nothing is named', () => {
    const bare = square(1, 69.28, 41.33, 0.0004, BUILDING);
    const detailed = square(2, 69.2804, 41.33, 0.0004, { building: 'yes', height: '30', 'building:levels': '9' });
    expect(principalPart([bare, detailed]).id).toBe(2);
  });
});
