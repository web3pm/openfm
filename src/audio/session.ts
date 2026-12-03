import { syncedNeuralRate, type Recipe } from '../recipe/schema';
import { LAYERS, sectionAt, type Form, type LayerName } from './form';
import {
  arpNote, bassNote, drum, impact, leadNote, makeImpulse, padNote, riser, startTexture, textureEvent,
  type SharedBuffers,
} from './instruments';
import type { Melody } from './melody';
import { Rng } from './rng';
import { Sequencer, type SeqEvent } from './sequencer';
import { midiToFreq } from './theory';

export interface SessionOptions {
  intensity: number; // final AM depth 0..1
  binaural: boolean;
  /** Keep playing forever (loop the middle of the form) instead of ending. */
  loop?: boolean;
}

/** Nominal send levels per layer: [reverb, delay]. */
function sendLevels(space: number): Record<LayerName, [number, number]> {
  return {
    pad: [0.45 + space * 0.45, 0],
    bass: [0.04, 0],
    arp: [0.3 + space * 0.3, 0.32],
    lead: [0.4 + space * 0.35, 0.25],
    drums: [0.08 + space * 0.1, 0],
    texture: [0.1, 0],
  };
}

/**
 * One playing track: renders the Sequencer's events with Web Audio. Owns its
 * own effects (convolution reverb, ping-pong delay, sidechain pump), the
 * neural amplitude modulation and the texture bed. The Engine crossfades
 * between Sessions.
 */
export class Session {
  readonly output: GainNode;
  readonly neuralRate: number;
  readonly form: Form;
  readonly melody: Melody | null;
  readonly seq: Sequencer;
  private readonly ctx: BaseAudioContext;
  private readonly r: Recipe;
  private readonly buffers: SharedBuffers;
  private readonly drumRng: Rng;
  private readonly texRng: Rng;

  private readonly layerGain: Record<LayerName, GainNode>;
  private readonly pump: GainNode;
  private readonly fx: GainNode;
  private readonly am: GainNode;
  private readonly amDepth: GainNode;
  private readonly amOsc: OscillatorNode;
  private readonly reverbIn: GainNode;
  private readonly delayIn: GainNode;
  private readonly arpDelaySend: GainNode | null = null;
  private binauralNodes: { oscs: OscillatorNode[]; gain: GainNode } | null = null;
  private stopTexture: (at: number) => void = () => {};
  private disposables: AudioScheduledSourceNode[] = [];

  private readonly stepDur: number;
  private readonly barDur: number;
  private t0 = 0;
  /** Context time at which form bar 0 (virtually) started; shifts when looping. */
  private formT0 = 0;
  private step = 0;
  private nextTime = 0;
  private started = false;
  private stopped = false;

  constructor(ctx: BaseAudioContext, dest: AudioNode, recipe: Recipe, buffers: SharedBuffers, opts: SessionOptions) {
    this.ctx = ctx;
    this.r = recipe;
    this.buffers = buffers;
    this.seq = new Sequencer(recipe, { loop: opts.loop ?? false });
    this.form = this.seq.form;
    this.melody = this.seq.melody;
    const base = new Rng(recipe.seed);
    this.drumRng = base.fork(6);
    this.texRng = base.fork(4);
    this.stepDur = this.seq.stepDur;
    this.barDur = this.seq.barDur;
    this.neuralRate = syncedNeuralRate(recipe);

    // ---- graph ----
    this.output = ctx.createGain();
    this.output.gain.value = 0;
    this.output.connect(dest);

    const music = ctx.createGain();
    this.am = ctx.createGain();
    this.amDepth = ctx.createGain();
    this.amOsc = ctx.createOscillator();
    this.amOsc.frequency.value = this.neuralRate;
    this.amOsc.connect(this.amDepth).connect(this.am.gain);
    this.setIntensity(opts.intensity, true);
    music.connect(this.am).connect(this.output);

    // Effects
    const verb = ctx.createConvolver();
    verb.buffer = makeImpulse(ctx, 1.8 + recipe.space * 5.5, 2 + (1 - recipe.space) * 2);
    this.reverbIn = ctx.createGain();
    const verbOut = ctx.createGain();
    verbOut.gain.value = 0.35 + recipe.space * 0.75;
    const verbHp = ctx.createBiquadFilter();
    verbHp.type = 'highpass';
    verbHp.frequency.value = 180;
    this.reverbIn.connect(verbHp).connect(verb).connect(verbOut).connect(music);

    this.delayIn = ctx.createGain();
    const beat = 60 / recipe.tempo;
    const dl = ctx.createDelay(4), dr = ctx.createDelay(4);
    dl.delayTime.value = beat * 0.75;
    dr.delayTime.value = beat * 0.75;
    const fb = ctx.createGain();
    fb.gain.value = 0.32 + recipe.space * 0.18;
    const dlp = ctx.createBiquadFilter();
    dlp.type = 'lowpass';
    dlp.frequency.value = 2200 + recipe.brightness * 2500;
    const merger = ctx.createChannelMerger(2);
    const delOut = ctx.createGain();
    delOut.gain.value = 0.5;
    this.delayIn.connect(dlp).connect(dl);
    dl.connect(merger, 0, 0);
    dl.connect(dr);
    dr.connect(merger, 0, 1);
    dr.connect(fb).connect(dl);
    merger.connect(delOut).connect(music);
    delOut.connect(this.reverbIn);

    this.pump = ctx.createGain();
    this.pump.connect(music);

    // Transition effects (risers, impacts): through the music bus and into the reverb.
    this.fx = ctx.createGain();
    this.fx.connect(music);
    const fxVerb = ctx.createGain();
    fxVerb.gain.value = 0.5;
    this.fx.connect(fxVerb).connect(this.reverbIn);

    const sends = sendLevels(recipe.space);
    this.layerGain = {} as Record<LayerName, GainNode>;
    for (const name of LAYERS) {
      const g = ctx.createGain();
      g.gain.value = 0;
      const pumped = name === 'pad' || name === 'bass' || name === 'arp';
      // Textures sit outside the neural modulation so the ambience stays natural.
      g.connect(name === 'texture' ? this.output : pumped ? this.pump : music);
      const [rv, dly] = sends[name];
      if (rv > 0) {
        const s = ctx.createGain();
        s.gain.value = rv;
        g.connect(s).connect(this.reverbIn);
      }
      if (dly > 0) {
        const s = ctx.createGain();
        s.gain.value = dly;
        g.connect(s).connect(this.delayIn);
        if (name === 'arp') this.arpDelaySend = s;
      }
      this.layerGain[name] = g;
    }
    this.setBinaural(opts.binaural);
  }

