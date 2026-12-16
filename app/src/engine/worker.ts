/// <reference lib="webworker" />
/* One worker owns one WASM instance and one seed. Colour mapping happens here
 * so the main thread only ever receives pixels. */
import type { Edition, EngineTables, StructureHit } from './types'
import { buildPalette } from '../map/palette'

type WasmModule = {
  _mmv_init: (mc: number, dim: number, lo: number, hi: number, large: number) => number
  _mmv_free: (w: number) => void
  _mmv_alloc: (bytes: number) => number
  _mmv_biomes: (w: number, scale: number, x: number, z: number, y: number,
                width: number, height: number, out: number) => number
  _mmv_heights: (w: number, x: number, z: number, width: number, height: number,
                 out: number, biomes: number) => number
  _mmv_structures: (w: number, stype: number, x0: number, z0: number,
                    x1: number, z1: number, out: number, max: number) => number
  _mmv_spawn: (w: number, out: number) => number
  _mmv_stronghold: (w: number, out: number, max: number) => number
  _free: (p: number) => void
  HEAP32: Int32Array
  HEAPF32: Float32Array
  HEAPU8: Uint8Array
}

let mod: WasmModule | null = null
let world = 0
let tables: EngineTables | null = null
let palette: Uint8Array = new Uint8Array(256 * 3)

/** Scratch buffer reused across renders; growing it every tile is wasteful. */
/* Sea level, in the units Range.y expects: vertical scaling is 1:1 only when
 * the horizontal scale is 1, and 1:4 for every other scale (see Range in
 * biomenoise.h). Getting this wrong samples high above the world and returns
 * cave biomes. */
/* Sample the biome from ABOVE the terrain, not at sea level.
 *
 * 1.18+ biomes are three-dimensional, so sampling at sea level returns whatever
 * cave sits under high ground -- a meadow at y=128 came out as the dripstone
 * caves beneath it. Measured against per-column surface truth for one tile:
 *   block  60 -> 42% correct
 *   block  96 -> 69%
 *   block 128 -> 99%
 * Above the surface the biome resolves to the surface type, so any height clear
 * of the terrain works. 200 clears everything short of the tallest peaks.
 *
 * Vertical scaling is 1:1 only at scale 1, and 1:4 otherwise (see Range). */
const SURFACE_Y_BLOCK = 200
const surfaceY = (scale: number) => (scale === 1 ? SURFACE_Y_BLOCK : SURFACE_Y_BLOCK >> 2)

/* Relief shading needs a heightmap, and mapApproxHeight is fixed at 1:4. A tile
 * at scale 16 spans 4096 blocks, so covering it would mean a 1024x1024 sample
 * grid -- about 2.6s per tile, against ~145ms at scale 4. Shade where it is
 * affordable and leave the far-out zooms flat. */
const MAX_SHADE_SCALE = 4
const SEA_LEVEL = 63

let scratch = 0
let scratchBytes = 0
function scratchFor(bytes: number): number {
  if (bytes > scratchBytes) {
    if (scratch) mod!._free(scratch)
    scratch = mod!._mmv_alloc(bytes)
    scratchBytes = bytes
  }
  return scratch
}

async function loadModule(edition: Edition): Promise<WasmModule> {
  const factory = edition === 'java'
    ? (await import('./wasm/java.mjs')).default
    : (await import('./wasm/bedrock.mjs')).default
  return (await factory()) as WasmModule
}

async function init(edition: Edition, mc: number, seed: bigint, dim: number, t: EngineTables) {
  mod = await loadModule(edition)
  tables = t
  palette = buildPalette(t.biomes)
  if (world) mod._mmv_free(world)
  const lo = Number(seed & 0xffffffffn)
  const hi = Number((seed >> 32n) & 0xffffffffn)
  world = mod._mmv_init(mc, dim, lo, hi, 0)
  if (!world) throw new Error('engine failed to initialise')
}

