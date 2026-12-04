/**
 * Melody composer: generate-and-score.
 *
 * A melody is a *hook*: two one-bar rhythm cells, a few short interval
 * patterns, a phrase plan (how the bars repeat and answer each other) and an
 * anchor pitch. Many candidate hooks are generated, each is realised over the
 * chord progressions the track will actually play, scored on well-known traits
 * of strong melodies, and one is picked with probability weighted by its score.
 *
 * Harmony is scored on *tension that resolves*, not on consonance: about a
 * third of the strong-beat weight should sit off the chord (suspensions,
 * appoggiaturas, a riff held over a moving chord), and those clashes should
 * step onto a chord tone. Phrases build tension in the middle and settle at
 * the end: on the home note, or on another tone of the chord underneath.
 * `adventure` (0–1) raises the tension target and how often a less
 * conventional candidate wins.
 *
 * Each track first draws a melody *character* by weighted chance (a singing
 * line, a pedal riff, an arpeggio, a rhythmic pulse, wide leaps, or long
 * notes). Candidates only compete within that character, and each character
 * has its own interval generator and its own idea of a good shape, so tracks
 * don't all converge on the same kind of tune.
 *
 * Two modes:
 *  - `hook`: rhythm cells come from a curated, genre-specific library and the
 *    plans favour repetition (riffs, ostinatos, call and answer). For house,
 *    electronic and lo-fi.
 *  - `walk`: rhythms are drawn per step (as before) and the plan is a simple
 *    call and answer, but pitches are still chord-aware and scored. For
 *    ambient, cinematic and calm moods, where a riff would feel wrong.
 *
 * Pitches are handled as indices into the melodic scale (`k`): 0 = tonic,
 * 1 = next allowed scale note, etc., so pentatonics work the same way as
 * seven-note modes. Output is absolute 0-based scale degrees, as before.
 *
 * Catchiness follows the earworm research (Jakubowski et al. 2017): a common
 * overall shape (an arch that rises then falls) carrying one distinctive
 * interval. A simple expectation model (in the spirit of IDyOM) scores how
 * predictable the line is, and rewards the middle ground: liking peaks at
 * medium predictability (Gold et al. 2019).
 *
 * `salience` (0–1, by mood) is the melody's attention budget. Focus moods get
 * repetitive, few-note lines (pulse, pedal, long characters); energize gets the
 * catchiest candidate.
 *
 * Chords are explicit pitch content (see theory.ts `Chord`), so borrowed
 * chords and secondary dominants are scored correctly. Plain scale degrees are
 * still accepted and turned into diatonic chords.
 *
 * Everything here is pure and synchronous; composing takes a few milliseconds.
 */
import type { HookTreatment } from './form';
import type { Genre } from '../recipe/schema';
import { Rng } from './rng';
import { SCALES, chordKey, diatonicChord, melodicDegrees, type Chord, type ScaleName } from './theory';

export type MelodyMode = 'hook' | 'walk';
/** 64 sixteenth steps (4 bars); a number is a scale degree (0-based, may exceed 6), null = no new note. */
export type Phrase = (number | null)[];

export interface MelodyOptions {
  scale: ScaleName;
  genre: Genre;
  mode: MelodyMode;
  /** 0–1 note density. */
  density: number;
  /** 0–1: how often unusual candidates win, and how far intervals may leap. */
  adventure: number;
  /** Seventh chords under the melody (sevenths then count as chord tones). */
  sevenths: boolean;
  /** Four-bar chord contexts (chords, or 1-based scale degrees, per bar) the track will play; used for scoring. */
  contexts: ChordLike[][];
  /** Candidates to generate. */
  candidates?: number;
  /** 0–1 attention budget (default 0.5): low = repetitive, few-note lines; high = the catchiest hook. */
  salience?: number;
}

export type ChordLike = number | Chord;

// ---------------------------------------------------------------------------
// Rhythm cells (one bar, 16 steps). Curated per genre: these carry most of the
// "catchiness". x = note onset.
// ---------------------------------------------------------------------------

const CELLS: Record<Genre, string[]> = {
  // Syncopated mallet/bell riffs: offbeat 8ths, dotted-8th figures, space at the end of the bar.
  // The last row is sparse: two or three notes, held, for hooks that say more with less.
  house: [
    'x..x..x.....x...', '..x..x....x..x..', '..x.x...x.x..x..', '...x..x...x..x..',
    'x..x...x..x.x...', '..x...x.x...x...', 'x.....x...x..x..', '..x..x..x.......',
    'x..x..x..x..x...', 'x..x..x...x.....', '..x...x...x.x...', 'x.x...x..x......',
    'x.....x.........', '..x.......x.....', 'x..x......x.....', '......x...x.....',
    '..x..x..........', 'x.........x.....',
  ],
  // Trance/progressive riffs: more on-grid 8ths, some 16th pickups.
  electronic: [
    'x...x.x...x.x...', 'x..x..x.x.......', 'x.x...x.x...x...', 'x...x...x.x.x...',
    'x..x..x...x.....', 'x.......x.x.x...', '..x.x.x...x.....', 'x...x..x..x.....',
    'x.x.x...x.......', 'x..x..x..x..x.x.',
  ],
  // Laid-back phrases with room to breathe; swing comes from the recipe.
  lofi: [
    'x.....x...x.....', '..x...x.......x.', 'x...x.....x.....', '......x.x...x...',
    'x.......x..x....', '..x.x.....x.....', 'x.....x.x.......', '....x...x.x.....',
    'x...x...x.......', '..x.....x...x...',
  ],
  // Long tones (used only if a recipe asks for hook mode here).
  ambient: ['x.......x.......', 'x.....x.........', 'x.......x...x...', 'x...........x...', '....x.......x...', 'x.....x...x.....'],
  cinematic: ['x.......x.......', 'x.....x...x.....', 'x...x...x.......', 'x.......x...x...', 'x...........x...', '..x.....x.......'],
};

const CELL_LIB: Record<Genre, boolean[][]> = Object.fromEntries(
  Object.entries(CELLS).map(([g, cs]) => [g, cs.map((c) => [...c].map((ch) => ch === 'x'))]),
) as Record<Genre, boolean[][]>;

