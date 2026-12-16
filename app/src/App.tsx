import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Engine, parseSeed } from './engine/client'
import type { Edition, EngineTables, StructureHit } from './engine/types'
import { MapView, type Camera } from './map/MapView'
import { bearing, compass, distance, travelAdvice } from './nav'
import { iconFor } from './map/icons'
import { Popup, type PopupPoint } from './map/Popup'
import { Terrain3D } from './map/Terrain3D'
import { loadWaypoints, newWaypoint, saveWaypoints, type Waypoint } from './waypoints'

/* Landmarks worth navigating to. Ruined portals, geodes and buried treasure
 * are far too dense to show by default -- they bury the map in markers. */
const DEFAULT_FILTERS = [
  'village', 'pillager_outpost', 'shipwreck', 'monument', 'mansion', 'ancient_city',
]

const pretty = (s: string) => s.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())

/** Zoom reads as blocks-per-pixel one way and pixels-per-block the other. */
function formatZoom(zoom: number): string {
  return zoom >= 1
    ? `1 px = ${zoom < 10 ? zoom.toFixed(1).replace(/\.0$/, '') : Math.round(zoom)} blocks`
    : `${(1 / zoom).toFixed(1).replace(/\.0$/, '')} px = 1 block`
}

/* What to open on. The engine usually supports versions ahead of what people
 * are actually playing. */
const PREFERRED_VERSION: Record<Edition, string> = { bedrock: '26.40', java: '26.2' }

