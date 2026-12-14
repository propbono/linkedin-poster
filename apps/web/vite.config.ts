import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8787',
      '/health': 'http://localhost:8787',
    },
  },
  optimizeDeps: {
    exclude: ['@linkedin-poster/render'],
  },
  build: {
    outDir: 'dist',
    // No source maps in the production bundle.
    sourcemap: false,
  },
});
