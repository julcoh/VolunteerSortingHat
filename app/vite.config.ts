import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import os from 'node:os'
import path from 'node:path'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Keep the dev dependency cache outside the project tree. This repo lives in
  // a synced folder (Dropbox), and the sync client holds file handles inside
  // node_modules/.vite while Vite is trying to swap the directory - which fails
  // with EBUSY and leaves the dev server serving stale modules.
  cacheDir: path.join(os.tmpdir(), 'shift-sorting-hat-vite'),
  build: {
    target: 'esnext',
    // The Excel reader makes up most of the main file and is needed at once.
    chunkSizeWarningLimit: 1000
  }
})
