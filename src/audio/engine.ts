import type { Recipe } from '../recipe/schema';
import { makeNoiseBuffers, type SharedBuffers } from './instruments';
import { Session } from './session';

export type NeuralLevel = 'off' | 'low' | 'medium' | 'high';
export const NEURAL_MULT: Record<NeuralLevel, number> = { off: 0, low: 0.6, medium: 1, high: 1.45 };

/** Seconds of audio scheduled ahead. Generous so background-tab timer throttling never causes gaps. */
const LOOKAHEAD = 1.5;
const TICK_MS = 100;

const TICKER_SRC = `let id=null;onmessage=e=>{clearInterval(id);if(e.data>0)id=setInterval(()=>postMessage(0),e.data)}`;

interface MasterChain {
  input: GainNode;
  fade: GainNode;
  volume: GainNode;
  analyser: AnalyserNode | null;
  out: AudioNode;
}

function buildMaster(ctx: BaseAudioContext, dest: AudioNode, withAnalyser: boolean): MasterChain {
  const input = ctx.createGain();
  input.gain.value = 0.8;
  const lowShelf = ctx.createBiquadFilter();
  lowShelf.type = 'highpass'; // remove sub-sonic rumble
  lowShelf.frequency.value = 28;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -20;
  comp.knee.value = 12;
  comp.ratio.value = 3;
  comp.attack.value = 0.015;
  comp.release.value = 0.3;
  const makeup = ctx.createGain();
  makeup.gain.value = 0.62;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -2;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  const fade = ctx.createGain();
  const volume = ctx.createGain();
  input.connect(lowShelf).connect(comp).connect(makeup).connect(limiter).connect(fade).connect(volume);
  let analyser: AnalyserNode | null = null;
  if (withAnalyser) {
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.8;
    volume.connect(analyser);
  }
  volume.connect(dest);
  return { input, fade, volume, analyser, out: dest };
}

export interface EngineEvents {
  onStateChange?: (playing: boolean) => void;
  /** Fired once per track, ~ADVANCE_LEAD seconds before it ends (auto-advance only). */
  onTrackEnding?: () => void;
}

/** Seconds before a track's end at which the next one starts crossfading in. */
export const ADVANCE_LEAD = 12;
export const ADVANCE_CROSSFADE = 10;

/**
 * Real-time player. Owns the AudioContext, the master bus, the scheduler
 * clock, and crossfades between Sessions (tracks).
 */
export class Engine {
  private ctx: AudioContext | null = null;
  private master: MasterChain | null = null;
  private buffers: SharedBuffers | null = null;
  private session: Session | null = null;
  private recipe: Recipe | null = null;
  private ticker: Worker | null = null;
  private fallbackTimer: number | null = null;
  private mediaEl: HTMLAudioElement | null = null;
  private _playing = false;
  private _volume = 0.8;
  private _neural: NeuralLevel = 'medium';
  private _binaural = false;
  private _autoAdvance = true;
  private endingFired = new WeakSet<Session>();

  constructor(private events: EngineEvents = {}) {}

  get playing() { return this._playing; }
  get currentRecipe() { return this.recipe; }
  get analyser() { return this.master?.analyser ?? null; }
  get neuralRate() { return this.session?.neuralRate ?? 0; }
  get context() { return this.ctx; }

  /** Playback position of the current track. */
  get progress(): { elapsed: number; duration: number; looping: boolean; section: string } | null {
    if (!this.ctx || !this.session) return null;
    const now = this.ctx.currentTime;
    return { elapsed: this.session.elapsed(now), duration: this.session.duration, looping: this.session.looping, section: this.session.sectionNameAt(now) };
  }

  /** Test hook used by the smoke test to fast-forward toward a track's end. */
  debugSkip(seconds: number) {
    this.session?.debugSkip(seconds);
  }

  /** When on, tracks end after 6–8 minutes and onTrackEnding asks for the next one; when off, a track plays forever. */
  setAutoAdvance(on: boolean) {
    this._autoAdvance = on;
    this.session?.setLoop(!on);
  }

