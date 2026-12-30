import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
const notes = readFileSync('CHANGELOG.md', 'utf8').split(`## [${version}]`)[1]?.split('\n## [')[0] ?? ''
const appInfo = {
  version,
  notes: notes.split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(2)),
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  base: './',
  define: {
    global: 'globalThis',
    __APP_INFO__: JSON.stringify(appInfo),
    'process.env': {},
  },
  optimizeDeps: {
    include: ['sql.js']
  },
  build: {
    target: 'es2015'
  }
})
