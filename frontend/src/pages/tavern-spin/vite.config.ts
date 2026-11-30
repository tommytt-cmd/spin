import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist-tavern-spin',
    rollupOptions: { input: 'src/pages/tavern-spin/index.html' },
  },
})
