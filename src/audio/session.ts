import { syncedNeuralRate, type Recipe } from '../recipe/schema';
import { LAYERS, planForm, sectionAt, trackBars, type DrumVariant, type Form, type LayerName, type Section } from './form';
import {
  arpNote, bassNote, drum, impact, leadNote, makeImpulse, padNote, riser, startTexture, textureEvent,
  type DrumHit, type SharedBuffers,
} from './instruments';
import { Rng } from './rng';
import { chordOnDegree, degreeToMidi, melodicDegrees, midiToFreq, noteIndex, voiceLead } from './theory';

type Pattern = Partial<Record<DrumHit, string>>;

/**
 * 16-step drum patterns. x = hit, o = soft hit, . = rest.
 * `main` is the core groove; `full` adds percussion for lifts and peaks.
 */
const DRUMS: Record<string, { main: Pattern; full: Pattern }> = {
  minimal: {
    main: { kick: 'x.......x.......', hat: '..o...o...o...o.', rim: '....o.......o...', shaker: 'o.o.o.o.o.o.o.o.' },
    full: { clap: '....o.......o...', openhat: '..........o.....' },
  },
  four: {
    main: { kick: 'x...x...x...x...', hat: '..x...x...x...x.', clap: '....x.......x...', shaker: 'ooooooooooooooo.' },
    full: { openhat: '..o...o...o...o.', conga: '...o..o....o..o.' },
  },
  // Deep / melodic house: offbeat open hats, shuffled closed hats, congas in the full groove.
  deep: {
    main: { kick: 'x...x...x...x...', clap: '....x.......x...', hat: 'o..oo..oo..oo..o', openhat: '..x...x...x...x.', shaker: 'oooooooooooooooo' },
    full: { conga: '...o..x....o.x..', congalo: '......o.o.....o.', tom: '..............o.' },
  },
  breaks: {
    main: { kick: 'x.....x...x.....', snare: '....x.......x..o', hat: 'x.x.x.x.x.x.x.xo' },
    full: { openhat: '......o.......o.', shaker: 'oooooooooooooooo' },
  },
  lofi: {
    main: { kick: 'x......x..x.....', snare: '....x.......x...', hat: 'o.o.o.o.o.o.o.oo' },
    full: { shaker: '..o...o...o...o.', openhat: '..............o.' },
  },
  halftime: {
    main: { kick: 'x.........x.....', snare: '........x.......', hat: 'o...o...o...o...', shaker: '..o...o...o...o.' },
    full: { hat: 'o.o.o.o.o.o.o.o.', tom: '.............o..' },
  },
};

type DrumSet = Record<Exclude<DrumVariant, 'build'>, Pattern>;

function buildDrumSet(style: string): DrumSet {
  const d = DRUMS[style] ?? DRUMS.minimal;
  const fourish = style === 'four' || style === 'deep' || style === 'minimal';
  return {
    main: d.main,
    full: { ...d.main, ...d.full },
    // Intros/outros/focus-breaks: kick (or a light kick) and one hat line.
    sparse: {
      kick: fourish ? d.main.kick : 'x.........x.....',
      ...(d.main.hat ? { hat: d.main.hat } : {}),
      ...(style === 'deep' ? { openhat: d.main.openhat } : {}),
    },
  };
}

/** Offbeat chord-stab rhythms for the house "chords" arp pattern. */
const STAB_RHYTHMS = ['..x....x..x.....', '...x..x....x..x.', '..x..x....x.....', 'x..x..x...x.....'];
/** Syncopated deep-house bass rhythms (one bar). */
const GROOVE_RHYTHMS = ['x..x..x...x..x..', '..x..x....x..x.x', 'x.....x.x.....x.', '...x..x...x...x.', 'x..x....x.x..x..'];

export interface SessionOptions {
  intensity: number; // final AM depth 0..1
  binaural: boolean;
  /** Keep playing forever (loop the middle of the form) instead of ending. */
  loop?: boolean;
}

