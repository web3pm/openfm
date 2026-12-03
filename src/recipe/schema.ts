import { NOTE_NAMES, SCALE_NAMES, type NoteName, type ScaleName } from '../audio/theory';

/**
 * A "track recipe" fully describes a generative track. The engine renders it
 * deterministically from `seed`, so the same recipe always sounds the same.
 * This is the format the AI prompt / skill produces and users paste in.
 */

export const MOODS = ['focus', 'deep-work', 'creative', 'relax', 'meditate', 'sleep', 'energize'] as const;
export type Mood = (typeof MOODS)[number];

export const GENRES = ['electronic', 'house', 'ambient', 'lofi', 'cinematic'] as const;
export type Genre = (typeof GENRES)[number];

export const BANDS = ['delta', 'theta', 'alpha', 'beta', 'gamma'] as const;
export type Band = (typeof BANDS)[number];

/** Target amplitude-modulation rate per band, in Hz. */
export const BAND_RATE: Record<Band, number> = { delta: 2, theta: 6, alpha: 10, beta: 16, gamma: 40 };
export const BAND_RANGE: Record<Band, [number, number]> = {
  delta: [0.5, 4],
  theta: [4, 8],
  alpha: [8, 13],
  beta: [13, 30],
  gamma: [30, 45],
};

export const PAD_TIMBRES = ['warm', 'glass', 'choir', 'saw', 'none'] as const;
export const BASS_STYLES = ['sub', 'pulse', 'rolling', 'groove', 'none'] as const;
export const ARP_PATTERNS = ['up', 'down', 'updown', 'random', 'pulse', 'chords'] as const;
export const ARP_RATES = ['1/4', '1/8', '1/16'] as const;
export const ARP_TIMBRES = ['pluck', 'bell', 'soft', 'mallet'] as const;
export const LEAD_TIMBRES = ['keys', 'bell', 'flute', 'mallet', 'none'] as const;
/** Melody generation: `hook` = repeating riffs from a curated rhythm library, `walk` = freer chord-aware lines, `auto` = by genre and mood. */
export const MELODY_STYLES = ['auto', 'hook', 'walk'] as const;
export const DRUM_STYLES = ['none', 'minimal', 'four', 'deep', 'breaks', 'lofi', 'halftime'] as const;
export const TEXTURES = ['none', 'rain', 'vinyl', 'ocean', 'wind', 'fire'] as const;

export type PadTimbre = (typeof PAD_TIMBRES)[number];
export type BassStyle = (typeof BASS_STYLES)[number];
export type ArpPattern = (typeof ARP_PATTERNS)[number];
export type ArpRate = (typeof ARP_RATES)[number];
export type ArpTimbre = (typeof ARP_TIMBRES)[number];
export type LeadTimbre = (typeof LEAD_TIMBRES)[number];
export type MelodyStyle = (typeof MELODY_STYLES)[number];
export type DrumStyle = (typeof DRUM_STYLES)[number];
export type Texture = (typeof TEXTURES)[number];

export interface Recipe {
  openfm: 1;
  title: string;
  description: string;
  mood: Mood;
  genre: Genre;
  seed: number;
  /** Beats per minute, 40–150. */
  tempo: number;
  key: NoteName;
  scale: ScaleName;
  /** Scale degrees 1–7, one per chord; 2–8 chords. */
  progression: number[];
  /** Bars each chord lasts, 1–4. */
  chordBars: number;
  /** 0–1 tonal brightness (filter cutoffs). */
  brightness: number;
  /** 0–1 note density of arps/lead/drums. */
  density: number;
  /** 0–1 reverb size and mix. */
  space: number;
  /** 0–0.5 rhythmic swing. */
  swing: number;
  /** 0–1 how much the arrangement changes over time (low = steady, good for focus). */
  evolution: number;
  neural: {
    band: Band;
    /** Optional exact modulation rate in Hz; otherwise derived from the band. Always tempo-synced. */
    rate?: number;
    /** 0–1 modulation depth. */
    intensity: number;
    /** Add a quiet binaural beat at the same rate (headphones only). */
    binaural: boolean;
  };
  layers: {
    pad: { level: number; timbre: PadTimbre };
    bass: { level: number; style: BassStyle };
    arp: { level: number; pattern: ArpPattern; rate: ArpRate; timbre: ArpTimbre };
    lead: {
      level: number;
      timbre: LeadTimbre;
      /** Optional: how the melody is written (default `auto`). */
      melody?: MelodyStyle;
      /** Optional 0–1: how often an unconventional melody wins over the most conventional one (default by mood). */
      adventure?: number;
    };
    drums: { level: number; style: DrumStyle };
    texture: { level: number; type: Texture };
  };
}

