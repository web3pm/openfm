export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
export type NoteName = (typeof NOTE_NAMES)[number];

/** Seven-note modes are used for harmony; pentatonics are melodic filters over a parent mode. */
export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  pentatonic: [0, 2, 4, 5, 7, 9, 11],
  minorPentatonic: [0, 2, 3, 5, 7, 8, 10],
} as const;
export type ScaleName = keyof typeof SCALES;
export const SCALE_NAMES = Object.keys(SCALES) as ScaleName[];

/** Scale-degree indices (0-based) allowed for melodies. Pentatonics drop the 4th & 7th (or 2nd & 6th). */
const MELODIC_DEGREES: Partial<Record<ScaleName, number[]>> = {
  pentatonic: [0, 1, 2, 4, 5],
  minorPentatonic: [0, 2, 3, 4, 6],
};

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function noteIndex(name: string): number {
  const i = NOTE_NAMES.indexOf(name.toUpperCase().replace('♯', '#') as NoteName);
  if (i >= 0) return i;
  const flats: Record<string, number> = { DB: 1, EB: 3, GB: 6, AB: 8, BB: 10 };
  return flats[name.toUpperCase().replace('♭', 'B')] ?? 0;
}

/** MIDI pitch of a (0-based, may exceed 6 or be negative) scale degree above a root. */
export function degreeToMidi(rootMidi: number, scale: ScaleName, degree: number): number {
  const steps = SCALES[scale];
  const oct = Math.floor(degree / 7);
  const idx = ((degree % 7) + 7) % 7;
  return rootMidi + oct * 12 + steps[idx];
}

/**
 * Build a chord on a 1-based scale degree (1..7) by stacking diatonic thirds.
 * Returns MIDI notes starting from the chord root in the octave of rootMidi.
 */
export function chordOnDegree(rootMidi: number, scale: ScaleName, degree1: number, size = 3): number[] {
  const d = (((degree1 - 1) % 7) + 7) % 7;
  const out: number[] = [];
  for (let i = 0; i < size; i++) out.push(degreeToMidi(rootMidi, scale, d + i * 2));
  return out;
}

export function melodicDegrees(scale: ScaleName): number[] {
  return MELODIC_DEGREES[scale] ?? [0, 1, 2, 3, 4, 5, 6];
}

/**
 * Voice-lead a chord: place each pitch class in the octave closest to the
 * centre of the previous voicing, so pads move smoothly instead of jumping.
 */
export function voiceLead(chord: number[], center: number): number[] {
  return chord
    .map((n) => {
      const pc = ((n % 12) + 12) % 12;
      let best = pc;
      let bestDist = Infinity;
      for (let o = 0; o < 10; o++) {
        const cand = pc + o * 12;
        const dist = Math.abs(cand - center);
        if (dist < bestDist) {
          bestDist = dist;
          best = cand;
        }
      }
      return best;
    })
    .sort((a, b) => a - b);
}

/** Common progressions (1-based degrees), grouped by feel. */
export const PROGRESSIONS: Record<'minor' | 'major' | 'static', readonly (readonly number[])[]> = {
  minor: [
    [1, 6, 3, 7],
    [1, 4, 6, 5],
    [1, 7, 6, 7],
    [1, 6, 4, 5],
    [1, 4, 1, 6],
    [6, 7, 1, 1],
  ],
  major: [
    [1, 5, 6, 4],
    [1, 4, 6, 5],
    [4, 1, 5, 6],
    [1, 6, 4, 5],
    [1, 3, 4, 4],
    [6, 4, 1, 5],
  ],
  static: [
    [1, 1, 4, 4],
    [1, 4, 1, 4],
    [1, 1, 1, 6],
    [1, 2, 1, 2],
    [1, 5, 1, 4],
  ],
};

// ---------------------------------------------------------------------------
// Chords as pitch content. Scale degrees alone can't express borrowed chords
// (♭VI, iv in major), secondary dominants or added ninths, so harmony is
// planned with explicit chords: a root and its tones, in semitones.
// ---------------------------------------------------------------------------

export interface Chord {
  /** Root in semitones above the tonic, 0–11. */
  root: number;
  /** Chord tones in semitones above the root, ascending. The first three are the triad (or sus chord); the rest are colour (7th, 9th). */
  tones: number[];
  /** The diatonic degree (1–7) the chord is built on, or the nearest one for a borrowed root. */
  degree: number;
  /** Bass note in semitones above the tonic, when it isn't the root (inversions, pedal points). */
  bass?: number;
  /** True for chords from outside the key (borrowed chords, secondary dominants). */
  borrowed?: boolean;
  /** Roman-numeral label, for debugging and tests. */
  name: string;
}

export const MINORISH: readonly ScaleName[] = ['minor', 'dorian', 'phrygian', 'harmonicMinor', 'minorPentatonic'];
export const isMinorish = (scale: ScaleName) => MINORISH.includes(scale);

