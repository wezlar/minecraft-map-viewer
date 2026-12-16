/* Navigation helpers. Minecraft's axes: +X east, +Z south, so north is -Z. */

const POINTS = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW']

export function bearing(fromX: number, fromZ: number, toX: number, toZ: number): number {
  const deg = (Math.atan2(toX - fromX, -(toZ - fromZ)) * 180) / Math.PI
  return (deg + 360) % 360
}

export function compass(deg: number): string {
  return POINTS[Math.round(deg / 22.5) % 16]
}

export function distance(fromX: number, fromZ: number, toX: number, toZ: number): number {
  return Math.hypot(toX - fromX, toZ - fromZ)
}

/** Overworld coords -> the nether coords that link to them (8:1). */
export function toNether(x: number, z: number) {
  return { x: Math.round(x / 8), z: Math.round(z / 8) }
}

/** Walking the overworld vs digging the nether. Nether travel covers 8 blocks
 *  per block walked, so anything far enough is faster underground even after
 *  the detour to a portal. */
export function travelAdvice(fromX: number, fromZ: number, toX: number, toZ: number) {
  const overworld = distance(fromX, fromZ, toX, toZ)
  const nether = overworld / 8
  const from = toNether(fromX, fromZ)
  const to = toNether(toX, toZ)
  return {
    overworld: Math.round(overworld),
    netherEquivalent: Math.round(nether),
    netherFrom: from,
    netherTo: to,
    worthIt: overworld > 1000,
  }
}