/** Biome ids -> RGBA pixels. */
/** Surface heights covering the tile, at 1:4 resolution, for relief shading.
 *
 *  mapApproxHeight also offers biome ids, but they are not surface biomes --
 *  measured over one tile they came back 73% dripstone caves. Heights only. */
function heightsFor(scale: number, x: number, z: number, w: number, h: number) {
  if (scale > MAX_SHADE_SCALE) return null
  const m = mod!
  // tile origin in blocks -> 1:4 units used by mapApproxHeight
  /* One sample of overlap on every side. Without it the slope calculation
   * clamps at tile edges, flattening the shading into visible seams. */
  const hx = Math.floor((x * scale) / 4) - 1
  const hz = Math.floor((z * scale) / 4) - 1
  const hw = Math.max(1, Math.ceil((w * scale) / 4)) + 2
  const hh = Math.max(1, Math.ceil((h * scale) / 4)) + 2
  const ptr = m._mmv_alloc(hw * hh * 4)
  try {
    if (m._mmv_heights(world, hx, hz, hw, hh, ptr, 0) !== 0) return null
    return { data: m.HEAPF32.slice(ptr >> 2, (ptr >> 2) + hw * hh), hw, hh, scale }
  } finally {
    m._free(ptr)
  }
}

function render(scale: number, x: number, z: number, w: number, h: number): Uint8ClampedArray<ArrayBuffer> {
  const m = mod!
  const ids = scratchFor(w * h * 4)
  m._mmv_biomes(world, scale, x, z, surfaceY(scale), w, h, ids)
  const hm = heightsFor(scale, x, z, w, h)

  const px = new Uint8ClampedArray(new ArrayBuffer(w * h * 4))
  const heap = m.HEAP32
  const base = ids >> 2

  // pixel -> heightmap index; the grid is 1:4 so it may be coarser than the tile
  const step = scale / 4
  const gridAt = (ix: number, iz: number) => {
    // +1 skips the border sample the grid was padded with
    const gx = Math.min(hm!.hw - 1, Math.max(0, Math.floor(ix * step) + 1))
    const gz = Math.min(hm!.hh - 1, Math.max(0, Math.floor(iz * step) + 1))
    return gz * hm!.hw + gx
  }
  const at = (ix: number, iz: number) => (hm ? hm.data[gridAt(ix, iz)] : 0)

  for (let iz = 0; iz < h; iz++) {
    for (let ix = 0; ix < w; ix++) {
      const i = iz * w + ix
      const id = heap[base + i]
      const o = i * 4
      let r: number, g: number, b: number
      if (id < 0 || id > 255) {
        r = g = b = 0
      } else {
        r = palette[id * 3]; g = palette[id * 3 + 1]; b = palette[id * 3 + 2]
      }

      if (hm) {
        const y = at(ix, iz)
        // slope against a light source to the north-west
        const slope = (y - at(ix - 1, iz)) + (y - at(ix, iz - 1))
        // plus a gentle lift with altitude so ranges read as high ground
        const altitude = (y - SEA_LEVEL) / 320
        const f = Math.min(1.55, Math.max(0.55, 1 + slope * 0.09 + altitude))
        r *= f; g *= f; b *= f
      }

      px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255
    }
  }
  return px
}

function structures(names: string[], x0: number, z0: number, x1: number, z1: number): StructureHit[] {
  const m = mod!
  const MAX = 4096
  const buf = m._mmv_alloc(MAX * 2 * 4)
  const out: StructureHit[] = []
  try {
    for (const name of names) {
      const def = tables!.structures.find(s => s.name === name)
      if (!def) continue
      const n = m._mmv_structures(world, def.id, x0, z0, x1, z1, buf, MAX)
      if (n <= 0) continue
      const base = buf >> 2
      for (let i = 0; i < n; i++) {
        out.push({ name, x: m.HEAP32[base + i * 2], z: m.HEAP32[base + i * 2 + 1] })
      }
    }
  } finally {
    m._free(buf)
  }
  return out
}

/** Biome and surface height at one block position.
 *
 *  Sampling at a fixed depth returns cave biomes on 1.18+, so the surface
 *  height is read first and the biome taken at that height. */
