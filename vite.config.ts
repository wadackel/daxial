import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { configDefaults, defineConfig } from 'vitest/config'

// `dev.html` adds the hardware bridge connector. Only `index.html` is a build
// entry, so nothing under `dev/` can reach a production bundle.
export default defineConfig({
  base: process.env.BASE_PATH ?? '/',
  plugins: [react(), tailwindcss()],
  test: {
    exclude: [...configDefaults.exclude, 'test/device/**'],
    setupFiles: ['test/fast-check-seed.ts'],
  },
})
