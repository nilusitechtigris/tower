import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => ({
  root: 'web',
  base: './',
  plugins: [react()],
  build: {
    outDir: mode === 'demo' ? '../dist-demo' : '../dist',
    emptyOutDir: true,
  },
  server: {
    port: 5317,
    proxy: {
      '/api': { target: 'http://127.0.0.1:4319', changeOrigin: false },
    },
  },
}));
