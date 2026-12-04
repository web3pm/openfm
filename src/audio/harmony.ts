import type { Recipe } from '../recipe/schema';
import type { Form } from './form';
import { Rng } from './rng';
import { QUALITY, SCALES, chordKey, diatonicChord, isMinorish, makeChord, withNinth, type Chord } from './theory';

/**
 * Harmony planner. Turns the recipe's progression into explicit chords with
 * colour (sevenths, ninths, sus), then plans everything a producer would add
 * on top of a loop:
 *
 * - a reharmonised version with a borrowed chord (♭VII, ♭III, II, III in
 *   major; IV, ♭II in minor) for breakdowns and late sections. Inside a
 *   repetitive, predictable loop, one surprising chord is where the pleasure
 *   is (Cheung et al. 2019). Substitutes that would flatten a note of the
 *   chord they replace (vi → ♭VI, IV → iv) are left out: they are heard as
 *   the track sagging a half step and snapping back, not as colour;
 * - inversions where they turn a leaping bass into a stepwise one;
 * - tonic pedals, turnarounds (V of the next section's first chord) and an
 *   ending that comes home to the tonic (with a Picardy third, sometimes);
 * - richer colour (added ninths) at the peaks;
 * - pushed chords that land a 16th early, before the bar line.
 *
 * The result is a per-bar timeline the sequencer plays and the melody is
 * fitted to, so the two can never disagree.
 */

export interface HarmonyPlan {
  main: Chord[];
  /** The main progression rotated (a different starting point and cadence). */
  alt: Chord[];
  /** The progression with one or two borrowed chords. */
  reharm: Chord[];
  /** Final chord of the track: the tonic (sometimes with a Picardy third). */
  ending: Chord;
  /** Chord changes inside a section land a 16th early. */
  push: boolean;
  /** The colour a chord gets at the peaks. */
  peak(c: Chord): Chord;
  /** The dominant seventh of a chord (secondary dominant / turnaround). */
  dominantOf(c: Chord): Chord;
  /** Pitch classes of the key. */
  key: Set<number>;
}

export interface HarmonyTimeline {
  /** The chord sounding in each bar of the form. */
  chords: Chord[];
  /** Whether a bar re-attacks its chord (a new chord, a new harmonic-rhythm slot, or a section start). */
  attack: boolean[];
}

function chordSize(r: Recipe, rng: Rng): (idx: number) => number {
  const calm = r.mood === 'sleep' || r.mood === 'meditate';
  if (calm) return () => 3;
  if (r.genre === 'house' || r.genre === 'lofi') {
    const ninths = rng.chance(r.genre === 'house' ? 0.6 : 0.5);
    return () => (ninths ? 5 : 4);
  }
  if (r.genre === 'electronic') return (i) => ((r.seed + i) % 2 === 0 ? 4 : 3);
  return () => 3;
}

/** Ambient and cinematic colour: a sus2 or add9 tonic instead of a plain triad (sus2 only with the key's own 2nd). */
function colourTonic(c: Chord, r: Recipe, rng: Rng): Chord {
  if (c.degree !== 1 || c.tones.length > 3 || (r.genre !== 'ambient' && r.genre !== 'cinematic')) return c;
  const x = rng.next();
  if (x < 0.3 && keyPcs(r.scale).has(2)) return { ...c, tones: [0, 2, 7], name: c.name + 'sus2' };
  if (x < 0.6) return withNinth(c, r.scale);
  return c;
}

/** Pitch classes of the key (harmonic minor also keeps the natural minor's ♭7). */
function keyPcs(scale: Recipe['scale']): Set<number> {
  const k = new Set<number>(SCALES[scale]);
  if (scale === 'harmonicMinor') k.add(10);
  return k;
}

const pcs = (c: Chord) => new Set(c.tones.map((t) => (c.root + t) % 12));
const isDim = (c: Chord) => c.tones[1] === 3 && c.tones[2] === 6;

