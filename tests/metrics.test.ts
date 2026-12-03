import { describe, expect, it } from 'vitest';
import { analyzeTrack, barFeatures, renderEvents, selfSimilarity, similarityAscii, type TrackMetrics } from '../src/audio/analysis';
import { generateRecipe } from '../src/recipe/presets';
import { GENRES, MOODS, type Genre, type Mood } from '../src/recipe/schema';

const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const SEEDS = [11, 22, 33, 44];
const cache = new Map<string, TrackMetrics>();
const metrics = (mood: Mood, genre: Genre, seed: number) => {
  const k = `${mood}/${genre}/${seed}`;
  let m = cache.get(k);
  if (!m) cache.set(k, (m = analyzeTrack(generateRecipe(mood, genre, seed))));
  return m;
};

describe('music metrics', () => {
  it('every track ends on the tonic', () => {
    for (const mood of MOODS) for (const genre of GENRES) expect(metrics(mood, genre, 11).endsOnTonic, `${mood}/${genre}`).toBe(true);
  });

  it('the realised activity follows the planned tension curve', () => {
    for (const mood of ['focus', 'energize', 'creative', 'relax'] as const) for (const seed of SEEDS) {
      expect(metrics(mood, 'electronic', seed).tensionActivity, `${mood}/${seed}`).toBeGreaterThan(0.4);
    }
  });

  it('sections of the same kind resemble each other more than different kinds', () => {
    for (const seed of SEEDS) expect(metrics('energize', 'house', seed).structureContrast).toBeGreaterThan(0);
  });

  it('focus leads change pitch far less often than energize leads (attention budget)', () => {
    const rate = (mood: Mood) => mean(SEEDS.map((s) => metrics(mood, 'electronic', s).leadPitchChangesPerMin));
    expect(rate('focus') * 1.5).toBeLessThan(rate('energize'));
  });

  it('leads fit the harmony on the beat, but not slavishly', () => {
    const vals = MOODS.flatMap((m) => SEEDS.map((s) => metrics(m, 'house', s).leadChordTones)).filter((x): x is number => x !== null);
    expect(mean(vals)).toBeGreaterThan(0.55);
    expect(mean(vals)).toBeLessThan(0.97);
  });

  it('house basslines are syncopated, in the medium band', () => {
    const vals = SEEDS.map((s) => metrics('creative', 'house', s).bassSyncopation!);
    expect(mean(vals)).toBeGreaterThan(3);
    expect(mean(vals)).toBeLessThan(11);
  });

  it('reharmonised tracks bring borrowed chords; the register balance is sane', () => {
    expect(mean(SEEDS.map((s) => metrics('energize', 'house', s).borrowedChords))).toBeGreaterThan(0.5);
    for (const mood of MOODS) {
      const t = metrics(mood, 'lofi', 11).symbolicTilt;
      expect(t).toBeGreaterThan(-8);
      expect(t).toBeLessThan(4);
    }
  });

  it('self-similarity matrices render', () => {
    const { seq, events } = renderEvents(generateRecipe('energize', 'house', 3));
    const m = selfSimilarity(barFeatures(seq, events));
    expect(m).toHaveLength(seq.form.totalBars);
    expect(m[5][5]).toBeCloseTo(1);
    expect(similarityAscii(m, 24).split('\n').length).toBeGreaterThan(10);
  });
});

/** `npm run metrics`: a report over many seeds (skipped in the normal test run). */
describe.skipIf(!env.METRICS_REPORT)('metrics report', () => {
  it('prints averages per mood × genre', () => {
    const seeds = Number(env.METRICS_SEEDS ?? 20);
    const rows: Record<string, string | number>[] = [];
    const fmt = (xs: (number | null)[], d = 2) => {
      const v = xs.filter((x): x is number => x !== null);
      return v.length ? +mean(v).toFixed(d) : '-';
    };
    for (const mood of MOODS) for (const genre of GENRES) {
      const ms = Array.from({ length: seeds }, (_, i) => analyzeTrack(generateRecipe(mood, genre, 1000 + i)));
      rows.push({
        mood, genre,
        tension: fmt(ms.map((m) => m.tensionActivity)),
        structure: fmt(ms.map((m) => m.structureContrast), 3),
        chordTones: fmt(ms.map((m) => m.leadChordTones)),
        ioiBits: fmt(ms.map((m) => m.leadIoiEntropy)),
        bassSync: fmt(ms.map((m) => m.bassSyncopation), 1),
        drumSync: fmt(ms.map((m) => m.drumSyncopation), 1),
        tiltDb: fmt(ms.map((m) => m.symbolicTilt), 1),
        pitchChg: fmt(ms.map((m) => m.leadPitchChangesPerMin), 0),
        pitches: fmt(ms.map((m) => m.leadDistinctPitches), 1),
        chords: fmt(ms.map((m) => m.distinctChords), 1),
        borrowed: fmt(ms.map((m) => m.borrowedChords), 1),
        tonic: `${ms.filter((m) => m.endsOnTonic).length}/${seeds}`,
      });
    }
    console.log(`\nMetrics over ${seeds} seeds per mood × genre`);
    console.table(rows);
    const { seq, events } = renderEvents(generateRecipe('energize', 'house', 1000));
    console.log('\nSelf-similarity, energize/house seed 1000 (darker = more alike):\n' + similarityAscii(selfSimilarity(barFeatures(seq, events))));
    console.log('Sections:', seq.form.sections.map((s) => `${s.kind}@${s.start}`).join(' '));
  }, 600_000);
});
