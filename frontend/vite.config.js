import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths so the bundle works from a subpath deployment too.
  base: './',
  root: '.',
  build: {
    outDir: 'dist'
  }
});
