import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { mockHistoryApi } from './dev/mockHistoryApi.js'

export default defineConfig({
  // mockHistoryApi only runs with the dev server (apply: 'serve'), never in a build.
  plugins: [vue(), mockHistoryApi({ base: '/api' })],
})
