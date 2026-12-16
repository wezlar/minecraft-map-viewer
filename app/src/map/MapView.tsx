/* Canvas map with drag-to-pan, wheel/pinch/button zoom.
 *
 * Zoom is continuous (blocks per pixel) but the engine only generates at fixed
 * scales, so tiles are generated at the nearest valid scale and drawn resized.
 * Tiles are cached per scale and coordinate; only what is on screen gets
 * generated, and distant tiles are evicted. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Engine } from '../engine/client'
import type { StructureHit } from '../engine/types'
import { clampZoom, engineScaleFor, MAX_ZOOM, MIN_ZOOM, SCALES } from '../engine/types'
import { drawMarker } from './icons'
import type { Waypoint } from '../waypoints'

const TILE = 256
const MAX_TILES = 260
const MARKER_MAX_ZOOM = 24     // markers become clutter beyond this
const MAX_MARKERS = 150        // a wide view can hold hundreds; draw the nearest
const SETTLE_MS = 130          // wait for a zoom/pan gesture to finish before generating
const ZOOM_STEP = 1.6

export interface Camera { x: number; z: number; zoom: number }

interface Props {
  engine: Engine | null
  camera: Camera
  onCamera: (c: Camera) => void
  structures: StructureHit[]
  picked: StructureHit | null
  spawn: { x: number; z: number } | null
  showSpawn: boolean
  target: { x: number; z: number } | null
  waypoints: Waypoint[]
  draft: { x: number; z: number } | null
  onPickWaypoint: (w: Waypoint) => void
  onPickEmpty: (blockX: number, blockZ: number) => void
  onSize: (w: number, h: number) => void
  onHover: (blockX: number, blockZ: number) => void
  onPick: (hit: StructureHit) => void
  onBounds: (x0: number, z0: number, x1: number, z1: number) => void
}

/* reqId identifies which request owns this entry. A superseded request must not
 * clean up a slot that a newer pass has already claimed for the same tile --
 * doing so leaves the tile absent with nothing in flight to fill it. */
interface Tile { bmp: ImageBitmap | null; pending: boolean; reqId: number }
const key = (scale: number, tx: number, tz: number) => `${scale}/${tx}/${tz}`

