import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  root: 'app',
  // The .wasm files are emitted by `make -C engine wasm`, not by npm.
  assetsInclude: ['**/*.wasm'],
  build: { outDir: '../dist', emptyOutDir: true },
  worker: { format: 'es' },
})
