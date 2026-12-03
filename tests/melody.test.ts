import { describe, expect, it } from 'vitest';
import { Melody, chordWindow, informationContent, phraseVelocities, progressionWindows, type MelodyMode } from '../src/audio/melody';
import { makeChord } from '../src/audio/theory';
import { Rng } from '../src/audio/rng';
import { SCALE_NAMES, type ScaleName } from '../src/audio/theory';
import { GENRES, type Genre } from '../src/recipe/schema';

const make = (seed: number, o: Partial<{ scale: ScaleName; genre: Genre; mode: MelodyMode; adventure: number; prog: number[]; cb: number; salience: number }> = {}) => {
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
    salience: o.salience,
  });
};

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

  it('phrase B lands on a chord tone: often the tonic, not always', () => {
    const chords = [1, 6, 3, 7];
    let home = 0;
    const N = 60;
    for (let seed = 1; seed <= N; seed++) {
      const p = make(seed).phrase(1, chords);
      const last = [...p].reverse().find((x) => x !== null)!;
      const rel = ((((last % 7) - (chords[3] - 1)) % 7) + 7) % 7;
      if (last % 7 === 0) home++; // the key's home note
      else expect([0, 2, 4, 6]).toContain(rel); // or settled on the chord under it (7ths count in house)
    }
    expect(home).toBeGreaterThan(N * 0.2);
    expect(home).toBeLessThan(N * 0.9);
  });

  it('has a third, peak variation that develops the hook', () => {
    const chords = [1, 6, 3, 7];
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      const m = make(seed);
      const [a, b, c] = ([0, 1, 2] as const).map((w) => m.phrase(w, chords));
      expect(c).toHaveLength(64);
      expect(c).not.toEqual(a);
      expect(c).not.toEqual(b);
      kinds.add(m.hook.variantC);
      // It still lands at the end: the key's home note, or a chord tone.
      const last = [...c].reverse().find((x) => x !== null)!;
      const rel = ((((last % 7) - (chords[3] - 1)) % 7) + 7) % 7;
      if (last % 7 !== 0) expect([0, 2, 4, 6]).toContain(rel);
    }
    expect(kinds.size).toBe(3);
  });

  it('uses deliberate tension, and resolves most of it', () => {
    const chords = [1, 6, 3, 7];
    let share = 0, unresolved = 0, tense = 0;
    const N = 60;
    for (let seed = 1; seed <= N; seed++) {
      const m = make(seed);
      for (const which of [0, 1] as const) {
        const t = m.tension(m.phrase(which, chords).map((d) => (d === null ? null : m['kOf'](d))), chords);
        share += t.share / (2 * N);
        unresolved += t.unresolved / (2 * N);
        if (t.share > 0) tense++;
      }
    }
    expect(share).toBeGreaterThan(0.1); // not wall-to-wall consonance
    expect(share).toBeLessThan(0.45); // but not random either
    expect(unresolved).toBeLessThan(share / 2); // most tension resolves
    expect(tense).toBeGreaterThan(N); // most phrases have some
  });

  it('chooses more tension with more adventure', () => {
    const avg = (adventure: number) => {
      let s = 0;
      for (let seed = 1; seed <= 40; seed++) {
        const m = make(seed, { adventure });
        const chords = [1, 6, 3, 7];
        s += m.tension(m.phrase(0, chords).map((d) => (d === null ? null : m['kOf'](d))), chords).share;
      }
      return s / 40;
    };
    expect(avg(0.8)).toBeGreaterThan(avg(0.05));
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

  it('follows the chords: most hooks adapt to a new chord window (some riffs are held over it on purpose)', () => {
    let adapted = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const m = make(seed);
      if (JSON.stringify(m.phrase(0, [1, 1, 1, 1])) !== JSON.stringify(m.phrase(0, [4, 4, 4, 4]))) adapted++;
    }
    expect(adapted).toBeGreaterThan(40 * 0.6);
    const m = make(5);
    expect(m.phrase(0, [1, 1, 1, 1])).toBe(m.phrase(0, [1, 1, 1, 1])); // cached
  });

  it('varies across tracks: characters, rhythms and plans all spread out', () => {
    const chars = new Map<string, number>(), cells = new Map<string, number>(), plans = new Set<string>();
    const N = 80;
    for (let seed = 1; seed <= N; seed++) {
      const m = make(seed * 13);
      chars.set(m.character, (chars.get(m.character) ?? 0) + 1);
      const c = m.hook.cellA.map((b) => (b ? 'x' : '.')).join('');
      cells.set(c, (cells.get(c) ?? 0) + 1);
      plans.add(m.hook.plan);
    }
    expect(chars.size).toBeGreaterThanOrEqual(5);
    expect(Math.max(...chars.values())).toBeLessThan(N * 0.4);
    expect(cells.size).toBeGreaterThan(30);
    expect(Math.max(...cells.values())).toBeLessThan(N * 0.12);
    expect(plans.size).toBeGreaterThanOrEqual(5);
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

  it('salience: focus melodies use fewer pitches and calmer characters than energize melodies', () => {
    let lowDistinct = 0, highDistinct = 0, lowCalm = 0, highCalm = 0;
    const N = 40;
    for (let seed = 1; seed <= N; seed++) {
      const lo = make(seed, { salience: 0.2 }), hi = make(seed, { salience: 0.85 });
      const distinct = (m: Melody) => new Set(m.phrase(1, [1, 6, 3, 7]).filter((x) => x !== null)).size;
      lowDistinct += distinct(lo);
      highDistinct += distinct(hi);
      if (['pulse', 'pedal', 'long'].includes(lo.character)) lowCalm++;
      if (['pulse', 'pedal', 'long'].includes(hi.character)) highCalm++;
    }
    expect(lowDistinct).toBeLessThan(highDistinct);
    expect(lowCalm).toBeGreaterThan(highCalm);
  });

  it('scores borrowed chords by their real pitches', () => {
    const m = make(3, { scale: 'major', genre: 'electronic' });
    const bVI = makeChord(8, [0, 4, 7], 6, '♭VI');
    const p = m.phrase(1, [1, 4, bVI, 1]);
    // On the borrowed chord's strong beats, the line avoids the clash between the key's 3rd (E) and the chord's ♭3 (E♭ in C).
    const strong = p.slice(32, 48).filter((x, i) => x !== null && i % 4 === 0) as number[];
    expect(strong.filter((d) => d % 7 === 2).length).toBeLessThanOrEqual(strong.length / 2);
  });

  it('develops the hook: tease keeps the call, sparse keeps the structural notes, fragment accelerates', () => {
    const m = make(11);
    const full = m.phrase(0, [1, 6, 3, 7]);
    const tease = m.phrase(0, [1, 6, 3, 7], 'tease');
    expect(tease.slice(0, 32)).toEqual(full.slice(0, 32));
    expect(tease.slice(32).every((x) => x === null)).toBe(true);
    const sparse = m.phrase(0, [1, 6, 3, 7], 'sparse');
    const count = (p: (number | null)[], a = 0, b = 64) => p.slice(a, b).filter((x) => x !== null).length;
    expect(count(sparse)).toBeLessThanOrEqual(count(full));
    sparse.forEach((x, i) => { if (x !== null) expect(x).toBe(full[i]); });
    const frag = m.phrase(0, [1, 6, 3, 7], 'fragment');
    expect(count(frag, 32, 48)).toBeGreaterThan(count(frag, 0, 16));
  });

  it('velocity follows the contour: the high point is loudest, phrase ends soften', () => {
    const p: (number | null)[] = new Array(64).fill(null);
    [[0, 0], [4, 2], [8, 4], [12, 7], [16, 4], [20, 2], [28, 0]].forEach(([s, d]) => (p[s] = d));
    const v = phraseVelocities(p);
    expect(v[12]!).toBeGreaterThan(v[0]!);
    expect(v[28]!).toBeLessThan(v[12]!);
    expect(v[1]).toBeNull();
  });

  it('expectation model: repetition and small steps are more predictable than leaps', () => {
    const rep = [60, 62, 64, 62, 60, 62, 64, 62, 60, 62, 64, 62];
    const leapy = [60, 69, 61, 71, 58, 66, 74, 63, 70, 59, 68, 77];
    expect(informationContent(rep)).toBeLessThan(informationContent(leapy));
  });
});

