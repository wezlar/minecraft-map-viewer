/* 3D terrain view.
 *
 * Works like the flat map: the world is drawn as a grid of tiles loaded around
 * wherever you are looking, so you can pan and zoom without running out of
 * ground. Left-drag pans, right-drag orbits, wheel zooms.
 *
 * Raw WebGL2 rather than a scene library -- it is a set of regular grids with
 * one shader, and it has to run on phones. Heights go to the GPU unscaled and
 * the vertical exaggeration is applied in the vertex shader, so moving the
 * slider costs nothing and the meshes never need rebuilding. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Engine } from '../engine/client'
import { lookAt, multiply, perspective } from './mat4'

const SEA = 63
const N = 128                 // samples per tile side
const STEP = 4                // blocks per sample (mapApproxHeight is 1:4)
const TILE = N * STEP         // 512 blocks
const MIN_DIST = 220
const MAX_DIST = 3000       // beyond this the loaded ring stops filling the view
const MAX_TILES = 170       // must exceed a full ring (11x11) or loading thrashes against eviction
const DEFAULT_DIST = 2300   // far enough to read the landscape, not stand in it

export interface Landmark { x: number; z: number; color: [number, number, number] }

interface TileData {
  heights: Float32Array
  colors: Uint8Array
  n: number
  originX: number
  originZ: number
  step: number
}

interface Tile {
  tx: number
  tz: number
  data: TileData | null
  vao: WebGLVertexArrayObject | null
  buffers: WebGLBuffer[]
  count: number
  pending: boolean
}

const VERT = `#version 300 es
in vec3 aPos;        // y carries the raw surface height
in vec2 aGrad;       // height gradient, for the normal
in vec3 aColor;
uniform mat4 uMVP;
uniform vec3 uOffset;
uniform float uEx;
out vec3 vNormal;
out vec3 vColor;
void main() {
  vColor = aColor;
  vNormal = normalize(vec3(-aGrad.x * uEx, 2.0 * ${STEP}.0, -aGrad.y * uEx));
  vec3 p = vec3(aPos.x, aPos.y * uEx, aPos.z) + uOffset;
  gl_Position = uMVP * vec4(p, 1.0);
}`

const FRAG = `#version 300 es
precision highp float;
in vec3 vNormal;
in vec3 vColor;
uniform vec3 uLight;
out vec4 outColor;
void main() {
  vec3 n = normalize(vNormal);
  float d = max(dot(n, normalize(uLight)), 0.0);
  float sky = 0.5 + 0.5 * n.y;
  outColor = vec4(vColor * (0.34 + 0.62 * d + 0.12 * sky), 1.0);
}`

const PIN_VERT = `#version 300 es
in vec3 aPos;
in vec3 aColor;
uniform mat4 uMVP;
uniform float uEx;
out vec3 vColor;
void main() {
  vColor = aColor;
  gl_Position = uMVP * vec4(aPos.x, aPos.y * uEx, aPos.z, 1.0);
  gl_PointSize = 8.0;
}`

const PIN_FRAG = `#version 300 es
precision highp float;
in vec3 vColor;
out vec4 outColor;
void main() { outColor = vec4(vColor, 1.0); }`

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type)!
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(sh) ?? 'shader compile failed')
  }
  return sh
}

function link(gl: WebGL2RenderingContext, v: string, f: string) {
  const p = gl.createProgram()!
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, v))
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, f))
  gl.linkProgram(p)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(p) ?? 'shader link failed')
  }
  return p
}

/* Vertices are placed relative to the tile's own corner; the draw call shifts
 * them into place. Indices are shared by every tile, so they are built once.
 *
 * The grid is N+1 samples wide and every one of the N quads is used, including
 * the last -- that final column and row are the overlap with the neighbouring
 * tile. Stopping a quad short leaves a 4-block gap at every tile edge, which
 * shows up as dark seams ruled across the landscape. */
