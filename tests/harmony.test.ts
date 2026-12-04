import { describe, expect, it } from 'vitest';
import { planForm, trackBars } from '../src/audio/form';
import { dips, harmonyTimeline, planHarmony, sectionChords } from '../src/audio/harmony';
import { Rng } from '../src/audio/rng';
import { diatonicChord, makeChord, voiceLead, voiceLeadSmooth, withNinth, chordMidi, SCALE_NAMES, SCALES } from '../src/audio/theory';
import { generateRecipe } from '../src/recipe/presets';
import { GENRES, MOODS } from '../src/recipe/schema';

describe('chords', () => {
  it('builds diatonic chords as pitch content', () => {
    expect(diatonicChord('major', 1)).toMatchObject({ root: 0, tones: [0, 4, 7], name: 'I' });
    expect(diatonicChord('minor', 1, 4)).toMatchObject({ root: 0, tones: [0, 3, 7, 10], name: 'i7' });
    expect(diatonicChord('major', 5, 4).name).toBe('V7');
    expect(diatonicChord('minor', 1, 5).name).toBe('i9');
  });
  it('harmonic minor raises the 7th only for V and vii (no augmented III)', () => {
    expect(diatonicChord('harmonicMinor', 3).tones).toEqual([0, 4, 7]);
    expect(diatonicChord('harmonicMinor', 5).tones).toEqual([0, 4, 7]);
    expect(diatonicChord('harmonicMinor', 1, 4).tones).toEqual([0, 3, 7, 10]);
  });
  it('never stacks a ♭9 on a looped chord', () => {
    for (const scale of SCALE_NAMES) for (let d = 1; d <= 7; d++) {
      expect(diatonicChord(scale, d, 5).tones).not.toContain(13);
      expect(withNinth(diatonicChord(scale, d, 4), scale).tones).not.toContain(13);
    }
  });
  it('voice-leads with less movement than nearest-octave placement', () => {
    const prog = [1, 6, 4, 5, 1, 3, 6, 2, 5, 1];
    let smooth = 0, naive = 0;
    let pv: number[] = [], nv: number[] = [];
    const move = (a: number[], b: number[]) => (a.length ? b.reduce((s, n) => s + Math.min(...a.map((p) => Math.abs(p - n))), 0) : 0);
    for (const d of prog) {
      const notes = chordMidi(diatonicChord('major', d, 4), 48);
      const v = voiceLeadSmooth(notes, pv, 60, 48, 59);
      const centre = nv.length ? nv.reduce((a, b) => a + b, 0) / nv.length : 60;
      const w = voiceLead(notes, Math.max(53, Math.min(65, centre)));
      smooth += move(pv, v);
      naive += move(nv, w);
      pv = v;
      nv = w;
      // every chord tone present
      expect(new Set(v.map((n) => n % 12))).toEqual(new Set(notes.map((n) => n % 12)));
    }
    expect(smooth).toBeLessThanOrEqual(naive);
  });
});

describe('harmony plan', () => {
  it('knows a half-step sag from fresh colour', () => {
    const key = new Set<number>(SCALES.major);
    const vi = diatonicChord('major', 6), IV = diatonicChord('major', 4), V = diatonicChord('major', 5);
    expect(dips(vi, makeChord(8, [0, 4, 7], 6, '♭VI'), key)).toBe(true);
    expect(dips(IV, makeChord(5, [0, 3, 7], 4, 'iv'), key)).toBe(true);
    expect(dips(V, makeChord(10, [0, 4, 7], 7, '♭VII'), key)).toBe(true);
    expect(dips(IV, makeChord(10, [0, 4, 7], 7, '♭VII'), key)).toBe(false);
    expect(dips(vi, makeChord(2, [0, 4, 7], 2, 'II'), key)).toBe(false);
    expect(dips(IV, V, key)).toBe(false);
  });

  it('reharmonises without sagging, and never touches the tonic', () => {
    let borrowed = 0, total = 0;
    for (const mood of MOODS) for (const genre of GENRES) for (const seed of [1, 2, 3]) {
      const r = generateRecipe(mood, genre, seed);
      const p = planHarmony(r);
      total++;
      if (p.reharm.some((c) => c.borrowed)) borrowed++;
      expect(p.reharm.some((c, i) => c.root !== p.main[i].root), `${mood}/${genre}/${seed}`).toBe(true);
      p.main.forEach((c, i) => {
        if (c.root === 0) expect(p.reharm[i].root).toBe(0);
        else if (p.reharm[i].root !== c.root) expect(dips(c, p.reharm[i], p.key), `${mood}/${genre}/${seed} ${c.name}->${p.reharm[i].name}`).toBe(false);
      });
    }
    expect(borrowed / total).toBeGreaterThan(0.1);
  });

  it('replaces sour modal diminished chords', () => {
    const r = { ...generateRecipe('relax', 'cinematic', 4), scale: 'lydian' as const, progression: [1, 6, 4, 5] };
    expect(planHarmony(r).main.map((c) => c.name)).toEqual(['I', 'vi', 'II', 'V']);
  });

  it('timelines cover the form, end on the tonic and turn around into peaks', () => {
    for (const mood of MOODS) for (const genre of GENRES) for (const seed of [1, 2, 3]) {
      const r = generateRecipe(mood, genre, seed);
      const form = planForm(r, trackBars(r, new Rng(seed)));
      const plan = planHarmony(r);
      const tl = harmonyTimeline(form, plan, r.chordBars);
      expect(tl.chords).toHaveLength(form.totalBars);
      expect(tl.chords.at(-1)!.root).toBe(0);
      for (const s of form.sections) expect(tl.attack[s.start]).toBe(true);
      form.sections.forEach((s, i) => {
        const n = form.sections[i + 1];
        if (s.turnaround && n && s.start + s.bars < form.totalBars - 4) {
          const target = sectionChords(plan, n)[0];
          const last = tl.chords[s.start + s.bars - 1];
          const v = plan.dominantOf(target);
          // The dominant, unless it would have sagged from the chord that was there.
          if (last.root !== v.root) expect(dips(last, v, plan.key)).toBe(true);
        }
        if (s.pedal) for (let b = s.start; b < s.start + s.bars && b < form.totalBars - 4; b++) expect(tl.chords[b].bass ?? tl.chords[b].root).toBe(0);
      });
    }
  });

  it('no chord change sinks a voice a half step out of the key (before the ending)', () => {
    let changes = 0, sags = 0;
    for (const mood of MOODS) for (const genre of GENRES) for (const seed of [1, 2, 3, 4, 5]) {
      const r = generateRecipe(mood, genre, seed);
      const form = planForm(r, trackBars(r, new Rng(seed)));
      const plan = planHarmony(r);
      const ch = harmonyTimeline(form, plan, r.chordBars).chords;
      for (let b = 1; b < ch.length - 4; b++) {
        const a = ch[b - 1], c = ch[b];
        if (a.root === c.root) continue;
        changes++;
        const fall = (a.root - c.root + 12) % 12;
        if (fall >= 1 && fall <= 5 && dips(a, c, plan.key)) sags++;
      }
    }
    expect(sags / changes).toBeLessThan(0.002);
  });

  it('peaks get richer colour in house', () => {
    const r = generateRecipe('energize', 'house', 9);
    const form = planForm(r, trackBars(r, new Rng(9)));
    const tl = harmonyTimeline(form, planHarmony(r), r.chordBars);
    const peak = form.sections.find((s) => s.kind === 'peak')!;
    const chords = tl.chords.slice(peak.start, peak.start + peak.bars);
    expect(chords.some((c) => c.tones.includes(14))).toBe(true);
  });
});
