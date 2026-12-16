/* Marker styling per structure type.
 *
 * Colour carries most of the signal at a glance; the glyph disambiguates when
 * types sit close together. Keyed by structure *name* so one table serves both
 * editions. Unlisted types fall back to a plain dot. */
export interface IconStyle { color: string; glyph: string; label: string }

const STYLES: Record<string, IconStyle> = {
  // settlements & people
  village:            { color: '#c9873a', glyph: '⌂', label: 'Village' },
  pillager_outpost:   { color: '#8c4a3f', glyph: '⚑', label: 'Outpost' },
  mansion:            { color: '#6b4423', glyph: '▣', label: 'Mansion' },
  abandoned_camp:     { color: '#7a6a52', glyph: '△', label: 'Camp' },

  // water
  shipwreck:          { color: '#4a90c2', glyph: '⚓', label: 'Shipwreck' },
  ocean_ruin:         { color: '#3f7f8c', glyph: '◌', label: 'Ocean ruin' },
  monument:           { color: '#2f8fa3', glyph: '◈', label: 'Monument' },
  buried_treasure:    { color: '#d4a017', glyph: '✕', label: 'Buried treasure' },

  // temples
  desert_pyramid:     { color: '#d6c179', glyph: '◭', label: 'Desert pyramid' },
  jungle_pyramid:     { color: '#4f8a3a', glyph: '◭', label: 'Jungle temple' },
  swamp_hut:          { color: '#5b6b4a', glyph: '☗', label: 'Swamp hut' },
  igloo:              { color: '#cfe3ec', glyph: '◠', label: 'Igloo' },

  // underground
  ancient_city:       { color: '#3c6e8f', glyph: '☩', label: 'Ancient city' },
  stronghold:         { color: '#7d5ba6', glyph: '◉', label: 'Stronghold' },
  mineshaft:          { color: '#8a7a63', glyph: '⛏', label: 'Mineshaft' },
  trial_chambers:     { color: '#b5893f', glyph: '☖', label: 'Trial chambers' },
  amethyst_geode:     { color: '#9b6ec8', glyph: '◆', label: 'Geode' },

  // misc
  ruined_portal:      { color: '#a05fc4', glyph: '⌗', label: 'Ruined portal' },
  trail_ruins:        { color: '#a8926b', glyph: '⌸', label: 'Trail ruins' },
  desert_well:        { color: '#c8b98a', glyph: '◎', label: 'Desert well' },
  ravine:             { color: '#5a5a5a', glyph: '≈', label: 'Ravine' },
  lavalake:           { color: '#d2691e', glyph: '≋', label: 'Lava lake' },
  dungeon:            { color: '#6e6e6e', glyph: '☰', label: 'Dungeon' },

  // other dimensions
  fortress:           { color: '#8c2f2f', glyph: '▤', label: 'Fortress' },
  bastion:            { color: '#4a3b52', glyph: '▨', label: 'Bastion' },
  end_city:           { color: '#c9c07a', glyph: '♜', label: 'End city' },
  nether_fossil:      { color: '#c4b8a8', glyph: '☠', label: 'Nether fossil' },
}

const FALLBACK: IconStyle = { color: '#dddddd', glyph: '•', label: 'Structure' }

export function iconFor(name: string): IconStyle {
  return STYLES[name] ?? { ...FALLBACK, label: name.replace(/_/g, ' ') }
}

/** Draws one marker centred on (sx, sy). */
export function drawMarker(
  ctx: CanvasRenderingContext2D, name: string, sx: number, sy: number, selected: boolean,
) {
  const { color, glyph } = iconFor(name)
  const r = selected ? 15 : 12

  ctx.beginPath()
  ctx.arc(sx, sy, r, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
  ctx.lineWidth = selected ? 3 : 2.5
  ctx.strokeStyle = selected ? '#ffffff' : 'rgba(0,0,0,.65)'
  ctx.stroke()

  ctx.fillStyle = '#12161c'
  ctx.font = `${selected ? 17 : 14}px ui-sans-serif, system-ui, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(glyph, sx, sy + 0.5)
}
