# openfm

**Free, open functional music for focus, relaxation and sleep.** Pick a mood and openfm composes endless electronic music live in your browser, with neural-modulation pulses tuned to that mental state. It's the same idea as Brain.fm, minus the account, the subscription and the servers.

- 🎧 **7 moods:** Focus, Deep Work, Creative Flow, Relax, Meditate, Sleep, Energize
- 🧠 **Neural effect:** tempo-locked amplitude modulation in the beta, alpha, theta or delta band, at Off / Low / Med / High intensity, plus optional binaural beats
- 🎛️ **5 sounds:** Melodic House (deep, Booka Shade-style), Electronic, Ambient, Lo-fi, Cinematic. Pick one per mood in the player, or one for everything on the home page.
- 🎼 **Arranged like real tracks:** every track runs 6–8 minutes with an intro, grooves, lifts, breakdowns and an outro, then the next one crossfades in. Toggle *Auto-next* off to keep one track going forever.
- ✨ **AI-composed tracks:** describe a vibe and your AI writes a *track recipe* you paste in (or generate in-app with your own Claude API key)
- ⏱️ Session timer with gentle fade-out, saved tracks, share links, media keys, installable PWA, offline support
- 🔒 **No login, no tracking:** everything is stored in your browser

## Run it

```bash
npm install
```

```bash
npm run dev
```