  private layerLevel(name: LayerName): number {
    const scale: Record<LayerName, number> = { pad: 1, bass: 1, arp: 1, lead: this.seq.leadScale, drums: 0.9, texture: 0.7 };
    return this.r.layers[name].level * scale[name];
  }

  setIntensity(depth: number, immediate = false) {
    const d = Math.max(0, Math.min(0.95, depth));
    const now = this.ctx.currentTime;
    // gain(t) = 1 - d/2 + d/2·sin(2πft)  →  oscillates between 1-d and 1
    if (immediate) {
      this.am.gain.value = 1 - d / 2;
      this.amDepth.gain.value = d / 2;
    } else {
      this.am.gain.setTargetAtTime(1 - d / 2, now, 0.3);
      this.amDepth.gain.setTargetAtTime(d / 2, now, 0.3);
    }
  }

  setBinaural(on: boolean) {
    const ctx = this.ctx;
    if (on && !this.binauralNodes) {
      const beat = Math.min(this.neuralRate, 40);
      const carrier = 180;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(this.output);
      const oscs = [-1, 1].map((side) => {
        const o = ctx.createOscillator();
        o.frequency.value = carrier + (side * beat) / 2;
        const p = ctx.createStereoPanner();
        p.pan.value = side;
        o.connect(p).connect(gain);
        o.start(Math.max(ctx.currentTime, this.t0));
        return o;
      });
      gain.gain.setTargetAtTime(0.035, Math.max(ctx.currentTime, this.t0), 1);
      this.binauralNodes = { oscs, gain };
    } else if (!on && this.binauralNodes) {
      const { oscs, gain } = this.binauralNodes;
      const now = ctx.currentTime;
      gain.gain.setTargetAtTime(0, now, 0.3);
      oscs.forEach((o) => o.stop(now + 2));
      this.binauralNodes = null;
    }
  }

  start(t: number, fadeIn = 3) {
    this.t0 = t;
    this.formT0 = t;
    this.nextTime = t;
    this.started = true;
    this.amOsc.start(t);
    this.disposables.push(this.amOsc);
    this.output.gain.setValueAtTime(0, t);
    this.output.gain.linearRampToValueAtTime(1, t + fadeIn);
    this.stopTexture = startTexture(this.ctx, this.layerGain.texture, this.r.layers.texture.type, t, this.buffers);
  }

  /** Fade out and stop everything. Safe to call more than once. */
  stop(at: number, fade = 2.5) {
    if (this.stopped) return;
    this.stopped = true;
    const g = this.output.gain;
    g.cancelScheduledValues(at);
    g.setValueAtTime(g.value, at);
    g.linearRampToValueAtTime(0, at + fade);
    const end = at + fade + 0.1;
    this.stopTexture(end);
    for (const s of this.disposables) {
      try { s.stop(end); } catch { /* not started */ }
    }
    this.binauralNodes?.oscs.forEach((o) => o.stop(end));
    if (typeof window !== 'undefined' && !(this.ctx instanceof OfflineAudioContext)) {
      // Let the reverb tail ring out, then detach.
      setTimeout(() => this.output.disconnect(), (fade + 8) * 1000);
    }
  }

