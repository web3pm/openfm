import Anthropic from '@anthropic-ai/sdk';
import promptText from '../../prompts/track-recipe-prompt.md?raw';
import { parseRecipeText, type ParseResult } from '../recipe/parse';

export const DEFAULT_MODEL = 'claude-opus-5-5';

/**
 * Ask Claude to compose a recipe for a described vibe, using the user's own
 * API key directly from the browser. The key never leaves this device except
 * to go to api.anthropic.com.
 */
export async function generateWithClaude(apiKey: string, vibe: string, model = DEFAULT_MODEL, signal?: AbortSignal): Promise<ParseResult> {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
  try {
    const msg = await client.beta.messages.create(
      {
        model,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low' },
        system: promptText,
        messages: [{ role: 'user', content: `Vibe: ${vibe.trim()}\n\nRandom seed suggestion: ${Math.floor(Math.random() * 2 ** 31)}` }],
      },
      { signal },
    );
    if (msg.stop_reason === 'refusal') {
      throw new Error('Claude declined that request. Try describing the vibe differently.');
    }
    const text = msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    if (!text.trim()) throw new Error('Claude returned an empty reply. Try again.');
    return parseRecipeText(text);
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('That API key was rejected. Check it in Settings.');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error(`Your API key doesn't have access to ${model}.`);
    if (e instanceof Anthropic.NotFoundError) throw new Error(`Model "${model}" wasn't found. Check the model name in Settings.`);
    if (e instanceof Anthropic.RateLimitError) throw new Error('Rate limited by the Claude API. Wait a moment and retry.');
    if (e instanceof Anthropic.APIConnectionError) throw new Error("Couldn't reach the Claude API. Check your connection.");
    if (e instanceof Anthropic.APIError) throw new Error(`Claude API error (${e.status ?? '?'}): ${e.message}`);
    throw e;
  }
}