Then open the URL Vite prints (usually http://localhost:5173) and click a mood.

To build a static site, run the command below. Then host `dist/` anywhere: GitHub Pages, Netlify, a USB stick, or `npx serve dist`.

```bash
npm run build
```

### GitHub Pages

The included workflow (`.github/workflows/deploy.yml`) tests, builds and deploys every push to `main` to `https://<you>.github.io/openfm/`. If the first run fails to deploy, open **Settings → Pages** and set **Source** to **GitHub Actions**.

## Creating tracks from a vibe

Every track is a small JSON **recipe**: tempo, key, scale, chord progression, layer mix, neural band and so on. The same recipe always sounds the same. There are three ways to get one from a description like *"late-night coding in a rainy neon city"*:

| Option | Needs | How |
|---|---|---|
| **Copy prompt for any AI** | Nothing | Create track → type the vibe → *Copy prompt* → paste into ChatGPT, Claude or Gemini → paste the reply into *Paste recipe*. |
| **Claude skill** | Claude Code or Claude.ai | Install [`openfm-track`](.claude/skills/openfm-track/SKILL.md) and ask: *"make me an openfm track for a calm Sunday reading session"*. In this repo, Claude Code picks the skill up automatically. Elsewhere, copy it to `~/.claude/skills/openfm-track/SKILL.md`. On Claude.ai, zip the `openfm-track` folder and upload it under Settings → Capabilities → Skills. The app also has a *Download SKILL.md* button. |
| **In-app generation** | Your Anthropic API key | Settings → paste a key from [console.anthropic.com](https://console.anthropic.com/settings/keys) → *Generate with Claude*. The key stays in your browser's localStorage and is sent only to `api.anthropic.com`. |

The prompt lives in one place, [`prompts/track-recipe-prompt.md`](prompts/track-recipe-prompt.md). `npm run skill` regenerates the skill from it, and it also runs on every build. The paste box is forgiving: it accepts chat replies with prose and code fences, trailing commas, `bpm` instead of `tempo`, flats like `Bb`, and share links. Anything out of range is clamped, and you get a note saying which fields were adjusted.

### Recipe format (abridged)

```json
{
  "openfm": 1,
  "title": "Neon Rain",
  "mood": "focus",
  "genre": "lofi",
  "seed": 48213,
  "tempo": 92,
  "key": "F",
  "scale": "dorian",
  "progression": [1, 4, 6, 5],
  "chordBars": 2,
  "brightness": 0.45, "density": 0.55, "space": 0.5, "swing": 0.22, "evolution": 0.3,
  "neural": { "band": "beta", "rate": 16, "intensity": 0.6, "binaural": false },
  "layers": {
    "pad": { "level": 0.6, "timbre": "warm" },
    "bass": { "level": 0.6, "style": "sub" },
    "arp": { "level": 0.4, "pattern": "updown", "rate": "1/8", "timbre": "soft" },
    "lead": { "level": 0.35, "timbre": "keys" },
    "drums": { "level": 0.5, "style": "lofi" },
    "texture": { "level": 0.4, "type": "rain" }
  }
}
```

See the prompt file for every field and allowed value. Click **`</>`** in the player to view or edit the current track's recipe live.

## How it works

```
src/
  audio/
    engine.ts       AudioContext, master bus (compressor + limiter), worker clock, crossfades, offline render
    form.ts         Song-form planner: sections, energy curve, fills, builds and drops
    melody.ts       Melody composer: rhythm-cell library, candidate hooks, scoring, chord fitting
    session.ts      One track: sequencer following the form, effects (convolution reverb, ping-pong delay), neural AM
    instruments.ts  Synth voices: pads, bass, pluck/FM-bell/mallet arps, FM keys, flute, drum kit with congas, risers, noise textures
    theory.ts       Scales, diatonic chords, voice leading, progressions
  recipe/
    schema.ts       Recipe type, lenient normaliser, tempo-synced neural rate
    presets.ts      Mood and genre profiles → deterministic recipe generator
    parse.ts        Extract recipes from chat replies, JSON or share links
  ai/claude.ts      Optional in-browser Claude call (lazy-loaded)
  ui/visualizer.ts  The orb
  main.ts           App controller
prompts/            The track-recipe prompt (single source of truth)
.claude/skills/     The generated openfm-track skill
```

- **Neural modulation.** The music bus runs through a gain stage whose gain oscillates between `1 − depth` and `1` at the band's rate. That rate is snapped to an integer multiple (or division) of the beat, so the pulse locks to the groove. For example, 16 Hz at 120 BPM is exactly 8 pulses per beat. Ambient textures and binaural tones bypass the modulation so they stay natural.
- **Song form** (`src/audio/form.ts`). Each track gets a planned arc, cut into 8- or 16-bar phrases, and its shape follows the mood:
  - **Dance** (Energize, Creative, Melodic House): groove → lift → breakdown → build (accelerating clap roll and noise riser) → peak (crash on the drop) → outro.
  - **Steady** (Focus, Deep Work): the beat never stops, there are no risers or crashes, and lifts are gentle so nothing grabs your attention.
  - **Calm** (Relax, Meditate, Sleep): slow swells with no drums.

  Fills announce section changes, and chords restart on phrase boundaries. Energy per section drives filter brightness and density.
- **Melodies** (`src/audio/melody.ts`) use generate-and-score. Each track generates about 160 candidate hooks, realises each one over the chord windows the track will play, and scores it:
  - deliberate tension that resolves: about a third of the strong beats sit off the chord (suspensions, a riff held over a moving chord), and those clashes step onto a chord tone; more with higher `adventure`
  - tension in the middle of a phrase and release at the end, either on the home note or on another tone of the chord underneath
  - mostly stepwise motion, with leaps recovered
  - one clear high point and a comfortable range

  - a third, **peak variation** that develops the hook: it climbs higher, inverts the motif, or intensifies its rhythm with pickups and passing notes. It plays at the peaks. Tracks without peaks (Focus, Deep Work, calm moods) save it for later lifts, and short tracks give it to their last full section.

  One candidate is then picked by weighted chance, so the best usually wins and `adventure` lets a quirkier one through now and then. The hook is re-fitted to each four bars of chords as they come.
  - Each track first draws a **character** by weighted chance: a singing line, a pedal riff, an arpeggio, a rhythmic pulse, wide leaps or long notes. Candidates compete only within it, and each character has its own interval moves and its own idea of a good shape, so tracks don't converge on one kind of tune.
  - **`hook` mode** (house, electronic, lo-fi) builds riffs from a curated, genre-specific library of rhythm cells. The cells are varied the way producers vary them (displaced by a 16th, a note added or dropped, two cells spliced), and arranged with plans such as call and answer, say it twice, two-bar riff, ostinato, sequence and varied restatement.
  - **`walk` mode** (ambient, cinematic, calm moods) keeps freer per-step rhythms but uses the same chord-aware scoring.

  Composing takes a few milliseconds.
- **Scheduling.** A 16th-note sequencer schedules notes 1.5 s ahead from a Web Worker clock, which isn't throttled in background tabs. Auto-advance starts the next track 12 s before the outro ends and crossfades over 10 s.
- **Background play.** Audio is routed through an `<audio>` element, so OS media keys, lock-screen controls and mobile background playback work.

## Tests

```bash
npm test
```

Runs the unit tests for recipe parsing, normalization, theory, presets, song form and melody.

```bash
npm run build && npm run smoke
```

Runs a headless-Chromium end-to-end check. It renders every mood offline and checks loudness, clipping, NaNs and that the modulation is present at the expected rate. It then drives the UI and saves screenshots to `test-results/`. It needs Playwright with Chromium installed.

## Disclaimer

openfm is a free experiment inspired by published research on rhythmic auditory stimulation and neural phase-locking. It isn't a medical device and makes no clinical claims. Keep the volume comfortable.

MIT licensed.
