import { randomSeed } from '../audio/rng';
import { generateRecipe, MOOD_INFO } from './presets';
import { MOODS, normalizeRecipe, type Mood, type Recipe } from './schema';

export interface ParseResult {
  recipe: Recipe;
  warnings: string[];
}

/** Pull the first balanced {...} JSON object out of arbitrary text (code fences, prose, etc.). */
export function extractJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** Lenient JSON: tolerate trailing commas and // comments that chat models sometimes emit. */
function lenientParse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    const cleaned = json
      .replace(/\/\/[^\n"]*$/gm, '')
      .replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(cleaned);
  }
}

export function encodeShare(recipe: Recipe): string {
  const bytes = new TextEncoder().encode(JSON.stringify(recipe));
  let bin = '';
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeShare(code: string): unknown {
  const b64 = code.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

/**
 * Parse whatever the user pasted: raw JSON, a chat reply containing a JSON
 * code block, or an openfm share link. Throws with a friendly message if
 * nothing usable is found.
 */
export function parseRecipeText(text: string): ParseResult {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Paste a track recipe (JSON) or an openfm share link.');

  let raw: unknown;
  const share = trimmed.match(/[#&?]r=([A-Za-z0-9_-]+)/);
  if (share) {
    try {
      raw = decodeShare(share[1]);
    } catch {
      throw new Error('That share link looks damaged — try copying it again.');
    }
  } else {
    const json = extractJsonObject(trimmed);
    if (!json) throw new Error('No JSON object found. The recipe should start with { and end with }.');
    try {
      raw = lenientParse(json);
    } catch (e) {
      throw new Error(`The JSON couldn't be read: ${(e as Error).message}`);
    }
  }

  const r = (raw ?? {}) as Record<string, unknown>;
  const warnings: string[] = [];
  const moodGuess = typeof r.mood === 'string' && (MOODS as readonly string[]).includes(r.mood) ? (r.mood as Mood) : 'focus';
  const seed = typeof r.seed === 'number' ? r.seed : randomSeed();
  const genreGuess = typeof r.genre === 'string' ? r.genre : MOOD_INFO[moodGuess].defaultGenre;
  const base = generateRecipe(moodGuess, (['electronic', 'ambient', 'lofi', 'cinematic'].includes(genreGuess) ? genreGuess : MOOD_INFO[moodGuess].defaultGenre) as Recipe['genre'], seed);
  if (r.seed === undefined) r.seed = seed;
  const recipe = normalizeRecipe(r, base, warnings);
  return { recipe, warnings };
}
