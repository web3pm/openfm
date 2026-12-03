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
 * How the lead treats its hook in a section, the way producers develop a hook
 * across a track instead of looping it unchanged:
 * - full: the whole phrase
 * - tease: only the call (first half); the full hook is held back for the drop
 * - fragment: the opening notes repeated faster and faster (builds)
 * - sparse: only the structural notes, held long (breakdowns)
 * - octave: the full phrase doubled an octave up (peaks)
 */
export type HookTreatment = 'full' | 'tease' | 'fragment' | 'sparse' | 'octave';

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
  /** Reharmonised: the progression with borrowed chords (new harmonic material). */
  reharm: boolean;
  /** Tonic pedal: the bass holds the home note under the moving chords. */
  pedal: boolean;
  /** The last bar becomes the dominant of the next section's first chord (a turnaround into the return). */
  turnaround: boolean;
  /** How the lead treats its hook here. */
  hook: HookTreatment;
}

export interface Form {
  cls: FormClass;
  sections: Section[];
  totalBars: number;
  /** First bar after the intro: where "keep playing" mode loops back to. */
  loopStart: number;
  /** First bar of the outro. */
  outroStart: number;
  /**
   * Tension per bar, 0–1. One curve that every layer reads (filter, arp rate,
   * bass register, hats, reverb, pad spread, chord colour), because listeners
   * hear tension as many parameters moving together (Farbood 2012).
   */
  tension: number[];
  /** Depth of the slow brightness drift (from `evolution`). */
  drift: number;
  /** 0–1 how attention-grabbing the lead may be (see `salience`). */
  salience: number;
}

/**
 * How much the melody may call attention to itself, by mood. Varied, changing
 * pitch lines are what disrupt reading and memory work (the changing-state
 * effect), so focus moods get low-key, repetitive lines and energize gets the
 * catchiest hook.
 */
export const MOOD_SALIENCE: Record<Recipe['mood'], number> = {
  focus: 0.25, 'deep-work': 0.2, creative: 0.7, relax: 0.45, meditate: 0.3, sleep: 0.15, energize: 0.85,
};