/**
 * One playing track. Owns its own effects and sequencer and follows a planned
 * song form (see form.ts); the Engine crossfades between Sessions.
 */
export class Session {
  readonly output: GainNode;
  readonly neuralRate: number;
  readonly form: Form;
  private readonly ctx: BaseAudioContext;
  private readonly r: Recipe;
  private readonly buffers: SharedBuffers;
  private readonly rng: Rng;
  private readonly melodyRng: Rng;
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
  private binauralNodes: { oscs: OscillatorNode[]; gain: GainNode } | null = null;
  private stopTexture: (at: number) => void = () => {};
  private disposables: AudioScheduledSourceNode[] = [];

  private readonly stepDur: number;
  private readonly barDur: number;
  private readonly rootMidi: number;
  private t0 = 0;
  /** Context time at which form bar 0 (virtually) started; shifts when looping. */
  private formT0 = 0;
  private step = 0;
  private nextTime = 0;
  private started = false;
  private stopped = false;
  private ended = false;
  private loop: boolean;

  // Arrangement state
  private formBar = -1;
  private section: Section;
  private sectionIdx = -1;
  private prevEnergy = 0.3;
  private active: Record<LayerName, boolean> = { pad: false, bass: false, arp: false, lead: false, drums: false, texture: false };
  private readonly drumSet: DrumSet;

  // Harmony / melody state
  private readonly mainProg: number[];
  private readonly altProg: number[];
  private progression: number[];
  private chordIdx = -1;
  private barsToChord = 0;
  private voicing: number[] = [];
  private chordTones: number[] = [];
  private arpIdx = 0;
  private arpDir = 1;
  private readonly phrases: [(number | null)[], (number | null)[]];
  private readonly groove: { onsets: boolean[]; offsets: number[] };
  private readonly stab: string;

  constructor(ctx: BaseAudioContext, dest: AudioNode, recipe: Recipe, buffers: SharedBuffers, opts: SessionOptions) {
    this.loop = opts.loop ?? false;
    this.ctx = ctx;
    this.r = recipe;
    this.buffers = buffers;
    const base = new Rng(recipe.seed);
    this.rng = base.fork(1);
    this.melodyRng = base.fork(2);
    this.drumRng = base.fork(3);
    this.texRng = base.fork(4);
    this.mainProg = [...recipe.progression];
    const rot = recipe.progression.length >= 4 ? 2 : 1;
    this.altProg = [...recipe.progression.slice(rot), ...recipe.progression.slice(0, rot)];
    this.progression = this.mainProg;
    this.form = planForm(recipe, trackBars(recipe, base.fork(5)));
    this.section = this.form.sections[0];
    this.drumSet = buildDrumSet(recipe.layers.drums.style);
    this.phrases = this.makePhrases();
    this.groove = this.makeGroove();
    this.stab = this.rng.pick(STAB_RHYTHMS);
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

    // Transition effects (risers, impacts): through the music bus and into the reverb.
    this.fx = ctx.createGain();
    this.fx.connect(music);
    const fxVerb = ctx.createGain();
    fxVerb.gain.value = 0.5;
    this.fx.connect(fxVerb).connect(this.reverbIn);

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
    this.loop = on;
  }

  get looping() {
    return this.loop;
  }

  /** Length of the full track in seconds. */
  get duration() {
    return this.form.totalBars * this.barDur;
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
    while (this.nextTime < until && !this.ended) {
      this.scheduleStep(this.step, this.nextTime);
      this.step++;
      this.nextTime = this.t0 + this.step * this.stepDur;
    }
  }

  // ------------------------------------------------------------------------

  private rampLayer(name: LayerName, on: boolean, t: number, time: number) {
    const target = on ? this.layerLevel(name) : 0;
    const g = this.layerGain[name].gain;
    g.setTargetAtTime(target, t, Math.max(0.01, time / 3));
  }