const INDICES = (() => {
  const idx = new Uint32Array(N * N * 6)
  let k = 0
  for (let iz = 0; iz < N; iz++) {
    for (let ix = 0; ix < N; ix++) {
      const a = iz * (N + 1) + ix, b = a + 1, c = a + (N + 1), e = c + 1
      idx[k++] = a; idx[k++] = c; idx[k++] = b
      idx[k++] = b; idx[k++] = c; idx[k++] = e
    }
  }
  return idx
})()

function buildTileMesh(d: TileData) {
  const w = d.n                      // n = N + 1, edges overlap the neighbour
  const positions = new Float32Array(w * w * 3)
  const grads = new Float32Array(w * w * 2)
  const cols = new Float32Array(w * w * 3)
  const h = (ix: number, iz: number) => {
    const x = Math.min(w - 1, Math.max(0, ix))
    const z = Math.min(w - 1, Math.max(0, iz))
    return Math.max(d.heights[z * w + x], SEA)   // flatten ocean floor to sea level
  }
  for (let iz = 0; iz < w; iz++) {
    for (let ix = 0; ix < w; ix++) {
      const i = iz * w + ix
      positions[i * 3] = ix * STEP
      positions[i * 3 + 1] = h(ix, iz)
      positions[i * 3 + 2] = iz * STEP
      grads[i * 2] = h(ix + 1, iz) - h(ix - 1, iz)
      grads[i * 2 + 1] = h(ix, iz + 1) - h(ix, iz - 1)
      cols[i * 3] = d.colors[i * 3] / 255
      cols[i * 3 + 1] = d.colors[i * 3 + 1] / 255
      cols[i * 3 + 2] = d.colors[i * 3 + 2] / 255
    }
  }
  return { positions, grads, cols }
}

interface Props {
  engine: Engine | null
  centre: { x: number; z: number }
  landmarks: Landmark[]
  onExit: () => void
  onCentreChange: (x: number, z: number) => void
}

