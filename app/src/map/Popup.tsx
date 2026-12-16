/* Detail popup anchored over the map.
 *
 * Shows everything known about a point: what it is, exactly where, the biome
 * and surface height there, the chunk it falls in, and how to reach it. */
import { useEffect, useRef, useState } from 'react'
import { iconFor } from './icons'
import { bearing, compass, distance, toNether } from '../nav'

export interface PopupPoint {
  kind: 'structure' | 'waypoint' | 'draft'
  name: string          // structure type, or waypoint name
  x: number
  z: number
  id?: string
}

interface Props {
  point: PopupPoint
  screen: { x: number; y: number }
  bounds: { w: number; h: number }
  spawn: { x: number; z: number } | null
  detail: { biome: string; y: number } | null
  onClose: () => void
  onCentre: () => void
  onSave?: (name: string) => void
  onDelete?: () => void
}

const pretty = (s: string) => s.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase())

export function Popup({ point, screen, bounds, spawn, detail, onClose, onCentre, onSave, onDelete }: Props) {
  const [name, setName] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (point.kind === 'draft') inputRef.current?.focus()
  }, [point.kind, point.x, point.z])

  const nether = toNether(point.x, point.z)
  const chunk = { x: point.x >> 4, z: point.z >> 4 }
  const icon = point.kind === 'structure' ? iconFor(point.name) : null
  const deg = spawn ? bearing(spawn.x, spawn.z, point.x, point.z) : null
  const dist = spawn ? Math.round(distance(spawn.x, spawn.z, point.x, point.z)) : null

  /* Keep the popup inside the map area. If it would overflow the right edge,
   * flip it to the other side of the point rather than letting it slide. */
  const W = 250, H = 250, PAD = 10
  const flip = screen.x + W + PAD > bounds.w
  const style: React.CSSProperties = {
    left: Math.max(PAD, Math.min(flip ? screen.x - W - 36 : screen.x, bounds.w - W - PAD)),
    top: Math.max(PAD, Math.min(screen.y, Math.max(PAD, bounds.h - H))),
  }

  return (
    <div className="popup" style={style} onPointerDown={e => e.stopPropagation()}>
      <div className="popup-head">
        {icon
          ? <span className="pip" style={{ background: icon.color }}>{icon.glyph}</span>
          : <span className="pip" style={{ background: point.kind === 'draft' ? '#8b949e' : '#5ad1a0' }}>⚑</span>}
        <strong>
          {point.kind === 'structure' ? icon?.label ?? pretty(point.name)
            : point.kind === 'draft' ? 'New location'
            : point.name}
        </strong>
        <button type="button" className="close" onClick={onClose} aria-label="Close">×</button>
      </div>

      {point.kind === 'draft' && onSave && (
        <form
          className="name-row"
          onSubmit={e => { e.preventDefault(); if (name.trim()) onSave(name.trim()) }}
        >
          <input
            ref={inputRef}
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="Name this place"
            maxLength={40}
          />
          <button type="submit" disabled={!name.trim()}>Save</button>
        </form>
      )}

      <dl className="facts">
        <dt>Position</dt>
        <dd>
          <code onClick={() => navigator.clipboard?.writeText(`${point.x} ~ ${point.z}`)}>
            {point.x}, {point.z}
          </code>
        </dd>

        <dt>Biome</dt>
        <dd>{detail ? pretty(detail.biome) : '…'}</dd>

        <dt>Surface</dt>
        <dd>{detail ? `y ≈ ${detail.y}` : '…'}</dd>

        <dt>Chunk</dt>
        <dd>{chunk.x}, {chunk.z}</dd>

        <dt>Nether</dt>
        <dd>{nether.x}, {nether.z}</dd>

        {spawn && deg !== null && dist !== null && (
          <>
            <dt>From spawn</dt>
            <dd>{dist.toLocaleString()} blocks, {Math.round(deg)}° {compass(deg)}</dd>
          </>
        )}
      </dl>

      <div className="popup-actions">
        <button type="button" onClick={onCentre}>Centre</button>
        {onDelete && <button type="button" className="danger" onClick={onDelete}>Delete</button>}
      </div>
    </div>
  )
}