  /** Called on every bar line. Advances the form and handles section changes. */
  private onBar(time: number) {
    this.formBar++;
    const f = this.form;
    if (this.loop && (this.formBar === f.outroStart || this.formBar >= f.totalBars)) {
      this.formBar = f.loopStart;
      this.formT0 = time - f.loopStart * this.barDur;
    }
    if (this.formBar >= f.totalBars) {
      this.ended = true;
      for (const n of LAYERS) this.rampLayer(n, false, time, this.barDur * 2);
      return;
    }
    const { section, index } = sectionAt(f, this.formBar);
    if (index !== this.sectionIdx) this.enterSection(section, index, time);
    if (this.barsToChord <= 0) {
      this.nextChord(time);
      this.barsToChord = this.r.chordBars * (section.slowHarmony ? 2 : 1);
    }
    this.barsToChord--;
  }

  private enterSection(s: Section, index: number, time: number) {
    const prev = this.sectionIdx >= 0 ? this.section : null;
    this.prevEnergy = prev ? this.energyAt(this.formBar - 1) : 0.25;
    this.section = s;
    this.sectionIdx = index;
    const dropIn = prev?.kind === 'build' || s.impact;
    for (const n of LAYERS) {
      if (s.layers[n] === this.active[n]) continue;
      // Drops land instantly; otherwise layers glide in/out over a bar or two.
      const time2 = dropIn ? 0.03 : n === 'drums' ? (s.layers[n] ? 0.05 : this.barDur * 0.5) : this.barDur * (s.layers[n] ? 1.5 : 2);
      this.rampLayer(n, s.layers[n], time, time2);
    }
    this.active = { ...s.layers };
    // Harmony restarts on every section so phrases line up with chord cycles.
    const prog = s.altHarmony ? this.altProg : this.mainProg;
    if (prog !== this.progression || !prev || prev.slowHarmony !== s.slowHarmony) {
      this.progression = prog;
      this.chordIdx = -1;
    }
    this.barsToChord = 0;
    if (s.impact && this.r.layers.drums.level > 0) impact(this.ctx, this.fx, time, this.buffers, 0.6 + 0.4 * this.r.layers.drums.level);
    if (s.riser) riser(this.ctx, this.fx, time, s.bars * this.barDur, this.buffers, 0.05 + 0.04 * this.r.layers.drums.level);
  }

  /** Section energy at a form bar: eases in from the previous section, builds ramp toward the next. */
  private energyAt(bar: number): number {
    const s = this.section;
    const k = bar - s.start;
    if (s.kind === 'build') {
      const next = this.form.sections[this.sectionIdx + 1]?.energy ?? s.energy;
      return s.energy + (next - s.energy) * Math.min(1, k / s.bars);
    }
    const ramp = Math.min(1, (k + 1) / 2);
    return this.prevEnergy + (s.energy - this.prevEnergy) * ramp;
  }

  private brightAt(bar: number): number {
    const e = this.energyAt(bar);
    const drift = Math.sin((bar / 32) * Math.PI * 2) * 0.06;
    return Math.min(1, Math.max(0.05, this.r.brightness * (0.7 + 0.45 * e + drift)));
  }

