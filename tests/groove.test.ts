import { describe, expect, it } from 'vitest';
import { approachNote, makeBassGroove, parseRhythm, syncopation } from '../src/audio/groove';
import { Rng } from '../src/audio/rng';

describe('groove', () => {
  it('measures syncopation (Longuet-Higgins & Lee)', () => {
    expect(syncopation(parseRhythm('x...x...x...x...'))).toBe(0);
    expect(syncopation(parseRhythm('x.x.x.x.x.x.x.x.'))).toBe(0);
    expect(syncopation(parseRhythm('..x...x...x...x.'))).toBeGreaterThan(0);
    expect(syncopation(parseRhythm('x..x..x...x..x..'))).toBeGreaterThan(syncopation(parseRhythm('x...x...x.x.x...')));
  });

  it('house basslines sit in a medium syncopation band and answer the kick', () => {
    const kick = parseRhythm('x...x...x...x...');
    let inBand = 0, collisions = 0;
    const N = 40;
    for (let seed = 1; seed <= N; seed++) {
      const g = makeBassGroove(new Rng(seed), 'house', 'minor', kick);
      if (g.sync >= 4 && g.sync <= 11) inBand++;
      g.onsets.forEach((on, s) => { if (on && s > 0 && kick[s]) collisions++; });
      expect(g.onsets.filter(Boolean).length).toBeGreaterThanOrEqual(3);
    }
    expect(inBand).toBeGreaterThan(N * 0.8);
    expect(collisions / N).toBeLessThan(0.5);
  });

  it('approach notes step into the target, diatonic first', () => {
    // C major, into G (43): F# is chromatic, so F (41) from below
    expect(approachNote(36, 43, 'major', 0)).toBe(41);
    for (const target of [36, 38, 41, 43, 45]) {
      const a = approachNote(40, target, 'minor', 0);
      expect(Math.abs(a - target)).toBeLessThanOrEqual(2);
      expect(a).not.toBe(target);
    }
  });
});
