// Generates the Claude skill from the shared prompt so they never drift apart.
// Run: npm run skill  (also runs as part of npm run build)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const prompt = readFileSync(resolve(root, 'prompts/track-recipe-prompt.md'), 'utf8');

export const SKILL_HEADER = `---
name: openfm-track
description: Turn a described vibe, activity or mood into an openfm track recipe (JSON) that the user pastes into the openfm player. Use when the user asks for an openfm track, focus music, a Brain.fm-style track, or says something like "make me a track for coding on a rainy night".
---

# openfm track generator

The user will describe a vibe, task or mood (for example "late-night coding, cyberpunk rain", "calm Sunday reading" or "fall asleep on a train"). If they gave no description, ask for one in a single short question. Otherwise produce the recipe immediately: don't ask follow-up questions.

After the JSON block, add one line telling the user to open openfm, choose **Create → Paste recipe**, and paste it.

`;

const skill = SKILL_HEADER + prompt.replace('Reply with **only** one JSON code block (```json … ```), no other text.', 'Reply with one JSON code block (```json … ```) containing the recipe.');
const out = resolve(root, '.claude/skills/openfm-track/SKILL.md');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, skill);
writeFileSync(resolve(root, 'public/openfm-track-SKILL.md'), skill);
console.log('Wrote', out, 'and public/openfm-track-SKILL.md');
