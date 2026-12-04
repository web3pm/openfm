import type { Rng } from '../audio/rng';
import type { ScaleName } from '../audio/theory';
import type { Genre, Mood } from './schema';

/**
 * Chord progressions for generated tracks, written per mode so every degree
 * lands on the chord it was meant for (the same numbers mean different chords
 * in different modes: [1, 6, 4, 5] is I–vi–IV–V in major but i–IV–IV–v in
 * dorian). Nothing rests on a diminished chord.
 *
 * Weights are anchored in what real tracks use. The head of each list comes
 * from the most common loops in the Chordonomicon corpus (≈680k songs with
 * chords, split by Spotify genre tags): the vi–IV–I–V family alone is ~9% of
 * house and EDM loops, I–IV and I–V vamps lead lo-fi and ambient, and
 * vi–IV–V–I and V–I–IV–I lead soundtracks. Genre biases tilt each list
 * towards its genre's favourites. A small tail of adventurous loops (about one
 * track in seven) keeps the catalogue from being predictable; each mode also
 * gets the loops that show off its colour (dorian i–IV, lydian I–II,
 * mixolydian ♭VII–IV–I, phrygian i–♭II).
 *
 * Every progression is four slots; a three-chord loop holds its last chord,
 * a vamp holds each chord for two slots.
 */

type Kind = 'common' | 'vamp' | 'adventurous';
interface Entry {
  degrees: number[];
  w: number;
  kind: Kind;
  /** Multipliers per genre (default 1). */
  g?: Partial<Record<Genre, number>>;
}

const c = (degrees: number[], w: number, g?: Entry['g']): Entry => ({ degrees, w, kind: 'common', g });
const v = (degrees: number[], w: number, g?: Entry['g']): Entry => ({ degrees, w, kind: 'vamp', g });
const a = (degrees: number[], w: number, g?: Entry['g']): Entry => ({ degrees, w, kind: 'adventurous', g });

// Genre leanings, from the corpus: house/EDM love the vi–IV–I–V family; lo-fi,
// ambient and soundtracks lean on plagal and cadential loops and vamps.
const DANCE = { house: 2, electronic: 1.8, lofi: 0.8, ambient: 0.6, cinematic: 0.8 };
const CADENTIAL = { house: 0.6, electronic: 0.7, lofi: 1.3, ambient: 1.5, cinematic: 1.6 };
const JAZZY = { house: 0.2, electronic: 0.3, lofi: 3, ambient: 0.6, cinematic: 0.3 };

type Family = 'major' | 'minor' | 'dorian' | 'phrygian' | 'lydian' | 'mixolydian' | 'harmonicMinor';

