/* Emscripten emits the .mjs glue with no types of its own, and it is a build
 * artefact so nothing can be checked in beside it. The real shape is asserted
 * by the WasmModule interface in worker.ts. */
declare module '*.mjs' {
  const factory: (opts?: Record<string, unknown>) => Promise<unknown>
  export default factory
}
