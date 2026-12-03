import type { Recipe } from '../recipe/schema';
import { Rng } from './rng';

/**
 * Song form: every track gets a planned arc (intro → grooves → lifts →
 * breakdowns → peak → outro) instead of random reshuffles. Changes land on
 * phrase boundaries and are announced by fills/risers, the way a producer
 * arranges a track, so variety always serves the shape of the piece.
 */

export type LayerName = 'pad' | 'bass' | 'arp' | 'lead' | 'drums' | 'texture';
export const LAYERS: LayerName[] = ['pad', 'bass', 'arp', 'lead', 'drums', 'texture'];

export type SectionKind = 'intro' | 'groove' | 'lift' | 'break' | 'build' | 'peak' | 'outro';
export type DrumVariant = 'sparse' | 'main' | 'full' | 'build';

/**
 * - dance: clear tension and release (breakdown → build → peak). Energize, Creative, house.
 * - steady: gentle lifts only, the groove never stops. Focus and Deep Work: nothing should grab attention.
 * - calm: slow swells, no drums. Relax, Meditate, Sleep, and drumless recipes.
 */
export type FormClass = 'dance' | 'steady' | 'calm';

export interface Section {
  kind: SectionKind;
  start: number; // bar index within the form
  bars: number;
  /** 0–1. Drives filter brightness and arp density, interpolated between sections. */
  energy: number;
  layers: Record<LayerName, boolean>;
  drums: DrumVariant;
  /** Use the rotated (alternate) chord order. */
  altHarmony: boolean;
  /** Halve the harmonic rhythm (chords last twice as long). */
  slowHarmony: boolean;
  /** Which melodic phrase the lead plays: 0 = statement, 1 = development, 2 = peak variation. */
  phrase: 0 | 1 | 2;
  /** Drum fill in the last bar, leading into the next section. */
  fill: boolean;
  /** Noise riser across this section into the next. */
  riser: boolean;
  /** Crash/boom on the first downbeat. */
  impact: boolean;
}

export interface Form {
  cls: FormClass;
  sections: Section[];
  totalBars: number;
  /** First bar after the intro: where "keep playing" mode loops back to. */
  loopStart: number;
  /** First bar of the outro. */
  outroStart: number;
}

export function formClass(r: Recipe): FormClass {
  const hasDrums = r.layers.drums.style !== 'none' && r.layers.drums.level > 0.01;
  if (!hasDrums || r.mood === 'sleep' || r.mood === 'meditate' || (r.mood === 'relax' && r.genre !== 'house')) return 'calm';
  if (r.mood === 'focus' || r.mood === 'deep-work') return 'steady';
  return 'dance';
}

/** Which layers the recipe actually has. */
export function availableLayers(r: Recipe): Record<LayerName, boolean> {
  const L = r.layers;
  return {
    pad: L.pad.level > 0.01 && L.pad.timbre !== 'none',
    bass: L.bass.level > 0.01 && L.bass.style !== 'none',
    arp: L.arp.level > 0.01,
    lead: L.lead.level > 0.01 && L.lead.timbre !== 'none',
    drums: L.drums.level > 0.01 && L.drums.style !== 'none',
    texture: L.texture.level > 0.01 && L.texture.type !== 'none',
  };
}

/** Phrase length in bars: a whole number of chord cycles where possible, at least 8. */
export function phraseUnit(r: Recipe): number {
  const cycle = r.progression.length * r.chordBars;
  if (cycle <= 8) return 8;
  if (cycle <= 16) return 16;
  return 16;
}

/** Track length: 6–8 minutes, rounded to whole phrases. */
export function trackBars(r: Recipe, rng: Rng): number {
  const barSec = (60 / r.tempo) * 4;
  const unit = phraseUnit(r);
  const target = rng.range(6 * 60, 8 * 60);
  return Math.max(unit * 6, Math.round(target / barSec / unit) * unit);
}

type Spec = [SectionKind, number, Partial<Section>?]; // kind, length in units, overrides

