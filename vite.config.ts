import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    port: 7235,
    strictPort: false,
    open: false,
    host: true,
  },
  build: {
    target: 'es2020',
    outDir: 'dist',
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
});