export function MapView({
  engine, camera, onCamera, structures, picked, spawn, showSpawn, target,
  waypoints, draft, onPickWaypoint, onPickEmpty, onHover, onPick, onBounds, onSize,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const tiles = useRef(new Map<string, Tile>())
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [version, setVersion] = useState(0)
  const [pending, setPending] = useState(0)
  const drag = useRef<{ x: number; y: number; cx: number; cz: number } | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ dist: number; zoom: number } | null>(null)
  /* Bumped when the world changes. A tile is valid for its (scale,x,z) no
   * matter where the camera has moved since, so in-flight results are kept --
   * only results from a previous world are thrown away. */
  const generation = useRef(0)
  const requestCounter = useRef(0)

  const scale = engineScaleFor(camera.zoom)

  useEffect(() => {
    generation.current++
    tiles.current.forEach(t => t.bmp?.close())
    tiles.current.clear()
    setVersion(v => v + 1)
  }, [engine])

  useLayoutEffect(() => {
    const el = canvasRef.current?.parentElement
    if (!el) return
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect
      setSize({ w: Math.round(width), h: Math.round(height) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  /** Zoom about a fixed screen point, so the world under it stays put. */
  const zoomAbout = useCallback((factor: number, sx: number, sy: number) => {
    const next = clampZoom(camera.zoom * factor)
    if (next === camera.zoom) return
    const dx = sx - size.w / 2
    const dy = sy - size.h / 2
    onCamera({
      x: camera.x + dx * (camera.zoom - next),
      z: camera.z + dy * (camera.zoom - next),
      zoom: next,
    })
  }, [camera, size, onCamera])

  const zoomCentre = useCallback((factor: number) => {
    zoomAbout(factor, size.w / 2, size.h / 2)
  }, [zoomAbout, size])

  const visibleTiles = useCallback(() => {
    const span = TILE * scale                       // blocks covered by one tile
    const left = camera.x - (size.w / 2) * camera.zoom
    const top = camera.z - (size.h / 2) * camera.zoom
    return {
      tx0: Math.floor(left / span) - 1,
      tz0: Math.floor(top / span) - 1,
      tx1: Math.floor((left + size.w * camera.zoom) / span) + 1,
      tz1: Math.floor((top + size.h * camera.zoom) / span) + 1,
    }
  }, [camera, size, scale])

  // --- generate what is visible and missing --------------------------------
  useEffect(() => {
    if (!engine || !size.w || !size.h) return
    // A zoom gesture sweeps through several scales; generating for each one as
    // it passes floods the workers with tiles nobody will ever see.
    const settle = setTimeout(() => {
    const { tx0, tz0, tx1, tz1 } = visibleTiles()
    const cx = (tx0 + tx1) / 2
    const cz = (tz0 + tz1) / 2

    const wanted: { tx: number; tz: number; d: number }[] = []
    for (let tz = tz0; tz <= tz1; tz++)
      for (let tx = tx0; tx <= tx1; tx++)
        if (!tiles.current.has(key(scale, tx, tz)))
          wanted.push({ tx, tz, d: (tx - cx) ** 2 + (tz - cz) ** 2 })
    if (!wanted.length) return
    wanted.sort((a, b) => a.d - b.d)

    engine.dropQueued()
    const myGen = generation.current
    for (const { tx, tz } of wanted) {
      const k = key(scale, tx, tz)
      const reqId = ++requestCounter.current
      tiles.current.set(k, { bmp: null, pending: true, reqId })
      setPending(n => n + 1)
      engine
        // Range x/z are in scaled units, not blocks.
        .render(scale, tx * TILE, tz * TILE, TILE, TILE)
        .then(({ px }) => createImageBitmap(new ImageData(px, TILE, TILE)))
        .then(bmp => {
          if (myGen !== generation.current || tiles.current.get(k)?.reqId !== reqId) {
            bmp.close()
            return
          }
          tiles.current.set(k, { bmp, pending: false, reqId })
          setVersion(v => v + 1)
        })
        .catch(err => {
          // only clear the slot if it is still ours, and never block a retry
          if (tiles.current.get(k)?.reqId === reqId) tiles.current.delete(k)
          if (err?.message !== 'superseded') console.error('tile render failed', k, err)
        })
        .finally(() => setPending(n => n - 1))
    }

    // Evict by real-world distance, not tile index, so tiles from other zoom
    // levels stay comparable -- they are the fallback while a new scale loads.
    if (tiles.current.size > MAX_TILES) {
      const scored = [...tiles.current.entries()].map(([k2, t]) => {
        const [s, x, z] = k2.split('/').map(Number)
        const bx = (x + 0.5) * TILE * s
        const bz = (z + 0.5) * TILE * s
        const d = (bx - camera.x) ** 2 + (bz - camera.z) ** 2
        return { k2, t, d: s === scale ? d : d * 3 }   // mild penalty, not exile
      })
      scored.sort((a, b) => b.d - a.d)
      for (const { k2, t } of scored.slice(0, tiles.current.size - MAX_TILES)) {
        if (t.pending) continue
        t.bmp?.close()
        tiles.current.delete(k2)
      }
    }
    }, SETTLE_MS)
    return () => clearTimeout(settle)
  }, [engine, camera, size, visibleTiles, scale])

  // the app needs the canvas size to position popups over the map
  useEffect(() => { onSize(size.w, size.h) }, [size, onSize])

  useEffect(() => {
    if (!size.w || !size.h) return
    const halfW = (size.w / 2) * camera.zoom
    const halfH = (size.h / 2) * camera.zoom
    onBounds(camera.x - halfW, camera.z - halfH, camera.x + halfW, camera.z + halfH)
  }, [camera, size, onBounds])

  // --- paint ---------------------------------------------------------------
  useEffect(() => {
    const cv = canvasRef.current
    if (!cv || !size.w) return
    const dpr = window.devicePixelRatio || 1
    cv.width = size.w * dpr
    cv.height = size.h * dpr
    const ctx = cv.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.imageSmoothingEnabled = false
    ctx.fillStyle = '#0d1117'
    ctx.fillRect(0, 0, size.w, size.h)

    const toScreen = (bx: number, bz: number) => ({
      sx: (bx - camera.x) / camera.zoom + size.w / 2,
      sy: (bz - camera.z) / camera.zoom + size.h / 2,
    })

    /* Draw every scale we have something cached for, coarsest first, with the
     * current scale last and on top. While a new zoom level generates, the
     * previous one is stretched to fill the gap instead of showing nothing. */
    const drawScale = (s: number) => {
      const span = TILE * s
      const drawn = span / camera.zoom
      const left = camera.x - (size.w / 2) * camera.zoom
      const top = camera.z - (size.h / 2) * camera.zoom
      const ax0 = Math.floor(left / span) - 1
      const az0 = Math.floor(top / span) - 1
      const ax1 = Math.floor((left + size.w * camera.zoom) / span) + 1
      const az1 = Math.floor((top + size.h * camera.zoom) / span) + 1
      for (let tz = az0; tz <= az1; tz++) {
        for (let tx = ax0; tx <= ax1; tx++) {
          const t = tiles.current.get(key(s, tx, tz))
          if (!t?.bmp) continue
          const { sx, sy } = toScreen(tx * span, tz * span)
          ctx.drawImage(t.bmp, sx, sy, drawn + 1, drawn + 1)
        }
      }
    }
    for (const s of [...SCALES].sort((a, b) => b - a)) if (s !== scale) drawScale(s)
    drawScale(scale)

    if (camera.zoom <= MARKER_MAX_ZOOM) {
      let shown = structures
      if (shown.length > MAX_MARKERS) {
        shown = [...shown]
          .sort((a, b) =>
            ((a.x - camera.x) ** 2 + (a.z - camera.z) ** 2) -
            ((b.x - camera.x) ** 2 + (b.z - camera.z) ** 2))
          .slice(0, MAX_MARKERS)
      }
      for (const s of shown) {
        const { sx, sy } = toScreen(s.x, s.z)
        if (sx < -20 || sy < -20 || sx > size.w + 20 || sy > size.h + 20) continue
        const isPicked = !!picked && picked.x === s.x && picked.z === s.z && picked.name === s.name
        if (!isPicked) drawMarker(ctx, s.name, sx, sy, false)
      }
      // the selected one goes last so it is never covered
      if (picked) {
        const { sx, sy } = toScreen(picked.x, picked.z)
        drawMarker(ctx, picked.name, sx, sy, true)
      }
    }

    // a link between the two, so the relationship is readable at a glance
    if (spawn && showSpawn && target) {
      const a = toScreen(spawn.x, spawn.z)
      const b = toScreen(target.x, target.z)
      ctx.save()
      ctx.setLineDash([6, 5])
      ctx.strokeStyle = 'rgba(255,255,255,.55)'
      ctx.lineWidth = 1.5
      ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke()
      ctx.restore()
    }

    if (spawn && showSpawn) {
      const { sx, sy } = toScreen(spawn.x, spawn.z)
      ctx.strokeStyle = '#ffd166'
      ctx.lineWidth = 2.5
      ctx.beginPath(); ctx.arc(sx, sy, 8, 0, Math.PI * 2); ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(sx - 12, sy); ctx.lineTo(sx - 3, sy)
      ctx.moveTo(sx + 3, sy); ctx.lineTo(sx + 12, sy)
      ctx.moveTo(sx, sy - 12); ctx.lineTo(sx, sy - 3)
      ctx.moveTo(sx, sy + 3); ctx.lineTo(sx, sy + 12)
      ctx.stroke()
    }

    // saved waypoints, and the unnamed one being placed
    const drawPin = (wx: number, wz: number, colour: string, label?: string) => {
      const { sx, sy } = toScreen(wx, wz)
      ctx.beginPath()
      ctx.moveTo(sx, sy)
      ctx.lineTo(sx - 8, sy - 14)
      ctx.arc(sx, sy - 20, 9, Math.PI * 0.75, Math.PI * 0.25)
      ctx.closePath()
      ctx.fillStyle = colour
      ctx.fill()
      ctx.lineWidth = 2
      ctx.strokeStyle = 'rgba(0,0,0,.7)'
      ctx.stroke()
      if (label) {
        ctx.font = '12px ui-sans-serif, system-ui, sans-serif'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'bottom'
        const w = ctx.measureText(label).width
        ctx.fillStyle = 'rgba(13,17,23,.82)'
        ctx.fillRect(sx - w / 2 - 5, sy - 48, w + 10, 17)
        ctx.fillStyle = '#e6edf3'
        ctx.fillText(label, sx, sy - 34)
      }
    }
    for (const w of waypoints) drawPin(w.x, w.z, '#5ad1a0', w.name)
    if (draft) drawPin(draft.x, draft.z, '#8b949e')

    /* The go-to marker. Deliberately a different shape as well as a different
     * colour from spawn, so the two are still tellable apart without relying
     * on colour alone. */
    if (target) {
      const { sx, sy } = toScreen(target.x, target.z)
      ctx.strokeStyle = '#ff3d9a'
      ctx.lineWidth = 2.5
      ctx.beginPath()
      ctx.moveTo(sx, sy - 9); ctx.lineTo(sx + 9, sy)
      ctx.lineTo(sx, sy + 9); ctx.lineTo(sx - 9, sy)
      ctx.closePath(); ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(sx - 13, sy); ctx.lineTo(sx - 4, sy)
      ctx.moveTo(sx + 4, sy); ctx.lineTo(sx + 13, sy)
      ctx.moveTo(sx, sy - 13); ctx.lineTo(sx, sy - 4)
      ctx.moveTo(sx, sy + 4); ctx.lineTo(sx, sy + 13)
      ctx.stroke()
    }
  }, [size, camera, structures, picked, spawn, showSpawn, target, waypoints, draft, version, visibleTiles, scale])

  // --- interaction ---------------------------------------------------------
  const local = (e: React.PointerEvent) => {
    const r = (e.currentTarget as Element).getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const onPointerDown = (e: React.PointerEvent) => {
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()]
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: camera.zoom }
      drag.current = null
    } else {
      drag.current = { x: e.clientX, y: e.clientY, cx: camera.x, cz: camera.z }
    }
  }

  const onPointerMove = (e: React.PointerEvent) => {
    if (pointers.current.has(e.pointerId))
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })

    const p = local(e)
    onHover(
      Math.round(camera.x + (p.x - size.w / 2) * camera.zoom),
      Math.round(camera.z + (p.y - size.h / 2) * camera.zoom),
    )

    // two fingers: scale about the midpoint between them
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()]
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      if (dist > 0) {
        const rect = (e.currentTarget as Element).getBoundingClientRect()
        const mx = (a.x + b.x) / 2 - rect.left
        const my = (a.y + b.y) / 2 - rect.top
        const target = clampZoom(pinch.current.zoom * (pinch.current.dist / dist))
        zoomAbout(target / camera.zoom, mx, my)
      }
      return
    }

    const d = drag.current
    if (!d) return
    onCamera({
      ...camera,
      x: d.cx - (e.clientX - d.x) * camera.zoom,
      z: d.cz - (e.clientY - d.y) * camera.zoom,
    })
  }

  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId)
    if (pointers.current.size < 2) pinch.current = null
    const d = drag.current
    drag.current = null
    if (!d) return
    if (Math.abs(e.clientX - d.x) > 4 || Math.abs(e.clientY - d.y) > 4) return
    const p = local(e)

    // waypoint pins sit above the click point, so test them first
    let wBest: Waypoint | null = null
    let wD = 24 * 24
    for (const w of waypoints) {
      const px = (w.x - camera.x) / camera.zoom + size.w / 2
      const py = (w.z - camera.z) / camera.zoom + size.h / 2 - 18
      const dd = (px - p.x) ** 2 + (py - p.y) ** 2
      if (dd < wD) { wD = dd; wBest = w }
    }
    if (wBest) { onPickWaypoint(wBest); return }

    let best: StructureHit | null = null
    let bestD = 22 * 22
    for (const s of structures) {
      const px = (s.x - camera.x) / camera.zoom + size.w / 2
      const py = (s.z - camera.z) / camera.zoom + size.h / 2
      const dd = (px - p.x) ** 2 + (py - p.y) ** 2
      if (dd < bestD) { bestD = dd; best = s }
    }
    if (best) { onPick(best); return }

    onPickEmpty(
      Math.round(camera.x + (p.x - size.w / 2) * camera.zoom),
      Math.round(camera.z + (p.y - size.h / 2) * camera.zoom),
    )
  }

  const onWheel = (e: React.WheelEvent) => {
    const p = local(e as unknown as React.PointerEvent)
    // trackpads report small deltas continuously; mice report large jumps
    const factor = Math.exp(e.deltaY * 0.0015)
    zoomAbout(factor, p.x, p.y)
  }

  return (
    <div className="map">
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      />
      <div className="zoom">
        <button type="button" onClick={() => zoomCentre(1 / ZOOM_STEP)}
                disabled={camera.zoom <= MIN_ZOOM} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => zoomCentre(ZOOM_STEP)}
                disabled={camera.zoom >= MAX_ZOOM} aria-label="Zoom out">−</button>
      </div>
      {pending > 0 && <div className="busy">{pending} tiles…</div>}
    </div>
  )
}