type PlanName = 'statement' | 'twice' | 'riff' | 'ostinato' | 'sequence' | 'varied' | 'breath';
const PLAN_WEIGHTS: Record<Genre, Record<PlanName, number>> = {
  house: { statement: 0.15, twice: 0.1, riff: 0.22, ostinato: 0.1, sequence: 0.08, varied: 0.13, breath: 0.22 },
  electronic: { statement: 0.18, twice: 0.15, riff: 0.2, ostinato: 0.12, sequence: 0.15, varied: 0.12, breath: 0.08 },
  lofi: { statement: 0.28, twice: 0.18, riff: 0.12, ostinato: 0.03, sequence: 0.15, varied: 0.16, breath: 0.08 },
  ambient: { statement: 0.35, twice: 0.2, riff: 0.1, ostinato: 0, sequence: 0.15, varied: 0.2, breath: 0 },
  cinematic: { statement: 0.3, twice: 0.2, riff: 0.1, ostinato: 0, sequence: 0.2, varied: 0.2, breath: 0 },
};
const WALK_PLANS: Partial<Record<PlanName, number>> = { statement: 0.6, sequence: 0.2, varied: 0.2 };

/** What a bar plays: the motif, its varied restatement, a response, a cadence, or nothing ('-'). */
type BarKind = 'm' | 'mv' | 'r' | 'cad' | 'mEnd' | 'rEnd' | '-';
const PLANS: Record<PlanName, BarKind[]> = {
  statement: ['m', 'r', 'm', 'cad'], // call, answer, call, resolve
  twice: ['m', 'm', 'r', 'cad'], // say it twice, then extend and resolve
  riff: ['m', 'r', 'm', 'rEnd'], // a two-bar riff; the last note settles
  ostinato: ['m', 'm', 'm', 'mEnd'], // one-bar riff over moving chords
  sequence: ['m', 'm', 'm', 'cad'], // the motif stepping down (or up) each bar
  varied: ['m', 'r', 'mv', 'cad'], // call, answer, the call with a new ending, resolve
  breath: ['m', '-', 'r', '-'], // call, space, answer, space: less is more (developing phrases resolve in bar 4)
};
/** Per-bar transposition, in multiples of the hook's sequence step. */
const SEQ: Partial<Record<PlanName, number[]>> = { sequence: [0, 1, 2, 0] };

/** The melody's character: how it moves. Chosen per track, before candidates compete. */
export type Character = 'line' | 'pedal' | 'arpeggio' | 'pulse' | 'wide' | 'long';
const CHARACTER_WEIGHTS: Record<Genre, Partial<Record<Character, number>>> = {
  house: { line: 0.24, pedal: 0.2, arpeggio: 0.14, pulse: 0.08, wide: 0.1, long: 0.24 },
  electronic: { line: 0.2, pedal: 0.2, arpeggio: 0.28, pulse: 0.14, wide: 0.12, long: 0.06 },
  lofi: { line: 0.38, pedal: 0.12, arpeggio: 0.2, wide: 0.1, long: 0.2 },
  ambient: { line: 0.45, wide: 0.2, long: 0.35 },
  cinematic: { line: 0.4, arpeggio: 0.1, wide: 0.2, long: 0.3 },
};
/** Riff-like characters need a groove under them; walk mode skips them. */
const WALK_CHARACTERS: Character[] = ['line', 'arpeggio', 'wide', 'long'];

/** What a good shape looks like for each character (used by the scorer). */
interface Profile {
  steps: number; // ideal share of stepwise moves
  repeatMax: number; // repeated notes tolerated before a penalty
  span: [number, number]; // comfortable range in semitones
  leap: number; // penalty per unrecovered leap
  distinct: number; // pitches needed to sound like a tune
  onsets: number; // shift of the rhythm-density target
  anchor: number; // starting register, as a share of the range
  extra: number; // range beyond the usual octave-and-a-third, in scale steps
}
const PROFILES: Record<Character, Profile> = {
  line: { steps: 0.55, repeatMax: 0.4, span: [5, 15], leap: 0.35, distinct: 4, onsets: 0, anchor: 0.4, extra: 0 },
  pedal: { steps: 0.15, repeatMax: 0.3, span: [4, 14], leap: 0.05, distinct: 3, onsets: 1, anchor: 0.3, extra: 1 },
  arpeggio: { steps: 0.15, repeatMax: 0.25, span: [7, 17], leap: 0.1, distinct: 4, onsets: 0.5, anchor: 0.3, extra: 2 },
  pulse: { steps: 0.25, repeatMax: 0.8, span: [2, 9], leap: 0.35, distinct: 2, onsets: 1.5, anchor: 0.45, extra: 0 },
  wide: { steps: 0.35, repeatMax: 0.35, span: [9, 20], leap: 0.08, distinct: 4, onsets: -0.5, anchor: 0.2, extra: 2 },
  long: { steps: 0.55, repeatMax: 0.3, span: [4, 12], leap: 0.35, distinct: 3, onsets: -3, anchor: 0.4, extra: 0 },
};

/** A candidate melody, independent of the chords under it. */
export interface Hook {
  seed: number;
  character: Character;
  plan: PlanName;
  cellA: boolean[];
  cellB: boolean[];
  cellCad: boolean[];
  motif: number[];
  /** The motif with a new ending, for the `varied` plan. */
  motifVar: number[];
  /** Transposition per bar in the `sequence` plan, in scale steps. */
  seqStep: number;
  response: number[];
  response2: number[];
  cadA: number[]; // relative to the final note (last entry 0)
  cadB: number[];
  anchor: number;
  respOffset: number;
  lift: number;
  /** How phrase B ends: on the tonic, or on another tone of the chord under it (settled, not closed). */
  endB: 'home' | 'chord';
  /**
   * Phrase C, the peak variation: `climb` lifts the motif higher, `inverted`
   * mirrors it upside down, `dense` adds pickups and passing notes to its rhythm.
   */
  variantC: 'climb' | 'inverted' | 'dense';
  climb: number;
  cellDense: boolean[];
  motifDense: number[];
  response3: number[];
  cadC: number[];
  endC: 'home' | 'chord';
}

// ---------------------------------------------------------------------------

const onsets = (cell: boolean[]) => cell.reduce((n, on) => n + (on ? 1 : 0), 0);

function pickW<T>(rng: Rng, items: readonly T[], weights: readonly number[]): T {
  const total = weights.reduce((a, b) => a + b, 0);
  let x = rng.next() * total;
  for (let i = 0; i < items.length; i++) {
    x -= weights[i];
    if (x < 0) return items[i];
  }
  return items[items.length - 1];
}

/** Metric weight of a step: how "heard" a note there is. Long notes count as strong. */
function stepWeight(s: number, len: number, genre: Genre): number {
  let w = s === 0 ? 1 : s === 8 ? 0.9 : s % 4 === 0 ? 0.75 : s % 2 === 0 ? (genre === 'house' ? 0.7 : 0.45) : 0.25;
  if (len >= 4) w = Math.max(w, 0.8);
  return w;
}

/** Note lengths in steps (until the next onset in the bar, or 4 past the last). */
function lengths(cell: boolean[]): number[] {
  const idx = cell.flatMap((on, i) => (on ? [i] : []));
  return idx.map((s, j) => (j + 1 < idx.length ? idx[j + 1] - s : Math.min(8, 16 - s)));
}

