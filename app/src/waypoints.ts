/* Custom named locations, saved per world.
 *
 * Keyed by edition and seed rather than version: a place you marked does not
 * stop existing because you updated the game. Stored in localStorage, which is
 * per-browser and can be unavailable (private windows, blocked site data), so
 * every access is guarded and failure just means no saved waypoints. */
export interface Waypoint {
  id: string
  name: string
  x: number
  z: number
}

const keyFor = (edition: string, seed: string) => `mmv:waypoints:${edition}:${seed}`

export function loadWaypoints(edition: string, seed: string): Waypoint[] {
  try {
    const raw = localStorage.getItem(keyFor(edition, seed))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (w): w is Waypoint =>
        w && typeof w.id === 'string' && typeof w.name === 'string' &&
        Number.isFinite(w.x) && Number.isFinite(w.z),
    )
  } catch {
    return []
  }
}

export function saveWaypoints(edition: string, seed: string, list: Waypoint[]) {
  try {
    localStorage.setItem(keyFor(edition, seed), JSON.stringify(list))
  } catch {
    /* storage unavailable or full; the list still works for this session */
  }
}

export function newWaypoint(name: string, x: number, z: number): Waypoint {
  return { id: `${x}:${z}:${name}`, name, x, z }
}
