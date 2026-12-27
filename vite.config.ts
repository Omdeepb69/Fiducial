import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
const target = `http://127.0.0.1:${process.env.PORT ?? 4600}`
export default defineConfig({ root: 'apps/web', plugins: [react()], build: { outDir: '../../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 900, assetsInlineLimit: file => file.endsWith('.woff2') ? false : undefined }, server: { port: 5173, proxy: { '/api': { target, ws: true } } } })
