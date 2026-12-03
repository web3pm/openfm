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