const ON = (...names: LayerName[]) => Object.fromEntries(LAYERS.map((n) => [n, names.includes(n)])) as Record<LayerName, boolean>;

function base(kind: SectionKind, cls: FormClass): Omit<Section, 'start' | 'bars'> {
  const s: Omit<Section, 'start' | 'bars'> = {
    kind, energy: 0.6, layers: ON('pad', 'bass', 'arp', 'drums', 'texture'), drums: 'main',
    altHarmony: false, slowHarmony: false, phrase: 0, fill: false, riser: false, impact: false,
  };
  switch (kind) {
    case 'intro':
      return { ...s, energy: 0.3, layers: ON('pad', 'texture', 'drums'), drums: 'sparse' };
    case 'groove':
      return { ...s, energy: cls === 'calm' ? 0.55 : 0.65 };
    case 'lift':
      return { ...s, energy: 0.8, layers: ON('pad', 'bass', 'arp', 'lead', 'drums', 'texture'), drums: cls === 'dance' ? 'full' : 'main', phrase: 0 };
    case 'break':
      return cls === 'steady'
        // Focus "break": the beat thins out but never stops.
        ? { ...s, energy: 0.5, layers: ON('pad', 'bass', 'arp', 'drums', 'texture'), drums: 'sparse', slowHarmony: false }
        : cls === 'calm'
          ? { ...s, energy: 0.3, layers: ON('pad', 'texture', 'lead'), drums: 'sparse', slowHarmony: true, phrase: 1 }
          : { ...s, energy: 0.35, layers: ON('pad', 'arp', 'lead', 'texture'), slowHarmony: true, phrase: 1 };
    case 'build':
      return { ...s, energy: 0.55, layers: ON('pad', 'arp', 'drums', 'texture'), drums: 'build', riser: true };
    case 'peak':
      return { ...s, energy: 1, layers: ON('pad', 'bass', 'arp', 'lead', 'drums', 'texture'), drums: 'full', impact: true, phrase: 2 };
    case 'outro':
      return { ...s, energy: 0.4, layers: ON('pad', 'bass', 'arp', 'drums', 'texture'), drums: 'main' };
  }
}

const TEMPLATES: Record<FormClass, { intro: Spec[]; cycle: Spec[]; outro: Spec[] }> = {
  dance: {
    intro: [['intro', 1], ['intro', 1, { energy: 0.45, layers: ON('pad', 'bass', 'drums', 'texture'), drums: 'main' }]],
    cycle: [
      ['groove', 2],
      ['lift', 2],
      ['break', 2],
      ['build', 1],
      ['peak', 3],
      ['groove', 2, { altHarmony: true, phrase: 1, layers: ON('pad', 'bass', 'arp', 'lead', 'drums', 'texture') }],
    ],
    outro: [['outro', 1], ['outro', 1, { energy: 0.2, layers: ON('pad', 'arp', 'drums', 'texture'), drums: 'sparse' }]],
  },
  steady: {
    intro: [['intro', 1, { layers: ON('pad', 'texture', 'drums', 'bass') }]],
    cycle: [
      ['groove', 2],
      ['lift', 2],
      ['groove', 2, { altHarmony: true }],
      ['break', 1],
      ['lift', 2, { altHarmony: true, phrase: 1 }],
    ],
    outro: [['outro', 1], ['outro', 1, { energy: 0.25, layers: ON('pad', 'arp', 'drums', 'texture'), drums: 'sparse' }]],
  },
  calm: {
    intro: [['intro', 1, { layers: ON('pad', 'texture', 'bass'), energy: 0.25 }]],
    cycle: [
      ['groove', 2, { layers: ON('pad', 'bass', 'arp', 'texture') }],
      ['lift', 2, { energy: 0.65 }],
      ['break', 1],
      ['groove', 2, { altHarmony: true, layers: ON('pad', 'bass', 'arp', 'lead', 'texture'), phrase: 1 }],
    ],
    outro: [['outro', 1, { layers: ON('pad', 'bass', 'arp', 'texture'), energy: 0.35 }], ['outro', 1, { energy: 0.15, layers: ON('pad', 'texture') }]],
  },
};

