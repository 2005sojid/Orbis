/**
 * Turning "the OSM way under the cursor" into "the building you can see".
 *
 * A large structure is rarely one polygon in OSM: a tower is an outline plus a
 * stack of `building:part` slabs. Click a slab and, on its own, you select one
 * floor of the tower — so a click has to gather the outline and its parts.
 *
 * What it must NOT do is glue *neighbouring buildings* together. A terrace of
 * townhouses is six separate `building` ways sharing their walls, each with its
 * own address; an earlier version walked from any footprint to any touching
 * footprint and selected the whole terrace as "one building of 6 parts". So the
 * rule here is narrow and semantic rather than geometric:
 *
 *   - one `building` (or `man_made` structure) is one building;
 *   - its `building:part` slabs belong to it, transitively through each other;
 *   - two `building` ways are never merged, however tightly they touch.
 */
import { pointInRing } from './pickGeometry';
import { pickName, type Tags } from './osmTags';

export interface Part {
  id: number;
  poly: [number, number][];
  tags: Tags;
}

/** ~2 m in degrees — the gap below which two footprints count as touching. */
const TOUCH = 0.00002;
/** Guard against a pathological chain of parts eating a whole block. */
const MAX_PARTS = 96;

type Box = [number, number, number, number];

function bbox(poly: [number, number][]): Box {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of poly) {
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w, s, e, n];
}

const boxesOverlap = (a: Box, b: Box, pad: number): boolean =>
  a[0] - pad <= b[2] && a[2] + pad >= b[0] && a[1] - pad <= b[3] && a[3] + pad >= b[1];

/** ~50 m. A part further than this from the outline is not part of it — the legs
 * of a tower splay out, but not by a block. */
const NEAR_PAD = 0.0005;
const padBox = (b: Box, pad: number): Box => [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad];

/** True when the two footprints share a wall or overlap. */
export function partsTouch(a: [number, number][], b: [number, number][]): boolean {
  if (!boxesOverlap(bbox(a), bbox(b), TOUCH)) return false;
  return (
    b.some((p) => pointInRing(a, p[0], p[1])) ||
    a.some((p) => pointInRing(b, p[0], p[1])) ||
    b.some((p) => a.some((q) => Math.abs(p[0] - q[0]) < TOUCH && Math.abs(p[1] - q[1]) < TOUCH))
  );
}

/** A slab of a bigger structure — not a building in its own right. */
const isPart = (p: Part): boolean => !!p.tags['building:part'] && !p.tags.building;

const centroid = (poly: [number, number][]): [number, number] => {
  let x = 0;
  let y = 0;
  for (const p of poly) {
    x += p[0];
    y += p[1];
  }
  return [x / poly.length, y / poly.length];
};

/**
 * The whole structure the seed belongs to: its building outline (if the seed is
 * a part) plus every `building:part` of that outline.
 *
 * Neighbouring buildings are deliberately left alone — see the note at the top.
 */
export function clusterBuildings(all: Part[], seed: Part): Part[] {
  // If the click landed on a slab, the structure is described by the outline
  // that contains it.
  let outline = seed;
  if (isPart(seed)) {
    const [cx, cy] = centroid(seed.poly);
    const parent = all.find((p) => !isPart(p) && p.id !== seed.id && pointInRing(p.poly, cx, cy));
    if (parent) outline = parent;
  }

  const cluster: Part[] = [outline];
  const inCluster = new Set<number>([outline.id]);
  if (outline !== seed) {
    cluster.push(seed);
    inCluster.add(seed.id);
  }

  // Grow through parts only: a part joins if it touches the outline or a part
  // already in the cluster (the legs of a tower reach past its outline).
  //
  // Only parts near the outline are even considered. Without this the search
  // walks every part in the loaded cells on every click — 180 ms on a tower.
  const near = padBox(bbox(outline.poly), NEAR_PAD);
  const parts = all.filter((p) => isPart(p) && boxesOverlap(near, bbox(p.poly), 0));
  let grew = true;
  while (grew && cluster.length < MAX_PARTS) {
    grew = false;
    for (const p of parts) {
      if (inCluster.has(p.id)) continue;
      if (!cluster.some((c) => partsTouch(c.poly, p.poly))) continue;
      cluster.push(p);
      inCluster.add(p.id);
      grew = true;
    }
  }
  return cluster;
}

/** The part that describes the structure: the named one, else the one carrying
 * the most tags, else the most detailed outline. */
export function principalPart(cluster: Part[]): Part {
  return [...cluster].sort((a, b) => {
    const named = (pickName(b.tags) ? 1 : 0) - (pickName(a.tags) ? 1 : 0);
    if (named !== 0) return named;
    const tags = Object.keys(b.tags).length - Object.keys(a.tags).length;
    if (tags !== 0) return tags;
    return b.poly.length - a.poly.length;
  })[0];
}