/**
 * Would hearing `to` where `from` was expected sound like the music sagging
 * a half step (and snapping back when `from` returns)? That happens when a
 * note of `from` is replaced by the out-of-key note a semitone below it (vi →
 * ♭VI: A→A♭, E→E♭; IV → iv: A→A♭), or when the chord keeps its root and
 * changes quality, or slides its root by a semitone, onto a chord with notes
 * from outside the key. Out-of-key chords that do none of that (IV → ♭VII,
 * vi → II) are fresh colour instead of a dip; moves inside the key never dip.
 */
export function dips(from: Chord, to: Chord, key: Set<number>): boolean {
  const a = pcs(from), b = pcs(to);
  if ([...b].every((p) => key.has(p))) return false; // moves inside the key are ordinary harmony
  if (to.root === from.root) return chordKey(to) !== chordKey(from);
  const d = (to.root - from.root + 12) % 12;
  if (d === 1 || d === 11) return true;
  for (const p of a) {
    const below = (p + 11) % 12;
    if (!b.has(p) && b.has(below) && !key.has(below)) return true;
  }
  return false;
}

/** The root moves down (by a semitone to a fourth): with a flattened voice on top, the music sinks. */
const falls = (from: Chord, to: Chord) => { const d = (from.root - to.root + 12) % 12; return d >= 1 && d <= 5; };

/**
 * Diminished triads that a mode puts on a strong chord (lydian #iv°, dorian
 * vi°, phrygian v°, mixolydian iii°) sound sour when looped. Each is swapped
 * for an in-key neighbour that shares two of its notes (lydian II, dorian IV,
 * phrygian ♭III, mixolydian v). Not a borrowed chord: a ♭VI in dorian or a
 * IV in lydian flattens the mode's own colour note (A, F#) every time round
 * the loop, which is heard as the whole track sagging a half step. vii° and
 * ii° keep their function and stay.
 */
function tame(c: Chord, r: Recipe, size: number): Chord {
  if (!isDim(c)) return c;
  const to: Partial<Record<Recipe['scale'], [number, number]>> = { lydian: [4, 2], dorian: [6, 4], phrygian: [5, 3], mixolydian: [3, 5] };
  const t = to[r.scale];
  return t && c.degree === t[0] ? diatonicChord(r.scale, t[1], size) : c;
}

/** Colour chords from outside the key, by mode family: [root, triad, seventh, degree, name]. */
const BORROW: Record<'major' | 'minor', [number, readonly number[], readonly number[], number, string][]> = {
  major: [
    [10, QUALITY.maj, QUALITY.dom7, 7, '♭VII'],
    [3, QUALITY.maj, QUALITY.maj7, 3, '♭III'],
    [8, QUALITY.maj, QUALITY.maj7, 6, '♭VI'],
    [5, QUALITY.min, QUALITY.min7, 4, 'iv'],
    [2, QUALITY.maj, QUALITY.dom7, 2, 'II'],
    [4, QUALITY.maj, QUALITY.dom7, 3, 'III'],
  ],
  minor: [
    [7, QUALITY.maj, QUALITY.dom7, 5, 'V'],
    [5, QUALITY.maj, QUALITY.dom7, 4, 'IV'],
    [1, QUALITY.maj, QUALITY.maj7, 2, '♭II'],
    [2, QUALITY.min, QUALITY.min7, 2, 'ii'],
  ],
};

/**
 * Substitutes for chord i of a progression: chords from outside the key
 * (or, failing that, from inside it) that bring new colour without dipping
 * (see `dips`) and without repeating or re-rooting a neighbour.
 */
