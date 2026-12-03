import { describe, expect, it } from 'vitest';
import { Rng } from '../src/audio/rng';
import { chordOnDegree, degreeToMidi, voiceLead } from '../src/audio/theory';
import { decodeShare, encodeShare, extractJsonObject, parseRecipeText } from '../src/recipe/parse';
import { generateRecipe } from '../src/recipe/presets';
import { GENRES, MOODS, normalizeRecipe, syncedNeuralRate, type Recipe } from '../src/recipe/schema';

const base = generateRecipe('focus', 'electronic', 42);

describe('rng', () => {
  it('is deterministic per seed', () => {
    const a = new Rng(7), b = new Rng(7);
    expect([a.next(), a.next(), a.next()]).toEqual([b.next(), b.next(), b.next()]);
    expect(new Rng(8).next()).not.toEqual(new Rng(7).next());
  });
});

describe('theory', () => {
  it('builds diatonic triads', () => {
    expect(chordOnDegree(48, 'major', 1)).toEqual([48, 52, 55]); // C E G
    expect(chordOnDegree(48, 'major', 6)).toEqual([57, 60, 64]); // A C E
    expect(chordOnDegree(57, 'minor', 1, 4)).toEqual([57, 60, 64, 67]); // Am7
  });
  it('wraps degrees across octaves', () => {
    expect(degreeToMidi(60, 'major', 7)).toBe(72);
    expect(degreeToMidi(60, 'major', -1)).toBe(59);
  });
  it('voice-leads close to the centre', () => {
    const v = voiceLead([55, 59, 62], 60); // G B D around middle C
    v.forEach((n) => expect(Math.abs(n - 60)).toBeLessThanOrEqual(6));
  });
});

describe('presets', () => {
  it('generates valid, deterministic recipes for every mood × genre', () => {
    for (const mood of MOODS) for (const genre of GENRES) {
      const a = generateRecipe(mood, genre, 1234);
      const b = generateRecipe(mood, genre, 1234);
      expect(a).toEqual(b);
      // A generated recipe must survive normalisation unchanged.
      const warnings: string[] = [];
      expect(normalizeRecipe(a, base, warnings)).toEqual(a);
      expect(warnings).toEqual([]);
    }
  });
  it('keeps sleep and meditation drum-free', () => {
    for (let s = 0; s < 50; s++) {
      expect(generateRecipe('sleep', 'electronic', s).layers.drums.style).toBe('none');
      expect(generateRecipe('meditate', 'lofi', s).layers.drums.style).toBe('none');
    }
  });
});

describe('neural rate', () => {
  it('locks to an integer multiple of the beat', () => {
    const r = { ...base, tempo: 120, neural: { ...base.neural, rate: 16 } };
    const rate = syncedNeuralRate(r);
    expect(rate / 2).toBeCloseTo(Math.round(rate / 2));
    expect(rate).toBe(16);
  });
  it('divides the beat for slow delta rates', () => {
    const r: Recipe = { ...base, tempo: 52, neural: { band: 'delta', intensity: 0.3, binaural: false } };
    const rate = syncedNeuralRate(r);
    expect(rate).toBeLessThan(4);
    expect(rate).toBeGreaterThan(0.4);
  });
});

describe('normalizeRecipe', () => {
  it('clamps out-of-range numbers and fixes enums', () => {
    const w: string[] = [];
    const r = normalizeRecipe({ tempo: 999, brightness: -2, key: 'Bb', scale: 'Dorian', mood: 'Deep Work', layers: { drums: { style: 'trap' } } }, base, w);
    expect(r.tempo).toBe(150);
    expect(r.brightness).toBe(0);
    expect(r.key).toBe('A#');
    expect(r.scale).toBe('dorian');
    expect(r.mood).toBe('deep-work');
    expect(r.layers.drums.style).toBe(base.layers.drums.style);
    expect(w.some((m) => m.includes('trap'))).toBe(true);
  });
  it('keeps the optional melody fields only when given', () => {
    const plain = normalizeRecipe({}, base);
    expect(plain.layers.lead).not.toHaveProperty('melody');
    expect(plain.layers.lead).not.toHaveProperty('adventure');
    const w: string[] = [];
    const r = normalizeRecipe({ layers: { lead: { melody: 'Hook', adventure: 3 } } }, base, w);
    expect(r.layers.lead.melody).toBe('hook');
    expect(r.layers.lead.adventure).toBe(1);
    expect(normalizeRecipe({ layers: { lead: { melody: 'jazz' } } }, base, w).layers.lead.melody).toBe('auto');
    expect(w.some((m) => m.includes('lead.melody'))).toBe(true);
  });

  it('accepts bpm as an alias for tempo', () => {
    expect(normalizeRecipe({ bpm: 90 }, base).tempo).toBe(90);
  });
});

describe('parseRecipeText', () => {
  const chatReply = `Here's your track!\n\n\`\`\`json\n{\n  "openfm": 1,\n  "title": "Rainy Neon",\n  "mood": "focus",\n  "genre": "lofi",\n  "tempo": 92,\n  "key": "F",\n  "scale": "dorian",\n  "progression": [1, 4, 6, 5],\n  "neural": { "band": "beta", "intensity": 0.6 },\n  "layers": { "texture": { "level": 0.4, "type": "rain" } },\n}\n\`\`\`\nEnjoy {it}!`;

  it('extracts JSON from a chat reply with fences, prose and a trailing comma', () => {
    const { recipe } = parseRecipeText(chatReply);
    expect(recipe.title).toBe('Rainy Neon');
    expect(recipe.genre).toBe('lofi');
    expect(recipe.tempo).toBe(92);
    expect(recipe.layers.texture.type).toBe('rain');
    expect(recipe.neural.intensity).toBe(0.6);
    expect(Number.isInteger(recipe.seed)).toBe(true);
  });

  it('handles braces inside strings', () => {
    expect(extractJsonObject('x {"a": "}{", "b": {"c": 1}} y')).toBe('{"a": "}{", "b": {"c": 1}}');
  });

  it('round-trips share links', () => {
    const r = generateRecipe('creative', 'lofi', 99);
    expect(decodeShare(encodeShare({ ...r, title: 'Ünïcode ✨' }))).toEqual({ ...r, title: 'Ünïcode ✨' });
    const { recipe } = parseRecipeText(`https://x.github.io/openfm/#r=${encodeShare(r)}`);
    expect(recipe).toEqual(r);
  });

  it('gives a friendly error for garbage', () => {
    expect(() => parseRecipeText('hello')).toThrow(/No JSON/);
    expect(() => parseRecipeText('')).toThrow();
  });
});
