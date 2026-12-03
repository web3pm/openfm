import { describe, expect, it } from 'vitest';
import { formClass, planForm, trackBars } from '../src/audio/form';
import { Rng } from '../src/audio/rng';
import { generateRecipe } from '../src/recipe/presets';
import { GENRES, MOODS } from '../src/recipe/schema';

describe('song form', () => {
  it('every mood × genre gets a 6–8 minute form that starts with an intro and ends with an outro', () => {
    for (const mood of MOODS) for (const genre of GENRES) for (const seed of [1, 2, 3]) {
      const r = generateRecipe(mood, genre, seed);
      const bars = trackBars(r, new Rng(seed));
      const f = planForm(r, bars);
      const minutes = (f.totalBars * 4 * 60) / r.tempo / 60;
      expect(minutes, `${mood}/${genre}`).toBeGreaterThan(5.5);
      expect(minutes, `${mood}/${genre}`).toBeLessThan(8.7);
      expect(f.sections[0].kind).toBe('intro');
      expect(f.sections.at(-1)!.kind).toBe('outro');
      // contiguous
      let bar = 0;
      for (const s of f.sections) {
        expect(s.start).toBe(bar);
        bar += s.bars;
      }
      expect(bar).toBe(f.totalBars);
      // never an empty section
      for (const s of f.sections) expect(s.layers.pad || s.layers.arp).toBe(true);
      // builds always resolve into a peak, and the outro is never preceded by tension
      f.sections.forEach((s, i) => {
        if (s.kind === 'build') expect(f.sections[i + 1].kind).toBe('peak');
      });
      const beforeOutro = f.sections[f.sections.findIndex((s) => s.kind === 'outro') - 1];
      expect(['break', 'build']).not.toContain(beforeOutro.kind);
    }
  });

  it('focus tracks never stop the beat and have no risers or crashes', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const r = generateRecipe('focus', 'electronic', seed);
      const f = planForm(r, trackBars(r, new Rng(seed)));
      expect(f.cls).toBe('steady');
      for (const s of f.sections.slice(1)) {
        if (s.kind !== 'outro') expect(s.layers.drums).toBe(true);
        expect(s.riser).toBe(false);
        expect(s.impact).toBe(false);
      }
    }
  });

  it('energize and house get a breakdown → build → peak arc', () => {
    for (const [mood, genre] of [['energize', 'electronic'], ['creative', 'house']] as const) {
      const r = generateRecipe(mood, genre, 7);
      const f = planForm(r, trackBars(r, new Rng(7)));
      expect(f.cls).toBe('dance');
      const kinds = f.sections.map((s) => s.kind).join(' ');
      expect(kinds).toMatch(/break build peak/);
    }
  });

  it('sleep stays calm and drumless', () => {
    const r = generateRecipe('sleep', 'house', 3);
    const f = planForm(r, trackBars(r, new Rng(3)));
    expect(formClass(r)).toBe('calm');
    expect(f.sections.every((s) => !s.layers.drums)).toBe(true);
  });

  it('melodic house recipes have the house toolkit', () => {
    for (const seed of [1, 2, 3, 4]) {
      const r = generateRecipe('deep-work', 'house', seed);
      expect(r.layers.drums.style).toBe('deep');
      expect(r.layers.bass.style).toBe('groove');
      expect(r.tempo).toBeGreaterThanOrEqual(118);
      expect(r.tempo).toBeLessThanOrEqual(124);
    }
  });
});

describe('evolution, tension and salience', () => {
  const plan = (r: ReturnType<typeof generateRecipe>, seed: number) => planForm(r, trackBars(r, new Rng(seed)));

  it('evolution brings new material: reharmonised sections and development phrases', () => {
    let lowNew = 0, highNew = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const base = generateRecipe('creative', 'house', seed);
      const lo = plan({ ...base, evolution: 0.1 }, seed), hi = plan({ ...base, evolution: 0.9 }, seed);
      const count = (f: typeof lo) => f.sections.filter((s) => s.reharm).length + f.sections.filter((s) => s.layers.lead && s.phrase === 1).length;
      lowNew += count(lo);
      highNew += count(hi);
      expect(hi.drift).toBeGreaterThan(lo.drift);
    }
    expect(highNew).toBeGreaterThan(lowNew);
  });

  it('the tension curve climbs through builds and peaks at drops', () => {
    for (const seed of [1, 2, 3]) {
      const r = generateRecipe('energize', 'electronic', seed);
      const f = plan(r, seed);
      expect(f.tension).toHaveLength(f.totalBars);
      for (const s of f.sections.filter((x) => x.kind === 'build')) {
        const t = f.tension.slice(s.start, s.start + s.bars);
        for (let i = 1; i < t.length; i++) expect(t[i]).toBeGreaterThanOrEqual(t[i - 1]);
        expect(t.at(-1)!).toBeGreaterThan(0.9);
      }
      const brk = f.sections.find((x) => x.kind === 'break')!;
      const peak = f.sections.find((x) => x.kind === 'peak')!;
      expect(f.tension[peak.start]).toBeGreaterThan(f.tension[brk.start + brk.bars - 1 - 4]);
    }
  });

  it('focus moods introduce no new melodic material after a few minutes', () => {
    for (const seed of [1, 2, 3, 4]) {
      const r = generateRecipe('deep-work', 'electronic', seed);
      const f = plan({ ...r, evolution: 0.9 }, seed);
      const barSec = (60 / r.tempo) * 4;
      for (const s of f.sections) if ((s.start * barSec) / 60 > 2.5) expect(s.phrase).toBe(0);
      expect(f.salience).toBeLessThan(0.3);
    }
  });
});
