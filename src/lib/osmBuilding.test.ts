import { describe, it, expect } from 'vitest';
import { pointInRing, parseBuildingTags } from './osmBuilding';

// A small square footprint (lon/lat) around Tashkent City.
const square = [
  { lon: 69.243, lat: 41.316 },
  { lon: 69.245, lat: 41.316 },
  { lon: 69.245, lat: 41.318 },
  { lon: 69.243, lat: 41.318 },
];

describe('pointInRing', () => {
  it('detects a point inside the footprint', () => {
    expect(pointInRing(square, 69.244, 41.317)).toBe(true);
  });
  it('rejects a point outside the footprint', () => {
    expect(pointInRing(square, 69.25, 41.317)).toBe(false);
    expect(pointInRing(square, 69.244, 41.32)).toBe(false);
  });
});

describe('parseBuildingTags', () => {
  it('keeps every tag so the card can show them all', () => {
    const tags = { building: 'yes', 'addr:street': 'Navoiy', opening_hours: 'Mo-Fr 09:00-18:00' };
    expect(parseBuildingTags(tags).tags).toBe(tags);
  });

  it('takes the height tag as-is and derives one from levels only when it is missing', () => {
    expect(parseBuildingTags({ building: 'yes', height: '88' }).heightM).toBe(88);
    expect(parseBuildingTags({ building: 'yes', 'building:levels': '5' }).heightM).toBeCloseTo(16);
    expect(parseBuildingTags({ building: 'yes' }).heightM).toBeUndefined();
  });

  it('never invents storeys — only a real building:levels tag counts', () => {
    expect(parseBuildingTags({ building: 'yes', 'building:levels': '12' }).levels).toBe(12);
    expect(parseBuildingTags({ building: 'yes', height: '40' }).levels).toBeUndefined();
    expect(parseBuildingTags({ building: 'yes', 'building:levels': '0' }).levels).toBeUndefined();
  });
});
