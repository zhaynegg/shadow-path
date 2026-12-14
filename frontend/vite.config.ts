import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {proxy: { '/api': 'http://localhost:8000' }},
  optimizeDeps: { exclude: ['maplibre-gl'] },
  build: {
    rolldownOptions: {
      output: {
        // Libraries in their own files, apart from this app's code. The first
        // visit downloads the same total either way; the gain is every visit
        // after a deploy. A one-line change to a component used to re-download
        // 1.26 MB, because the map library was in the same file as the change.
        // Now only the small app chunk gets a new name, and the browser keeps
        // the rest from its cache.
        codeSplitting: {
          groups: [
            { name: 'maplibre', test: /node_modules[\\/]maplibre-gl/ },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'vendor', test: /node_modules/ },
          ],
        },
      },
    },
    // MapLibre alone is about 1 MB minified and cannot be split further: the
    // map needs all of it before it can draw anything. The default 500 kB
    // limit would warn on every build about a file nothing can be done about,
    // and a warning that always fires stops being read.
    chunkSizeWarningLimit: 1100,
  },
})