  get isStopped() {
    return this.stopped;
  }

  setLoop(on: boolean) {
    this.seq.setLoop(on);
  }

  get looping() {
    return this.seq.looping;
  }

  /** Length of the full track in seconds. */
  get duration() {
    return this.seq.duration;
  }

  /** Seconds into the track's form at context time `now`. */
  elapsed(now: number) {
    return Math.max(0, now - this.formT0);
  }

  /** Seconds until the track's final bar ends (ignores looping). */
  remaining(now: number) {
    return this.formT0 + this.duration - now;
  }

  /** Test hook: pretend `seconds` more of the track have played (affects progress/auto-advance only). */
  debugSkip(seconds: number) {
    this.formT0 -= seconds;
  }

  /** Name of the section playing at context time `now` (for display/debugging). */
  sectionNameAt(now: number) {
    const bar = Math.floor(this.elapsed(now) / this.barDur);
    return sectionAt(this.form, bar).section.kind;
  }

  /** Schedule every 16th-note step that starts before `until` (seconds, context time). */
  scheduleUntil(until: number) {
    if (!this.started || this.stopped) return;
    while (this.nextTime < until && !this.seq.ended) {
      for (const ev of this.seq.step(this.step)) this.render(ev);
      if (this.r.layers.texture.type !== 'none') {
        textureEvent(this.ctx, this.layerGain.texture, this.r.layers.texture.type, this.nextTime + this.texRng.range(0, this.stepDur), this.buffers, this.texRng);
      }
      this.step++;
      this.nextTime = this.t0 + this.step * this.stepDur;
    }
  }

  // ------------------------------------------------------------------------

  private render(ev: SeqEvent) {
    const ctx = this.ctx;
    const L = this.r.layers;
    const t = this.t0 + ev.time;
    switch (ev.kind) {
      case 'pad':
        padNote(ctx, this.layerGain.pad, midiToFreq(ev.midi), t, ev.dur, L.pad.timbre, ev.bright, ev.vel);
        break;
      case 'bass':
        bassNote(ctx, this.layerGain.bass, midiToFreq(ev.midi), t, ev.dur, ev.style, ev.bright, ev.vel);
        break;
      case 'arp':
        arpNote(ctx, this.layerGain.arp, midiToFreq(ev.midi), t, ev.dur, L.arp.timbre, ev.bright, ev.vel);
        break;
      case 'lead':
        leadNote(ctx, this.layerGain.lead, midiToFreq(ev.midi), t, ev.dur, L.lead.timbre, ev.bright, ev.vel, this.buffers);
        break;
      case 'drum': {
        const lofi = L.drums.style === 'lofi' || this.r.genre === 'lofi';
        drum(ctx, this.layerGain.drums, ev.hit, t, ev.vel, this.buffers, lofi, this.drumRng);
        if (ev.hit === 'kick') this.duck(t);
        break;
      }
      case 'layer': {
        const target = ev.on ? this.layerLevel(ev.layer) : 0;
        this.layerGain[ev.layer].gain.setTargetAtTime(target, t, Math.max(0.01, ev.ramp / 3));
        break;
      }
      case 'impact':
        impact(ctx, this.fx, t, this.buffers, 0.6 + 0.4 * L.drums.level);
        break;
      case 'riser':
        riser(ctx, this.fx, t, ev.dur, this.buffers, 0.05 + 0.04 * L.drums.level);
        break;
      case 'mix':
        this.reverbIn.gain.setTargetAtTime(ev.wet, t, this.barDur / 3);
        this.arpDelaySend?.gain.setTargetAtTime(sendLevels(this.r.space).arp[1] * ev.arpDelay, t, this.barDur / 3);
        break;
      case 'loop':
        this.formT0 = this.t0 + ev.formT0;
        break;
      case 'end':
        break;
    }
  }

  /** Sidechain-style "pump": duck pads/bass/arps on each kick (electronic & house). */
  private duck(t: number) {
    if (this.r.genre !== 'electronic' && this.r.genre !== 'house') return;
    const depth = (this.r.genre === 'house' ? 0.26 : 0.18) + 0.22 * this.r.layers.drums.level;
    const g = this.pump.gain;
    g.setValueAtTime(1, t);
    g.linearRampToValueAtTime(1 - depth, t + 0.01);
    g.setTargetAtTime(1, t + 0.03, this.stepDur * 0.9);
  }
}