/** Procedural rhythm (walk mode), with the same per-genre feel as the original sequencer. */
function walkCell(rng: Rng, genre: Genre, d: number): boolean[] {
  const house = genre === 'house';
  const out = new Array<boolean>(16).fill(false);
  let last = -3;
  for (let i = 0; i < 16; i++) {
    const p = house
      ? (i % 4 === 2 ? 0.55 : i % 4 === 0 ? 0.3 : i % 2 === 1 ? 0.12 + d * 0.15 : 0.15)
      : (i % 8 === 0 ? 0.3 + d * 0.4 : i % 4 === 0 ? 0.1 + d * 0.3 : i % 2 === 0 ? d * 0.15 : d * 0.03);
    if (i - last >= 2 && rng.chance(p)) {
      out[i] = true;
      last = i;
    }
  }
  if (!out.some(Boolean)) out[house ? 2 : 0] = true;
  return out;
}

/**
 * Interval pattern of `count` notes, relative to the first (0). Mostly steps;
 * leaps are rarer, larger with more adventure, and usually recovered by a step
 * back the other way. Drifts back toward the start so motifs stay compact.
 */
function intervals(rng: Rng, count: number, mode: MelodyMode, genre: Genre, a: number, approachLast = false): number[] {
  const mags = [0, 1, 2, 3, 4, 7];
  const w = mode === 'hook'
    ? [genre === 'house' ? 0.26 : 0.18, 0.42, 0.22, 0.07 + 0.08 * a, 0.04 + 0.06 * a, (genre === 'house' || genre === 'electronic' ? 0.025 : 0.005) + 0.04 * a]
    : [0.08, 0.5, 0.26, 0.09 + 0.06 * a, 0.04 + 0.04 * a, 0.01 * a];
  const out = [0];
  let prev = 0;
  for (let i = 1; i < count; i++) {
    const cur = out[i - 1];
    let move: number;
    if (Math.abs(prev) >= 3 && rng.chance(0.85 - 0.3 * a)) {
      move = -Math.sign(prev) * pickW(rng, [1, 2], [0.75, 0.25]);
    } else if (approachLast && i === count - 1) {
      move = pickW(rng, [-1, 1, 0, -2, 2], [0.4, 0.3, 0.1, 0.1, 0.1]);
    } else {
      const m = pickW(rng, mags, w);
      const pUp = cur > 2 ? 0.3 : cur < -2 ? 0.7 : 0.5;
      move = m === 0 ? 0 : rng.chance(pUp) ? m : -m;
    }
    out.push(cur + move);
    prev = move;
  }
  return out;
}

/**
 * Interval pattern for a character. `line` and `long` use the stepwise
 * generator above; the others have their own idioms. `n` is the number of
 * melodic scale notes per octave.
 */
function shapedIntervals(rng: Rng, count: number, ch: Character, mode: MelodyMode, genre: Genre, a: number, n: number, approachLast = false): number[] {
  if (ch === 'line' || ch === 'long' || count < 2) return intervals(rng, count, mode, genre, a, approachLast);
  const out = [0];
  if (ch === 'pedal') {
    // Alternate a fixed pedal note with a moving line above (or below) it.
    const sign = rng.chance(0.35) ? -1 : 1;
    const lineFirst = rng.chance(0.3);
    let line = pickW(rng, [2, 3, 4], [0.4, 0.35, 0.25]);
    const raw: number[] = [];
    for (let i = 0; i < count; i++) {
      if (lineFirst ? i % 2 === 0 : i % 2 === 1) {
        raw.push(sign * line);
        line = Math.max(1, Math.min(6, line + pickW(rng, [-1, 1, 0, 2, -2], [0.35, 0.35, 0.1, 0.1, 0.1])));
      } else raw.push(0);
    }
    return raw.map((x) => x - raw[0]);
  }
  let dir = rng.chance(0.6) ? 1 : -1;
  for (let i = 1; i < count; i++) {
    const cur = out[i - 1];
    let move: number;
    if (ch === 'arpeggio') {
      // Through the chord in thirds, turning now and then.
      if (rng.chance(0.3)) dir = -dir;
      if (cur > 6) dir = -1;
      if (cur < -4) dir = 1;
      move = dir * pickW(rng, [2, 1, 4, 3], [0.6, 0.15, 0.15, 0.1]);
    } else if (ch === 'pulse') {
      // Mostly the same note; neighbour flicks that snap back.
      const x = rng.next();
      move = cur !== 0 && rng.chance(0.6) ? -cur : x < 0.62 ? 0 : x < 0.85 ? (rng.chance(0.5) ? 1 : -1) : x < 0.95 ? (rng.chance(0.5) ? 2 : -2) : 4;
    } else {
      // Wide: octave and fifth leaps, filled in by steps back the other way.
      const prev = i > 1 ? out[i - 1] - out[i - 2] : 0;
      if (Math.abs(prev) >= 4 && rng.chance(0.7)) move = -Math.sign(prev) * pickW(rng, [1, 2], [0.7, 0.3]);
      else {
        const m = pickW(rng, [1, 2, 4, n], [0.3, 0.2, 0.25, 0.25 + 0.1 * a]);
        move = (cur > 3 ? -1 : cur < -3 ? 1 : rng.chance(0.5) ? 1 : -1) * m;
      }
    }
    if (approachLast && i === count - 1 && Math.abs(move) > 2) move = Math.sign(move) || 1;
    out.push(cur + move);
  }
  return out;
}

/**
 * Vary a library rhythm the way producers do: displace it by a 16th or an
 * 8th, add or drop a note, or splice it with another cell. Keeps the idiom,
 * multiplies the vocabulary.
 */
function mutateCell(rng: Rng, cell: boolean[], lib: boolean[][]): boolean[] {
  const r = rng.next();
  if (r < 0.35) return cell;
  let c = [...cell];
  if (r < 0.55) {
    const k = pickW(rng, [1, -1, 2, -2, 4], [0.2, 0.2, 0.25, 0.2, 0.15]);
    c = c.map((_, i) => cell[(i - k + 16) % 16]);
  } else if (r < 0.7) {
    const free = c.flatMap((on, i) => (!on && !c[(i + 15) % 16] && !c[(i + 1) % 16] ? [i] : []));
    if (free.length) c[pickW(rng, free, free.map((i) => (i % 2 === 0 ? 2 : 1)))] = true;
  } else if (r < 0.85) {
    const on = c.flatMap((x, i) => (x && i !== c.indexOf(true) ? [i] : []));
    if (on.length > 1) c[rng.pick(on)] = false;
  } else {
    const other = rng.pick(lib);
    c = c.map((x, i) => (i < 8 ? x : other[i]));
  }
  return onsets(c) >= 2 ? c : cell;
}

