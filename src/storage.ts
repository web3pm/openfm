import type { NeuralLevel } from './audio/engine';
import { normalizeRecipe, type Genre, type Mood, type Recipe } from './recipe/schema';

/** Everything lives in localStorage: no accounts, no server. */

export interface Settings {
  volume: number;
  neural: NeuralLevel;
  binaural: boolean;
  genreByMood: Partial<Record<Mood, Genre>>;
  timerMinutes: number; // 0 = infinite
  apiKey: string;
  model: string;
  lastMood: Mood | null;
  /** Tracks end after 6–8 minutes and the next one crossfades in. Off = one track forever. */
  autoAdvance: boolean;
  /** Sound picked on the home page; 'auto' = each mood's own default/last-used genre. */
  preferredGenre: Genre | 'auto';
}

export interface LibraryItem {
  id: string;
  savedAt: number;
  source: 'saved' | 'created';
  recipe: Recipe;
}

const SETTINGS_KEY = 'openfm.settings.v1';
const LIBRARY_KEY = 'openfm.library.v1';

export const DEFAULT_SETTINGS: Settings = {
  volume: 0.75,
  neural: 'medium',
  binaural: false,
  genreByMood: {},
  timerMinutes: 0,
  apiKey: '',
  model: 'claude-opus-5-5',
  lastMood: null,
  autoAdvance: true,
  preferredGenre: 'auto',
};

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function loadSettings(): Settings {
  return { ...DEFAULT_SETTINGS, ...read<Partial<Settings>>(SETTINGS_KEY, {}) };
}

export function saveSettings(s: Settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

export function loadLibrary(): LibraryItem[] {
  const items = read<LibraryItem[]>(LIBRARY_KEY, []);
  return Array.isArray(items)
    ? items.filter((i) => i && i.recipe).map((i) => ({ ...i, recipe: normalizeRecipe(i.recipe, i.recipe) }))
    : [];
}

export function saveLibrary(items: LibraryItem[]) {
  localStorage.setItem(LIBRARY_KEY, JSON.stringify(items));
}

export function recipeId(r: Recipe): string {
  // Stable identity: same recipe content → same id (so saving twice doesn't duplicate).
  const s = JSON.stringify({ ...r, title: undefined, description: undefined });
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
