import { Rng } from '../audio/rng';
import { NOTE_NAMES, PROGRESSIONS, type ScaleName } from '../audio/theory';
import type { ArpTimbre, Band, DrumStyle, Genre, LeadTimbre, Mood, PadTimbre, Recipe, Texture } from './schema';

export interface MoodInfo {
  id: Mood;
  label: string;
  tagline: string;
  band: Band;
  defaultGenre: Genre;
  /** Gradient colours for cards / player art. */
  colors: [string, string, string];
  icon: string; // inline SVG path data (24x24)
}

export const MOOD_INFO: Record<Mood, MoodInfo> = {
  focus: {
    id: 'focus', label: 'Focus', tagline: 'Steady beta-band pulses for sustained attention',
    band: 'beta', defaultGenre: 'electronic', colors: ['#4f46e5', '#06b6d4', '#0f172a'],
    icon: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 4a6 6 0 1 1 0 12 6 6 0 0 1 0-12Zm0 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z',
  },
  'deep-work': {
    id: 'deep-work', label: 'Deep Work', tagline: 'High-intensity modulation for hard problems',
    band: 'beta', defaultGenre: 'electronic', colors: ['#7c3aed', '#db2777', '#111827'],
    icon: 'M13 2 4 14h6l-1 8 9-12h-6l1-8Z',
  },
  creative: {
    id: 'creative', label: 'Creative Flow', tagline: 'Alpha-band shimmer for open, associative thinking',
    band: 'alpha', defaultGenre: 'lofi', colors: ['#f59e0b', '#ec4899', '#1e1b4b'],
    icon: 'M12 2l2.4 6.6L21 11l-6.6 2.4L12 20l-2.4-6.6L3 11l6.6-2.4L12 2Z',
  },
  relax: {
    id: 'relax', label: 'Relax', tagline: 'Gentle alpha waves to unwind without drifting off',
    band: 'alpha', defaultGenre: 'ambient', colors: ['#10b981', '#3b82f6', '#0b1324'],
    icon: 'M2 15c3 0 3-3 6-3s3 3 6 3 3-3 6-3M2 19c3 0 3-3 6-3s3 3 6 3 3-3 6-3M12 3v5',
  },
  meditate: {
    id: 'meditate', label: 'Meditate', tagline: 'Slow theta drones for stillness and breath',
    band: 'theta', defaultGenre: 'cinematic', colors: ['#14b8a6', '#8b5cf6', '#0a0f1f'],
    icon: 'M12 3a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm-7 15c2-3 4.5-5 7-5s5 2 7 5M4 21h16',
  },
  sleep: {
    id: 'sleep', label: 'Sleep', tagline: 'Delta-band swells that fade into the dark',
    band: 'delta', defaultGenre: 'ambient', colors: ['#1e40af', '#6d28d9', '#020617'],
    icon: 'M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z',
  },
  energize: {
    id: 'energize', label: 'Energize', tagline: 'Driving rhythm and bright gamma-edge pulses',
    band: 'beta', defaultGenre: 'electronic', colors: ['#ef4444', '#f97316', '#1c0a0a'],
    icon: 'M3 12h4l3-8 4 16 3-8h4',
  },
};

export const GENRE_LABEL: Record<Genre, string> = {
  electronic: 'Electronic',
  house: 'Melodic House',
  ambient: 'Ambient',
  lofi: 'Lo-fi',
  cinematic: 'Cinematic',
};

interface MoodProfile {
  tempo: [number, number];
  scales: ScaleName[];
  progressions: keyof typeof PROGRESSIONS | (keyof typeof PROGRESSIONS)[];
  chordBars: number[];
  brightness: [number, number];
  density: [number, number];
  space: [number, number];
  evolution: [number, number];
  intensity: number;
  rate?: number;
  textures: Texture[];
  allowDrums: boolean;
}