/** Metric weight at or above which a note is heard as structural. */
const STRONG = 0.7;
/** Chord credit at or above which a note sounds settled (chord tones; 7ths in house). */
const STABLE = 0.75;

/** Per-cell onset positions and metric weights, computed once per cell. */
const cellInfo = new WeakMap<boolean[], { idx: number[]; wts: number[] }>();
function info(cell: boolean[], genre: Genre) {
  let x = cellInfo.get(cell);
  if (!x) {
    const idx = cell.flatMap((on, i) => (on ? [i] : []));
    const lens = lengths(cell);
    x = { idx, wts: idx.map((s, j) => stepWeight(s, lens[j], genre)) };
    cellInfo.set(cell, x);
  }
  return x;
}

// ---------------------------------------------------------------------------

export class Melody {
  readonly hook: Hook;
  readonly character: Character;
  readonly score: number;
  private readonly o: MelodyOptions;
  private readonly allowed: number[];
  private readonly n: number;
  private readonly maxIdx: number;
  private readonly profile: Profile;
  /** Per-track shift of the rhythm density target, so tracks don't all pick the same cells. */
  private readonly onsetJitter: number;
  private readonly semis: readonly number[];
  private readonly cache = new Map<string, Phrase>();
  private readonly chordCache = new Map<number, Chord>();
  private readonly sal: number;

  constructor(rng: Rng, opts: MelodyOptions) {
    this.o = opts;
    this.allowed = melodicDegrees(opts.scale);
    this.n = this.allowed.length;
    this.semis = SCALES[opts.scale];
    const contexts = (opts.contexts.length ? opts.contexts : [[1, 1, 1, 1]]).map((w) => w.map((c) => this.chord(c)));
    const count = opts.candidates ?? (opts.mode === 'hook' ? 160 : 120);

    // Character first, by weighted chance: candidates then compete within it.
    const pre = rng.fork(11);
    this.sal = opts.salience ?? 0.5;
    const weights = CHARACTER_WEIGHTS[opts.genre];
    const chars = (Object.keys(weights) as Character[]).filter((c) => opts.mode === 'hook' || WALK_CHARACTERS.includes(c));
    // The attention budget tilts the character: low-key characters for focus, showy ones for energize.
    const lean = (c: Character) => (c === 'pulse' || c === 'pedal' || c === 'long' ? 1 + 2.5 * (0.5 - this.sal) : c === 'wide' || c === 'arpeggio' ? 0.4 + 1.2 * this.sal : 1);
    this.character = pickW(pre, chars, chars.map((c) => Math.max(0.01, (weights[c] ?? 0) * lean(c))));
    this.profile = PROFILES[this.character];
    // Wider characters get more room, but never past an octave and a sixth above the tonic.
    let maxIdx = this.n + 3 + this.profile.extra;
    while (maxIdx > this.n + 3 && this.deg(maxIdx) > 12) maxIdx--;
    this.maxIdx = maxIdx;
    this.onsetJitter = pre.range(-1.5, 1.5);

    // Two stages keep this fast: rate every candidate on one chord window, then
    // re-rate the most promising ones on all the windows the track plays.
    const quick = [contexts[0]];
    const all: { hook: Hook; score: number }[] = [];
    for (let i = 0; i < count; i++) {
      const hook = this.candidate(rng.fork(1000 + i));
      all.push({ hook, score: this.rate(hook, quick, false) });
    }
    all.sort((a, b) => b.score - a.score);
    const pool = all.slice(0, 24);
    for (const p of pool) p.score = this.rate(p.hook, contexts, true);
    // Probability-weighted choice: the best usually wins; adventure lets runners-up through.
    const best = Math.max(...pool.map((p) => p.score));
    const temp = (0.06 + 0.45 * opts.adventure) * (1.3 - 0.6 * this.sal);
    const chosen = pickW(rng.fork(7), pool, pool.map((p) => Math.exp((p.score - best) / temp)));
    this.hook = chosen.hook;
    this.score = chosen.score;
  }

  /**
   * The phrase (0 = statement, 1 = development, 2 = peak variation) realised
   * over four bars of chords, with a hook treatment (see form.ts). Cached.
   */
  phrase(which: 0 | 1 | 2, chords: ChordLike[], treatment: HookTreatment = 'full'): Phrase {
    const cs = chords.map((c) => this.chord(c));
    const t = treatment === 'octave' ? 'full' : treatment; // octave doubling is played by the sequencer
    const key = `${which}:${t}:${cs.map(chordKey).join(',')}`;
    let p = this.cache.get(key);
    if (!p) {
      const full = this.toDegrees(this.realize(this.hook, which, cs));
      p = t === 'full' ? full : treat(full, t);
      this.cache.set(key, p);
    }
    return p;
  }

  private chord(c: ChordLike): Chord {
    if (typeof c !== 'number') return c;
    let x = this.chordCache.get(c);
    if (!x) this.chordCache.set(c, (x = diatonicChord(this.o.scale, c, this.o.sevenths ? 4 : 3)));
    return x;
  }

  // ---- pitch helpers (k = index into the melodic scale) ----

  private deg(k: number): number {
    const n = this.n;
    return Math.floor(k / n) * 7 + this.allowed[((k % n) + n) % n];
  }

  private kOf(degree: number): number {
    const oct = Math.floor(degree / 7);
    const i = this.allowed.indexOf(((degree % 7) + 7) % 7);
    return oct * this.n + Math.max(0, i);
  }

  private semi(k: number): number {
    const d = this.deg(k);
    return Math.floor(d / 7) * 12 + this.semis[((d % 7) + 7) % 7];
  }

  /** Interval of a note above a chord's root, in semitones (0–11). */
  private rel(k: number, chord: Chord): number {
    return (((this.semi(k) - chord.root) % 12) + 12) % 12;
  }

  /** How well a note fits a chord: triad tones 1, sounding colour tones 0.75, other sevenths/ninths partial, clashes 0. */
  private credit(k: number, chord: Chord): number {
    const rel = this.rel(k, chord);
    const tones = chord.tones.map((t) => t % 12);
    if (tones.slice(0, 3).includes(rel)) return 1;
    if (tones.slice(3).includes(rel)) return 0.75;
    const sev = tones.slice(3).find((t) => t === 10 || t === 11 || t === 9);
    if (rel === 10 || rel === 11) return sev !== undefined ? 0 : this.o.sevenths ? 0.75 : 0.35;
    if (rel === 2) return this.o.genre === 'house' ? 0.35 : 0.2;
    return 0;
  }

  // ---- candidate generation ----