const LIBRARY: Record<Family, Entry[]> = {
  // I ii iii IV V vi vii°
  major: [
    c([6, 4, 1, 5], 9, DANCE), // vi–IV–I–V
    c([1, 5, 6, 4], 8, DANCE), // I–V–vi–IV
    c([4, 1, 5, 6], 3, DANCE), // IV–I–V–vi
    c([1, 6, 4, 5], 3), // I–vi–IV–V
    c([6, 4, 5, 1], 3, CADENTIAL), // vi–IV–V–I
    c([1, 5, 4, 4], 3, CADENTIAL), // I–V–IV
    c([1, 4, 5, 5], 2.5, CADENTIAL), // I–IV–V
    c([1, 5, 2, 4], 2.5), // I–V–ii–IV
    c([1, 6, 4, 4], 2), // I–vi–IV
    c([1, 4, 6, 5], 2), // I–IV–vi–V
    c([5, 1, 4, 1], 1.5, CADENTIAL), // V–I–IV–I
    c([1, 6, 2, 5], 1.5, JAZZY), // I–vi–ii–V
    c([2, 5, 1, 1], 1.2, JAZZY), // ii–V–I
    c([6, 2, 5, 1], 1, JAZZY), // vi–ii–V–I
    v([1, 1, 4, 4], 4, CADENTIAL), // I–IV
    v([1, 1, 5, 5], 2), // I–V
    v([1, 1, 6, 6], 1.5), // I–vi
    v([1, 1, 1, 6], 1), // I (–vi)
    v([1, 1, 2, 2], 1), // I–ii
    a([4, 5, 3, 6], 2, JAZZY), // IV–V–iii–vi (the "royal road")
    a([1, 3, 6, 4], 1.5), // I–iii–vi–IV
    a([1, 5, 6, 3], 1.5, CADENTIAL), // I–V–vi–iii
    a([1, 3, 4, 4], 1), // I–iii–IV
    a([4, 3, 6, 6], 1, JAZZY), // IV–iii–vi
  ],
  // i ii° ♭III iv v ♭VI ♭VII
  minor: [
    c([1, 6, 3, 7], 9, DANCE), // i–♭VI–♭III–♭VII
    c([1, 6, 7, 7], 4, DANCE), // i–♭VI–♭VII
    c([6, 7, 1, 1], 2, DANCE), // ♭VI–♭VII–i
    c([1, 7, 6, 6], 3), // i–♭VII–♭VI
    c([1, 7, 6, 7], 2.5, DANCE), // i–♭VII–♭VI–♭VII
    c([1, 6, 3, 3], 2.5), // i–♭VI–♭III
    c([1, 3, 7, 6], 2), // i–♭III–♭VII–♭VI
    c([1, 4, 7, 3], 1.5, JAZZY), // i–iv–♭VII–♭III
    c([1, 6, 7, 3], 2), // i–♭VI–♭VII–♭III
    c([1, 7, 4, 6], 1.5), // i–♭VII–iv–♭VI
    c([1, 3, 7, 7], 1.5), // i–♭III–♭VII
    c([1, 6, 4, 4], 1.2, CADENTIAL), // i–♭VI–iv
    v([1, 1, 6, 6], 3), // i–♭VI
    v([1, 1, 7, 7], 3), // i–♭VII
    v([1, 1, 4, 4], 2), // i–iv
    v([1, 1, 3, 3], 1), // i–♭III
    a([1, 5, 6, 4], 2), // i–v–♭VI–iv
    a([1, 4, 6, 5], 1.5), // i–iv–♭VI–v
    a([1, 4, 1, 6], 1), // i–iv–i–♭VI
    a([4, 6, 7, 1], 1, CADENTIAL), // iv–♭VI–♭VII–i
  ],
  // i ii ♭III IV v vi° ♭VII
  dorian: [
    c([1, 3, 7, 4], 5), // i–♭III–♭VII–IV
    c([1, 7, 4, 4], 4), // i–♭VII–IV
    c([1, 3, 7, 7], 3), // i–♭III–♭VII
    c([1, 4, 7, 3], 2), // i–IV–♭VII–♭III
    c([1, 7, 3, 4], 1.5), // i–♭VII–♭III–IV
    v([1, 1, 4, 4], 4), // i–IV, the dorian vamp
    v([1, 4, 1, 4], 2), // i–IV, faster
    v([1, 1, 7, 7], 2), // i–♭VII
    v([1, 1, 2, 2], 1), // i–ii
    a([1, 5, 4, 4], 2), // i–v–IV
    a([1, 4, 5, 5], 1.5), // i–IV–v
    a([1, 2, 3, 4], 1), // i–ii–♭III–IV, climbing
  ],
  // i ♭II ♭III iv v° ♭VI ♭vii
  phrygian: [
    c([1, 6, 3, 3], 3), // i–♭VI–♭III
    c([1, 6, 4, 4], 2), // i–♭VI–iv
    c([1, 2, 3, 2], 2), // i–♭II–♭III–♭II
    c([1, 4, 6, 2], 1.5), // i–iv–♭VI–♭II
    v([1, 1, 2, 2], 3), // i–♭II, the phrygian vamp
    v([1, 2, 1, 2], 1.5), // i–♭II, faster
    v([1, 1, 6, 6], 1.5), // i–♭VI
    a([1, 4, 7, 7], 1), // i–iv–♭vii
    a([4, 1, 2, 3], 1), // iv–i–♭II–♭III
  ],
  // I II iii #iv° V vi vii
  lydian: [
    c([1, 5, 6, 2], 4), // I–V–vi–II
    c([1, 2, 5, 5], 3), // I–II–V
    c([1, 2, 3, 3], 2), // I–II–iii
    c([1, 3, 2, 2], 1.5), // I–iii–II
    c([1, 6, 2, 5], 1.5, JAZZY), // I–vi–II–V
    v([1, 1, 2, 2], 4), // I–II, the lydian vamp
    v([1, 2, 1, 2], 2), // I–II, faster
    v([1, 1, 5, 5], 1.5), // I–V
    a([1, 7, 6, 2], 1), // I–vii–vi–II
    a([1, 2, 6, 3], 1), // I–II–vi–iii
  ],
  // I ii iii° IV v vi ♭VII
  mixolydian: [
    c([1, 7, 4, 4], 5), // I–♭VII–IV
    c([1, 2, 7, 4], 3, DANCE), // I–ii–♭VII–IV
    c([7, 4, 1, 1], 2.5), // ♭VII–IV–I
    c([1, 4, 7, 4], 2), // I–IV–♭VII–IV
    c([1, 6, 4, 4], 1.5), // I–vi–IV
    c([1, 4, 1, 7], 1.5, CADENTIAL), // I–IV–I–♭VII
    v([1, 1, 7, 7], 4), // I–♭VII
    v([1, 1, 4, 4], 2.5), // I–IV
    a([1, 5, 4, 4], 1.5), // I–v–IV
    a([1, 2, 7, 7], 1), // I–ii–♭VII
    a([1, 5, 7, 4], 1), // I–v–♭VII–IV
  ],
  // i ii° ♭III iv V ♭VI vii° (natural minor except a major V)
  harmonicMinor: [
    c([1, 6, 4, 5], 4), // i–♭VI–iv–V
    c([1, 4, 5, 5], 3), // i–iv–V
    c([1, 6, 3, 5], 2), // i–♭VI–♭III–V
    c([1, 4, 6, 5], 2), // i–iv–♭VI–V
    v([1, 1, 5, 5], 2), // i–V
    v([1, 1, 4, 4], 1.5), // i–iv
    a([6, 5, 1, 1], 1), // ♭VI–V–i
  ],
};

