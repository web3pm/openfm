import { describe, expect, it } from 'vitest';
import { diatonicChord, SCALE_NAMES } from '../src/audio/theory';
import { generateRecipe } from '../src/recipe/presets';
import { progressionsFor } from '../src/recipe/progressions';
import { GENRES, MOODS } from '../src/recipe/schema';

const isDim = (s: (typeof SCALE_NAMES)[number], d: number) => {
  const c = diatonicChord(s, d);
  return c.tones[1] === 3 && c.tones[2] === 6;
};
const distinctChanges = (p: number[]) => new Set(p).size;

describe('progression library', () => {
  it('never puts a diminished chord in a loop, and every loop has a home chord (the tonic, or vi for floating major loops)', () => {
    for (const scale of SCALE_NAMES) for (const p of progressionsFor(scale)) {
      expect(p, `${scale} ${p}`).toHaveLength(4);
      expect(p.some((d) => isDim(scale, d)), `${scale} ${p}`).toBe(false);
      expect(p.includes(1) || p.includes(6), `${scale} ${p}`).toBe(true);
    }
  });

  it('generated recipes use a progression written for their final scale', () => {
    for (const mood of MOODS) for (const genre of GENRES) for (let seed = 1; seed <= 20; seed++) {
      const r = generateRecipe(mood, genre, seed);
      expect(progressionsFor(r.scale).map(String), `${mood}/${genre}/${seed}`).toContain(String(r.progression));
    }
  });

  it('vamps are for stillness: most sleep and meditation tracks, few elsewhere', () => {
    const share = (moods: readonly (typeof MOODS)[number][]) => {
      let n = 0, v = 0;
      for (const mood of moods) for (const genre of GENRES) for (let seed = 1; seed <= 60; seed++) {
        n++;
        if (distinctChanges(generateRecipe(mood, genre, seed).progression) === 2) v++;
      }
      return v / n;
    };
    expect(share(['sleep', 'meditate'])).toBeGreaterThan(0.55);
    expect(share(['focus', 'deep-work', 'creative', 'energize'])).toBeLessThan(0.15);
  });

  it('house leans on the loops dance music uses most', () => {
    let axis = 0, n = 0;
    for (const mood of ['focus', 'deep-work', 'creative', 'energize'] as const) for (let seed = 1; seed <= 100; seed++) {
      const r = generateRecipe(mood, 'house', seed);
      n++;
      if (r.scale === 'minor' && String(r.progression) === '1,6,3,7') axis++;
    }
    expect(axis / n).toBeGreaterThan(0.1);
  });
});
