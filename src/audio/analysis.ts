import type { Recipe } from '../recipe/schema';
import type { LayerName } from './form';
import { syncopation } from './groove';
import type { DrumHit } from './instruments';
import { Sequencer, type SeqEvent } from './sequencer';
import { chordKey, noteIndex } from './theory';

/**
 * Objective music metrics, computed from the sequencer's events (no audio
 * needed), so changes to the composer can be checked against numbers over
 * hundreds of seeds instead of tiring listening sessions. Used by the tests
 * and by `npm run metrics`.
 */

export interface TrackMetrics {
  title: string;
  mood: Recipe['mood'];
  genre: Recipe['genre'];
  minutes: number;
  /** Pearson correlation between the planned tension curve and the realised activity per bar. */
  tensionActivity: number;
  /** Mean similarity of bars within the same section kind minus between different kinds (self-similarity structure). */
  structureContrast: number;
  /** Share of the lead's on-beat notes that are tones of the sounding chord. */
  leadChordTones: number | null;
  /** Entropy (bits) of the lead's inter-onset intervals: rhythmic variety. */
  leadIoiEntropy: number | null;
  /** Longuet-Higgins & Lee syncopation of the bass, mean per bar. */
  bassSyncopation: number | null;
  /** Syncopation of kick + backbeat, mean per bar. */
  drumSyncopation: number | null;
  /** Spectral tilt estimated from the notes (dB per octave, energy by register). */
  symbolicTilt: number;
  /** Lead notes per minute of track. */
  leadNotesPerMin: number;
  /** Lead pitch changes per minute (the "changing state" that disrupts focus). */
  leadPitchChangesPerMin: number;
  /** Distinct pitches the lead uses. */
  leadDistinctPitches: number;
  /** Distinct chords in the track, and how many of them are borrowed/secondary. */
  distinctChords: number;
  borrowedChords: number;
  /** The final chord is the tonic. */
  endsOnTonic: boolean;
}

/** Run a whole (non-looping) track through the sequencer. */
export function renderEvents(recipe: Recipe): { seq: Sequencer; events: SeqEvent[] } {
  const seq = new Sequencer(recipe);
  const events: SeqEvent[] = [];
  for (let step = 0; !seq.ended && step < 1e6; step++) events.push(...seq.step(step));
  return { seq, events };
}

type Located = Extract<SeqEvent, { bar: number }>;
const located = (e: SeqEvent): e is Located => 'bar' in e;

const DRUM_KINDS: DrumHit[] = ['kick', 'snare', 'clap', 'hat', 'openhat', 'rim', 'shaker', 'conga', 'congalo', 'tom'];
/** Nominal register of each drum, as a MIDI note (for the symbolic spectrum). */
const DRUM_MIDI: Record<DrumHit, number> = { kick: 28, snare: 62, clap: 70, rim: 76, tom: 50, conga: 64, congalo: 57, hat: 104, openhat: 100, shaker: 108 };

/** Per-bar feature vectors: activity per layer, lead pitch classes, drum hit types. */
export function barFeatures(seq: Sequencer, events: SeqEvent[]): number[][] {
  const n = seq.form.totalBars;
  const dims = 5 + 12 + DRUM_KINDS.length;
  const f = Array.from({ length: n }, () => new Array<number>(dims).fill(0));
  const layerIdx: Partial<Record<SeqEvent['kind'], number>> = { pad: 0, bass: 1, arp: 2, lead: 3, drum: 4 };
  for (const e of events) {
    if (!located(e) || e.bar >= n) continue;
    const row = f[e.bar];
    row[layerIdx[e.kind]!] += e.vel;
    if (e.kind === 'lead') row[5 + (e.midi % 12)] += 1;
    if (e.kind === 'drum') row[17 + DRUM_KINDS.indexOf(e.hit)] += e.vel;
  }
  // Scale each dimension to 0–1 so no single one dominates.
  for (let d = 0; d < dims; d++) {
    const max = Math.max(...f.map((r) => r[d]));
    if (max > 0) for (const r of f) r[d] /= max;
  }
  return f;
}

const cosine = (a: number[], b: number[]) => {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : aa === bb ? 1 : 0;
};

/** Self-similarity matrix of bar features (cosine). */
export function selfSimilarity(features: number[][]): number[][] {
  return features.map((a) => features.map((b) => cosine(a, b)));
}

/** A coarse text rendering of a self-similarity matrix, for reports. */
export function similarityAscii(m: number[][], size = 48): string {
  const n = m.length;
  const k = Math.max(1, Math.ceil(n / size));
  const shades = ' .:-=+*#%@';
  const rows: string[] = [];
  for (let i = 0; i < n; i += k) {
    let row = '';
    for (let j = 0; j < n; j += k) {
      let s = 0, c = 0;
      for (let a = i; a < Math.min(n, i + k); a++) for (let b = j; b < Math.min(n, j + k); b++) { s += m[a][b]; c++; }
      row += shades[Math.min(9, Math.floor((s / c) * 10))];
    }
    rows.push(row);
  }
  return rows.join('\n');
}

function pearson(x: number[], y: number[]): number {
  const n = x.length;
  const mx = x.reduce((a, b) => a + b, 0) / n, my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
}

