/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// Relative base so the build works at any path (GitHub Pages project site, a
// subfolder, or opened from a local static server).
export default defineConfig({
  base: './',
  build: { target: 'es2022', sourcemap: true },
  // Several tests render whole 6–8 minute tracks through the sequencer; CI runners are
  // about twice as slow as a laptop, so the 5 s default is too tight.
  test: { environment: 'node', include: ['tests/**/*.test.ts'], testTimeout: 30_000 },
});
