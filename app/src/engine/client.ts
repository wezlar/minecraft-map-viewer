/* Main-thread handle on a pool of engine workers.
 * Every worker holds its own WASM instance and the same seed, so any of them
 * can answer any request; work is handed to whichever is idle. */
import type { Edition, EngineTables, StructureHit } from './types'

interface Pending {
  resolve: (v: any) => void
  reject: (e: Error) => void
}

export interface WorldSpec {
  edition: Edition
  mc: number
  seed: bigint
  dim: number
}

export class Engine {
  private workers: Worker[] = []
  private pending = new Map<number, Pending>()
  private queue: (() => void)[] = []
  private busy = new Set<number>()
  private nextId = 1
  private batch = 0
  private ready: Promise<void> | null = null

  constructor(private size = Math.min(4, navigator.hardwareConcurrency || 2)) {}

  async open(spec: WorldSpec, tables: EngineTables) {
    this.terminate()
    this.workers = Array.from({ length: this.size }, () => {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      w.onmessage = (e) => this.receive(e)
      return w
    })
    const args = {
      edition: spec.edition, mc: spec.mc,
      seed: spec.seed.toString(), dim: spec.dim, tables,
    }
    this.ready = Promise.all(
      this.workers.map((_, i) => this.sendTo(i, 'init', args)),
    ).then(() => undefined)
    await this.ready
  }

  private receive(e: MessageEvent) {
    const { id, ok, result, error } = e.data
    const p = this.pending.get(id)
    if (!p) return
    this.pending.delete(id)
    ok ? p.resolve(result) : p.reject(new Error(error))
  }

  private sendTo(index: number, type: string, args: unknown): Promise<any> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.workers[index].postMessage({ id, type, args })
    })
  }

  /** Runs on the first free worker, queueing if all are occupied. */
  private run<T>(type: string, args: unknown): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const batch = this.batch
      const attempt = () => {
        // Work queued for a view the user has already left is thrown away
        // rather than generated: zooming sweeps through several scales and
        // each one queues a screenful of tiles nobody will see.
        if (batch !== this.batch) { reject(new Error('superseded')); return }
        const idx = this.workers.findIndex((_, i) => !this.busy.has(i))
        if (idx < 0) { this.queue.push(attempt); return }
        this.busy.add(idx)
        this.sendTo(idx, type, args)
          .then(resolve, reject)
          .finally(() => {
            this.busy.delete(idx)
            this.queue.shift()?.()
          })
      }
      attempt()
    })
  }

  /** Abandons queued work that has not started yet. In-flight work finishes. */
  dropQueued() {
    this.batch++
    const queued = this.queue
    this.queue = []
    queued.forEach(fn => fn())   // each rejects itself now the batch has moved on
  }

  async render(scale: number, x: number, z: number, width: number, height: number) {
    await this.ready
    return this.run<{ px: Uint8ClampedArray<ArrayBuffer>; width: number; height: number }>(
      'render', { scale, x, z, width, height })
  }

  async structures(names: string[], x0: number, z0: number, x1: number, z1: number) {
    await this.ready
    if (!names.length) return [] as StructureHit[]
    return this.run<StructureHit[]>('structures', { names, x0, z0, x1, z1 })
  }

  /** Biome and surface height at a block position. */
  async probe(x: number, z: number) {
    await this.ready
    return this.run<{ biome: string; y: number }>('probe', { x, z })
  }

  /** One 3D terrain tile. Origin is in 1:4 units; block = unit * 4. */
  async terrain(ox: number, oz: number, n: number) {
    await this.ready
    return this.run<{
      heights: Float32Array; colors: Uint8Array; n: number
      originX: number; originZ: number; step: number
    }>('terrain', { ox, oz, n })
  }

  async spawn() {
    await this.ready
    return this.run<{ x: number; z: number }>('spawn', {})
  }

  terminate() {
    this.workers.forEach(w => w.terminate())
    this.workers = []
    this.pending.clear()
    this.busy.clear()
    this.queue = []
    this.ready = null
  }
}

/** Minecraft accepts text seeds; Java hashes them the way String.hashCode does. */
export function parseSeed(input: string): bigint {
  const t = input.trim()
  if (t === '') return 0n
  if (/^-?\d+$/.test(t)) return BigInt.asIntN(64, BigInt(t))
  let h = 0
  for (let i = 0; i < t.length; i++) h = (Math.imul(31, h) + t.charCodeAt(i)) | 0
  return BigInt(h)
}
