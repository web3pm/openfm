import { syncedNeuralRate, type Recipe } from '../recipe/schema';
import {
  arpNote, bassNote, drum, leadNote, makeImpulse, padNote, startTexture, textureEvent,
  type DrumHit, type SharedBuffers,
} from './instruments';
import { Rng } from './rng';
import { chordOnDegree, degreeToMidi, melodicDegrees, midiToFreq, noteIndex, voiceLead } from './theory';

type LayerName = 'pad' | 'bass' | 'arp' | 'lead' | 'drums' | 'texture';
const LAYERS: LayerName[] = ['pad', 'bass', 'arp', 'lead', 'drums', 'texture'];

/** 16-step drum patterns. Characters: x = hit, o = soft hit, . = rest. */
const DRUM_PATTERNS: Record<string, Partial<Record<DrumHit, string>>> = {
  minimal: { kick: 'x.......x.......', hat: '..o...o...o...o.', rim: '....o.......o...', shaker: 'o.o.o.o.o.o.o.o.' },
  four: { kick: 'x...x...x...x...', hat: '..x...x...x...x.', clap: '....x.......x...', shaker: 'ooooooooooooooo.' },
  breaks: { kick: 'x.....x...x.....', snare: '....x.......x..o', hat: 'x.x.x.x.x.x.x.xo' },
  lofi: { kick: 'x......x..x.....', snare: '....x.......x...', hat: 'o.o.o.o.o.o.o.oo' },
  halftime: { kick: 'x.........x.....', snare: '........x.......', hat: 'o...o...o...o...', shaker: '..o...o...o...o.' },
};

export interface SessionOptions {
  intensity: number; // final AM depth 0..1
  binaural: boolean;
}

/**
 * One playing track. Owns its own effects and sequencer; the Engine
 * crossfades between Sessions when the track changes.
 */
export class Session {
  readonly output: GainNode;
  readonly neuralRate: number;
  private readonly ctx: BaseAudioContext;
  private readonly r: Recipe;
  private readonly buffers: SharedBuffers;
  private readonly rng: Rng;
  private readonly melodyRng: Rng;
  private readonly drumRng: Rng;
  private readonly texRng: Rng;

  private readonly layerGain: Record<LayerName, GainNode>;
  private readonly pump: GainNode;
  private readonly am: GainNode;
  private readonly amDepth: GainNode;
  private readonly amOsc: OscillatorNode;
  private readonly reverbIn: GainNode;
  private readonly delayIn: GainNode;
  private binauralNodes: { oscs: OscillatorNode[]; gain: GainNode } | null = null;
  private stopTexture: (at: number) => void = () => {};
  private disposables: AudioScheduledSourceNode[] = [];

  private readonly stepDur: number;
  private readonly barDur: number;
  private readonly rootMidi: number;
  private t0 = 0;
  private step = 0;
  private nextTime = 0;
  private started = false;
  private stopped = false;

  private active: Record<LayerName, boolean> = { pad: true, bass: false, arp: false, lead: false, drums: false, texture: true };
  private progression: number[];
  private chordIdx = -1;
  private voicing: number[] = [];
  private chordTones: number[] = [];
  private arpIdx = 0;
  private arpDir = 1;
  private motif: (number | null)[] = [];
  private leadDegree = 4;