export function salience(r: Recipe): number {
  return MOOD_SALIENCE[r.mood];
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
    reharm: false, pedal: false, turnaround: false, hook: 'full',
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
      // The bass is withheld until the drop; the lead hints at the hook.
      return { ...s, energy: 0.55, layers: ON('pad', 'arp', 'lead', 'drums', 'texture'), drums: 'build', riser: true, hook: 'fragment' };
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
  const evo = r.evolution;
  const sal = salience(r);
  const rng = new Rng(r.seed).fork(23);
  const totalUnits = Math.max(t.intro.length + t.outro.length + 2, Math.round(totalBars / unit));

  // `evolution` shapes the middle: how long breakdowns last, and whether later
  // passes bring new material (reharmonised sections) or repeat the first.
  const middle: [SectionKind, number, Partial<Section>, number][] = []; // kind, units, overrides, pass
  const room = totalUnits - t.intro.length - t.outro.length;
  let used = 0;
  let pass = 0;
  while (used < room) {
    for (const spec of t.cycle) {
      if (used >= room) break;
      let len = spec[1];
      if (spec[0] === 'break') len = pass === 0 ? (evo < 0.3 ? 1 : len) : evo > 0.65 ? len : 1;
      len = Math.min(len, room - used);
      // Tracks without peaks save the peak variation for later lifts.
      const over = pass > 0 && spec[0] === 'lift' && cls !== 'dance' ? { ...spec[2], phrase: 2 as const } : { ...spec[2] };
      middle.push([spec[0], len, over, pass]);
      used += len;
    }
    pass++;
  }
  // Never go into the outro straight from tension: end the middle on a groove/peak.
  const last = middle[middle.length - 1];
  if (last && (last[0] === 'break' || last[0] === 'build')) middle[middle.length - 1] = ['groove', last[1], {}, last[3]];
  // A build must lead into a peak; drop orphaned ones.
  for (let i = 0; i < middle.length; i++) {
    if (middle[i][0] === 'build' && middle[i + 1]?.[0] !== 'peak') middle[i] = ['groove', middle[i][1], {}, middle[i][3]];
  }

  const specs: [SectionKind, number, Partial<Section>, number][] = [
    ...t.intro.map(([k, u, o]) => [k, u, { ...o }, 0] as [SectionKind, number, Partial<Section>, number]),
    ...middle,
    ...t.outro.map(([k, u, o]) => [k, u, { ...o }, pass] as [SectionKind, number, Partial<Section>, number]),
  ];
  const sections: Section[] = [];
  const passes: number[] = []; // which pass through the cycle each section belongs to
  let bar = 0;
  for (const [kind, units, over, p] of specs) {
    const s = { ...base(kind, cls), ...over } as Section;
    s.start = bar;
    s.bars = units * unit;
    s.layers = Object.fromEntries(LAYERS.map((n) => [n, s.layers[n] && avail[n]])) as Record<LayerName, boolean>;
    if (!s.layers.pad && !s.layers.arp) s.layers.pad = avail.pad; // never empty
    passes.push(p);
    sections.push(s);
    bar += s.bars;
  }
  const barSec = (60 / r.tempo) * 4;
  const passOf = (s: Section) => passes[sections.indexOf(s)];

  sections.forEach((s, i) => {
    const n = sections[i + 1];
    const minutes = (s.start * barSec) / 60;
    // New harmonic material: the breakdown reharmonises the hook (borrowed chords); with a
    // lot of evolution, later passes bring it back in the grooves too.
    if (s.kind === 'break' && cls !== 'steady' && evo >= 0.35) s.reharm = true;
    if (s.kind === 'groove' && passOf(s) > 0 && evo >= 0.6 && s.altHarmony) s.reharm = true;
    // A reharmonised breakdown too short for a slow pass through the chords plays them at normal speed, so the borrowed chord is heard.
    if (s.reharm && s.slowHarmony && s.bars < r.progression.length * r.chordBars * 2) s.slowHarmony = false;
    if (cls === 'steady' && s.kind === 'groove' && s.altHarmony && passOf(s) > 0 && evo >= 0.5 && sal >= 0.2) s.reharm = true;
    // A tonic pedal under the lifts: tension that the return to the moving bass releases.
    if (s.kind === 'lift' && cls !== 'calm' && s.layers.bass && rng.chance(0.25 + 0.5 * evo)) s.pedal = true;
    // A turnaround (V of what comes next) into the return after a breakdown or build.
    if (n && ((s.kind === 'build' && n.kind === 'peak') || (s.kind === 'break' && n.kind !== 'build' && evo >= 0.3))) s.turnaround = true;
    // The development phrase: more of it with more evolution.
    if (s.layers.lead && s.kind !== 'intro' && s.kind !== 'outro' && s.phrase === 0 && passOf(s) > 0 && rng.chance(evo)) s.phrase = 1;
    // Little evolution: the development phrase gives way to the statement (the peak variation stays).
    if (evo < 0.25 && s.phrase === 1) s.phrase = 0;
    // Focus moods: no new development material after the first few minutes. The planned
    // peak variation (phrase 2) is kept: it is the one climax these tracks get.
    if (sal < 0.35 && minutes > 2.5) {
      if (s.phrase === 1) s.phrase = 0;
      s.hook = s.hook === 'fragment' ? 'fragment' : 'full';
    }
  });

  // Hook development (dance): tease it in the first lift, fragment it in the
  // build, strip it back in the breakdown, double it at the peak.
  if (cls === 'dance') {
    const firstPeak = sections.findIndex((s) => s.kind === 'peak');
    sections.forEach((s, i) => {
      if (s.kind === 'lift' && (firstPeak < 0 || i < firstPeak)) s.hook = 'tease';
      if (s.kind === 'break') s.hook = 'sparse';
      if (s.kind === 'peak') s.hook = sal >= 0.5 ? 'octave' : 'full';
    });
  } else if (cls === 'calm') {
    for (const s of sections) if (s.kind === 'break') s.hook = 'sparse';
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
    s.fill = s.layers.drums && cls !== 'calm' && s.kind !== 'build' && (n.kind !== s.kind || n.altHarmony !== s.altHarmony || n.reharm !== s.reharm);
    if (cls !== 'dance') {
      s.riser = false;
      n.impact = false;
    }
  }
  sections[0].impact = false;

  const outroStart = sections.find((s) => s.kind === 'outro')?.start ?? bar;
  const loopStart = sections.find((s) => s.kind !== 'intro')?.start ?? 0;
  return {
    cls, sections, totalBars: bar, loopStart, outroStart,
    tension: tensionCurve(sections, bar),
    drift: 0.02 + 0.14 * evo,
    salience: sal,
  };
}

/**
 * Tension per bar. Sections ease into their energy over two bars; builds
 * climb (faster toward the end) into the peak; a peak relaxes slightly as it
 * goes; a breakdown leading into a build starts lifting in its last phrase.
 */
export function tensionCurve(sections: Section[], totalBars: number): number[] {
  const out = new Array<number>(totalBars).fill(0);
  let prev = 0.2;
  sections.forEach((s, i) => {
    const next = sections[i + 1];
    for (let k = 0; k < s.bars; k++) {
      const p = k / s.bars;
      let v: number;
      if (s.kind === 'build') {
        const target = next?.energy ?? 1;
        v = prev + (Math.max(target, 0.95) - prev) * Math.pow((k + 1) / s.bars, 1.6);
      } else {
        v = prev + (s.energy - prev) * Math.min(1, (k + 1) / 2);
        if (s.kind === 'peak') v -= 0.08 * p;
        if (s.kind === 'break' && next?.kind === 'build') v += 0.15 * Math.max(0, (p - 0.5) * 2);
      }
      out[s.start + k] = Math.max(0, Math.min(1, v));
    }
    prev = out[s.start + s.bars - 1];
  });
  return out;
}

export function sectionAt(form: Form, bar: number): { section: Section; index: number } {
  for (let i = form.sections.length - 1; i >= 0; i--) {
    if (bar >= form.sections[i].start) return { section: form.sections[i], index: i };
  }
  return { section: form.sections[0], index: 0 };
}