const FAMILY: Record<ScaleName, Family> = {
  major: 'major',
  pentatonic: 'major',
  minor: 'minor',
  minorPentatonic: 'minor',
  dorian: 'dorian',
  phrygian: 'phrygian',
  lydian: 'lydian',
  mixolydian: 'mixolydian',
  harmonicMinor: 'harmonicMinor',
};

/** Share of tracks built on a two-chord vamp, by mood: stillness for sleep and meditation, some motion for long listening. */
const VAMP: Record<Mood, number> = {
  sleep: 0.7,
  meditate: 0.7,
  focus: 0.1,
  'deep-work': 0.1,
  relax: 0.12,
  creative: 0.05,
  energize: 0.05,
};
/** Share of tracks on a less common, more adventurous loop. */
const ADVENTUROUS = 0.14;

/** All progressions a scale can get, for tests and tools. */
export function progressionsFor(scale: ScaleName): readonly number[][] {
  return LIBRARY[FAMILY[scale]].map((e) => e.degrees);
}

/** Choose a progression for a scale, genre and mood. */
export function pickProgression(scale: ScaleName, genre: Genre, mood: Mood, rng: Rng): number[] {
  const all = LIBRARY[FAMILY[scale]];
  const x = rng.next();
  const kind: Kind = x < VAMP[mood] ? 'vamp' : x < VAMP[mood] + ADVENTUROUS ? 'adventurous' : 'common';
  const pool = all.filter((e) => e.kind === kind);
  const weights = pool.map((e) => e.w * (e.g?.[genre] ?? 1));
  let y = rng.next() * weights.reduce((s, w) => s + w, 0);
  for (let i = 0; i < pool.length; i++) {
    y -= weights[i];
    if (y < 0) return [...pool[i].degrees];
  }
  return [...pool[pool.length - 1].degrees];
}
