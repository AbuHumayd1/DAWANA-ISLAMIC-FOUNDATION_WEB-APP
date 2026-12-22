import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'
import { resolve } from 'node:path'
import { productionApiBase } from './src/services/productionContract.js'

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
  if (command === 'build' && mode === 'production') {
    const env = loadEnv(mode, process.cwd(), 'VITE_')
    productionApiBase(process.env.VITE_API_BASE_URL ?? env.VITE_API_BASE_URL)
  }
  const voicePreview = process.env.DIC_VOICE_REHEARSAL_PREVIEW === '1' ||
    Boolean(process.env.CF_PAGES_BRANCH && process.env.CF_PAGES_BRANCH !== 'main')
  return {
  ...(voicePreview ? { build: { rollupOptions: { input: { main: resolve(process.cwd(), 'index.html'), voiceRehearsal: resolve(process.cwd(), 'voice-rehearsal.html') } } } } : {}),
  plugins: [react(), tailwindcss()],
  // The optional Qur’an engine uses only the pinned single-threaded WASM runtime.
  resolve: { alias: [{ find: 'onnxruntime-web/all', replacement: 'onnxruntime-web/wasm' }] },
  server: {
    proxy: {
      '/static': {
        target: process.env.DJANGO_API_PROXY_TARGET || 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/admin': {
        target: process.env.DJANGO_API_PROXY_TARGET || 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/api': {
        target: process.env.DJANGO_API_PROXY_TARGET || 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
  }
})