const PROFILES: Record<Mood, MoodProfile> = {
  focus: {
    tempo: [104, 118], scales: ['dorian', 'minor', 'mixolydian', 'major'], progressions: ['minor', 'static'], chordBars: [2],
    brightness: [0.45, 0.65], density: [0.5, 0.7], space: [0.3, 0.5], evolution: [0.2, 0.35], intensity: 0.55, rate: 16,
    textures: ['none', 'none', 'rain'], allowDrums: true,
  },
  'deep-work': {
    tempo: [116, 126], scales: ['minor', 'dorian', 'phrygian'], progressions: ['minor', 'static'], chordBars: [2, 4],
    brightness: [0.4, 0.6], density: [0.6, 0.85], space: [0.25, 0.4], evolution: [0.15, 0.3], intensity: 0.75, rate: 18,
    textures: ['none'], allowDrums: true,
  },
  creative: {
    tempo: [84, 98], scales: ['lydian', 'major', 'dorian', 'pentatonic'], progressions: ['major', 'minor'], chordBars: [1, 2],
    brightness: [0.5, 0.75], density: [0.4, 0.6], space: [0.45, 0.65], evolution: [0.45, 0.65], intensity: 0.45, rate: 10,
    textures: ['vinyl', 'rain', 'none'], allowDrums: true,
  },
  relax: {
    tempo: [68, 80], scales: ['pentatonic', 'major', 'lydian', 'mixolydian'], progressions: ['major', 'static'], chordBars: [2, 4],
    brightness: [0.35, 0.55], density: [0.25, 0.45], space: [0.6, 0.8], evolution: [0.4, 0.6], intensity: 0.35, rate: 9,
    textures: ['ocean', 'rain', 'wind'], allowDrums: true,
  },
  meditate: {
    tempo: [56, 66], scales: ['dorian', 'minorPentatonic', 'lydian', 'pentatonic'], progressions: 'static', chordBars: [4],
    brightness: [0.25, 0.45], density: [0.15, 0.3], space: [0.75, 0.95], evolution: [0.3, 0.5], intensity: 0.4, rate: 6,
    textures: ['wind', 'ocean', 'fire'], allowDrums: false,
  },
  sleep: {
    tempo: [48, 58], scales: ['major', 'pentatonic', 'lydian', 'minor'], progressions: 'static', chordBars: [4],
    brightness: [0.12, 0.28], density: [0.1, 0.2], space: [0.8, 1], evolution: [0.2, 0.35], intensity: 0.3, rate: 2,
    textures: ['rain', 'ocean', 'fire'], allowDrums: false,
  },
  energize: {
    tempo: [124, 132], scales: ['mixolydian', 'minor', 'dorian', 'major'], progressions: ['major', 'minor'], chordBars: [1, 2],
    brightness: [0.6, 0.85], density: [0.7, 0.9], space: [0.25, 0.4], evolution: [0.35, 0.5], intensity: 0.6, rate: 20,
    textures: ['none'], allowDrums: true,
  },
};

interface GenreProfile {
  pads: PadTimbre[];
  arps: ArpTimbre[];
  leads: LeadTimbre[];
  drums: DrumStyle[];
  levels: { pad: number; bass: number; arp: number; lead: number; drums: number; texture: number };
  swing: [number, number];
  textureBias?: Texture[];
}