function entropy(values: number[]): number {
  const h = new Map<number, number>();
  for (const v of values) h.set(v, (h.get(v) ?? 0) + 1);
  let e = 0;
  for (const c of h.values()) {
    const p = c / values.length;
    e -= p * Math.log2(p);
  }
  return e;
}

export function analyzeTrack(recipe: Recipe): TrackMetrics {
  const { seq, events } = renderEvents(recipe);
  const form = seq.form;
  const n = form.totalBars;
  const minutes = seq.duration / 60;
  const notes = events.filter(located);

  // Tension vs. realised activity.
  const activity = new Array<number>(n).fill(0);
  for (const e of notes) if (e.bar < n) activity[e.bar] += e.vel * (e.kind === 'pad' ? 0.5 : 1);
  const tensionActivity = pearson(form.tension, activity);

  // Structure: same-kind bars resemble each other more than different-kind bars.
  const sim = selfSimilarity(barFeatures(seq, events));
  const kindAt = (b: number) => form.sections.find((s) => b >= s.start && b < s.start + s.bars)!.kind;
  const kinds = Array.from({ length: n }, (_, b) => kindAt(b));
  let within = 0, wn = 0, between = 0, bn = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (kinds[i] === kinds[j]) { within += sim[i][j]; wn++; } else { between += sim[i][j]; bn++; }
  }
  const structureContrast = (wn ? within / wn : 0) - (bn ? between / bn : 0);

  // Lead.
  const lead = notes.filter((e) => e.kind === 'lead');
  const leadMain: Located[] = [];
  for (const e of lead) if (!leadMain.length || leadMain[leadMain.length - 1].step !== e.step) leadMain.push(e);
  const keyPc = noteIndex(recipe.key);
  let onBeat = 0, fits = 0;
  for (const e of leadMain) {
    if (e.step % 4 !== 0 || e.kind !== 'lead') continue;
    const c = seq.harmony.chords[e.bar];
    const pcs = c.tones.map((t) => (keyPc + c.root + t) % 12);
    onBeat++;
    if (pcs.includes(e.midi % 12)) fits++;
  }
  const iois: number[] = [];
  for (let i = 1; i < leadMain.length; i++) {
    const d = leadMain[i].step - leadMain[i - 1].step;
    if (d <= 32) iois.push(Math.min(16, d));
  }
  let changes = 0;
  for (let i = 1; i < leadMain.length; i++) if ((leadMain[i] as { midi: number }).midi !== (leadMain[i - 1] as { midi: number }).midi) changes++;
  const leadPitches = new Set(leadMain.map((e) => (e as { midi: number }).midi));

  // Syncopation per bar.
  const perBar = (pred: (e: Located) => boolean) => {
    const bars = new Map<number, boolean[]>();
    for (const e of notes) {
      if (!pred(e)) continue;
      let row = bars.get(e.step >> 4);
      if (!row) bars.set(e.step >> 4, (row = new Array<boolean>(16).fill(false)));
      row[e.step % 16] = true;
    }
    const vals = [...bars.values()].filter((r) => r.filter(Boolean).length >= 2).map(syncopation);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  const bassSyncopation = perBar((e) => e.kind === 'bass' && (e as { style: string }).style !== 'sub');
  const drumSyncopation = perBar((e) => e.kind === 'drum' && ['kick', 'snare', 'clap'].includes((e as { hit: DrumHit }).hit));

  // Symbolic spectrum: energy per octave from velocity² × layer level.
  const level = (k: SeqEvent['kind']) => {
    const L = recipe.layers;
    const map: Partial<Record<SeqEvent['kind'], LayerName>> = { pad: 'pad', bass: 'bass', arp: 'arp', lead: 'lead', drum: 'drums' };
    const name = map[k];
    return name ? L[name].level : 0;
  };
  const octaves = new Array<number>(10).fill(0);
  for (const e of notes) {
    const midi = e.kind === 'drum' ? DRUM_MIDI[e.hit] : e.midi;
    const o = Math.max(0, Math.min(9, Math.floor((midi - 24) / 12)));
    const dur = e.kind === 'drum' ? 0.15 : Math.min(1, e.dur);
    octaves[o] += e.vel * e.vel * level(e.kind) * dur;
  }
  const pts = octaves.map((E, o) => [o, E] as const).filter(([, E]) => E > 0).map(([o, E]) => [o, 10 * Math.log10(E)] as const);
  const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length, my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  const symbolicTilt = pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / Math.max(1e-9, pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0));

  const keys = new Set(seq.harmony.chords.map(chordKey));
  const borrowed = new Set(seq.harmony.chords.filter((c) => c.borrowed).map(chordKey));
  return {
    title: recipe.title,
    mood: recipe.mood,
    genre: recipe.genre,
    minutes,
    tensionActivity,
    structureContrast,
    leadChordTones: onBeat ? fits / onBeat : null,
    leadIoiEntropy: iois.length ? entropy(iois) : null,
    bassSyncopation,
    drumSyncopation,
    symbolicTilt,
    leadNotesPerMin: leadMain.length / minutes,
    leadPitchChangesPerMin: changes / minutes,
    leadDistinctPitches: leadPitches.size,
    distinctChords: keys.size,
    borrowedChords: borrowed.size,
    endsOnTonic: seq.harmony.chords[n - 1].root === 0,
  };
}
