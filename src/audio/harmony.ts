import type { Recipe } from '../recipe/schema';
import type { Form } from './form';
import { Rng } from './rng';
import { QUALITY, chordKey, diatonicChord, isMinorish, makeChord, withNinth, type Chord } from './theory';

/**
 * Harmony planner. Turns the recipe's progression into explicit chords with
 * colour (sevenths, ninths, sus), then plans everything a producer would add
 * on top of a loop:
 *
 * - a reharmonised version with borrowed chords (♭VI, ♭VII, iv in major; V,
 *   IV, ♭II in minor) for breakdowns and late sections. Inside a repetitive,
 *   predictable loop, one surprising chord is where the pleasure is
 *   (Cheung et al. 2019);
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

/** Ambient and cinematic colour: a sus2 or add9 tonic instead of a plain triad. */
function colourTonic(c: Chord, r: Recipe, rng: Rng): Chord {
  if (c.degree !== 1 || c.tones.length > 3 || (r.genre !== 'ambient' && r.genre !== 'cinematic')) return c;
  const x = rng.next();
  if (x < 0.3) return { ...c, tones: [0, 2, 7], name: c.name + 'sus2' };
  if (x < 0.6) return withNinth(c, r.scale);
  return c;
}

/**
 * Diminished triads that a mode puts on a strong chord (lydian #iv°, dorian
 * vi°, phrygian v°, mixolydian iii°) sound sour when looped, so they are
 * swapped for the chord pop and film music borrow there instead. vii° and ii°
 * keep their function and stay.
 */
function tame(c: Chord, r: Recipe, size: number): Chord {
  if (c.tones[1] !== 3 || c.tones[2] !== 6) return c;
  const s7 = size >= 4;
  if (r.scale === 'lydian' && c.degree === 4) return makeChord(5, s7 ? [...QUALITY.maj7] : [...QUALITY.maj], 4, 'IV');
  if (r.scale === 'dorian' && c.degree === 6) return makeChord(8, s7 ? [...QUALITY.maj7] : [...QUALITY.maj], 6, '♭VI');
  if (r.scale === 'phrygian' && c.degree === 5) return makeChord(7, s7 ? [...QUALITY.min7] : [...QUALITY.min], 5, 'v');
  if (r.scale === 'mixolydian' && c.degree === 3) return makeChord(4, s7 ? [...QUALITY.min7] : [...QUALITY.min], 3, 'iii');
  return c;
}

/** Borrowed substitutes for a chord, by mode family. */
function substitutes(c: Chord, r: Recipe, size: number): Chord[] {
  const seventh = size >= 4;
  const out: Chord[] = [];
  const third = c.tones[1];
  if (!isMinorish(r.scale)) {
    if (c.degree === 4 && third === 4) out.push(makeChord(5, seventh ? [...QUALITY.min7] : [...QUALITY.min], 4, 'iv'));
    if (c.degree === 6) out.push(makeChord(8, seventh ? [...QUALITY.maj7] : [...QUALITY.maj], 6, '♭VI'));
    if (c.degree === 5) out.push(makeChord(10, [...QUALITY.maj], 7, '♭VII'));
    if (c.degree === 3) out.push(makeChord(3, seventh ? [...QUALITY.maj7] : [...QUALITY.maj], 3, '♭III'));
    if (c.degree === 2) out.push(makeChord(5, seventh ? [...QUALITY.min7] : [...QUALITY.min], 4, 'iv'));
  } else {
    if (c.degree === 5 && third === 3) out.push(makeChord(7, seventh ? [...QUALITY.dom7] : [...QUALITY.maj], 5, 'V'));
    if (c.degree === 4 && third === 3) out.push(makeChord(5, seventh ? [...QUALITY.dom7] : [...QUALITY.maj], 4, 'IV'));
    if (c.degree === 6) out.push(makeChord(1, seventh ? [...QUALITY.maj7] : [...QUALITY.maj], 2, '♭II'));
    if (c.degree === 7 && third === 4) out.push(makeChord(7, seventh ? [...QUALITY.dom7] : [...QUALITY.maj], 5, 'V'));
    if (c.degree === 3 && third === 4) out.push(makeChord(5, seventh ? [...QUALITY.min7] : [...QUALITY.min], 4, 'iv'));
  }
  return out;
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

  // Reharmonisation: one borrowed chord (two in long progressions), never the tonic.
  const reharm: Chord[] = main.map((c) => ({ ...c, bass: undefined, name: c.name.replace('/3', '') }));
  const nominal = size(0);
  const slots = reharm.flatMap((c, i) => (!c.borrowed && substitutes(c, r, nominal).length ? [i] : []));
  const count = Math.min(slots.length, main.length >= 6 ? 2 : 1);
  for (let n = 0; n < count; n++) {
    const i = slots.splice(Math.floor(rng.next() * slots.length), 1)[0];
    reharm[i] = rng.pick(substitutes(reharm[i], r, nominal));
  }
  if (!count) {
    const i = reharm.length - 1;
    reharm[i] = isMinorish(r.scale)
      ? makeChord(7, nominal >= 4 ? [...QUALITY.dom7] : [...QUALITY.maj], 5, 'V')
      : makeChord(10, [...QUALITY.maj], 7, '♭VII');
  }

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
      const v = plan.dominantOf(target);
      const lastIdx = chords.length - 1;
      if (chords[lastIdx].root !== v.root) {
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
