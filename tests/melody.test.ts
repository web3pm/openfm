import { describe, expect, it } from 'vitest';
import { Melody, chordWindow, progressionWindows, type MelodyMode } from '../src/audio/melody';
import { Rng } from '../src/audio/rng';
import { SCALE_NAMES, type ScaleName } from '../src/audio/theory';
import { GENRES, type Genre } from '../src/recipe/schema';

const make = (seed: number, o: Partial<{ scale: ScaleName; genre: Genre; mode: MelodyMode; adventure: number; prog: number[]; cb: number }> = {}) => {
  const prog = o.prog ?? [1, 6, 3, 7];
  const cb = o.cb ?? 1;
  return new Melody(new Rng(seed), {
    scale: o.scale ?? 'minor',
    genre: o.genre ?? 'house',
    mode: o.mode ?? 'hook',
    density: 0.5,
    adventure: o.adventure ?? 0.25,
    sevenths: (o.genre ?? 'house') === 'house',
    contexts: progressionWindows(prog, cb),
  });
};

/** Share of strong-beat notes (beats 1 and 3, and long notes) that are chord tones. */
function strongFit(m: Melody, chords: number[]): number {
  let hits = 0, total = 0;
  for (const which of [0, 1] as const) {
    const p = m.phrase(which, chords);
    p.forEach((deg, s) => {
      if (deg === null || (s % 16 !== 0 && s % 16 !== 8)) return;
      const bar = Math.floor(s / 16);
      const rel = ((((deg % 7) - (chords[bar] - 1)) % 7) + 7) % 7;
      total++;
      if (rel === 0 || rel === 2 || rel === 4 || rel === 6) hits++;
    });
  }
  return total ? hits / total : 1;
}

describe('melody', () => {
  it('is deterministic for a seed', () => {
    const a = make(42).phrase(0, [1, 6, 3, 7]);
    const b = make(42).phrase(0, [1, 6, 3, 7]);
    expect(a).toEqual(b);
    expect(make(43).phrase(0, [1, 6, 3, 7])).not.toEqual(a);
  });

  it('produces 64-step phrases in range for every scale, genre and mode', () => {
    for (const scale of SCALE_NAMES) {
      for (const genre of GENRES) {
        for (const mode of ['hook', 'walk'] as const) {
          const m = make(7, { scale, genre, mode });
          for (const which of [0, 1] as const) {
            const p = m.phrase(which, [1, 4, 5, 1]);
            expect(p).toHaveLength(64);
            const notes = p.filter((x): x is number => x !== null);
            expect(notes.length).toBeGreaterThan(2);
            for (const d of notes) {
              expect(Number.isInteger(d)).toBe(true);
              expect(d).toBeGreaterThanOrEqual(0);
              expect(d).toBeLessThanOrEqual(13);
            }
          }
        }
      }
    }
  });

  it('phrase B resolves to the tonic', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const p = make(seed).phrase(1, [1, 6, 3, 7]);
      const last = [...p].reverse().find((x) => x !== null)!;
      expect(last % 7).toBe(0);
    }
  });

  it('puts chord tones on strong beats far more often than chance', () => {
    let sum = 0;
    const N = 40;
    for (let seed = 1; seed <= N; seed++) sum += strongFit(make(seed), [1, 6, 3, 7]);
    // A random diatonic note is a chord tone (incl. 7th) 4 times in 7 ≈ 57%.
    expect(sum / N).toBeGreaterThan(0.85);
  });

  it('repeats material: hook phrases reuse their rhythm', () => {
    let repeated = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const p = make(seed).phrase(0, [1, 1, 1, 1]);
      const bars = [0, 1, 2, 3].map((b) => p.slice(b * 16, b * 16 + 16).map((x) => x !== null).join(''));
      if (new Set(bars).size < 4) repeated++;
    }
    expect(repeated).toBe(30);
  });

  it('follows the chords: the same hook adapts to a new chord window', () => {
    const m = make(5);
    expect(m.phrase(0, [1, 1, 1, 1])).not.toEqual(m.phrase(0, [4, 4, 4, 4]));
    expect(m.phrase(0, [1, 1, 1, 1])).toBe(m.phrase(0, [1, 1, 1, 1])); // cached
  });

  it('composes quickly', () => {
    const t0 = performance.now();
    // Worst case in a real track: 16 chord windows (main/alt progression × normal/slow harmony).
    const windows = [...progressionWindows([1, 6, 4, 5, 1, 3, 6, 7], 2), ...progressionWindows([4, 5, 1, 3, 6, 7, 1, 6], 2),
      ...progressionWindows([1, 6, 4, 5, 1, 3, 6, 7], 4), ...progressionWindows([4, 5, 1, 3, 6, 7, 1, 6], 4)];
    for (let seed = 0; seed < 10; seed++) {
      new Melody(new Rng(seed), { scale: 'dorian', genre: 'house', mode: 'hook', density: 0.6, adventure: 0.25, sevenths: true, contexts: windows });
    }
    const ms = (performance.now() - t0) / 10;
    expect(ms).toBeLessThan(60);
    console.log(`compose: ${ms.toFixed(1)} ms per track`);
  });

  it('chord windows mirror the sequencer', () => {
    expect(chordWindow([1, 6, 3, 7], 0, 1, 2)).toEqual([1, 1, 6, 6]);
    expect(chordWindow([1, 6, 3, 7], 3, 0, 1)).toEqual([7, 1, 6, 3]);
    expect(progressionWindows([1, 6, 3, 7], 2)).toEqual([[1, 1, 6, 6], [3, 3, 7, 7]]);
    expect(progressionWindows([1, 4], 4)).toEqual([[1, 1, 1, 1], [4, 4, 4, 4]]);
  });
});
