/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// Relative base so the build works at any path (GitHub Pages project site, a
// subfolder, or opened from a local static server).
export default defineConfig({
  base: './',
  build: { target: 'es2022', sourcemap: true },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