  private candidate(rng: Rng): Hook {
    const { genre, mode, density: d, adventure: a } = this.o;
    const ch = this.character, prof = this.profile;
    let cellA: boolean[], cellB: boolean[];
    if (mode === 'hook') {
      const lib = CELL_LIB[genre];
      // House hooks sit lower: a few well-placed notes over a busy groove carry further than a chatty line.
      const target = (genre === 'house' ? 1.5 + d * 3.5 : 2.5 + d * 4.5) + prof.onsets + this.onsetJitter;
      const w = lib.map((c) => Math.exp(-Math.abs(onsets(c) - target) / 2));
      cellA = mutateCell(rng, pickW(rng, lib, w), lib);
      cellB = rng.chance(0.3) ? cellA : mutateCell(rng, pickW(rng, lib, w), lib);
    } else {
      const dd = ch === 'long' ? d * 0.4 : d;
      cellA = walkCell(rng, genre, dd);
      cellB = walkCell(rng, genre, dd);
    }
    if (ch === 'long') {
      // Few, held notes.
      const thin = (c: boolean[]) => {
        const out = [...c];
        while (onsets(out) > 3) {
          const on = out.flatMap((x, i) => (x && i !== out.indexOf(true) ? [i] : []));
          out[rng.pick(on)] = false;
        }
        return out;
      };
      cellA = thin(cellA);
      cellB = thin(cellB);
    }
    // Cadence rhythm: the first half of the answer, then a held note.
    const cellCad = cellB.map((on, i) => on && i <= 8);
    if (onsets(cellCad) < 2) {
      cellCad[0] = true;
      cellCad[8] = true;
    }
    const planW = mode === 'hook' ? PLAN_WEIGHTS[genre] : WALK_PLANS;
    const plan: PlanName = pickW(rng, Object.keys(planW) as PlanName[], Object.values(planW) as number[]);
    const n = this.n;
    const motif = shapedIntervals(rng, onsets(cellA), ch, mode, genre, a, n);
    // Varied restatement: keep the first half of the motif, write a new tail from there.
    const cut = Math.max(1, Math.ceil(motif.length / 2));
    const tail = shapedIntervals(rng, motif.length - cut + 1, ch, mode, genre, a, n).map((x) => x + motif[cut - 1]);
    const motifVar = [...motif.slice(0, cut), ...tail.slice(1)];
    const ncad = onsets(cellCad);
    const rel = (xs: number[]) => xs.map((x) => x - xs[xs.length - 1]);

    // Phrase C material: the motif's rhythm with one or two added pickups, filled with passing/neighbour notes.
    const cellDense = [...cellA];
    for (let add = rng.chance(0.5) ? 2 : 1; add > 0; add--) {
      const free = cellDense.flatMap((on, i) => (on ? [] : [i]));
      if (!free.length) break;
      cellDense[pickW(rng, free, free.map((i) => (cellDense[(i + 1) % 16] ? 3 : i % 2 === 0 ? 1.5 : 0.5)))] = true;
    }
    const motifDense: number[] = [];
    let mi = 0;
    cellDense.forEach((on, i) => {
      if (!on) return;
      if (cellA[i]) {
        motifDense.push(motif[mi++]);
      } else {
        const prev = motifDense.length ? motifDense[motifDense.length - 1] : motif[0];
        const next = mi < motif.length ? motif[mi] : prev;
        motifDense.push(next === prev ? prev + (rng.chance(0.5) ? 1 : -1) : prev + Math.sign(next - prev));
      }
    });
    return {
      seed: Math.floor(rng.next() * 2 ** 31),
      plan,
      cellA,
      cellB,
      cellCad,
      character: ch,
      motif,
      motifVar,
      seqStep: pickW(rng, [-1, 1, -2], [0.55, 0.3, 0.15]),
      response: shapedIntervals(rng, onsets(cellB), ch, mode, genre, a, n),
      response2: shapedIntervals(rng, onsets(cellB), ch, mode, genre, a, n),
      // Cadences approach their final note by step, whatever the character.
      cadA: rel(intervals(rng, ncad, mode, genre, a, true)),
      cadB: rel(intervals(rng, ncad, mode, genre, a, true)),
      anchor: Math.round(this.maxIdx * prof.anchor) + rng.int(-2, 2),
      respOffset: motif[motif.length - 1] + pickW(rng, [-1, 1, -2, 2, 0], [0.3, 0.3, 0.15, 0.15, 0.1]),
      lift: pickW(rng, [2, 1, 3], [0.6, 0.25, 0.15]),
      endB: rng.chance(0.55 - 0.35 * a) ? 'home' : 'chord',
      variantC: pickW(rng, ['climb', 'inverted', 'dense'] as const, ch === 'pulse' ? [0.5, 0.15, 0.35] : ch === 'long' ? [0.5, 0.3, 0.2] : [0.4, 0.3, 0.3]),
      climb: pickW(rng, [2, 3, 4], [0.5, 0.25, 0.25]),
      cellDense,
      motifDense,
      response3: shapedIntervals(rng, onsets(cellB), ch, mode, genre, a, n),
      cadC: rel(intervals(rng, ncad, mode, genre, a, true)),
      endC: rng.chance(0.5 - 0.3 * a) ? 'home' : 'chord',
    };
  }

  // ---- realisation over chords ----

  /**
   * Place an interval pattern near `nominal` (shape intact). It stays put if it
   * can: a riff held over a moving chord is where good tension comes from. It
   * only shifts to avoid clashes that would not resolve.
   */
  private place(rel: number[], cell: boolean[], nominal: number, chord: Chord, prevLast: number | null): number[] {
    const { wts } = info(cell, this.o.genre);
    let best: number[] = [];
    let bestScore = -Infinity;
    for (const shift of [0, -1, 1, -2, 2]) {
      const ks = rel.map((r) => nominal + shift + r);
      const lo = Math.min(...ks), hi = Math.max(...ks);
      const outside = Math.max(0, -lo) + Math.max(0, hi - this.maxIdx);
      let unresolved = 0, tw = 0;
      ks.forEach((k, j) => {
        tw += wts[j];
        if (wts[j] < STRONG) return;
        const c = this.credit(k, chord);
        if (c >= STABLE) return;
        // The bar's last note may resolve into the next bar: count it half.
        // A pedal or repeated note held against the chord is a device, not a mistake: count it lightly.
        const held = k === ks[j - 1] || k === ks[j - 2];
        const resolves = j + 1 < ks.length ? this.resolvesTo(k, ks[j + 1], chord) : null;
        unresolved += (resolves === null ? 0.5 : resolves ? 0 : held ? 0.3 : 1) * wts[j] * (c === 0 ? 1 : 0.4);
      });
      const jump = prevLast === null ? 0 : Math.max(0, Math.abs(ks[0] - prevLast) - 4);
      const sc = -0.6 * (unresolved / tw) - 0.25 * Math.abs(shift) - 0.4 * outside - 0.1 * jump;
      if (sc > bestScore) {
        bestScore = sc;
        best = ks;
      }
    }
    return best.map((k) => Math.max(0, Math.min(this.maxIdx, k)));
  }

