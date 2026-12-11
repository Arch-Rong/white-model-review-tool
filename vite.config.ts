import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { reviewApi } from './analysis/node/api.mjs'

const review: Plugin = {
  name: 'white-model-review',
  configureServer(server) {
    server.middlewares.use(reviewApi(server.config.root))
  },
  configurePreviewServer(server) {
    server.middlewares.use(reviewApi(server.config.root))
  },
}

export default defineConfig({
  plugins: [review, react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
})