  constructor(ctx: BaseAudioContext, dest: AudioNode, recipe: Recipe, buffers: SharedBuffers, opts: SessionOptions) {
    this.ctx = ctx;
    this.r = recipe;
    this.buffers = buffers;
    const base = new Rng(recipe.seed);
    this.rng = base.fork(1);
    this.melodyRng = base.fork(2);
    this.drumRng = base.fork(3);
    this.texRng = base.fork(4);
    this.progression = [...recipe.progression];
    this.stepDur = 60 / recipe.tempo / 4;
    this.barDur = this.stepDur * 16;
    this.rootMidi = 48 + noteIndex(recipe.key); // C3..B3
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

    const sends: Record<LayerName, [number, number]> = {
      pad: [0.45 + recipe.space * 0.45, 0],
      bass: [0.04, 0],
      arp: [0.3 + recipe.space * 0.3, 0.32],
      lead: [0.4 + recipe.space * 0.35, 0.25],
      drums: [0.08 + recipe.space * 0.1, 0],
      texture: [0.1, 0],
    };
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
      }
      this.layerGain[name] = g;
    }
    this.setBinaural(opts.binaural);
  }

  private layerLevel(name: LayerName): number {
    const scale: Record<LayerName, number> = { pad: 1, bass: 1, arp: 1, lead: 1, drums: 0.9, texture: 0.7 };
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
    this.nextTime = t;
    this.started = true;
    this.amOsc.start(t);
    this.disposables.push(this.amOsc);
    this.output.gain.setValueAtTime(0, t);
    this.output.gain.linearRampToValueAtTime(1, t + fadeIn);
    this.stopTexture = startTexture(this.ctx, this.layerGain.texture, this.r.layers.texture.type, t, this.buffers);
    this.rampLayer('pad', true, t, 0.5);
    this.rampLayer('texture', true, t, 2);
    if (this.r.layers.bass.style === 'sub' && this.r.layers.bass.level > 0.01) {
      this.active.bass = true;
      this.rampLayer('bass', true, t, 2);
    }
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

  /** Schedule every 16th-note step that starts before `until` (seconds, context time). */
  scheduleUntil(until: number) {
    if (!this.started || this.stopped) return;
    while (this.nextTime < until) {
      this.scheduleStep(this.step, this.nextTime);
      this.step++;
      this.nextTime = this.t0 + this.step * this.stepDur;
    }
  }

  // ------------------------------------------------------------------------

  private rampLayer(name: LayerName, on: boolean, t: number, time: number) {
    const target = on ? this.layerLevel(name) : 0;
    const g = this.layerGain[name].gain;
    g.setTargetAtTime(target, t, time / 3);
  }

  private arrange(bar: number, t: number) {
    const r = this.r;
    const has = (n: LayerName) => r.layers[n].level > 0.01 &&
      !(n === 'drums' && r.layers.drums.style === 'none') &&
      !(n === 'lead' && r.layers.lead.timbre === 'none') &&
      !(n === 'bass' && r.layers.bass.style === 'none') &&
      !(n === 'pad' && r.layers.pad.timbre === 'none');
    const next = { ...this.active };
    const evo = r.evolution;

    if (bar === 4) {
      next.bass = has('bass');
      next.arp = has('arp');
    } else if (bar === 8) {
      next.drums = has('drums');
    } else if (bar === 16) {
      next.lead = has('lead');
    } else if (bar >= 24 && bar % 8 === 0) {
      const breakdown = this.rng.chance(evo * 0.45);
      next.pad = has('pad');
      next.bass = has('bass') && (!breakdown || r.layers.bass.style === 'sub');
      next.drums = has('drums') && !breakdown;
      next.arp = has('arp') && (breakdown || !this.rng.chance(evo * 0.35));
      next.lead = has('lead') && !this.rng.chance(0.25 + evo * 0.3);
      if (!next.arp && !next.pad) next.pad = has('pad');
      // Occasionally refresh the harmony to keep long sessions from looping audibly.
      if (this.rng.chance(evo * 0.5)) {
        const p = this.progression;
        if (this.rng.chance(0.5)) p.push(p.shift()!);
        else {
          const i = this.rng.int(1, p.length - 1);
          p[i] = this.rng.pick([1, 4, 5, 6, 2, 3].filter((d) => d !== p[i - 1]));
        }
      }
      if (this.rng.chance(0.5)) this.motif = [];
    }
    for (const n of LAYERS) {
      if (next[n] !== this.active[n]) this.rampLayer(n, next[n], t, n === 'drums' ? this.barDur * 0.5 : this.barDur * 2);
    }
    this.active = next;
  }

  private macroBright(bar: number): number {
    const drift = Math.sin((bar / 32) * Math.PI * 2) * 0.18 * (0.3 + this.r.evolution);
    return Math.min(1, Math.max(0.05, this.r.brightness * (1 + drift)));
  }

  private scheduleStep(step: number, time: number) {
    const r = this.r;
    const s16 = step % 16;
    const bar = Math.floor(step / 16);
    let t = time;
    if (step % 2 === 1) t += r.swing * this.stepDur * 0.66;
    if (r.genre === 'lofi') t += this.drumRng.range(-0.006, 0.006);
    t = Math.max(t, time);
    const bright = this.macroBright(bar);

    if (s16 === 0) {
      this.arrange(bar, time);
      if (bar % r.chordBars === 0) this.nextChord(time, bright);
    }

    // ---- bass ----
    if (this.active.bass && this.chordTones.length) {
      const root = this.chordTones[0];
      const bassMidi = 36 + ((root - 36) % 12 + 12) % 12; // C2..B2
      const style = r.layers.bass.style;
      if (style === 'pulse' && step % 2 === 0) {
        const accent = s16 % 4 === 0 ? 1 : 0.7;
        const n = s16 === 14 && this.rng.chance(0.3) ? bassMidi + 7 : bassMidi;
        bassNote(this.ctx, this.layerGain.bass, midiToFreq(n), t, this.stepDur * 1.6, 'pulse', bright, accent);
      } else if (style === 'rolling' && s16 % 4 !== 0) {
        bassNote(this.ctx, this.layerGain.bass, midiToFreq(bassMidi + (s16 % 4 === 3 && this.rng.chance(0.25) ? 12 : 0)), t, this.stepDur * 0.9, 'rolling', bright, s16 % 4 === 2 ? 1 : 0.75);
      }
    }

    // ---- arp ----
    if (this.active.arp && this.chordTones.length) {
      const every = r.layers.arp.rate === '1/16' ? 1 : r.layers.arp.rate === '1/8' ? 2 : 4;
      if (step % every === 0 && !this.rng.chance((1 - r.density) * 0.45)) {
        const notes = this.arpNotes();
        const p = r.layers.arp.pattern;
        let n: number;
        if (p === 'random') n = this.rng.pick(notes);
        else if (p === 'pulse') n = s16 % 8 === 0 ? notes[0] : notes[s16 % 3 === 0 ? 2 : 1];
        else {
          n = notes[((this.arpIdx % notes.length) + notes.length) % notes.length];
          if (p === 'up') this.arpIdx++;
          else if (p === 'down') this.arpIdx--;
          else {
            this.arpIdx += this.arpDir;
            if (this.arpIdx >= notes.length - 1 || this.arpIdx <= 0) this.arpDir *= -1;
          }
        }
        const vel = (s16 % 4 === 0 ? 1 : 0.72) * this.rng.range(0.85, 1);
        arpNote(this.ctx, this.layerGain.arp, midiToFreq(n), t, this.stepDur * every, r.layers.arp.timbre, bright, vel);
      }
    }

    // ---- lead ----
    if (this.active.lead && r.layers.lead.timbre !== 'none') {
      if (!this.motif.length) this.motif = this.makeMotif();
      const deg = this.motif[step % this.motif.length];
      if (deg !== null && deg !== undefined) {
        let len = 1;
        while (len < 8 && this.motif[(step + len) % this.motif.length] === null) len++;
        const midi = degreeToMidi(this.rootMidi + 24, r.scale, deg);
        leadNote(this.ctx, this.layerGain.lead, midiToFreq(midi), t, len * this.stepDur, r.layers.lead.timbre, bright, this.rng.range(0.75, 1), this.buffers);
      }
    }

    // ---- drums ----
    if (this.active.drums && r.layers.drums.style !== 'none') {
      const pat = DRUM_PATTERNS[r.layers.drums.style];
      const lofi = r.layers.drums.style === 'lofi' || r.genre === 'lofi';
      for (const [hit, line] of Object.entries(pat) as [DrumHit, string][]) {
        const c = line[s16];
        if (c === '.') continue;
        if (hit === 'shaker' && this.drumRng.chance(1 - r.density)) continue;
        const vel = (c === 'x' ? 1 : 0.55) * this.drumRng.range(0.85, 1);
        let h: DrumHit = hit;
        if (hit === 'hat' && s16 === 14 && r.layers.drums.style === 'four' && bar % 2 === 1) h = 'openhat';
        drum(this.ctx, this.layerGain.drums, h, t, vel, this.buffers, lofi, this.drumRng);
        if (hit === 'kick') this.duck(t);
      }
      // Ghost hats scale with density.
      if (s16 % 2 === 1 && this.drumRng.chance(r.density * 0.25)) {
        drum(this.ctx, this.layerGain.drums, 'hat', t, 0.3, this.buffers, lofi, this.drumRng);
      }
    }

    // ---- texture events ----
    if (r.layers.texture.type !== 'none') {
      textureEvent(this.ctx, this.layerGain.texture, r.layers.texture.type, time + this.texRng.range(0, this.stepDur), this.buffers, this.texRng);
    }
  }

  /** Sidechain-style "pump": duck pads/bass/arps on each kick (electronic genres). */
  private duck(t: number) {
    if (this.r.genre !== 'electronic') return;
    const depth = 0.18 + 0.22 * this.r.layers.drums.level;
    const g = this.pump.gain;
    g.setValueAtTime(1, t);
    g.linearRampToValueAtTime(1 - depth, t + 0.01);
    g.setTargetAtTime(1, t + 0.03, this.stepDur * 0.9);
  }

  private nextChord(t: number, bright: number) {
    this.chordIdx = (this.chordIdx + 1) % this.progression.length;
    const degree = this.progression[this.chordIdx];
    const size = this.r.mood === 'sleep' || this.r.mood === 'meditate' ? 3 : this.rng.chance(0.5) ? 4 : 3;
    const chord = chordOnDegree(this.rootMidi, this.r.scale, degree, size);
    const center = this.voicing.length ? this.voicing.reduce((a, b) => a + b, 0) / this.voicing.length : this.rootMidi + 12;
    this.voicing = voiceLead(chord, Math.max(this.rootMidi + 5, Math.min(this.rootMidi + 17, center)));
    this.chordTones = chord;
    const dur = this.barDur * this.r.chordBars;
    if (this.active.pad && this.r.layers.pad.timbre !== 'none') {
      const vel = 1 / Math.sqrt(this.voicing.length / 2);
      for (const n of this.voicing) padNote(this.ctx, this.layerGain.pad, midiToFreq(n), t, dur, this.r.layers.pad.timbre, bright, vel);
    }
    if (this.active.bass && this.r.layers.bass.style === 'sub') {
      const root = 36 + ((chord[0] - 36) % 12 + 12) % 12;
      bassNote(this.ctx, this.layerGain.bass, midiToFreq(root), t, dur, 'sub', bright, 1);
    }
  }

  private arpNotes(): number[] {
    const base = this.chordTones.map((n) => n + 12);
    return [...base, ...base.map((n) => n + 12)].slice(0, this.r.mood === 'sleep' ? 4 : 6);
  }

  private makeMotif(): (number | null)[] {
    const rng = this.melodyRng;
    const allowed = melodicDegrees(this.r.scale);
    const steps = 32;
    const out = new Array<number | null>(steps).fill(null);
    const d = this.r.density;
    let lastOn = -4;
    for (let i = 0; i < steps; i++) {
      const p = i % 8 === 0 ? 0.25 + d * 0.4 : i % 4 === 0 ? 0.1 + d * 0.3 : i % 2 === 0 ? d * 0.15 : d * 0.04;
      if (i - lastOn < 2 || !rng.chance(p)) continue;
      // Random walk on allowed degrees, biased toward small steps.
      const idx = allowed.indexOf(((this.leadDegree % 7) + 7) % 7);
      const move = rng.pick([-2, -1, -1, 0, 1, 1, 2]);
      const nIdx = (idx < 0 ? 0 : idx) + move;
      const oct = Math.floor(this.leadDegree / 7) + (nIdx >= allowed.length ? 1 : nIdx < 0 ? -1 : 0);
      const deg = allowed[((nIdx % allowed.length) + allowed.length) % allowed.length] + oct * 7;
      this.leadDegree = Math.max(0, Math.min(11, deg));
      out[i] = this.leadDegree;
      lastOn = i;
    }
    if (!out.some((n) => n !== null)) out[0] = 4; // never an empty phrase
    return out;
  }
}