  private scheduleStep(step: number, time: number) {
    const r = this.r;
    const s16 = step % 16;
    if (s16 === 0) this.onBar(time);
    if (this.ended) return;

    let t = time;
    if (step % 2 === 1) t += r.swing * this.stepDur * 0.66;
    if (r.genre === 'lofi') t += this.drumRng.range(-0.006, 0.006);
    t = Math.max(t, time);
    const sec = this.section;
    const bar = this.formBar;
    const energy = this.energyAt(bar);
    const bright = this.brightAt(bar);
    const barInSection = bar - sec.start;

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
      } else if (style === 'groove' && this.groove.onsets[s16]) {
        let len = 1;
        while (len < 3 && !this.groove.onsets[(s16 + len) % 16]) len++;
        const n = bassMidi + this.groove.offsets[s16];
        bassNote(this.ctx, this.layerGain.bass, midiToFreq(n), t, this.stepDur * len * 0.92, 'pulse', bright * 0.85 + 0.1, s16 % 4 === 0 ? 0.85 : 1);
      }
    }

    // ---- arp / chord stabs ----
    if (this.active.arp && this.chordTones.length) {
      const pat = r.layers.arp.pattern;
      if (pat === 'chords') {
        if (this.stab[s16] === 'x' && !(sec.kind === 'break' && this.drumRng.chance(0.4))) {
          const notes = voiceLead(this.chordTones.map((n) => n + 12), this.rootMidi + 19);
          const vel = 0.85 / Math.sqrt(notes.length / 2);
          for (const n of notes) arpNote(this.ctx, this.layerGain.arp, midiToFreq(n), t, this.stepDur * 1.4, r.layers.arp.timbre, bright, vel);
        }
      } else {
        const every = r.layers.arp.rate === '1/16' ? 1 : r.layers.arp.rate === '1/8' ? 2 : 4;
        const skip = (1 - r.density) * 0.45 + (1 - energy) * 0.2;
        if (step % every === 0 && !this.rng.chance(skip)) {
          const notes = this.arpNotes();
          let n: number;
          if (pat === 'random') n = this.rng.pick(notes);
          else if (pat === 'pulse') n = s16 % 8 === 0 ? notes[0] : notes[s16 % 3 === 0 ? 2 : 1];
          else {
            n = notes[((this.arpIdx % notes.length) + notes.length) % notes.length];
            if (pat === 'up') this.arpIdx++;
            else if (pat === 'down') this.arpIdx--;
            else {
              this.arpIdx += this.arpDir;
              if (this.arpIdx >= notes.length - 1 || this.arpIdx <= 0) this.arpDir *= -1;
            }
          }
          const vel = (s16 % 4 === 0 ? 1 : 0.72) * this.rng.range(0.85, 1) * (0.8 + 0.25 * energy);
          arpNote(this.ctx, this.layerGain.arp, midiToFreq(n), t, this.stepDur * every, r.layers.arp.timbre, bright, vel);
        }
      }
    }

    // ---- lead: 4-bar phrases aligned to the section ----
    if (this.active.lead && r.layers.lead.timbre !== 'none') {
      const phrase = this.phrases[sec.phrase];
      const pos = (barInSection % 4) * 16 + s16;
      const deg = phrase[pos];
      if (deg !== null) {
        let len = 1;
        while (len < 8 && phrase[(pos + len) % 64] === null) len++;
        const base = r.genre === 'house' ? this.rootMidi + 12 : this.rootMidi + 24;
        leadNote(this.ctx, this.layerGain.lead, midiToFreq(degreeToMidi(base, r.scale, deg)), t, len * this.stepDur, r.layers.lead.timbre, bright, this.melodyRng.range(0.8, 1), this.buffers);
      }
    }

    // ---- drums ----
    if (this.active.drums) this.scheduleDrums(s16, t, sec, barInSection, energy);

    // ---- texture events ----
    if (r.layers.texture.type !== 'none') {
      textureEvent(this.ctx, this.layerGain.texture, r.layers.texture.type, time + this.texRng.range(0, this.stepDur), this.buffers, this.texRng);
    }
  }

  private scheduleDrums(s16: number, t: number, sec: Section, barInSection: number, energy: number) {
    const r = this.r;
    const style = r.layers.drums.style;
    const lofi = style === 'lofi' || r.genre === 'lofi';
    const lastBar = barInSection === sec.bars - 1;
    const fourish = style === 'four' || style === 'deep' || style === 'minimal';
    const hit = (h: DrumHit, vel: number) => {
      drum(this.ctx, this.layerGain.drums, h, t, vel, this.buffers, lofi, this.drumRng);
      if (h === 'kick') this.duck(t);
    };

    if (sec.drums === 'build') {
      // Kick + hats keep time; a snare/clap roll accelerates and swells; the last beat drops out.
      const p = (barInSection * 16 + s16) / (sec.bars * 16);
      const drop = lastBar && s16 >= 12;
      if (!drop) {
        const k = this.drumSet.main.kick?.[s16];
        if (k && k !== '.' && fourish) hit('kick', 0.9);
        const hh = this.drumSet.main.hat?.[s16];
        if (hh && hh !== '.') hit('hat', 0.45 + 0.3 * p);
        const every = p < 0.5 ? 4 : p < 0.8 ? 2 : 1;
        if (s16 % every === 0) hit(fourish ? 'clap' : 'snare', 0.15 + 0.55 * p);
      }
      return;
    }

    const pat = this.drumSet[sec.drums];
    const fillZone = sec.fill && lastBar && s16 >= 12;
    const formCls = this.form.cls;
    for (const [h, line] of Object.entries(pat) as [DrumHit, string][]) {
      const c = line[s16];
      if (c === '.') continue;
      if (h === 'shaker' && this.drumRng.chance(1 - r.density)) continue;
      // Dance fills drop the kick on the last beat so the next downbeat hits harder.
      if (fillZone && formCls === 'dance' && h === 'kick') continue;
      let vel = (c === 'x' ? 1 : 0.55) * this.drumRng.range(0.85, 1);
      if (h !== 'kick') vel *= 0.85 + 0.2 * energy;
      hit(h, vel);
    }
    if (sec.drums !== 'sparse' && s16 % 2 === 1 && this.drumRng.chance(r.density * 0.2 * energy)) hit('hat', 0.28);

    if (fillZone) {
      const i = s16 - 12;
      if (formCls === 'dance') {
        if (style === 'deep' || style === 'four') hit((['conga', 'conga', 'congalo', 'tom'] as DrumHit[])[i], 0.55 + i * 0.12);
        else hit(lofi ? 'snare' : 'clap', 0.3 + i * 0.15);
      } else if (formCls === 'steady') {
        // Focus: a barely-there lift. An open hat and a rim tick, no interruption.
        if (i === 2) hit('openhat', 0.45);
        if (i === 3) hit('rim', 0.5);
      }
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

  private nextChord(t: number) {
    this.chordIdx = (this.chordIdx + 1) % this.progression.length;
    const degree = this.progression[this.chordIdx];
    // Seventh chords for house/creative colour; triads for calm moods; otherwise per-chord seeded choice.
    const size = this.r.mood === 'sleep' || this.r.mood === 'meditate' ? 3
      : this.r.genre === 'house' ? 4 : (this.r.seed + this.chordIdx) % 2 === 0 ? 4 : 3;
    const chord = chordOnDegree(this.rootMidi, this.r.scale, degree, size);
    const center = this.voicing.length ? this.voicing.reduce((a, b) => a + b, 0) / this.voicing.length : this.rootMidi + 12;
    this.voicing = voiceLead(chord, Math.max(this.rootMidi + 5, Math.min(this.rootMidi + 17, center)));
    this.chordTones = chord;
    const dur = this.barDur * this.r.chordBars * (this.section.slowHarmony ? 2 : 1);
    const bright = this.brightAt(this.formBar);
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

  /** One-bar syncopated bassline: rhythm + intervals (root, octave, fifth, seventh) above the chord root. */
  private makeGroove() {
    const rng = this.rng.fork(9);
    const rhythm = rng.pick(GROOVE_RHYTHMS);
    const onsets = [...rhythm].map((c) => c === 'x');
    const minorish = ['minor', 'dorian', 'phrygian', 'harmonicMinor', 'minorPentatonic'].includes(this.r.scale);
    const choices = [0, 0, 0, 12, 7, minorish ? 10 : 5];
    let first = true;
    const offsets = onsets.map((on) => {
      if (!on) return 0;
      if (first) { first = false; return 0; }
      return rng.pick(choices);
    });
    return { onsets, offsets };
  }

  /**
   * Two related 4-bar melodies. Phrase 0 is a call (bars 1–2) and an answer
   * (bar 3 repeats bar 1, bar 4 resolves to a stable tone). Phrase 1 develops
   * it: the same rhythm a third higher, with a new ending. Repetition with
   * purpose is what makes a melody memorable instead of random.
   */
  private makePhrases(): [(number | null)[], (number | null)[]] {
    const rng = this.melodyRng.fork(3);
    const allowed = melodicDegrees(this.r.scale);
    const n = allowed.length;
    const house = this.r.genre === 'house';
    const d = this.r.density;
    const toIdx = (deg: number) => {
      const oct = Math.floor(deg / 7);
      const i = allowed.indexOf(((deg % 7) + 7) % 7);
      return oct * n + Math.max(0, i);
    };
    const fromIdx = (k: number) => Math.floor(k / n) * 7 + allowed[((k % n) + n) % n];
    const maxIdx = n + 3;
    const clampIdx = (k: number) => Math.max(0, Math.min(maxIdx, k));

    const rhythm = (): boolean[] => {
      const out = new Array<boolean>(16).fill(false);
      let last = -3;
      for (let i = 0; i < 16; i++) {
        const p = house
          ? (i % 4 === 2 ? 0.55 : i % 4 === 0 ? 0.3 : i % 2 === 1 ? 0.12 + d * 0.15 : 0.15)
          : (i % 8 === 0 ? 0.3 + d * 0.4 : i % 4 === 0 ? 0.1 + d * 0.3 : i % 2 === 0 ? d * 0.15 : d * 0.03);
        if (i - last >= 2 && rng.chance(p)) {
          out[i] = true;
          last = i;
        }
      }
      if (!out.some(Boolean)) out[house ? 2 : 0] = true;
      return out;
    };
    const moves = house ? [-2, -1, 0, 0, 1, 2, 3] : [-2, -1, -1, 0, 1, 1, 2];
    const walkBar = (r: boolean[], startIdx: number): { notes: (number | null)[]; endIdx: number } => {
      let k = startIdx;
      const notes = r.map((on) => {
        if (!on) return null;
        k = clampIdx(k + rng.pick(moves));
        return k;
      });
      return { notes, endIdx: k };
    };
    const resolve = (bar: (number | null)[]) => {
      // Last note of the phrase lands on the tonic or fifth nearest to where it was.
      const lastI = bar.map((x, i) => (x === null ? -1 : i)).filter((i) => i >= 0).pop();
      if (lastI === undefined) return bar;
      const cur = bar[lastI]!;
      const targets = [toIdx(0), toIdx(4), toIdx(7)].filter((x) => x <= maxIdx);
      bar[lastI] = targets.reduce((a, b) => (Math.abs(b - cur) < Math.abs(a - cur) ? b : a));
      return bar;
    };

    const start = toIdx(house ? 4 : 2);
    const r1 = rhythm(), r2 = rhythm();
    const b1 = walkBar(r1, start);
    const b2 = walkBar(r2, b1.endIdx);
    const b4 = resolve(walkBar(r2, b1.endIdx).notes);
    const phraseA = [...b1.notes, ...b2.notes, ...b1.notes, ...b4];

    const up = (bar: (number | null)[]) => bar.map((k) => (k === null ? null : clampIdx(k + 2)));
    const c2 = walkBar(r2, clampIdx(b1.endIdx + 2));
    const c4 = resolve(walkBar(r2, clampIdx(b1.endIdx + 1)).notes);
    const phraseB = [...up(b1.notes), ...c2.notes, ...up(b1.notes), ...c4];

    const toDeg = (p: (number | null)[]) => p.map((k) => (k === null ? null : fromIdx(k)));
    return [toDeg(phraseA), toDeg(phraseB)];
  }
}
