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
    sequencer.ts    Every musical decision for one track, with no audio code: form, harmony, bass, arp, lead, drums → events
    session.ts      Renders a Sequencer's events with Web Audio: effects (convolution reverb, ping-pong delay, pump), neural AM
    form.ts         Song-form planner: sections, tension curve, evolution, hook treatments, attention budget
    harmony.ts      Harmony planner: chord colour, borrowed chords, inversions, pedals, turnarounds, endings, pushed chords
    melody.ts       Melody composer: rhythm-cell library, candidate hooks, scoring, chord fitting, hook treatments
    groove.ts       Syncopation measure, kick-aware basslines, approach notes, drum accents and ghost notes
    analysis.ts     Music metrics from the sequencer's events (used by tests and `npm run metrics`)
    instruments.ts  Synth voices: pads, bass, pluck/FM-bell/mallet arps, FM keys, flute, drum kit with congas, risers, noise textures
    theory.ts       Scales, chords (with explicit pitch content), voice leading
  recipe/
    schema.ts       Recipe type, lenient normaliser, tempo-synced neural rate
    presets.ts      Mood and genre profiles → deterministic recipe generator
    progressions.ts Weighted chord progressions per mode, anchored in the loops real tracks in each genre use most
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

  Fills announce section changes, and chords restart on phrase boundaries.
  - **Tension curve.** The form produces one tension value per bar, and every layer reads it, because listeners hear tension as many parameters moving together (Farbood 2012). It drives filter brightness, arp rate (doubling in the second half of a build), bass register and density, extra hats and ghost notes, reverb amount (wetter breakdowns, washes into the drop, a drier peak), pad voicing width and chord colour (ninths at the peaks). The bass is withheld through builds and comes back on the drop.
  - **`evolution`** sets how long breakdowns last, whether later passes bring new material (reharmonised sections, the melody's development phrase) and how deep the slow brightness drift is.
  - **Hook development.** In dance forms the hook is teased in the first lift (call only), fragmented and accelerated through the build, stripped to its structural notes in the breakdown and doubled an octave at the peak.
  - **Attention budget.** How catchy the melody may be depends on the mood. Varied, changing pitch lines disrupt reading and memory work (the changing-state effect), so Focus and Deep Work get repetitive, few-note characters, a quieter lead and no new development material after the first few minutes (only the planned peak variation in later lifts). Energize gets the catchiest hook.
- **Harmony** (`src/audio/harmony.ts`). Chords are planned as pitch content, not just scale degrees. Each track gets:
  - colour that suits the genre: sevenths and ninths in house and lo-fi, sus2 and add9 tonics in ambient and cinematic;
  - a reharmonised progression with one borrowed chord (♭VII, ♭III, II or III in major; IV or ♭II in minor) for breakdowns and late sections. A single surprising chord inside a predictable loop is where the pleasure is (Cheung et al. 2019). Substitutes that flatten a note of the chord they replace (vi → ♭VI, IV → iv) are left out, as are modal swaps that flatten the mode's colour note (♭VI in dorian, IV in lydian): they are heard as the whole track sagging a half step and snapping back;
  - inversions where they turn a leaping bass into a stepwise one;
  - tonic pedals under some lifts, a turnaround (the dominant of what comes next) into each drop and return, and an ending on the tonic (sometimes with a Picardy third);
  - chord changes pushed a 16th early in house, lo-fi and electronic;
  - pads voice-led with the least total movement.

  Sour modal diminished chords (lydian #iv°, dorian vi°) are swapped for what pop borrows there. The result is a per-bar chord timeline that the sequencer plays and the melody is fitted to.
- **Groove** (`src/audio/groove.ts`). Groove peaks at medium syncopation (Witek et al. 2014), and accent structure matters more than small timing offsets. So:
  - basslines are generated around the kick, scored on avoiding it and answering it, and kept in a medium syncopation band;
  - they step into each chord change with an approach note;
  - hats follow per-style accent maps, and the backbeat gets ghost notes.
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

  - **Catchiness.** Hooks that become earworms share a common overall shape with one distinctive interval (Jakubowski et al. 2017), and liking peaks at medium predictability (Gold et al. 2019). So the scorer rewards an arch contour and one rare interval, and scores predictability with a small expectation model (a long-term interval prior mixed with the line's own statistics, in the spirit of IDyOM). The rewards scale with the mood's attention budget.
  - **Dynamics.** Lead velocity follows the line: louder toward the high point, accented on the beat, softer at phrase ends.
  - **Register.** While the lead plays, the arp keeps to one octave below it, steps aside where the lead has a note and sends less to the delay.

  Composing takes a few milliseconds.
- **Scheduling.** A 16th-note sequencer schedules notes 1.5 s ahead from a Web Worker clock, which isn't throttled in background tabs. Auto-advance starts the next track 12 s before the outro ends and crossfades over 10 s.
- **Background play.** Audio is routed through an `<audio>` element, so OS media keys, lock-screen controls and mobile background playback work.

## Tests

```bash
npm test
```

Runs the unit tests for recipe parsing, normalization, theory, harmony, groove, presets, song form, melody, the sequencer and the music metrics.

```bash
npm run metrics
```

Prints music metrics averaged over many seeds per mood and genre (set `METRICS_SEEDS`, default 20), plus a self-similarity map of one track. The metrics are computed from the sequencer's events, so no audio is needed:
- how closely the realised activity follows the planned tension curve;
- self-similarity structure (same-kind sections should resemble each other);
- how often the lead's on-beat notes are chord tones;
- rhythmic entropy of the lead;
- bass and drum syncopation;
- register balance;
- lead pitch changes per minute and distinct lead pitches;
- borrowed chords used, and whether the track ends on the tonic.

```bash
npm run build && npm run smoke
```

Runs a headless-Chromium end-to-end check. It renders every mood offline and checks loudness, clipping, NaNs, spectral tilt and that the modulation is present at the expected rate. It then drives the UI and saves screenshots to `test-results/`. It needs Playwright with Chromium installed.

## Disclaimer

openfm is a free experiment inspired by published research on rhythmic auditory stimulation and neural phase-locking. It isn't a medical device and makes no clinical claims. Keep the volume comfortable.

MIT licensed.
