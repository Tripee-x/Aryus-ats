import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [
    tailwindcss(),
    react(),
  ],
  build: {
    rollupOptions: {
      output: {
        // Without this every icon that two pages share becomes a file of its own
        // (about 35 files of 0.2 kB). All icons together are small.
        manualChunks: (id) => (id.includes('/node_modules/lucide-react/') ? 'icons' : undefined),
      },
    },
  },
  // The API's port comes from server/.env (PORT), which is 4000. It is not 5000
  // by choice: on macOS, port 5000 is held by ControlCenter's AirPlay Receiver,
  // so a server that defaults to 5000 never binds and every proxied call here
  // fails with nothing in the client to explain why.
  server: {
    host: true,
    port: 5173,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
      '/socket.io': {
        target: 'http://localhost:4000',
        ws: true,
      },
      '/uploads': {
        target: 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  }
})
