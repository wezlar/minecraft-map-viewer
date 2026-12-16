/* Biome colours approximating the view from above in-game.
 *
 * cubiomes ships an Amidst-style palette tuned for telling biomes apart, not
 * for looking like Minecraft. These are keyed by biome *name* so the same table
 * serves both editions -- ids differ between them, names do not. Anything not
 * listed falls back to the engine's own colour. */
const HEX: Record<string, string> = {
  // --- water ---------------------------------------------------------------
  ocean: '#2c4b8e', deep_ocean: '#1f3668',
  warm_ocean: '#3585a8', lukewarm_ocean: '#2f6da0', deep_lukewarm_ocean: '#28598a',
  cold_ocean: '#26457a', deep_cold_ocean: '#1d3562',
  frozen_ocean: '#4a6f9e', deep_frozen_ocean: '#3a5c86',
  river: '#3b6bc4', frozen_river: '#7fa8d9',

  // --- shores --------------------------------------------------------------
  beach: '#e8dca0', snowy_beach: '#edeae0', stony_shore: '#8a8a8a',

  // --- grassland -----------------------------------------------------------
  plains: '#86b54b', sunflower_plains: '#96c24e', meadow: '#79b551',
  savanna: '#bfb755', savanna_plateau: '#c6be63', windswept_savanna: '#a8a050',

  // --- forest --------------------------------------------------------------
  forest: '#3e7a2e', flower_forest: '#5c9b3e',
  birch_forest: '#62a34a', old_growth_birch_forest: '#6baf52',
  dark_forest: '#2e5b23', pale_garden: '#8fa090',
  cherry_grove: '#e8a8c8',
  taiga: '#3f6b4f', snowy_taiga: '#6e8c7a',
  old_growth_pine_taiga: '#47705a', old_growth_spruce_taiga: '#3d6650',
  jungle: '#2e7a1e', sparse_jungle: '#4c8c34', bamboo_jungle: '#5fa23a',

  // --- wetland -------------------------------------------------------------
  swamp: '#4c6b3c', mangrove_swamp: '#3e6b47',

  // --- arid ----------------------------------------------------------------
  desert: '#e8d9a0',
  badlands: '#b8642f', eroded_badlands: '#c2703a', wooded_badlands: '#a9743f',

  // --- cold / high ---------------------------------------------------------
  snowy_plains: '#f0f5f5', ice_spikes: '#d8ecec', snowy_slopes: '#e4eded',
  grove: '#7fa98a',
  jagged_peaks: '#e8eef2', frozen_peaks: '#dce8f0', stony_peaks: '#9a9a8f',
  windswept_hills: '#7e9b7a', windswept_gravelly_hills: '#8e9b8e',
  windswept_forest: '#5e8452',

  // --- unusual -------------------------------------------------------------
  mushroom_fields: '#a06ca0',

  // --- underground (visible where the surface opens onto them) -------------
  lush_caves: '#4e8b3a', dripstone_caves: '#8b6f4e', deep_dark: '#1a1a22',
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** 256*3 lookup indexed by biome id, built for whichever edition is loaded. */
export function buildPalette(biomes: { id: number; name: string; color: [number, number, number] }[]): Uint8Array {
  const out = new Uint8Array(256 * 3)
  for (const b of biomes) {
    if (b.id < 0 || b.id > 255) continue
    const override = HEX[b.name]
    const [r, g, bl] = override ? rgb(override) : b.color
    out[b.id * 3] = r
    out[b.id * 3 + 1] = g
    out[b.id * 3 + 2] = bl
  }
  return out
}

export const overriddenCount = Object.keys(HEX).length