function substitutes(main: Chord[], i: number, r: Recipe, size: number): Chord[] {
  const c = main[i];
  if (c.degree === 1 || c.root === 0) return [];
  const key = keyPcs(r.scale);
  const prev = main[(i - 1 + main.length) % main.length], next = main[(i + 1) % main.length];
  const ok = (x: Chord) => x.root !== 0 && !isDim(x) && x.root !== prev.root && x.root !== next.root && x.root !== c.root
    && !dips(c, x, key) && !(falls(prev, x) && dips(prev, x, key)) && main.every((m) => chordKey(m) !== chordKey(x));
  const out: Chord[] = [];
  for (const [root, tri, sev, degree, name] of BORROW[isMinorish(r.scale) ? 'minor' : 'major']) {
    for (const tones of size >= 4 ? [sev, tri] : [tri]) {
      const x = makeChord(root, [...tones], degree, name + (tones === sev ? (tones === QUALITY.dom7 || tones === QUALITY.min7 ? '7' : 'maj7') : ''));
      x.borrowed = x.tones.some((t) => !key.has((x.root + t) % 12));
      if (ok(x)) {
        out.push(x);
        break;
      }
    }
  }
  return out;
}

/** In-key relatives a third above or below, for progressions where no borrowed chord fits. */
function relatives(main: Chord[], i: number, r: Recipe, size: number): Chord[] {
  const c = main[i];
  if (c.degree === 1) return [];
  const key = keyPcs(r.scale);
  const prev = main[(i - 1 + main.length) % main.length], next = main[(i + 1) % main.length];
  return [c.degree + 2, c.degree + 5]
    .map((d) => tame(diatonicChord(r.scale, ((d - 1) % 7) + 1, size), r, size))
    .filter((x) => x.root !== 0 && !isDim(x) && x.root !== prev.root && x.root !== next.root && x.root !== c.root && !dips(c, x, key));
}

/** Choose a bass note per chord: the root, unless the third turns a leap of a fourth or more into a step. */
function invert(chords: Chord[], rng: Rng): Chord[] {
  const out = chords.map((c) => ({ ...c }));
  const dist = (a: number, b: number) => Math.min((a - b + 12) % 12, (b - a + 12) % 12);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < out.length; i++) {
      const c = out[i];
      if (c.degree === 1 || c.tones.length < 3 || pass === 1) continue;
      const prev = out[(i - 1 + out.length) % out.length];
      const prevBass = prev.bass ?? prev.root;
      const third = (c.root + c.tones[1]) % 12;
      if (dist(prevBass, c.root) >= 5 && dist(prevBass, third) <= 2 && rng.chance(0.65)) {
        c.bass = third;
        c.name += '/3';
      }
    }
  }
  return out;
}

export function planHarmony(r: Recipe): HarmonyPlan {
  const rng = new Rng(r.seed).fork(31);
  const size = chordSize(r, rng);
  let main = r.progression.map((d, i) => colourTonic(tame(diatonicChord(r.scale, d, size(i)), r, size(i)), r, rng));
  const bassStyle = r.layers.bass.style;
  if ((r.genre === 'lofi' || r.genre === 'cinematic' || r.genre === 'ambient') && (bassStyle === 'sub' || bassStyle === 'pulse')) {
    main = invert(main, rng);
  }
  const rot = main.length >= 4 ? 2 : 1;
  const alt = [...main.slice(rot), ...main.slice(0, rot)];

  // Reharmonisation: one chord (two in long progressions) swapped for new colour, never the tonic.
  const reharm: Chord[] = main.map((c) => ({ ...c, bass: undefined, name: c.name.replace('/3', '') }));
  const nominal = size(0);
  const swap = (find: typeof substitutes) => {
    const slots = main.flatMap((_, i) => (find(main, i, r, nominal).length ? [i] : []));
    const count = Math.min(slots.length, main.length >= 6 ? 2 : 1);
    for (let n = 0; n < count; n++) {
      const i = slots.splice(Math.floor(rng.next() * slots.length), 1)[0];
      reharm[i] = rng.pick(find(main, i, r, nominal));
    }
    return count;
  };
  if (!swap(substitutes)) swap(relatives);

  const tonic = diatonicChord(r.scale, 1, size(0));
  const picardy = isMinorish(r.scale) && (r.genre === 'cinematic' || r.genre === 'ambient') && rng.chance(0.4);
  const ending = picardy ? makeChord(0, [0, 4, 7], 1, 'I (Picardy)') : colourTonic(tonic, r, rng);

  const pushP: Partial<Record<Recipe['genre'], number>> = { house: 0.6, lofi: 0.5, electronic: 0.35 };
  const calm = r.mood === 'sleep' || r.mood === 'meditate' || r.mood === 'relax';
  const push = !calm && rng.chance(pushP[r.genre] ?? 0);

  const colourful = r.genre === 'house' || r.genre === 'lofi' || r.genre === 'electronic';
  const peakCache = new Map<string, Chord>();
  return {
    main, alt, reharm, ending, push,
    peak(c) {
      if (!colourful) return c;
      const k = chordKey(c);
      let p = peakCache.get(k);
      if (!p) peakCache.set(k, (p = withNinth(c, r.scale)));
      return p;
    },
    dominantOf(c) {
      const seventh = !calm;
      return makeChord(c.root + 7, seventh ? [...QUALITY.dom7] : [...QUALITY.maj], ((c.degree + 3) % 7) + 1, `V${seventh ? '7' : ''}/${c.name}`);
    },
    key: keyPcs(r.scale),
  };
}