  private depth(): number {
    return Math.min(0.95, (this.recipe?.neural.intensity ?? 0.5) * NEURAL_MULT[this._neural]);
  }

  /** Must be called from a user gesture the first time (autoplay policy). */
  private async ensureContext() {
    if (this.ctx) return;
    const ctx = new AudioContext({ latencyHint: 'playback' });
    this.ctx = ctx;
    this.buffers = makeNoiseBuffers(ctx);

    // Route through an <audio> element when possible: this gives OS media
    // controls / lock-screen support and keeps playback alive on mobile.
    let dest: AudioNode = ctx.destination;
    if ('mediaSession' in navigator && typeof ctx.createMediaStreamDestination === 'function') {
      try {
        const streamDest = ctx.createMediaStreamDestination();
        const el = new Audio();
        el.srcObject = streamDest.stream;
        el.setAttribute('playsinline', '');
        await el.play();
        this.mediaEl = el;
        dest = streamDest;
        el.addEventListener('pause', () => {
          // OS-level pause (headset button, lock screen) → mirror it.
          if (this._playing) void this.pause();
        });
      } catch {
        dest = ctx.destination;
      }
    }
    this.master = buildMaster(ctx, dest, true);
    this.master.volume.gain.value = this._volume * this._volume;
    this.master.fade.gain.value = 0;

    try {
      this.ticker = new Worker(URL.createObjectURL(new Blob([TICKER_SRC], { type: 'text/javascript' })));
      this.ticker.onmessage = () => this.tick();
    } catch {
      this.ticker = null;
    }
  }

  private tick() {
    if (!this.ctx || !this.session) return;
    const s = this.session;
    s.scheduleUntil(this.ctx.currentTime + LOOKAHEAD);
    if (this._autoAdvance && this._playing && !s.looping && !this.endingFired.has(s) && s.remaining(this.ctx.currentTime) < ADVANCE_LEAD) {
      this.endingFired.add(s);
      this.events.onTrackEnding?.();
    }
  }

  private startClock() {
    if (this.ticker) this.ticker.postMessage(TICK_MS);
    else this.fallbackTimer = window.setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  private stopClock() {
    this.ticker?.postMessage(0);
    if (this.fallbackTimer !== null) clearInterval(this.fallbackTimer);
    this.fallbackTimer = null;
  }

  /** Load a track. If already playing, crossfades to it. */
  async load(recipe: Recipe, { crossfade = 4 }: { crossfade?: number } = {}) {
    this.recipe = recipe;
    if (!this.ctx || !this.master || !this.buffers) return; // will start on play()
    const now = this.ctx.currentTime;
    const old = this.session;
    if (this._playing) {
      old?.stop(now + 0.05, crossfade);
      this.session = new Session(this.ctx, this.master.input, recipe, this.buffers, { intensity: this.depth(), binaural: this._binaural, loop: !this._autoAdvance });
      this.session.start(now + 0.1, crossfade);
      this.tick();
    } else {
      old?.stop(now, 0.05);
      this.session = null;
    }
  }

  async play() {
    if (!this.recipe) return;
    await this.ensureContext();
    const ctx = this.ctx!;
    const m = this.master!;
    await ctx.resume();
    if (this.mediaEl?.paused) await this.mediaEl.play().catch(() => {});
    const now = ctx.currentTime;
    if (!this.session) {
      this.session = new Session(ctx, m.input, this.recipe, this.buffers!, { intensity: this.depth(), binaural: this._binaural, loop: !this._autoAdvance });
      this.session.start(now + 0.1, 3);
    }
    m.fade.gain.cancelScheduledValues(now);
    m.fade.gain.setValueAtTime(m.fade.gain.value, now);
    m.fade.gain.linearRampToValueAtTime(1, now + 0.6);
    this._playing = true;
    this.startClock();
    this.events.onStateChange?.(true);
  }

  async pause(fade = 0.6) {
    if (!this.ctx || !this.master || !this._playing) return;
    this._playing = false;
    const now = this.ctx.currentTime;
    const g = this.master.fade.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + fade);
    this.events.onStateChange?.(false);
    await new Promise((r) => setTimeout(r, fade * 1000 + 50));
    if (!this._playing) {
      this.stopClock();
      // Suspending freezes the clock, so resume continues exactly where we left off.
      await this.ctx.suspend();
    }
  }