const GENRES_P: Record<Genre, GenreProfile> = {
  electronic: {
    pads: ['warm', 'saw', 'glass'], arps: ['pluck', 'pluck', 'bell'], leads: ['bell', 'keys', 'none'],
    drums: ['minimal', 'four', 'breaks'], levels: { pad: 0.55, bass: 0.7, arp: 0.6, lead: 0.3, drums: 0.6, texture: 0.25 },
    swing: [0, 0.08],
  },
  // Deep, melodic tech-house in the vein of Booka Shade: warm four-on-the-floor,
  // syncopated basslines, offbeat chord stabs, marimba-like hooks, congas, pump.
  house: {
    pads: ['warm', 'glass', 'warm'], arps: ['pluck', 'mallet', 'soft'], leads: ['mallet', 'mallet', 'bell'],
    drums: ['deep'], levels: { pad: 0.5, bass: 0.75, arp: 0.5, lead: 0.42, drums: 0.62, texture: 0.2 },
    swing: [0.04, 0.12],
  },
  ambient: {
    pads: ['glass', 'warm', 'choir'], arps: ['soft', 'bell'], leads: ['bell', 'flute', 'none'],
    drums: ['none', 'none', 'minimal'], levels: { pad: 0.8, bass: 0.5, arp: 0.35, lead: 0.25, drums: 0.25, texture: 0.4 },
    swing: [0, 0.05],
  },
  lofi: {
    pads: ['warm', 'glass'], arps: ['soft', 'pluck'], leads: ['keys', 'keys', 'flute'],
    drums: ['lofi', 'lofi', 'halftime'], levels: { pad: 0.6, bass: 0.65, arp: 0.35, lead: 0.4, drums: 0.55, texture: 0.4 },
    swing: [0.18, 0.32], textureBias: ['vinyl', 'rain'],
  },
  cinematic: {
    pads: ['choir', 'glass', 'saw'], arps: ['bell', 'soft'], leads: ['bell', 'flute'],
    drums: ['none', 'halftime'], levels: { pad: 0.85, bass: 0.55, arp: 0.4, lead: 0.3, drums: 0.3, texture: 0.3 },
    swing: [0, 0.04],
  },
};

const WORDS_A = ['Neon', 'Silent', 'Golden', 'Velvet', 'Lucid', 'Hollow', 'Cobalt', 'Amber', 'Glass', 'Quiet', 'Drifting', 'Electric', 'Soft', 'Distant', 'Crystal', 'Midnight', 'Morning', 'Solar', 'Lunar', 'Paper', 'Static', 'Warm', 'Deep', 'Slow'];
const WORDS_B = ['Current', 'Horizon', 'Signal', 'Orbit', 'Tide', 'Circuit', 'Garden', 'Atlas', 'Harbor', 'Canopy', 'Pulse', 'Lantern', 'Meridian', 'Field', 'Reverie', 'Cascade', 'Echo', 'Prism', 'Ember', 'Haze', 'Drift', 'Grid', 'Bloom', 'Vessel'];

export function trackName(rng: Rng): string {
  return `${rng.pick(WORDS_A)} ${rng.pick(WORDS_B)}`;
}