  /**
   * Pick a closing note. `home`: the tonic. `chord`: any settled tone of the
   * chord underneath (3rd and 5th favoured). `open`: a half-cadence tone
   * (5th, 3rd or 2nd) that leaves the phrase hanging.
   */
  private target(end: 'home' | 'chord' | 'open', nominal: number, chord: Chord): number {
    if (end === 'chord') {
      let best = nominal, bestScore = -Infinity;
      for (let k = 0; k <= this.maxIdx; k++) {
        if (this.credit(k, chord) < 1) continue;
        const sc = (this.rel(k, chord) === 0 ? 0.6 : 1) - 0.15 * Math.abs(k - nominal);
        if (sc > bestScore) {
          bestScore = sc;
          best = k;
        }
      }
      return best;
    }
    const prefs: Record<number, number> = end === 'home' ? { 0: 1 } : { 4: 1, 2: 0.8, 1: 0.7 };
    let best = this.kOf(0), bestScore = -Infinity;
    for (let k = 0; k <= this.maxIdx; k++) {
      const p = prefs[((this.deg(k) % 7) + 7) % 7];
      if (p === undefined) continue;
      const sc = p + 0.6 * this.credit(k, chord) - 0.15 * Math.abs(k - nominal);
      if (sc > bestScore) {
        bestScore = sc;
        best = k;
      }
    }
    return best;
  }

  /**
   * Fix strong-beat clashes that go nowhere: a dissonance that steps onto a
   * chord tone is left alone (that is tension that resolves); one that doesn't
   * is usually nudged onto a neighbouring chord tone.
   */
  private snap(ks: number[], cell: boolean[], chord: Chord, rng: Rng, keepLast: boolean) {
    const { wts } = info(cell, this.o.genre);
    for (let j = 0; j < ks.length - (keepLast ? 1 : 0); j++) {
      if (wts[j] < STRONG || this.credit(ks[j], chord) > 0) continue; // colour tones (7ths, 9ths) stay
      if (ks[j] === ks[j - 1] || ks[j] === ks[j - 2]) continue; // pedals and repeated notes stay
      if (j + 1 < ks.length && this.resolvesTo(ks[j], ks[j + 1], chord)) continue;
      if (j + 1 >= ks.length) continue; // may resolve into the next bar
      if (rng.chance(0.4 + this.o.adventure * 0.5)) continue;
      for (const dlt of [-1, 1]) {
        const k = ks[j] + dlt;
        if (k < 0 || k > this.maxIdx || this.credit(k, chord) < 0.75) continue;
        if (j > 0 && Math.abs(k - ks[j - 1]) > 4) continue;
        if (j + 1 < ks.length && Math.abs(ks[j + 1] - k) > 4) continue;
        ks[j] = k;
        break;
      }
    }
  }

  /** k-indices (or null) for 64 steps. */
  private realize(h: Hook, which: 0 | 1 | 2, chords: Chord[]): (number | null)[] {
    const ckey = chords.reduce((a, c) => Math.imul(a, 31) + c.root * 17 + c.tones.length * 5 + c.tones[1] + (c.bass ?? 0) * 3, 1);
    const rng = new Rng(h.seed ^ (which * 7919) ^ Math.imul(ckey, 104729));
    const out: (number | null)[] = new Array(64).fill(null);
    const dev = which >= 1;
    const peak = which === 2;
    const lift = which === 0 ? 0 : which === 1 ? h.lift : h.lift + (h.variantC === 'climb' ? h.climb : 0);
    const base = h.anchor + lift;
    let prevLast: number | null = null;
    PLANS[h.plan].forEach((kind, bar) => {
      const chord = chords[bar] ?? chords[0];
      let cell: boolean[], ks: number[];
      // Developing phrases always close their last bar; ostinato B and C vary their second bar.
      const k2 = dev && bar === 3 ? 'cad' : dev && h.plan === 'ostinato' && bar === 1 ? 'r' : kind;
      if (k2 === '-') return; // a bar of space; the next bar picks up from the last note
      const seq = (SEQ[h.plan]?.[bar] ?? 0) * h.seqStep;
      if (k2 === 'm' || k2 === 'mEnd' || k2 === 'mv') {
        let rel = k2 === 'mv' ? h.motifVar : h.motif;
        cell = h.cellA;
        if (peak && h.variantC === 'dense' && k2 !== 'mv') {
          cell = h.cellDense;
          rel = h.motifDense;
        } else if (peak && h.variantC === 'inverted') rel = rel.map((x) => -x);
        ks = this.place(rel, cell, base + seq, chord, prevLast);
      } else if (k2 === 'r' || k2 === 'rEnd') {
        cell = h.cellB;
        ks = this.place([h.response, h.response2, h.response3][which], cell, base + h.respOffset, chord, prevLast);
      } else {
        cell = h.cellCad;
        const tgt = this.target(which === 0 ? 'open' : which === 1 ? h.endB : h.endC, prevLast ?? base, chord);
        ks = [h.cadA, h.cadB, h.cadC][which].map((r) => Math.max(0, Math.min(this.maxIdx, tgt + r)));
      }
      const endsOpen = k2 === 'mEnd' || k2 === 'rEnd';
      if (endsOpen) ks[ks.length - 1] = this.target('open', ks[ks.length - 1], chord);
      this.snap(ks, cell, chord, rng, k2 === 'cad' || endsOpen);
      let j = 0;
      cell.forEach((on, s) => {
        if (on) out[bar * 16 + s] = ks[j++];
      });
      prevLast = ks[ks.length - 1];
    });
    return out;
  }

  private toDegrees(p: (number | null)[]): Phrase {
    return p.map((k) => (k === null ? null : this.deg(k)));
  }

  // ---- scoring ----

  /** Score a hook over the given chord contexts. Higher is better; roughly 0–8. */
  private rate(h: Hook, contexts: Chord[][], withPeak: boolean): number {
    let harmony = 0, shape = 0, n = 0;
    for (const which of (withPeak ? [0, 1, 2] : [0, 1]) as (0 | 1 | 2)[]) {
      contexts.forEach((ctx, ci) => {
        if (which === 2 && ci > 0) return; // the peak variation: one window is enough
        const p = this.realize(h, which, ctx);
        harmony += this.tensionScore(p, ctx, which);
        // Shape barely depends on chords: rate it on the first context only.
        if (ci === 0) shape += this.shapeScore(p) + this.catchScore(p);
        n++;
      });
    }
    return harmony / n + shape / 2;
  }

