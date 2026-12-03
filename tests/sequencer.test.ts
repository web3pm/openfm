import { describe, expect, it } from 'vitest';
import { renderEvents } from '../src/audio/analysis';
import { Sequencer, type SeqEvent } from '../src/audio/sequencer';
import { generateRecipe } from '../src/recipe/presets';
import { GENRES, MOODS, type Recipe } from '../src/recipe/schema';

type Note = Extract<SeqEvent, { midi: number }>;
const notes = (ev: SeqEvent[], kind: string) => ev.filter((e): e is Note => e.kind === kind);

describe('sequencer', () => {
  it('is deterministic and every mood × genre plays through to the end', () => {
    for (const mood of MOODS) for (const genre of GENRES) {
      const r = generateRecipe(mood, genre, 31);
      const a = renderEvents(r).events;
      expect(a.at(-1)!.kind, `${mood}/${genre}`).toBe('end');
      for (const e of a) {
        expect(Number.isFinite(e.time)).toBe(true);
        if ('midi' in e) {
          expect(Number.isFinite(e.midi) && e.midi > 20 && e.midi <= 108).toBe(true);
          expect(e.dur).toBeGreaterThan(0);
          expect(e.vel).toBeGreaterThan(0);
          expect(e.vel).toBeLessThanOrEqual(1.2);
        }
      }
      if (mood === 'focus' && genre === 'house') expect(renderEvents(r).events).toEqual(a);
    }
  });

  it('loops forever in loop mode', () => {
    const s = new Sequencer(generateRecipe('focus', 'electronic', 2), { loop: true });
    let loops = 0;
    for (let step = 0; step < s.form.totalBars * 16 * 2; step++) loops += s.step(step).filter((e) => e.kind === 'loop').length;
    expect(s.ended).toBe(false);
    expect(loops).toBeGreaterThanOrEqual(1);
  });

  it('pushes chord changes a 16th early when the track pushes', () => {
    let tried = 0;
    for (let seed = 1; seed <= 30 && tried < 3; seed++) {
      const r = generateRecipe('energize', 'house', seed);
      const { seq, events } = renderEvents(r);
      if (!seq.plan.push) continue;
      tried++;
      expect(notes(events, 'pad').some((e) => e.step % 16 === 15)).toBe(true);
    }
    expect(tried).toBeGreaterThan(0);
  });

  it('basslines approach chord changes by step', () => {
    let approaches = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const r = generateRecipe('deep-work', 'house', seed);
      const { seq, events } = renderEvents(r);
      for (const e of notes(events, 'bass')) {
        if (e.step % 16 < 12) continue;
        const c = seq.harmony.chords[e.bar];
        const pc = (((e.midi - 36) % 12) + 12) % 12;
        const key = seq.rootMidi % 12;
        const tones = c.tones.map((t) => (key + c.root + t) % 12);
        if (!tones.includes(pc)) approaches++;
      }
    }
    expect(approaches).toBeGreaterThan(10);
  });

  it('develops the hook: tease, fragment, octave doubling', () => {
    const r = generateRecipe('energize', 'house', 7);
    const { seq, events } = renderEvents(r);
    const lead = notes(events, 'lead');
    const secs = seq.form.sections;
    const tease = secs.find((s) => s.hook === 'tease' && s.layers.lead);
    if (tease) {
      const inTease = lead.filter((e) => e.bar >= tease.start && e.bar < tease.start + tease.bars);
      expect(inTease.length).toBeGreaterThan(0);
      expect(inTease.every((e) => (e.bar - tease.start) % 4 < 2)).toBe(true);
    }
    const build = secs.find((s) => s.hook === 'fragment' && s.layers.lead)!;
    const perBar = (b: number) => lead.filter((e) => e.bar === b).length;
    const first = perBar(build.start), lastFull = perBar(build.start + 3);
    expect(lastFull).toBeGreaterThan(first);
    const peak = secs.find((s) => s.hook === 'octave')!;
    const inPeak = lead.filter((e) => e.bar >= peak.start && e.bar < peak.start + peak.bars);
    expect(inPeak.some((a) => inPeak.some((b) => b.step === a.step && Math.abs(b.midi - a.midi) === 12))).toBe(true);
  });

  it('keeps the arp out of the lead register while the lead plays', () => {
    for (const seed of [3, 5, 8]) {
      const r: Recipe = { ...generateRecipe('creative', 'house', seed) };
      r.layers = { ...r.layers, arp: { ...r.layers.arp, pattern: 'updown' }, lead: { ...r.layers.lead, timbre: 'mallet', level: 0.4 } };
      const { seq, events } = renderEvents(r);
      const leadBars = new Set(notes(events, 'lead').map((e) => e.bar));
      const arpWith = notes(events, 'arp').filter((e) => leadBars.has(e.bar) && seq.form.sections.find((s) => e.bar >= s.start && e.bar < s.start + s.bars)!.layers.lead);
      const arpWithout = notes(events, 'arp').filter((e) => !leadBars.has(e.bar));
      if (!arpWith.length || !arpWithout.length) continue;
      const mean = (xs: Note[]) => xs.reduce((a, e) => a + e.midi, 0) / xs.length;
      expect(mean(arpWith)).toBeLessThan(mean(arpWithout));
    }
  });

  it('focus leads are quieter and calmer than energize leads', () => {
    expect(new Sequencer(generateRecipe('focus', 'electronic', 1)).leadScale).toBeLessThan(new Sequencer(generateRecipe('energize', 'electronic', 1)).leadScale);
  });
});