/** The chords of a section's harmony set. */
export function sectionChords(plan: HarmonyPlan, s: Form['sections'][number]): Chord[] {
  return s.reharm ? plan.reharm : s.altHarmony ? plan.alt : plan.main;
}

/** Lay the plan out over the form: one chord per bar, plus where chords are (re-)attacked. */
export function harmonyTimeline(form: Form, plan: HarmonyPlan, chordBars: number): HarmonyTimeline {
  const chords: Chord[] = [];
  const attack: boolean[] = [];
  const pedals = new Map<string, Chord>();
  const pedal = (c: Chord) => {
    const k = chordKey(c);
    let p = pedals.get(k);
    if (!p) pedals.set(k, (p = { ...c, bass: 0, name: c.name.replace('/3', '') + (c.root === 0 ? '' : '/1') }));
    return p;
  };
  form.sections.forEach((s, i) => {
    const set = sectionChords(plan, s);
    const cb = chordBars * (s.slowHarmony ? 2 : 1);
    for (let b = 0; b < s.bars; b++) {
      let c = set[Math.floor(b / cb) % set.length];
      if (s.kind === 'peak') c = plan.peak(c);
      if (s.pedal) c = pedal(c);
      chords.push(c);
      attack.push(b % cb === 0);
    }
    const next = form.sections[i + 1];
    if (s.turnaround && next) {
      const target = sectionChords(plan, next)[0];
      const lastIdx = chords.length - 1;
      const was = chords[lastIdx];
      // The dominant (or its triad, if the seventh would flatten a note of the chord it replaces), unless that still dips.
      const v7 = plan.dominantOf(target);
      const v = [v7, { ...v7, tones: v7.tones.slice(0, 3), name: v7.name.replace('V7', 'V') }].find((x) => !dips(was, x, plan.key));
      if (v && was.root !== v.root) {
        chords[lastIdx] = v;
        attack[lastIdx] = true;
      }
    }
  });
  // Come home at the end: the final bars hold the tonic.
  const endBars = Math.min(4, Math.max(2, chordBars));
  for (let b = Math.max(0, form.totalBars - endBars); b < form.totalBars; b++) {
    chords[b] = plan.ending;
    attack[b] = b === form.totalBars - endBars;
  }
  for (let b = 1; b < chords.length; b++) if (chordKey(chords[b]) !== chordKey(chords[b - 1])) attack[b] = true;
  for (const s of form.sections) attack[s.start] = true;
  return { chords, attack };
}