  private notesOf(p: (number | null)[]): { s: number; k: number; len: number }[] {
    const out: { s: number; k: number; len: number }[] = [];
    p.forEach((k, s) => {
      if (k !== null) out.push({ s, k, len: 0 });
    });
    out.forEach((x, i) => (x.len = Math.min(8, (out[i + 1]?.s ?? 64) - x.s)));
    return out;
  }

  /** Does a non-chord tone resolve: step (or hold, if the chord changes) onto a chord tone? */
  private resolvesTo(k: number, next: number, nextChord: Chord): boolean {
    return Math.abs(next - k) <= 1 && this.credit(next, nextChord) >= STABLE;
  }

  /** Strong-beat tension and how it resolves, per phrase. */
  tension(p: (number | null)[], chordsIn: ChordLike[]) {
    const chords = chordsIn.map((c) => this.chord(c));
    const notes = this.notesOf(p);
    const chordAt = (s: number) => chords[Math.floor(s / 16)] ?? chords[0];
    let strong = 0, tense = 0, unresolved = 0;
    const perBar = [0, 0, 0, 0];
    notes.forEach((x, i) => {
      const w = stepWeight(x.s % 16, x.len, this.o.genre);
      if (w < STRONG) return;
      strong += w;
      const c = this.credit(x.k, chordAt(x.s));
      if (c >= STABLE) return;
      const amount = w * (c === 0 ? 1 : 0.5); // 7ths and 9ths are milder colour
      tense += amount;
      perBar[Math.floor(x.s / 16)] += amount;
      const nx = notes[i + 1];
      const held = notes[i - 1]?.k === x.k || notes[i - 2]?.k === x.k;
      if (!nx || nx.s - x.s > 8 || !this.resolvesTo(x.k, nx.k, chordAt(nx.s))) unresolved += amount * (c === 0 ? 1 : 0.4) * (held ? 0.3 : 1);
    });
    return { share: strong ? tense / strong : 0, unresolved: strong ? unresolved / strong : 0, perBar };
  }

  /**
   * Reward deliberate tension that resolves: about `target` of the strong-beat
   * weight off the chord (more with adventure), clashes that step onto a chord
   * tone, tension in the middle of the phrase, release at the end.
   */
  private tensionScore(p: (number | null)[], chords: Chord[], which: 0 | 1 | 2): number {
    const t = this.tension(p, chords);
    const target = 0.3 + 0.3 * this.o.adventure + (which === 2 ? 0.05 : 0);
    let sc = 1.6 * (1 - Math.min(1, Math.abs(t.share - target) / 0.22));
    sc -= 1.8 * t.unresolved;
    // Build then release: more tension in bars 2–3 than in the closing bar.
    const middle = (t.perBar[1] + t.perBar[2]) / 2;
    if (middle > 0 && t.perBar[3] <= middle) sc += 0.5;
    // The phrase must land: phrase B ends on the key's home note or on the chord under it.
    const notes = this.notesOf(p);
    const last = notes[notes.length - 1];
    if (last) {
      const settled = this.credit(last.k, chords[3] ?? chords[0]) >= STABLE || ((this.deg(last.k) % 7) + 7) % 7 === 0;
      sc += settled ? 0.4 : which === 1 ? -0.8 : 0;
    }
    return sc;
  }