function probe(x: number, z: number): { biome: string; y: number } {
  const m = mod!
  const hptr = m._mmv_alloc(4)
  const bptr = m._mmv_alloc(4)
  try {
    let y = SEA_LEVEL
    if (m._mmv_heights(world, Math.floor(x / 4), Math.floor(z / 4), 1, 1, hptr, 0) === 0) {
      const h = m.HEAPF32[hptr >> 2]
      if (Number.isFinite(h)) y = Math.round(h)
    }
    m._mmv_biomes(world, 1, x, z, y, 1, 1, bptr)
    const id = m.HEAP32[bptr >> 2]
    const name = tables!.biomes.find(b => b.id === id)?.name ?? `unknown (${id})`
    return { biome: name, y }
  } finally {
    m._free(hptr)
    m._free(bptr)
  }
}

/* One tile of terrain for the 3D view: surface heights plus a colour per
 * sample, at the 1:4 resolution mapApproxHeight works in.
 *
 * `ox`/`oz` are the north-west corner in 1:4 units. Callers ask for one sample
 * more than the tile is wide so neighbouring tiles share an edge -- without the
 * overlap there is a one-sample gap between them and the mesh shows cracks. */
function terrain(ox: number, oz: number, n: number) {
  const m = mod!

  const hptr = m._mmv_alloc(n * n * 4)
  const bptr = m._mmv_alloc(n * n * 4)
  try {
    if (m._mmv_heights(world, ox, oz, n, n, hptr, 0) !== 0) {
      throw new Error('height generation failed')
    }
    const heights = new Float32Array(m.HEAPF32.subarray(hptr >> 2, (hptr >> 2) + n * n))

    // biomes on the same 1:4 grid, sampled above the terrain (see surfaceY)
    m._mmv_biomes(world, 4, ox, oz, surfaceY(4), n, n, bptr)
    const colors = new Uint8Array(n * n * 3)
    for (let i = 0; i < n * n; i++) {
      const id = m.HEAP32[(bptr >> 2) + i]
      if (id >= 0 && id <= 255) {
        colors[i * 3] = palette[id * 3]
        colors[i * 3 + 1] = palette[id * 3 + 1]
        colors[i * 3 + 2] = palette[id * 3 + 2]
      }
    }
    return { heights, colors, n, originX: ox * 4, originZ: oz * 4, step: 4 }
  } finally {
    m._free(hptr)
    m._free(bptr)
  }
}

function spawn(): { x: number; z: number } {
  const m = mod!
  const buf = m._mmv_alloc(8)
  try {
    m._mmv_spawn(world, buf)
    return { x: m.HEAP32[buf >> 2], z: m.HEAP32[(buf >> 2) + 1] }
  } finally {
    m._free(buf)
  }
}

self.onmessage = async (e: MessageEvent) => {
  const { id, type, args } = e.data
  try {
    let result: unknown
    let transfer: Transferable[] = []
    switch (type) {
      case 'init':
        await init(args.edition, args.mc, BigInt(args.seed), args.dim, args.tables)
        result = true
        break
      case 'render': {
        const px = render(args.scale, args.x, args.z, args.width, args.height)
        result = { px, width: args.width, height: args.height }
        transfer = [px.buffer]
        break
      }
      case 'structures':
        result = structures(args.names, args.x0, args.z0, args.x1, args.z1)
        break
      case 'spawn':
        result = spawn()
        break
      case 'probe':
        result = probe(args.x, args.z)
        break
      case 'terrain': {
        const t = terrain(args.ox, args.oz, args.n)
        result = t
        transfer = [t.heights.buffer, t.colors.buffer]
        break
      }
      default:
        throw new Error(`unknown request '${type}'`)
    }
    ;(self as unknown as Worker).postMessage({ id, ok: true, result }, transfer)
  } catch (err) {
    ;(self as unknown as Worker).postMessage({
      id, ok: false, error: err instanceof Error ? err.message : String(err),
    })
  }
}