export const RECIPE_LIMITS = {
  tempo: [40, 150],
  chordBars: [1, 4],
  swing: [0, 0.5],
} as const;

// ---------------------------------------------------------------------------
// Normalisation: accept anything vaguely recipe-shaped, clamp & fill defaults.
// ---------------------------------------------------------------------------

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function num(v: unknown, fallback: number, lo: number, hi: number): number {
  const n = typeof v === 'string' ? parseFloat(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? clamp(n, lo, hi) : fallback;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T, warn?: (m: string) => void, field?: string): T {
  if (typeof v !== 'string') return fallback;
  const norm = v.trim().toLowerCase().replace(/[\s_]+/g, '-');
  const hit = allowed.find((a) => a.toLowerCase() === norm || a.toLowerCase().replace(/-/g, '') === norm.replace(/-/g, ''));
  if (!hit && warn && field) warn(`Unknown ${field} "${v}", using "${fallback}".`);
  return hit ?? fallback;
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function str(v: unknown, fallback: string, max = 120): string {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : fallback;
}

/** The optional melody fields: kept only when given (here or in the base), so plain recipes stay plain. */
function optionalMelody(ll: Record<string, unknown>, base: Recipe, warn: (m: string) => void): Pick<Recipe['layers']['lead'], 'melody' | 'adventure'> {
  const out: Pick<Recipe['layers']['lead'], 'melody' | 'adventure'> = {};
  const bm = base.layers.lead.melody, ba = base.layers.lead.adventure;
  if (ll.melody !== undefined) out.melody = oneOf(ll.melody, MELODY_STYLES, bm ?? 'auto', warn, 'lead.melody');
  else if (bm !== undefined) out.melody = bm;
  if (ll.adventure !== undefined) out.adventure = num(ll.adventure, ba ?? 0.25, 0, 1);
  else if (ba !== undefined) out.adventure = ba;
  return out;
}

/**
 * Turn an arbitrary object into a valid Recipe, using `base` for anything
 * missing or invalid. Never throws.
 */
export function normalizeRecipe(input: unknown, base: Recipe, warnings: string[] = []): Recipe {
  const r = obj(input);
  const warn = (m: string) => warnings.push(m);
  const n = obj(r.neural);
  const L = obj(r.layers);
  const lp = obj(L.pad), lb = obj(L.bass), la = obj(L.arp), ll = obj(L.lead), ld = obj(L.drums), lt = obj(L.texture);

  const keyRaw = typeof r.key === 'string' ? r.key.trim() : '';
  const keyMatch = keyRaw.match(/^([A-Ga-g])\s*([#♯b♭]?)/);
  let key: NoteName = base.key;
  if (keyMatch) {
    const letter = keyMatch[1].toUpperCase();
    const acc = keyMatch[2];
    const idx = NOTE_NAMES.indexOf(letter as NoteName);
    const shifted = acc === '#' || acc === '♯' ? idx + 1 : acc === 'b' || acc === '♭' ? idx + 11 : idx;
    key = NOTE_NAMES[shifted % 12];
  } else if (keyRaw) warn(`Unknown key "${keyRaw}", using ${base.key}.`);

  let progression = base.progression;
  if (Array.isArray(r.progression)) {
    const p = r.progression
      .map((d) => Math.round(num(d, NaN, 1, 7)))
      .filter((d) => Number.isFinite(d))
      .slice(0, 8);
    if (p.length >= 1) progression = p.length === 1 ? [p[0], p[0]] : p;
    else warn('Invalid progression, using default.');
  }

  const band = oneOf(n.band, BANDS, base.neural.band, warn, 'neural.band');
  let rate: number | undefined;
  if (n.rate !== undefined && n.rate !== null) {
    rate = num(n.rate, BAND_RATE[band], 0.5, 45);
  }

  const seedNum = typeof r.seed === 'number' ? r.seed : typeof r.seed === 'string' ? parseInt(r.seed, 10) : NaN;

  return {
    openfm: 1,
    title: str(r.title, base.title, 60),
    description: str(r.description, base.description, 240),
    mood: oneOf(r.mood, MOODS, base.mood, warn, 'mood'),
    genre: oneOf(r.genre, GENRES, base.genre, warn, 'genre'),
    seed: Number.isFinite(seedNum) ? Math.abs(Math.floor(seedNum)) % 2 ** 31 : base.seed,
    tempo: Math.round(num(r.tempo ?? r.bpm, base.tempo, RECIPE_LIMITS.tempo[0], RECIPE_LIMITS.tempo[1])),
    key,
    scale: oneOf(r.scale, SCALE_NAMES, base.scale, warn, 'scale'),
    progression,
    chordBars: Math.round(num(r.chordBars, base.chordBars, 1, 4)),
    brightness: num(r.brightness, base.brightness, 0, 1),
    density: num(r.density, base.density, 0, 1),
    space: num(r.space, base.space, 0, 1),
    swing: num(r.swing, base.swing, 0, 0.5),
    evolution: num(r.evolution, base.evolution, 0, 1),
    neural: {
      band,
      ...(rate !== undefined ? { rate } : {}),
      intensity: num(n.intensity, base.neural.intensity, 0, 1),
      binaural: typeof n.binaural === 'boolean' ? n.binaural : base.neural.binaural,
    },
    layers: {
      pad: { level: num(lp.level, base.layers.pad.level, 0, 1), timbre: oneOf(lp.timbre, PAD_TIMBRES, base.layers.pad.timbre, warn, 'pad.timbre') },
      bass: { level: num(lb.level, base.layers.bass.level, 0, 1), style: oneOf(lb.style, BASS_STYLES, base.layers.bass.style, warn, 'bass.style') },
      arp: {
        level: num(la.level, base.layers.arp.level, 0, 1),
        pattern: oneOf(la.pattern, ARP_PATTERNS, base.layers.arp.pattern, warn, 'arp.pattern'),
        rate: oneOf(la.rate, ARP_RATES, base.layers.arp.rate, warn, 'arp.rate'),
        timbre: oneOf(la.timbre, ARP_TIMBRES, base.layers.arp.timbre, warn, 'arp.timbre'),
      },
      lead: {
        level: num(ll.level, base.layers.lead.level, 0, 1),
        timbre: oneOf(ll.timbre, LEAD_TIMBRES, base.layers.lead.timbre, warn, 'lead.timbre'),
        ...optionalMelody(ll, base, warn),
      },
      drums: { level: num(ld.level, base.layers.drums.level, 0, 1), style: oneOf(ld.style, DRUM_STYLES, base.layers.drums.style, warn, 'drums.style') },
      texture: { level: num(lt.level, base.layers.texture.level, 0, 1), type: oneOf(lt.type, TEXTURES, base.layers.texture.type, warn, 'texture.type') },
    },
  };
}

/**
 * The modulation rate actually used: the requested/band rate snapped to an
 * integer multiple of the beat frequency, so the pulse locks to the groove.
 */
export function syncedNeuralRate(recipe: Pick<Recipe, 'tempo' | 'neural'>): number {
  const target = recipe.neural.rate ?? BAND_RATE[recipe.neural.band];
  const beatHz = recipe.tempo / 60;
  // Sub-beat rates (slow delta) snap to beat divisions instead.
  if (target < beatHz) {
    const div = Math.max(1, Math.round(beatHz / target));
    return beatHz / div;
  }
  return beatHz * Math.max(1, Math.round(target / beatHz));
}

export function bandForRate(rate: number): Band {
  for (const b of BANDS) {
    const [lo, hi] = BAND_RANGE[b];
    if (rate >= lo && rate < hi) return b;
  }
  return rate < 0.5 ? 'delta' : 'gamma';
}