  /** Context-free traits of a good line: steps over leaps, recovered leaps, a single climax, a comfortable range. */
  private shapeScore(p: (number | null)[]): number {
    const notes = this.notesOf(p);
    if (notes.length < 3) return 0;
    const semis = notes.map((x) => this.semi(x.k));
    const moves = semis.slice(1).map((s, i) => s - semis[i]);
    const kMoves = notes.slice(1).map((x, i) => x.k - notes[i].k);
    const m = moves.length;
    const prof = this.profile;
    let sc = 0;

    // Step/repeat balance as the character wants it (a singing line steps; an arpeggio doesn't).
    const steps = kMoves.filter((d) => Math.abs(d) === 1).length / m;
    const repeats = kMoves.filter((d) => d === 0).length / m;
    sc += 1.4 * (1 - Math.min(1, Math.abs(steps - prof.steps) * 2));
    sc -= 1.2 * Math.max(0, repeats - prof.repeatMax - (this.o.genre === 'house' ? 0.05 : 0));

    // Leaps (a fourth or more) should be recovered by a step back the other way.
    let unrecovered = 0, bad = 0;
    for (let i = 0; i < m; i++) {
      const a = Math.abs(moves[i]);
      if (a >= 5 && a !== 12) {
        const next = moves[i + 1];
        if (next === undefined || Math.sign(next) === Math.sign(moves[i]) || Math.abs(next) > a) unrecovered++;
      }
      if (a === 6 || (a > 9 && a !== 12)) bad++; // tritones, awkward large leaps
    }
    sc -= prof.leap * unrecovered + 0.5 * bad;

    // Range that suits the character.
    const span = Math.max(...semis) - Math.min(...semis);
    const [lo, hi] = prof.span;
    sc += span < lo ? -0.6 : span > hi ? -0.4 * ((span - hi) / 3 + 1) : 0.5;

    // One clear high point, not at the very start.
    const top = Math.max(...semis);
    const topBars = new Set(notes.filter((_, i) => semis[i] === top).map((x) => Math.floor(x.s / 16)));
    const firstTop = notes.findIndex((_, i) => semis[i] === top) / notes.length;
    sc += topBars.size <= 2 ? 0.4 : 0;
    sc += firstTop > 0.15 ? 0.3 : 0;

    // Enough different notes to be a tune; no long scale runs (they sound like exercises).
    const distinct = new Set(semis).size;
    sc += distinct >= prof.distinct ? 0.4 : distinct === prof.distinct - 1 ? 0 : -0.8;
    let run = 1, longest = 1;
    for (let i = 1; i < m; i++) {
      run = Math.abs(kMoves[i]) === 1 && Math.sign(kMoves[i]) === Math.sign(kMoves[i - 1]) ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    sc -= longest >= 4 ? 0.3 * (longest - 3) : 0;

    // A clean ending: a stable scale tone (whether it is the tonic is the hook's own choice).
    const last = notes[notes.length - 1];
    const lastDeg = ((this.deg(last.k) % 7) + 7) % 7;
    sc += lastDeg === 0 || lastDeg === 2 || lastDeg === 4 ? 0.3 : 0;
    return sc;
  }

  /**
   * Catchiness and attention, weighted by the salience budget:
   * - an arch: the middle of the phrase sits higher than its start and end;
   * - one distinctive interval (rare for this character), not many;
   * - medium predictability under a simple expectation model;
   * - a cap on distinct pitches for low-salience (focus) tracks.
   */
  private catchScore(p: (number | null)[]): number {
    const notes = this.notesOf(p);
    if (notes.length < 4) return 0;
    const semis = notes.map((x) => this.semi(x.k));
    const w = 0.4 + 1.2 * this.sal;
    let sc = 0;

    // Arch contour across the whole phrase.
    const third = (lo: number, hi: number) => {
      const xs = semis.filter((_, i) => notes[i].s >= lo && notes[i].s < hi);
      return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
    };
    const a = third(0, 21), b = third(21, 43), c = third(43, 64);
    if (a !== null && b !== null && c !== null && b >= a && b > c) sc += 0.35 * w;

    // One distinctive interval.
    const moves = semis.slice(1).map((x, i) => Math.abs(x - semis[i]));
    const leapy = this.character === 'arpeggio' || this.character === 'wide' || this.character === 'pedal';
    const rare = moves.filter((m) => (leapy ? m === 8 || m === 9 || m === 10 : m >= 5 && m !== 6 && m !== 11 && m <= 12)).length;
    if (rare >= 1 && rare <= Math.max(2, moves.length * 0.2)) sc += 0.3 * w;

    // Medium predictability (inverted U).
    const ic = informationContent(semis);
    sc += 0.6 * (1 - Math.min(1, Math.abs(ic - IC_TARGET) / 0.9));

    // Attention budget: few distinct pitches for focus.
    const distinct = new Set(semis).size;
    const budget = 3 + Math.round(this.sal * 5);
    if (distinct > budget) sc -= 0.45 * (distinct - budget);
    return sc;
  }
}

/** Typical melodic interval sizes (semitones, either direction) in tonal melodies: small steps dominate. */
const INTERVAL_PRIOR: Record<number, number> = { 0: 0.17, 1: 0.16, 2: 0.25, 3: 0.12, 4: 0.1, 5: 0.07, 6: 0.01, 7: 0.04, 8: 0.015, 9: 0.015, 10: 0.008, 11: 0.004, 12: 0.02 };
/** Target mean information content (bits per note): calibrated near the middle of the candidates. */
export const IC_TARGET = 3.6;

/**
 * Mean information content of a line, in bits per note: a long-term model
 * (the prior above) mixed with a short-term model of the line's own
 * intervals so far, as in IDyOM. Repetition makes a line more predictable.
 */
export function informationContent(semis: number[]): number {
  const seen = new Map<number, number>();
  let total = 0, n = 0;
  const K = 3;
  for (let i = 1; i < semis.length; i++) {
    const iv = semis[i] - semis[i - 1];
    const mag = Math.min(12, Math.abs(iv));
    const prior = (INTERVAL_PRIOR[mag] ?? 0.004) / (mag === 0 ? 1 : 2);
    const count = seen.get(iv) ?? 0;
    const p = (prior * K + count) / (K + (i - 1));
    total += -Math.log2(p);
    n++;
    seen.set(iv, count + 1);
  }
  return n ? total / n : 0;
}

/** Hook treatments (see form.ts) applied to a realised four-bar phrase. */
function treat(p: Phrase, t: Exclude<HookTreatment, 'full' | 'octave'>): Phrase {
  const out: Phrase = new Array(64).fill(null);
  if (t === 'tease') {
    for (let s = 0; s < 32; s++) out[s] = p[s];
    return out;
  }
  if (t === 'sparse') {
    // Structural notes only, held: on the beat, or the first note of each bar.
    for (let bar = 0; bar < 4; bar++) {
      let first = true;
      for (let s = bar * 16; s < bar * 16 + 16; s++) {
        if (p[s] === null) continue;
        if (first || s % 4 === 0) out[s] = p[s];
        first = false;
      }
    }
    return out;
  }
  // fragment: the opening notes, repeated faster and faster, dropping out before the end.
  const head: { s: number; d: number }[] = [];
  for (let s = 0; s < 16 && head.length < 3; s++) {
    const d = p[s];
    if (d !== null) head.push({ s, d });
  }
  if (!head.length) return p;
  const start = head[0].s;
  const frag = head.filter((x) => x.s - start < 8).map((x) => ({ off: x.s - start, d: x.d }));
  const place = (at: number, span: number) => {
    for (const f of frag) if (f.off < span && at + f.off < 64) out[at + f.off] = f.d;
  };
  place(0 + start, 16);
  place(16 + start, 8);
  place(24 + start, 8);
  for (let s = 32; s < 48; s += 4) place(s, 4);
  for (let s = 48; s < 60; s += 2) out[s] = frag[0].d;
  return out;
}

/**
 * Velocity per step that follows the line: louder toward the high point,
 * accented on the beat, softer at phrase ends. Null where there's no note.
 */
export function phraseVelocities(p: Phrase): (number | null)[] {
  const idx = p.flatMap((d, s) => (d === null ? [] : [s]));
  if (!idx.length) return p.map(() => null);
  const ds = idx.map((s) => p[s] as number);
  const lo = Math.min(...ds), hi = Math.max(...ds);
  const out: (number | null)[] = p.map(() => null);
  idx.forEach((s, j) => {
    const d = p[s] as number;
    let v = 0.78 + 0.16 * (hi > lo ? (d - lo) / (hi - lo) : 0.5);
    if (s % 4 === 0) v += 0.05;
    const next = idx[j + 1];
    if (next === undefined || (next >= 32 && s < 32) || next - s >= 8) v -= 0.1; // end of a phrase half, or before a rest
    if (j > 0 && s - idx[j - 1] >= 8) v += 0.03; // re-entry after a rest
    out[s] = Math.max(0.55, Math.min(1, v));
  });
  return out;
}

/** Chord context of four bars, simulating the sequencer: a chord lasts `cb` bars, starting at `idx` with `left` bars to go. */
export function chordWindow<T>(prog: T[], idx: number, left: number, cb: number): T[] {
  const out = [prog[idx]];
  for (let i = 1; i < 4; i++) {
    if (left <= 0) {
      idx = (idx + 1) % prog.length;
      left = cb;
    }
    out.push(prog[idx]);
    left--;
  }
  return out;
}

/** The distinct four-bar chord windows a progression produces from a section start. */
export function progressionWindows<T>(prog: T[], cb: number, max = 4): T[][] {
  const cycle = prog.length * cb;
  const seen = new Set<string>();
  const out: T[][] = [];
  for (let start = 0; start < cycle && out.length < max; start += 4) {
    const idx = Math.floor(start / cb) % prog.length;
    const left = cb - (start % cb) - 1;
    const w = chordWindow(prog, idx, left, cb);
    const key = w.map((c) => (typeof c === 'number' ? String(c) : chordKey(c as Chord))).join(',');
    if (!seen.has(key)) {
      seen.add(key);
      out.push(w);
    }
  }
  return out;
}
