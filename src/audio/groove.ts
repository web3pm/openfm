import type { Genre } from '../recipe/schema';
import { Rng } from './rng';
import { SCALES, type ScaleName, isMinorish } from './theory';

/**
 * Groove: how the rhythm section locks together.
 *
 * The desire to move peaks at a *medium* amount of syncopation (Witek et al.
 * 2014), and accent structure and the interplay between parts matter more
 * than small timing deviations (Davies et al. 2013; Senn et al.). So the bass
 * is built around the kick, with its syncopation kept in a medium band per
 * genre; drums get deliberate accent maps and ghost notes instead of random
 * velocities; and basslines step into each chord change with an approach note.
 */

/** Metrical weight of each 16th in a 4/4 bar (Longuet-Higgins & Lee): 0 = downbeat, lower = weaker. */
const LHL = [0, -4, -3, -4, -2, -4, -3, -4, -1, -4, -3, -4, -2, -4, -3, -4];

/**
 * Longuet-Higgins & Lee syncopation of a one-bar (cyclic) rhythm: every note
 * followed by a rest on a stronger position adds the difference in weight.
 */
export function syncopation(onsets: boolean[]): number {
  const n = onsets.length;
  const idx = onsets.flatMap((on, i) => (on ? [i] : []));
  if (!idx.length) return 0;
  let total = 0;
  idx.forEach((i, j) => {
    const next = idx[(j + 1) % idx.length] + (j + 1 >= idx.length ? n : 0);
    let strongestRest = -Infinity;
    for (let k = i + 1; k < next; k++) strongestRest = Math.max(strongestRest, LHL[k % n % 16]);
    if (strongestRest > LHL[i % 16]) total += strongestRest - LHL[i % 16];
  });
  return total;
}

export const parseRhythm = (s: string) => [...s].map((c) => c !== '.');

/** Medium syncopation band per genre, for the bass. */
const SYNC_TARGET: Record<Genre, [number, number]> = {
  house: [5, 10],
  electronic: [3, 8],
  lofi: [3, 8],
  ambient: [0, 4],
  cinematic: [0, 4],
};

/** Curated syncopated deep-house bass rhythms (one bar). */
const CURATED = ['x..x..x...x..x..', '..x..x....x..x.x', 'x.....x.x.....x.', '...x..x...x...x.', 'x..x....x.x..x..'];

export interface BassGroove {
  onsets: boolean[];
  /** Semitone offsets above the bass note per step: root, octave, fifth, seventh. */
  offsets: number[];
  sync: number;
}

/**
 * Generate a one-bar bassline that answers the kick: candidates (curated and
 * generated) are scored on syncopation inside the genre's medium band, on
 * avoiding the kick (except the downbeat) and on answering it on the next
 * 8th or 16th.
 */
export function makeBassGroove(rng: Rng, genre: Genre, scale: ScaleName, kick: boolean[]): BassGroove {
  const [lo, hi] = SYNC_TARGET[genre];
  const cands: boolean[][] = CURATED.map(parseRhythm);
  for (let i = 0; i < 40; i++) {
    const c = new Array<boolean>(16).fill(false);
    c[0] = rng.chance(0.75);
    for (let s = 1; s < 16; s++) {
      const p = s % 4 === 2 ? 0.55 : s % 2 === 1 ? 0.25 : 0.18;
      if (!c[s - 1] && rng.chance(p)) c[s] = true;
    }
    cands.push(c);
  }
  const score = (c: boolean[]) => {
    const n = c.filter(Boolean).length;
    const sync = syncopation(c);
    let sc = sync < lo ? -(lo - sync) / 2 : sync > hi ? -(sync - hi) / 2 : 1;
    c.forEach((on, s) => {
      if (!on) return;
      if (s > 0 && kick[s]) sc -= 0.6; // collides with the kick
      if (kick[(s + 14) % 16] || kick[(s + 15) % 16]) sc += 0.25; // answers it
    });
    if (n < 3 || n > 7) sc -= 1;
    return sc;
  };
  const scored = cands.map((c) => ({ c, s: score(c) })).sort((a, b) => b.s - a.s).slice(0, 8);
  const best = Math.max(...scored.map((x) => x.s));
  const weights = scored.map((x) => Math.exp((x.s - best) / 0.35));
  let r = rng.next() * weights.reduce((a, b) => a + b, 0);
  let onsets = scored[0].c;
  for (let i = 0; i < scored.length; i++) {
    r -= weights[i];
    if (r < 0) {
      onsets = scored[i].c;
      break;
    }
  }
  // Pitches: root on the first note, octave pops on the offbeat 8ths, fifths and sevenths as colour.
  const seventh = isMinorish(scale) ? 10 : 5;
  let first = true;
  const offsets = onsets.map((on, s) => {
    if (!on) return 0;
    if (first) {
      first = false;
      return 0;
    }
    if (s % 4 === 2) return rng.pick([12, 12, 0, 7]);
    return rng.pick([0, 0, 7, seventh, 12]);
  });
  return { onsets, offsets, sync: syncopation(onsets) };
}

/**
 * An approach note into the next chord's bass, a step away: diatonic from
 * below by preference, otherwise from above, otherwise chromatic.
 * `current` and the result are MIDI notes; `targetMidi` is where the bass lands.
 */
export function approachNote(current: number, targetMidi: number, scale: ScaleName, tonicPc: number): number {
  const inScale = (m: number) => (SCALES[scale] as readonly number[]).includes((((m - tonicPc) % 12) + 12) % 12);
  const cands = [targetMidi - 1, targetMidi - 2, targetMidi + 1, targetMidi + 2];
  const ranked = cands
    .map((m, i) => ({ m, cost: (inScale(m) ? 0 : 3) + (i < 2 ? 0 : 1) + Math.abs(m - current) * 0.05 }))
    .sort((a, b) => a.cost - b.cost);
  return ranked[0].m;
}

/** Accent map (velocity scale per 16th) for hats and shakers. Four-on-the-floor styles push the offbeat 8th. */
export function accentMap(style: string): number[] {
  const offbeat = style === 'four' || style === 'deep' || style === 'minimal';
  return Array.from({ length: 16 }, (_, s) =>
    offbeat
      ? s % 4 === 2 ? 1 : s % 4 === 0 ? 0.78 : 0.58
      : s % 4 === 0 ? 1 : s % 2 === 0 ? 0.76 : 0.52);
}

/** Ghost-note positions for the backbeat instrument: quiet hits around the snare that make a break swing. */
export function ghostSteps(style: string): number[] {
  if (style === 'breaks') return [7, 10, 15];
  if (style === 'lofi') return [7, 9, 14];
  if (style === 'halftime') return [3, 11, 14];
  if (style === 'deep' || style === 'four') return [7, 15];
  return [];
}