export function chordKey(c: Chord): string {
  return `${c.root}:${c.tones.join('.')}:${c.bass ?? ''}`;
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

function chordName(degree: number, tones: number[], prefix = ''): string {
  const third = tones[1], fifth = tones[2];
  let n = ROMAN[degree - 1];
  if (third === 3) n = n.toLowerCase();
  if (third === 3 && fifth === 6) n += '°';
  if (third === 4 && fifth === 8) n += '+';
  if (third === 2) n += 'sus2';
  if (third === 5) n += 'sus4';
  const ext = tones.slice(3);
  const sev = ext.includes(10) ? '7' : ext.includes(11) ? 'maj7' : ext.includes(9) ? '6' : '';
  const nine = ext.includes(14) ? (sev === '7' ? '9' : sev === 'maj7' ? 'maj9' : sev ? sev + 'add9' : 'add9') : sev;
  return prefix + n + nine + (ext.includes(13) ? 'b9' : '');
}

/** Harmonic minor raises the 7th only for V and vii°; every other chord comes from natural minor (so there is no augmented III). */
function harmonyScale(scale: ScaleName, degree1: number): ScaleName {
  return scale === 'harmonicMinor' && degree1 !== 5 && degree1 !== 7 ? 'minor' : scale;
}

/** A diatonic chord: stacked thirds on a 1-based degree. size 3 = triad, 4 = seventh, 5 = ninth. */
export function diatonicChord(scale: ScaleName, degree1: number, size = 3): Chord {
  const d = (((degree1 - 1) % 7) + 7) % 7;
  const sc = SCALES[harmonyScale(scale, d + 1)];
  const root = sc[d];
  const tones: number[] = [];
  for (let i = 0; i < size; i++) {
    const dd = d + i * 2;
    const t = Math.floor(dd / 7) * 12 + sc[dd % 7] - root;
    if (i === 4 && t !== 14) continue; // only major ninths: a ♭9 is too sour for a looped chord
    tones.push(t);
  }
  return { root, tones, degree: d + 1, name: chordName(d + 1, tones) };
}

/** A chord from an explicit root and quality (for borrowed chords and secondary dominants). */
export function makeChord(root: number, tones: number[], degree: number, name: string, borrowed = true): Chord {
  return { root: ((root % 12) + 12) % 12, tones, degree, name, borrowed };
}

export const QUALITY = {
  maj: [0, 4, 7],
  min: [0, 3, 7],
  dom7: [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  min7: [0, 3, 7, 10],
} as const;

/** Add the diatonic ninth (if the key has a major ninth above this root). Borrowed chords are returned as is. */
export function withNinth(c: Chord, scale: ScaleName): Chord {
  if (c.borrowed || c.tones.some((t) => t % 12 === 2) || c.tones[2] !== 7) return c;
  const sc = SCALES[harmonyScale(scale, c.degree)];
  const ninth = ((sc[c.degree % 7] - c.root + 12) % 12) + 12;
  if (ninth !== 14) return c;
  const tones = [...c.tones, 14];
  return { ...c, tones, name: chordName(c.degree, tones) };
}

/** MIDI notes of a chord with its root in the octave starting at `rootMidi` (the tonic). */
export function chordMidi(c: Chord, rootMidi: number): number[] {
  return c.tones.map((t) => rootMidi + c.root + t);
}

/** Pitch class (relative to the tonic) the bass plays for a chord. */
export function bassPc(c: Chord): number {
  return c.bass ?? c.root;
}

/**
 * Voice-lead a chord with the least total movement from the previous
 * voicing (Tymoczko). Every inversion is tried in close position with its
 * lowest note in [lo, hi]; cost = how far the voices move (both directions,
 * so voices can't pile up), drift from `center`, and mud (a second at the
 * bottom of a low voicing). Without a previous voicing it sits near `center`.
 */
export function voiceLeadSmooth(chord: number[], prev: number[], center: number, lo: number, hi: number): number[] {
  const pcs: number[] = [];
  for (const n of chord) {
    const pc = ((n % 12) + 12) % 12;
    if (!pcs.includes(pc)) pcs.push(pc);
  }
  let best: number[] = [];
  let bestCost = Infinity;
  for (let inv = 0; inv < pcs.length; inv++) {
    const order = [...pcs.slice(inv), ...pcs.slice(0, inv)];
    for (let bottom = lo; bottom <= hi; bottom++) {
      if (((bottom % 12) + 12) % 12 !== order[0]) continue;
      const v = [bottom];
      for (let i = 1; i < order.length; i++) {
        let n = v[i - 1] + 1;
        while (((n % 12) + 12) % 12 !== order[i]) n++;
        v.push(n);
      }
      const mean = v.reduce((a, b) => a + b, 0) / v.length;
      let cost = 0.15 * Math.abs(mean - center);
      if (prev.length) {
        for (const n of v) cost += Math.min(...prev.map((p) => Math.abs(p - n)));
        for (const p of prev) cost += Math.min(...v.map((n) => Math.abs(p - n)));
      } else cost += Math.abs(mean - center);
      if (v[1] - v[0] <= 2 && v[0] < 57) cost += 4;
      if (cost < bestCost) {
        bestCost = cost;
        best = v;
      }
    }
  }
  return best;
}

/** Open the voicing up: the second-lowest voice goes up an octave (a wider, bigger sound for high-tension sections). */
export function spreadVoicing(v: number[]): number[] {
  if (v.length < 3) return v;
  return [v[0], ...v.slice(2), v[1] + 12].sort((a, b) => a - b);
}