export function planForm(r: Recipe, totalBars: number): Form {
  const cls = formClass(r);
  const avail = availableLayers(r);
  const unit = phraseUnit(r);
  const t = TEMPLATES[cls];
  const totalUnits = Math.max(t.intro.length + t.outro.length + 2, Math.round(totalBars / unit));

  const middle: Spec[] = [];
  const room = totalUnits - t.intro.length - t.outro.length;
  let used = 0;
  let pass = 0;
  while (used < room) {
    for (const spec of t.cycle) {
      if (used >= room) break;
      let len = spec[1];
      // Later passes shorten breakdowns so the track keeps moving.
      if (pass > 0 && spec[0] === 'break') len = 1;
      len = Math.min(len, room - used);
      // Tracks without peaks save the peak variation for later lifts.
      const over = pass > 0 && spec[0] === 'lift' && cls !== 'dance' ? { ...spec[2], phrase: 2 as const } : spec[2];
      middle.push([spec[0], len, over]);
      used += len;
    }
    pass++;
  }
  // Never go into the outro straight from tension: end the middle on a groove/peak.
  const last = middle[middle.length - 1];
  if (last && (last[0] === 'break' || last[0] === 'build')) middle[middle.length - 1] = ['groove', last[1]];
  // A build must lead into a peak; drop orphaned ones.
  for (let i = 0; i < middle.length; i++) {
    if (middle[i][0] === 'build' && middle[i + 1]?.[0] !== 'peak') middle[i] = ['groove', middle[i][1]];
  }

  const specs = [...t.intro, ...middle, ...t.outro];
  const sections: Section[] = [];
  let bar = 0;
  for (const [kind, units, over] of specs) {
    const s = { ...base(kind, cls), ...over } as Section;
    s.start = bar;
    s.bars = units * unit;
    s.layers = Object.fromEntries(LAYERS.map((n) => [n, s.layers[n] && avail[n]])) as Record<LayerName, boolean>;
    if (!s.layers.pad && !s.layers.arp) s.layers.pad = avail.pad; // never empty
    sections.push(s);
    bar += s.bars;
  }

  // Short tracks may have no peak (or later lift): give the peak melody to the last
  // full section before the outro, so every track with a lead reaches its climax.
  if (avail.lead && !sections.some((s) => s.phrase === 2)) {
    const firstLead = sections.findIndex((s) => s.layers.lead);
    for (let i = sections.length - 1; i > firstLead && firstLead >= 0; i--) {
      const s = sections[i];
      if (s.kind === 'groove' || s.kind === 'lift' || s.kind === 'peak') {
        s.phrase = 2;
        s.layers = { ...s.layers, lead: true };
        break;
      }
    }
  }

  // Fills announce a change: only where the next section differs and drums are playing.
  for (let i = 0; i < sections.length - 1; i++) {
    const s = sections[i], n = sections[i + 1];
    s.fill = s.layers.drums && cls !== 'calm' && s.kind !== 'build' && (n.kind !== s.kind || n.altHarmony !== s.altHarmony);
    if (cls !== 'dance') {
      s.riser = false;
      n.impact = false;
    }
  }
  sections[0].impact = false;

  const outroStart = sections.find((s) => s.kind === 'outro')?.start ?? bar;
  const loopStart = sections.find((s) => s.kind !== 'intro')?.start ?? 0;
  return { cls, sections, totalBars: bar, loopStart, outroStart };
}

export function sectionAt(form: Form, bar: number): { section: Section; index: number } {
  for (let i = form.sections.length - 1; i >= 0; i--) {
    if (bar >= form.sections[i].start) return { section: form.sections[i], index: i };
  }
  return { section: form.sections[0], index: 0 };
}