export function Terrain3D({ engine, centre, landmarks, onExit, onCentreChange }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const glRef = useRef<WebGL2RenderingContext | null>(null)
  const progs = useRef<{ terrain: WebGLProgram; pin: WebGLProgram } | null>(null)
  const tiles = useRef(new Map<string, Tile>())
  const pinGpu = useRef<{ vao: WebGLVertexArrayObject; buffers: WebGLBuffer[]; count: number } | null>(null)

  const [error, setError] = useState<string | null>(null)
  const [exaggeration, setExaggeration] = useState(3)
  const [version, setVersion] = useState(0)
  const [pending, setPending] = useState(0)
  const [view, setView] = useState({ x: centre.x, z: centre.z })

  // 45 degrees, looking north-west, as a readable default
  const cam = useRef({ yaw: -0.6, pitch: Math.PI / 4, dist: DEFAULT_DIST })
  const drag = useRef<{ x: number; y: number; mode: 'pan' | 'orbit'; a: number; b: number } | null>(null)
  const frame = useRef(0)
  const generation = useRef(0)

  const key = (tx: number, tz: number) => `${tx}/${tz}`

  // external navigation: Go to, Go to spawn, a saved location
  useEffect(() => { setView({ x: centre.x, z: centre.z }) }, [centre.x, centre.z])

  const redraw = useCallback(() => {
    if (frame.current) return
    frame.current = requestAnimationFrame(() => { frame.current = 0; setVersion(v => v + 1) })
  }, [])

  /** How far out to load, in tiles. More ground is visible when zoomed out. */
  const radius = () => Math.min(5, Math.max(1, Math.ceil(cam.current.dist / TILE)))

  // --- load tiles around the view ------------------------------------------
  useEffect(() => {
    const gl = glRef.current
    if (!engine || !gl) return
    const r = radius()
    const cx = Math.floor(view.x / TILE)
    const cz = Math.floor(view.z / TILE)

    const wanted: { tx: number; tz: number; d: number }[] = []
    for (let tz = cz - r; tz <= cz + r; tz++) {
      for (let tx = cx - r; tx <= cx + r; tx++) {
        if (tiles.current.has(key(tx, tz))) continue
        wanted.push({ tx, tz, d: (tx - cx) ** 2 + (tz - cz) ** 2 })
      }
    }
    if (wanted.length) {
      wanted.sort((a, b) => a.d - b.d)
      engine.dropQueued()
      const myGen = generation.current
      for (const { tx, tz } of wanted) {
        const k = key(tx, tz)
        tiles.current.set(k, { tx, tz, data: null, vao: null, buffers: [], count: 0, pending: true })
        setPending(n => n + 1)
        engine
          // one extra sample on each far edge so neighbouring tiles share it
          .terrain(tx * N, tz * N, N + 1)
          .then(data => {
            if (myGen !== generation.current) return
            const t = tiles.current.get(k)
            if (!t || !t.pending) return
            t.data = data as TileData
            t.pending = false
            setVersion(v => v + 1)
          })
          .catch(err => {
            if (tiles.current.get(k)?.pending) tiles.current.delete(k)
            if (err?.message !== 'superseded') console.error('terrain tile failed', k, err)
          })
          .finally(() => setPending(n => n - 1))
      }
    }

    // drop tiles far behind us
    if (tiles.current.size > MAX_TILES) {
      const scored = [...tiles.current.values()]
        .filter(t => !t.pending)
        .map(t => ({ t, d: (t.tx - cx) ** 2 + (t.tz - cz) ** 2 }))
        .sort((a, b) => b.d - a.d)
      for (const { t } of scored.slice(0, tiles.current.size - MAX_TILES)) {
        t.buffers.forEach(b => gl.deleteBuffer(b))
        if (t.vao) gl.deleteVertexArray(t.vao)
        tiles.current.delete(key(t.tx, t.tz))
      }
    }
  }, [engine, view, version])

  // --- pins -----------------------------------------------------------------
  const pinData = useMemo(() => {
    const pos: number[] = []
    const col: number[] = []
    for (const m of landmarks) {
      const tx = Math.floor(m.x / TILE)
      const tz = Math.floor(m.z / TILE)
      const t = tiles.current.get(key(tx, tz))
      if (!t?.data) continue
      const w = t.data.n
      const ix = Math.min(w - 1, Math.max(0, Math.round((m.x - t.data.originX) / STEP)))
      const iz = Math.min(w - 1, Math.max(0, Math.round((m.z - t.data.originZ) / STEP)))
      const base = Math.max(t.data.heights[iz * w + ix], SEA)
      const c = [m.color[0] / 255, m.color[1] / 255, m.color[2] / 255]
      pos.push(m.x, base, m.z, m.x, base + 22, m.z)
      col.push(...c, ...c)
    }
    return { positions: new Float32Array(pos), colors: new Float32Array(col), count: pos.length / 3 }
  }, [landmarks, version])

  // --- draw -----------------------------------------------------------------
  useEffect(() => {
    const cv = canvasRef.current
    if (!cv) return
    let gl = glRef.current
    if (!gl) {
      gl = cv.getContext('webgl2', { antialias: true })
      if (!gl) { setError('WebGL2 is not available in this browser'); return }
      glRef.current = gl
      try {
        progs.current = { terrain: link(gl, VERT, FRAG), pin: link(gl, PIN_VERT, PIN_FRAG) }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'shader error')
        return
      }
      setVersion(v => v + 1)   // context is ready; tiles can load now
    }
    const p = progs.current
    if (!p) return

    // upload any tile whose data arrived since the last frame
    for (const t of tiles.current.values()) {
      if (!t.data || t.vao) continue
      const mesh = buildTileMesh(t.data)
      const vao = gl.createVertexArray()!
      gl.bindVertexArray(vao)
      const attach = (name: string, src: Float32Array, size: number) => {
        const loc = gl!.getAttribLocation(p.terrain, name)
        if (loc < 0) return
        const buf = gl!.createBuffer()!
        t.buffers.push(buf)
        gl!.bindBuffer(gl!.ARRAY_BUFFER, buf)
        gl!.bufferData(gl!.ARRAY_BUFFER, src, gl!.STATIC_DRAW)
        gl!.enableVertexAttribArray(loc)
        gl!.vertexAttribPointer(loc, size, gl!.FLOAT, false, 0, 0)
      }
      attach('aPos', mesh.positions, 3)
      attach('aGrad', mesh.grads, 2)
      attach('aColor', mesh.cols, 3)
      const ibo = gl.createBuffer()!
      t.buffers.push(ibo)
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, INDICES, gl.STATIC_DRAW)
      gl.bindVertexArray(null)
      t.vao = vao
      t.count = INDICES.length
    }

    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr)
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h }
    gl.viewport(0, 0, cv.width, cv.height)

    const { yaw, pitch, dist } = cam.current
    const eye = [
      Math.sin(yaw) * Math.cos(pitch) * dist,
      Math.sin(pitch) * dist + SEA * exaggeration,
      Math.cos(yaw) * Math.cos(pitch) * dist,
    ]
    const proj = perspective(Math.PI / 4, cv.width / cv.height, 8, TILE * 24)
    const mvp = multiply(proj, lookAt(eye, [0, SEA * exaggeration, 0], [0, 1, 0]))

    gl.enable(gl.DEPTH_TEST)
    gl.clearColor(0.05, 0.07, 0.09, 1)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)

    gl.useProgram(p.terrain)
    gl.uniformMatrix4fv(gl.getUniformLocation(p.terrain, 'uMVP'), false, mvp)
    gl.uniform1f(gl.getUniformLocation(p.terrain, 'uEx'), exaggeration)
    gl.uniform3f(gl.getUniformLocation(p.terrain, 'uLight'), -0.55, 0.72, -0.42)
    const offLoc = gl.getUniformLocation(p.terrain, 'uOffset')
    for (const t of tiles.current.values()) {
      if (!t.vao) continue
      gl.bindVertexArray(t.vao)
      gl.uniform3f(offLoc, t.tx * TILE - view.x, 0, t.tz * TILE - view.z)
      gl.drawElements(gl.TRIANGLES, t.count, gl.UNSIGNED_INT, 0)
    }

    if (pinData.count) {
      if (pinGpu.current) {
        pinGpu.current.buffers.forEach(b => gl!.deleteBuffer(b))
        gl.deleteVertexArray(pinGpu.current.vao)
      }
      // pins are given in world coordinates, shifted to the view here
      const shifted = new Float32Array(pinData.positions)
      for (let i = 0; i < shifted.length; i += 3) {
        shifted[i] -= view.x
        shifted[i + 2] -= view.z
      }
      const vao = gl.createVertexArray()!
      gl.bindVertexArray(vao)
      const buffers: WebGLBuffer[] = []
      const put = (name: string, src: Float32Array, size: number) => {
        const loc = gl!.getAttribLocation(p.pin, name)
        if (loc < 0) return
        const b = gl!.createBuffer()!
        buffers.push(b)
        gl!.bindBuffer(gl!.ARRAY_BUFFER, b)
        gl!.bufferData(gl!.ARRAY_BUFFER, src, gl!.STATIC_DRAW)
        gl!.enableVertexAttribArray(loc)
        gl!.vertexAttribPointer(loc, size, gl!.FLOAT, false, 0, 0)
      }
      put('aPos', shifted, 3)
      put('aColor', pinData.colors, 3)
      gl.useProgram(p.pin)
      gl.uniformMatrix4fv(gl.getUniformLocation(p.pin, 'uMVP'), false, mvp)
      gl.uniform1f(gl.getUniformLocation(p.pin, 'uEx'), exaggeration)
      gl.drawArrays(gl.LINES, 0, pinData.count)
      gl.drawArrays(gl.POINTS, 0, pinData.count)
      pinGpu.current = { vao, buffers, count: pinData.count }
    }
    gl.bindVertexArray(null)
  }, [version, view, exaggeration, pinData])

  useEffect(() => {
    const onResize = () => redraw()
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [redraw])

  // let the flat map follow where we have moved to
  useEffect(() => {
    const t = setTimeout(() => onCentreChange(Math.round(view.x), Math.round(view.z)), 350)
    return () => clearTimeout(t)
  }, [view, onCentreChange])

  // keyboard flight
  useEffect(() => {
    const held = new Set<string>()
    const id = setInterval(() => {
      if (!held.size) return
      const { yaw, dist } = cam.current
      const speed = Math.max(5, dist / 45)
      let fwd = 0, side = 0
      if (held.has('w') || held.has('arrowup')) fwd += 1
      if (held.has('s') || held.has('arrowdown')) fwd -= 1
      if (held.has('a') || held.has('arrowleft')) side -= 1
      if (held.has('d') || held.has('arrowright')) side += 1
      if (!fwd && !side) return
      setView(v => ({
        x: v.x + (Math.sin(yaw) * -fwd + Math.cos(yaw) * side) * speed,
        z: v.z + (Math.cos(yaw) * -fwd - Math.sin(yaw) * side) * speed,
      }))
    }, 33)
    const down = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase()
      if ('wasd'.includes(k) || k.startsWith('arrow')) { held.add(k); e.preventDefault() }
    }
    const up = (e: KeyboardEvent) => held.delete(e.key.toLowerCase())
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      clearInterval(id)
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  // release everything on the way out
  useEffect(() => () => {
    const gl = glRef.current
    if (!gl) return
    generation.current++
    tiles.current.forEach(t => {
      t.buffers.forEach(b => gl.deleteBuffer(b))
      if (t.vao) gl.deleteVertexArray(t.vao)
    })
    tiles.current.clear()
    if (pinGpu.current) {
      pinGpu.current.buffers.forEach(b => gl.deleteBuffer(b))
      gl.deleteVertexArray(pinGpu.current.vao)
    }
    if (progs.current) {
      gl.deleteProgram(progs.current.terrain)
      gl.deleteProgram(progs.current.pin)
    }
  }, [])

  const perPixel = () => {
    const cv = canvasRef.current
    return cv ? (2 * cam.current.dist * Math.tan(Math.PI / 8)) / cv.clientHeight : 1
  }

  return (
    <div className="view3d">
      <canvas
        ref={canvasRef}
        onContextMenu={e => e.preventDefault()}
        onPointerDown={e => {
          ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
          const orbit = e.button === 2 || e.shiftKey
          drag.current = {
            x: e.clientX, y: e.clientY,
            mode: orbit ? 'orbit' : 'pan',
            a: orbit ? cam.current.yaw : view.x,
            b: orbit ? cam.current.pitch : view.z,
          }
        }}
        onPointerMove={e => {
          const d = drag.current
          if (!d) return
          if (d.mode === 'orbit') {
            cam.current.yaw = d.a + (e.clientX - d.x) * 0.006
            cam.current.pitch = Math.min(1.45, Math.max(0.12, d.b + (e.clientY - d.y) * 0.005))
            redraw()
            return
          }
          // drag the ground itself, in whatever direction the camera faces
          const k = perPixel()
          const dx = -(e.clientX - d.x) * k
          const dy = -(e.clientY - d.y) * k
          const { yaw } = cam.current
          setView({
            x: d.a + Math.cos(yaw) * dx + Math.sin(yaw) * dy,
            z: d.b - Math.sin(yaw) * dx + Math.cos(yaw) * dy,
          })
        }}
        onPointerUp={() => { drag.current = null }}
        onPointerCancel={() => { drag.current = null }}
        onWheel={e => {
          cam.current.dist = Math.min(MAX_DIST, Math.max(MIN_DIST,
            cam.current.dist * Math.exp(e.deltaY * 0.0012)))
          redraw()
        }}
      />

      <div className="v3d-bar">
        <button type="button" onClick={onExit}>← Flat map</button>
        <label>
          Height ×{exaggeration}
          <input
            type="range" min={1} max={8} step={1}
            value={exaggeration}
            onChange={e => setExaggeration(Number(e.target.value))}
          />
        </label>
        <button
          type="button"
          onClick={() => { cam.current = { yaw: -0.6, pitch: Math.PI / 4, dist: DEFAULT_DIST }; redraw() }}
        >
          Reset angle
        </button>
        <span className="v3d-pos">X {Math.round(view.x)}  Z {Math.round(view.z)}</span>
        <span className="v3d-hint">
          {pending > 0 ? `${pending} tiles…` : 'drag to move · right-drag to rotate · scroll to zoom'}
        </span>
      </div>

      {error && <div className="v3d-error">{error}</div>}
    </div>
  )
}
