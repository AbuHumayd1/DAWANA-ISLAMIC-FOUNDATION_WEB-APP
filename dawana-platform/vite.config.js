import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'
import { resolve } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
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
  plugins: [react(), tailwindcss(), ...(voicePreview ? [{
    name: 'private-voice-rehearsal-isolation',
    apply: 'build',
    closeBundle() {
      // Only the private rehearsal is cross-origin isolated. Never attach
      // these headers to the official SPA, APIs or production build.
      const path=resolve(process.cwd(), 'dist/_headers')
      const headers=readFileSync(path,'utf8')
      const runtimeRule='/assets/ort-wasm-simd-threaded-*\n  Cache-Control: public, max-age=31536000, immutable'
      if(!headers.includes(runtimeRule))throw new Error('Expected immutable recognition runtime header is missing')
      // Cloudflare Pages can replace earlier matching rules. Keep cache and
      // isolation headers together in the one immutable-runtime path block.
      writeFileSync(path, headers.replace(runtimeRule,runtimeRule+'\n  Cross-Origin-Embedder-Policy: require-corp')+`
/voice-rehearsal
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
/voice-rehearsal.html
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Embedder-Policy: require-corp
/assets/quranInferenceWorker-*
  Cross-Origin-Embedder-Policy: require-corp
`)
    },
  }] : [])],
  // The optional Qur’an engine uses only the pinned WASM runtime.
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