export default function App() {
  const [edition, setEdition] = useState<Edition>('bedrock')
  const [tables, setTables] = useState<EngineTables | null>(null)
  const [mc, setMc] = useState<number | null>(null)
  const [seedText, setSeedText] = useState('-3467306544698413464')
  const [camera, setCamera] = useState<Camera>({ x: 0, z: 0, zoom: 4 })
  const [filters, setFilters] = useState<Set<string>>(new Set(DEFAULT_FILTERS))
  const [hits, setHits] = useState<StructureHit[]>([])
  const [spawn, setSpawn] = useState<{ x: number; z: number } | null>(null)
  const [hover, setHover] = useState({ x: 0, z: 0 })
  const [hoverBiome, setHoverBiome] = useState<string | null>(null)
  const [picked, setPicked] = useState<StructureHit | null>(null)
  const [bounds, setBounds] = useState<[number, number, number, number] | null>(null)
  const [showSpawn, setShowSpawn] = useState(true)
  const [goX, setGoX] = useState('')
  const [goZ, setGoZ] = useState('')
  const [target, setTarget] = useState<{ x: number; z: number } | null>(null)
  const [waypoints, setWaypoints] = useState<Waypoint[]>([])
  const [popup, setPopup] = useState<PopupPoint | null>(null)
  const [detail, setDetail] = useState<{ biome: string; y: number } | null>(null)
  const [mapSize, setMapSize] = useState({ w: 0, h: 0 })
  const [view3d, setView3d] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const engineRef = useRef<Engine | null>(null)
  const [, force] = useState(0)

  // tables are generated per edition by `make -C engine tables`
  useEffect(() => {
    let live = true
    setTables(null)
    import(`./engine/gen/${edition}.json`)
      .then(m => {
        if (!live) return
        const t = m.default as EngineTables
        setTables(t)
        // open on the version being played, not merely the newest the engine knows
        const preferred = t.versions.find(v => v.name === PREFERRED_VERSION[t.edition])
        setMc(preferred?.id ?? t.newest)
      })
      .catch(e => setError(`could not load ${edition} tables: ${e.message}`))
    return () => { live = false }
  }, [edition])

  // (re)open the world whenever edition, version or seed changes
  useEffect(() => {
    if (!tables || mc == null) return
    let live = true
    const engine = new Engine()
    engineRef.current = engine
    force(n => n + 1)
    setError(null)
    engine
      .open({ edition, mc, seed: parseSeed(seedText), dim: 0 }, tables)
      .then(() => engine.spawn())
      .then(s => { if (live) { setSpawn(s); setCamera(c => ({ ...c, x: s.x, z: s.z })) } })
      .catch(e => { if (live) setError(e.message) })
    return () => { live = false; engine.terminate() }
  }, [tables, mc, seedText, edition])

  // structures for the visible area, refreshed when the view settles
  const names = useMemo(() => [...filters], [filters])
  useEffect(() => {
    const engine = engineRef.current
    if (!engine || !bounds) return
    const [x0, z0, x1, z1] = bounds
    const t = setTimeout(() => {
      engine.structures(names, x0, z0, x1, z1).then(setHits).catch(() => {})
    }, 150)
    return () => clearTimeout(t)
  }, [names, bounds, tables, mc, seedText])

  const onBounds = useCallback((x0: number, z0: number, x1: number, z1: number) => {
    setBounds(prev =>
      prev && prev[0] === x0 && prev[1] === z0 && prev[2] === x1 && prev[3] === z1
        ? prev : [x0, z0, x1, z1])
  }, [])

  useEffect(() => {
    setWaypoints(loadWaypoints(edition, seedText.trim()))
    setPopup(null)
  }, [edition, seedText])

  useEffect(() => {
    if (waypoints.length) saveWaypoints(edition, seedText.trim(), waypoints)
  }, [waypoints, edition, seedText])

  // biome + surface height for whatever the popup is showing
  useEffect(() => {
    const engine = engineRef.current
    if (!popup || !engine) { setDetail(null); return }
    let live = true
    setDetail(null)
    engine.probe(popup.x, popup.z).then(d => { if (live) setDetail(d) }).catch(() => {})
    return () => { live = false }
  }, [popup, tables, mc, seedText])

  /* Biome under the cursor. Debounced: pointermove fires far faster than a
   * probe completes, and these queue behind tile work. */
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) { setHoverBiome(null); return }
    let live = true
    const t = setTimeout(() => {
      engine.probe(hover.x, hover.z)
        .then(d => { if (live) setHoverBiome(d.biome) })
        .catch(() => {})
    }, 90)
    return () => { live = false; clearTimeout(t) }
  }, [hover.x, hover.z, tables, mc, seedText])

  const goTo = useCallback((x: number, z: number) => {
    setCamera(c => ({ ...c, x, z }))
  }, [])

  const toggle = useCallback((name: string) => {
    setFilters(prev => {
      const next = new Set(prev)
      next.has(name) ? next.delete(name) : next.add(name)
      return next
    })
  }, [])

  const available = useMemo(
    () => (tables?.structures ?? []).filter(s => s.availableInNewest && s.dim === 0),
    [tables],
  )

  /* Everything worth seeing from the air: spawn, saved places, the go-to
   * marker and whatever structures are filtered on. */
  const landmarks = useMemo(() => {
    const hex = (h: string): [number, number, number] => {
      const n = parseInt(h.slice(1), 16)
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
    }
    const out: { x: number; z: number; color: [number, number, number] }[] = []
    if (spawn && showSpawn) out.push({ x: spawn.x, z: spawn.z, color: hex('#ffd166') })
    if (target) out.push({ x: target.x, z: target.z, color: hex('#ff3d9a') })
    for (const w of waypoints) out.push({ x: w.x, z: w.z, color: hex('#5ad1a0') })
    for (const h of hits.slice(0, 200)) out.push({ x: h.x, z: h.z, color: hex(iconFor(h.name).color) })
    return out
  }, [spawn, showSpawn, target, waypoints, hits])

  const nav = picked && spawn
    ? {
        deg: bearing(spawn.x, spawn.z, picked.x, picked.z),
        dist: Math.round(distance(spawn.x, spawn.z, picked.x, picked.z)),
        travel: travelAdvice(spawn.x, spawn.z, picked.x, picked.z),
      }
    : null

  return (
    <div className="app">
      <aside className="panel">
        <h1>Seed Map</h1>

        <label>Edition
          <select value={edition} onChange={e => setEdition(e.target.value as Edition)}>
            <option value="bedrock">Bedrock</option>
            <option value="java">Java</option>
          </select>
        </label>

        <label>Version
          <select value={mc ?? ''} onChange={e => setMc(Number(e.target.value))}>
            {(tables?.versions ?? []).slice().reverse().map(v => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
          </select>
        </label>

        <label>Seed
          <input value={seedText} onChange={e => setSeedText(e.target.value)} placeholder="number or text" />
        </label>

        {error && <p className="error">{error}</p>}

        <h2>Go to</h2>
        <form
          className="goto"
          onSubmit={e => {
            e.preventDefault()
            const x = Number(goX), z = Number(goZ)
            if (goX.trim() === '' || goZ.trim() === '') return
            if (Number.isFinite(x) && Number.isFinite(z)) { setTarget({ x, z }); goTo(x, z) }
          }}
        >
          <input value={goX} onChange={e => setGoX(e.target.value)} placeholder="X" inputMode="numeric" />
          <input value={goZ} onChange={e => setGoZ(e.target.value)} placeholder="Z" inputMode="numeric" />
          <button type="submit">Go</button>
        </form>
        <div className="row">
          <button type="button" onClick={() => spawn && goTo(spawn.x, spawn.z)} disabled={!spawn}>
            Go to spawn{spawn ? ` (${spawn.x}, ${spawn.z})` : ''}
          </button>
        </div>
        <label className="check">
          <input type="checkbox" checked={showSpawn} onChange={e => setShowSpawn(e.target.checked)} />
          Show spawn point
        </label>
        <div className="row">
          <button type="button" onClick={() => setView3d(v => !v)}>
            {view3d ? 'Flat map' : '3D terrain here'}
          </button>
        </div>

        {target && (
          <div className="target">
            <div className="row spread">
              <strong>Marker</strong>
              <button type="button" className="link" onClick={() => setTarget(null)}>Clear</button>
            </div>
            <code onClick={() => navigator.clipboard?.writeText(`${target.x} ~ ${target.z}`)}>
              X: {target.x}  Z: {target.z}
            </code>
            {spawn && (() => {
              const deg = bearing(spawn.x, spawn.z, target.x, target.z)
              const dist = Math.round(distance(spawn.x, spawn.z, target.x, target.z))
              const t = travelAdvice(spawn.x, spawn.z, target.x, target.z)
              return (
                <>
                  <p>{Math.round(deg)}° {compass(deg)} — {dist.toLocaleString()} blocks from spawn</p>
                  {t.worthIt && (
                    <p className="hint">
                      Nether: {t.netherEquivalent.toLocaleString()} blocks
                      (portal at {t.netherFrom.x}, {t.netherFrom.z}
                      {' → '}{t.netherTo.x}, {t.netherTo.z})
                    </p>
                  )}
                </>
              )
            })()}
            <div className="row">
              <button type="button" onClick={() => goTo(target.x, target.z)}>Centre on marker</button>
            </div>
          </div>
        )}

        {waypoints.length > 0 && (
          <>
            <h2>My locations</h2>
            <div className="waypoints">
              {waypoints.map(w => (
                <button
                  key={w.id}
                  type="button"
                  className="waypoint"
                  onClick={() => {
                    goTo(w.x, w.z)
                    setPopup({ kind: 'waypoint', name: w.name, x: w.x, z: w.z, id: w.id })
                  }}
                >
                  <span className="pip" style={{ background: '#5ad1a0' }}>⚑</span>
                  <span className="wp-name">{w.name}</span>
                  <span className="wp-pos">{w.x}, {w.z}</span>
                </button>
              ))}
            </div>
          </>
        )}

        <h2>Show</h2>
        <div className="filters">
          {available.map(s => (
            <label key={s.name} className="check">
              <input type="checkbox" checked={filters.has(s.name)} onChange={() => toggle(s.name)} />
              <span className="pip" style={{ background: iconFor(s.name).color }}>
                {iconFor(s.name).glyph}
              </span>
              {iconFor(s.name).label}
            </label>
          ))}
        </div>

        {picked && nav && (
          <div className="picked">
            <h2>
              <span className="pip" style={{ background: iconFor(picked.name).color }}>
                {iconFor(picked.name).glyph}
              </span>
              {iconFor(picked.name).label}
            </h2>
            <code onClick={() => navigator.clipboard?.writeText(`${picked.x} ~ ${picked.z}`)}>
              X: {picked.x}  Z: {picked.z}
            </code>
            <p>{Math.round(nav.deg)}° {compass(nav.deg)} — {nav.dist.toLocaleString()} blocks from spawn</p>
            <div className="row">
              <button type="button" onClick={() => goTo(picked.x, picked.z)}>Centre on this</button>
            </div>
            {nav.travel.worthIt && (
              <p className="hint">
                Nether: {nav.travel.netherEquivalent.toLocaleString()} blocks
                (portal at {nav.travel.netherFrom.x}, {nav.travel.netherFrom.z}
                {' → '}{nav.travel.netherTo.x}, {nav.travel.netherTo.z})
              </p>
            )}
          </div>
        )}
      </aside>

      <main className="stage">
        {view3d ? (
          <Terrain3D
            engine={engineRef.current}
            centre={{ x: camera.x, z: camera.z }}
            landmarks={landmarks}
            onExit={() => setView3d(false)}
            onCentreChange={(x, z) => setCamera(c => (c.x === x && c.z === z ? c : { ...c, x, z }))}
          />
        ) : (
        <>
        <MapView
          engine={engineRef.current}
          camera={camera}
          onCamera={setCamera}
          structures={hits}
          picked={picked}
          spawn={spawn}
          showSpawn={showSpawn}
          target={target}
          onHover={(x, z) => setHover({ x, z })}
          onPick={hit => { setPicked(hit); setPopup({ kind: 'structure', name: hit.name, x: hit.x, z: hit.z }) }}
          onPickWaypoint={w => { setPicked(null); setPopup({ kind: 'waypoint', name: w.name, x: w.x, z: w.z, id: w.id }) }}
          onPickEmpty={(x, z) => { setPicked(null); setPopup({ kind: 'draft', name: '', x, z }) }}
          onSize={(w, h) => setMapSize(prev => (prev.w === w && prev.h === h ? prev : { w, h }))}
          waypoints={waypoints}
          draft={popup?.kind === 'draft' ? { x: popup.x, z: popup.z } : null}
          onBounds={onBounds}
        />
        {popup && (
          <Popup
            point={popup}
            screen={{
              x: (popup.x - camera.x) / camera.zoom + mapSize.w / 2 + 18,
              y: (popup.z - camera.z) / camera.zoom + mapSize.h / 2 - 40,
            }}
            bounds={mapSize}
            spawn={spawn}
            detail={detail}
            onClose={() => { setPopup(null); setPicked(null) }}
            onCentre={() => goTo(popup.x, popup.z)}
            onSave={popup.kind === 'draft'
              ? (name) => {
                  const w = newWaypoint(name, popup.x, popup.z)
                  setWaypoints(list => [...list, w])
                  setPopup({ kind: 'waypoint', name: w.name, x: w.x, z: w.z, id: w.id })
                }
              : undefined}
            onDelete={popup.kind === 'waypoint' && popup.id
              ? () => {
                  const id = popup.id
                  setWaypoints(list => {
                    const next = list.filter(w => w.id !== id)
                    saveWaypoints(edition, seedText.trim(), next)
                    return next
                  })
                  setPopup(null)
                }
              : undefined}
          />
        )}
        <div className="hud">
          <span>X {hover.x}  Z {hover.z}</span>
          <span className="biome">{hoverBiome ? pretty(hoverBiome) : '—'}</span>
          <span>{formatZoom(camera.zoom)}</span>
          <span>{hits.length} found{hits.length > 150 ? ' (nearest 150 shown)' : ''}</span>
        </div>
        </>
        )}
      </main>
    </div>
  )
}