  async toggle() {
    if (this._playing) await this.pause();
    else await this.play();
  }

  setVolume(v: number) {
    this._volume = Math.max(0, Math.min(1, v));
    if (this.ctx && this.master) {
      // Perceptual (squared) volume curve.
      this.master.volume.gain.setTargetAtTime(this._volume * this._volume, this.ctx.currentTime, 0.05);
    }
  }

  setNeuralLevel(level: NeuralLevel) {
    this._neural = level;
    this.session?.setIntensity(this.depth());
  }

  setBinaural(on: boolean) {
    this._binaural = on;
    this.session?.setBinaural(on);
  }

  /** Play a soft chime (used when a session timer ends). */
  chime() {
    if (!this.ctx || !this.master) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + 0.05;
    [880, 1318.5, 1760].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t + i * 0.18);
      g.gain.linearRampToValueAtTime(0.12, t + i * 0.18 + 0.01);
      g.gain.setTargetAtTime(0, t + i * 0.18 + 0.02, 0.6);
      o.connect(g).connect(this.master!.volume);
      o.start(t + i * 0.18);
      o.stop(t + i * 0.18 + 4);
    });
  }
}

/**
 * Render a recipe to an AudioBuffer faster than real time. Used by tests and
 * handy for exporting. The same Session code runs, so it sounds identical.
 */
export async function renderOffline(recipe: Recipe, seconds: number, opts: { sampleRate?: number; intensity?: number } = {}): Promise<AudioBuffer> {
  if (!Number.isFinite(seconds) || seconds <= 0) seconds = offlineTrackLength(recipe);
  const sr = opts.sampleRate ?? 44100;
  const ctx = new OfflineAudioContext(2, Math.ceil(sr * seconds), sr);
  const buffers = makeNoiseBuffers(ctx);
  const master = buildMaster(ctx, ctx.destination, false);
  master.fade.gain.value = 1;
  master.volume.gain.value = 1;
  const s = new Session(ctx, master.input, recipe, buffers, { intensity: opts.intensity ?? recipe.neural.intensity, binaural: recipe.neural.binaural });
  s.start(0.02, 0.5);
  // Schedule incrementally (like real-time playback) so long renders don't
  // create every node up front.
  const CHUNK = 4;
  s.scheduleUntil(CHUNK + LOOKAHEAD);
  for (let t = CHUNK; t < seconds; t += CHUNK) {
    const at = t;
    void ctx.suspend(at).then(() => {
      s.scheduleUntil(at + CHUNK + LOOKAHEAD);
      void ctx.resume();
    });
  }
  return ctx.startRendering();
}

/** Full length of a recipe's track in seconds (form length), for full-track renders. */
export function offlineTrackLength(recipe: Recipe): number {
  const ctx = new OfflineAudioContext(1, 1, 8000);
  const s = new Session(ctx, ctx.destination, recipe, makeNoiseBuffers(ctx, 0.1), { intensity: 0, binaural: false });
  return s.duration + 4;
}

/** The planned song form of a recipe (sections with bar ranges), for tests and debugging. */
export function describeForm(recipe: Recipe) {
  const ctx = new OfflineAudioContext(1, 1, 8000);
  const s = new Session(ctx, ctx.destination, recipe, makeNoiseBuffers(ctx, 0.1), { intensity: 0, binaural: false });
  const barSec = (60 / recipe.tempo) * 4;
  return { cls: s.form.cls, duration: s.duration, sections: s.form.sections.map((x) => ({ kind: x.kind, start: x.start, bars: x.bars, at: +(x.start * barSec).toFixed(1), energy: x.energy, phrase: x.phrase, layers: Object.entries(x.layers).filter(([, v]) => v).map(([k]) => k).join(','), drums: x.drums })) };
}