/** Generate a fresh, deterministic recipe for a mood + genre + seed. */
export function generateRecipe(mood: Mood, genre: Genre, seed: number): Recipe {
  const p = PROFILES[mood];
  const g = GENRES_P[genre];
  const info = MOOD_INFO[mood];
  const rng = new Rng(seed);

  const scale = rng.pick(p.scales);
  const progBanks = Array.isArray(p.progressions) ? p.progressions : [p.progressions];
  const minorish = ['minor', 'dorian', 'phrygian', 'harmonicMinor', 'minorPentatonic'].includes(scale);
  const bank = progBanks.includes('static') && (progBanks.length === 1 || rng.chance(0.3))
    ? 'static'
    : minorish && progBanks.includes('minor') ? 'minor' : progBanks.includes('major') ? 'major' : progBanks[0];
  const progression = [...rng.pick(PROGRESSIONS[bank])];

  let drums = rng.pick(g.drums);
  if (!p.allowDrums) drums = 'none';
  if (mood === 'deep-work' || mood === 'energize') {
    if (drums === 'none') drums = genre === 'lofi' ? 'lofi' : genre === 'house' ? 'deep' : 'four';
  }
  if (mood === 'relax' && (drums === 'four' || drums === 'breaks')) drums = 'minimal';
  if (genre === 'house' && p.allowDrums) drums = 'deep';

  const textures = g.textureBias && rng.chance(0.6) ? g.textureBias : p.textures;
  const texture = rng.pick(textures);

  const calm = mood === 'sleep' || mood === 'meditate';
  const lead = calm ? (rng.chance(0.5) ? 'bell' : 'none') : rng.pick(g.leads);
  const bassStyle = calm ? 'sub' : mood === 'deep-work' || mood === 'energize' ? rng.pick(['pulse', 'rolling'] as const)
    : genre === 'ambient' || genre === 'cinematic' ? 'sub' : rng.pick(['sub', 'pulse'] as const);

  const arpRate = calm ? '1/4' : mood === 'relax' ? rng.pick(['1/4', '1/8'] as const)
    : mood === 'creative' ? rng.pick(['1/8', '1/8', '1/16'] as const) : rng.pick(['1/8', '1/16', '1/16'] as const);

  let tempo = rng.int(p.tempo[0], p.tempo[1]);
  let finalScale = scale;
  let finalBass: Recipe['layers']['bass']['style'] = bassStyle;
  let arpPattern: Recipe['layers']['arp']['pattern'] = rng.pick(['up', 'updown', 'random', 'down', 'pulse'] as const);
  let arpTimbre: Recipe['layers']['arp']['timbre'] = calm ? 'bell' : rng.pick(g.arps);
  let finalLead: Recipe['layers']['lead']['timbre'] = lead;
  let finalTexture = texture;
  if (genre === 'house') {
    // House lives in a narrow tempo pocket and leans melancholic.
    if (p.allowDrums) tempo = mood === 'relax' ? rng.int(108, 114) : mood === 'energize' ? rng.int(123, 126) : rng.int(118, 123);
    finalScale = rng.pick(['minor', 'dorian', 'dorian', 'phrygian', 'minor'] as const);
    if (!calm) {
      finalBass = 'groove';
      arpPattern = rng.chance(0.65) ? 'chords' : rng.pick(['updown', 'pulse'] as const);
      finalLead = rng.chance(0.75) ? 'mallet' : 'bell';
      // Two mallets in the same register mask each other: the arp takes a different timbre under a mallet hook.
      if (arpPattern !== 'chords') arpTimbre = finalLead === 'mallet' ? rng.pick(['pluck', 'soft'] as const) : 'mallet';
      finalTexture = rng.chance(0.75) ? 'none' : 'vinyl';
    } else {
      arpTimbre = 'mallet';
      finalLead = 'none';
    }
  }
  const title = trackName(new Rng(seed).fork(17 + Object.keys(PROFILES).indexOf(mood)));

  return {
    openfm: 1,
    title,
    description: `${GENRE_LABEL[genre]} ${info.label.toLowerCase()} session.`,
    mood,
    genre,
    seed,
    tempo,
    key: rng.pick(NOTE_NAMES),
    scale: finalScale,
    progression,
    chordBars: rng.pick(p.chordBars),
    brightness: rng.range(...p.brightness),
    density: rng.range(...p.density),
    space: Math.min(1, rng.range(...p.space) + (genre === 'cinematic' ? 0.1 : 0)),
    swing: rng.range(...g.swing),
    evolution: rng.range(...p.evolution),
    neural: { band: info.band, rate: p.rate, intensity: p.intensity, binaural: false },
    layers: {
      pad: { level: g.levels.pad, timbre: rng.pick(g.pads) },
      bass: { level: g.levels.bass * (calm ? 0.8 : 1), style: finalBass },
      arp: { level: g.levels.arp * (calm ? 0.6 : 1), pattern: arpPattern, rate: arpRate, timbre: arpTimbre },
      lead: { level: finalLead === 'none' ? 0 : g.levels.lead, timbre: finalLead },
      drums: { level: drums === 'none' ? 0 : g.levels.drums * (mood === 'relax' ? 0.75 : 1), style: drums },
      texture: { level: finalTexture === 'none' ? 0 : g.levels.texture * (calm ? 1.3 : 1), type: finalTexture },
    },
  };
}

export function describeRecipe(r: Recipe): string {
  return `${GENRE_LABEL[r.genre]} · ${r.tempo} BPM · ${r.key} ${r.scale}`;
}
