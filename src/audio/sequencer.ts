import type { Recipe } from '../recipe/schema';
import { LAYERS, planForm, sectionAt, trackBars, type DrumVariant, type Form, type LayerName, type Section } from './form';
import { accentMap, approachNote, ghostSteps, makeBassGroove, parseRhythm, type BassGroove } from './groove';
import { harmonyTimeline, planHarmony, type HarmonyPlan, type HarmonyTimeline } from './harmony';
import type { DrumHit } from './instruments';
import { Melody, phraseVelocities, type MelodyMode, type Phrase } from './melody';
import { Rng } from './rng';
import { bassPc, chordKey, chordMidi, degreeToMidi, noteIndex, spreadVoicing, voiceLead, voiceLeadSmooth, type Chord } from './theory';

/**
 * The sequencer: every musical decision for one track, with no audio code.
 * It follows the song form and the harmony timeline and turns each 16th-note
 * step into note, drum and mix events. `Session` renders those events with
 * Web Audio; `analysis.ts` runs the same sequencer in Node to measure the
 * music. Same recipe in, same events out.
 *
 * Times are seconds from the start of the track.
 */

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

/** `bar` is the form bar, `step` the absolute 16th step (for analysis). */
interface NoteEvent { time: number; midi: number; dur: number; bright: number; vel: number; bar: number; step: number }
export type SeqEvent =
  | ({ kind: 'pad' | 'arp' | 'lead' } & NoteEvent)
  | ({ kind: 'bass'; style: 'sub' | 'pulse' | 'rolling' } & NoteEvent)
  | { kind: 'drum'; time: number; hit: DrumHit; vel: number; bar: number; step: number }
  | { kind: 'layer'; time: number; layer: LayerName; on: boolean; ramp: number }
  | { kind: 'impact'; time: number }
  | { kind: 'riser'; time: number; dur: number }
  /** Send levels: reverb (1 = nominal) and the arp's delay send (dipped while the lead plays). */
  | { kind: 'mix'; time: number; wet: number; arpDelay: number }
  /** Looping jumped back: the form's bar 0 is now (virtually) at `formT0`. */
  | { kind: 'loop'; time: number; formT0: number }
  | { kind: 'end'; time: number };

export interface SequencerOptions {
  /** Keep playing forever (loop the middle of the form) instead of ending. */
  loop?: boolean;
}

export class Sequencer {
  readonly r: Recipe;
  readonly form: Form;
  readonly plan: HarmonyPlan;
  readonly harmony: HarmonyTimeline;
  /** The lead's melody (null when the recipe has no lead). */
  readonly melody: Melody | null;
  readonly stepDur: number;
  readonly barDur: number;
  readonly rootMidi: number;
  /** Lead level multiplier from the attention budget (quieter for focus). */
  readonly leadScale: number;
  readonly groove: BassGroove;

  private readonly rng: Rng;
  private readonly melodyRng: Rng;
  private readonly drumRng: Rng;
  private readonly drumSet: DrumSet;
  private readonly accents: number[];
  private readonly ghosts: number[];
  private readonly stab: string;
  private readonly leadBase: number;
  private readonly keyPc: number;

  private loop: boolean;
  private _ended = false;
  private formBar = -1;
  private section: Section;
  private sectionIdx = -1;
  private active: Record<LayerName, boolean> = { pad: false, bass: false, arp: false, lead: false, drums: false, texture: false };

  private chord: Chord | null = null;
  private voicing: number[] = [];
  private pushedBar = -1;
  private approach: { step: number; midi: number } | null = null;
  private phrase: Phrase | null = null;
  private phraseVel: (number | null)[] = [];
  private arpIdx = 0;
  private arpDir = 1;
  private lastMix = { wet: -1, arpDelay: -1 };
  private curStep = 0;

  constructor(recipe: Recipe, opts: SequencerOptions = {}) {
    this.r = recipe;
    this.loop = opts.loop ?? false;
    const base = new Rng(recipe.seed);
    this.rng = base.fork(1);
    this.melodyRng = base.fork(2);
    this.drumRng = base.fork(3);
    this.form = planForm(recipe, trackBars(recipe, base.fork(5)));
    this.plan = planHarmony(recipe);
    this.harmony = harmonyTimeline(this.form, this.plan, recipe.chordBars);
    this.section = this.form.sections[0];
    this.drumSet = buildDrumSet(recipe.layers.drums.style);
    this.accents = accentMap(recipe.layers.drums.style);
    this.ghosts = ghostSteps(recipe.layers.drums.style);
    this.stepDur = 60 / recipe.tempo / 4;
    this.barDur = this.stepDur * 16;
    this.keyPc = noteIndex(recipe.key);
    this.rootMidi = 48 + this.keyPc; // C3..B3
    this.leadBase = recipe.genre === 'house' ? this.rootMidi + 12 : this.rootMidi + 24;
    this.leadScale = Math.min(1, 0.7 + 0.35 * this.form.salience);
    this.melody = this.makeMelody();
    const kick = parseRhythm(this.drumSet.main.kick ?? 'x...x...x...x...');
    this.groove = makeBassGroove(this.rng.fork(9), recipe.genre, recipe.scale, kick);
    this.stab = this.rng.pick(STAB_RHYTHMS);
  }

  get ended() {
    return this._ended;
  }

  get looping() {
    return this.loop;
  }

  setLoop(on: boolean) {
    this.loop = on;
  }

  /** Total length of the form in seconds. */
  get duration() {
    return this.form.totalBars * this.barDur;
  }

  /** Events for one 16th-note step (steps count from 0 at the start of the track). */
  step(step: number): SeqEvent[] {
    const ev: SeqEvent[] = [];
    if (this._ended) return ev;
    this.curStep = step;
    const time = step * this.stepDur;
    const s16 = step % 16;
    if (s16 === 0) this.onBar(time, ev);
    if (this._ended) return ev;

    const r = this.r;
    let t = time;
    if (step % 2 === 1) t += r.swing * this.stepDur * 0.66;
    if (r.genre === 'lofi') t += this.drumRng.range(-0.006, 0.006);
    t = Math.max(t, time);
    const sec = this.section;
    const bar = this.formBar;
    const barIn = bar - sec.start;
    const tension = this.tensionAt(bar, s16);
    const bright = this.brightAt(bar, tension);

    // Pushed chords: the change lands a 16th early, before the bar line.
    if (s16 === 15 && this.plan.push && this.canPush(bar)) this.attackChord(bar + 1, t, ev, true);

    // The lead's phrase for these four bars, so the arp can make room for it.
    const leadOn = this.active.lead && !!this.melody;
    if (leadOn && (!this.phrase || (s16 === 0 && barIn % 4 === 0))) {
      const start = bar - (barIn % 4);
      const window = [0, 1, 2, 3].map((i) => this.harmony.chords[Math.min(this.form.totalBars - 1, start + i)]);
      this.phrase = this.melody!.phrase(sec.phrase, window, sec.hook);
      this.phraseVel = phraseVelocities(this.phrase);
    }
    const pos = (barIn % 4) * 16 + s16;

    if (this.active.bass && this.chord) this.playBass(step, s16, t, bar, tension, bright, ev);
    if (this.active.arp && this.chord) this.playArp(step, s16, t, bar, barIn, pos, leadOn, tension, bright, ev);
    if (leadOn && this.phrase) this.playLead(pos, t, bar, bright, ev);
    if (this.active.drums) this.playDrums(s16, t, sec, barIn, tension, bar, ev);
    return ev;
  }

  // ------------------------------------------------------------------------

  /** Called on every bar line: advances the form, handles section changes and chord attacks. */
  private onBar(time: number, ev: SeqEvent[]) {
    this.formBar++;
    const f = this.form;
    if (this.loop && (this.formBar === f.outroStart || this.formBar >= f.totalBars)) {
      this.formBar = f.loopStart;
      ev.push({ kind: 'loop', time, formT0: time - f.loopStart * this.barDur });
    }
    if (this.formBar >= f.totalBars) {
      this._ended = true;
      for (const n of LAYERS) ev.push({ kind: 'layer', time, layer: n, on: false, ramp: this.barDur * 2 });
      ev.push({ kind: 'end', time });
      return;
    }
    const { section, index } = sectionAt(f, this.formBar);
    if (index !== this.sectionIdx) this.enterSection(section, index, time, ev);
    if (this.harmony.attack[this.formBar] && this.pushedBar !== this.formBar) this.attackChord(this.formBar, time, ev, false);
    this.pushedBar = -1;
    this.planApproach();

    // Sends follow tension: breakdowns are wetter, peaks drier; builds wash out into the drop.
    const sec = this.section;
    const tension = f.tension[this.formBar];
    const wet = sec.kind === 'build'
      ? 1 + 0.45 * ((this.formBar - sec.start + 1) / sec.bars)
      : Math.max(0.75, Math.min(1.3, 1.3 - 0.5 * tension));
    const arpDelay = sec.layers.lead && this.melody ? 0.45 : 1;
    if (Math.abs(wet - this.lastMix.wet) > 0.02 || arpDelay !== this.lastMix.arpDelay) {
      this.lastMix = { wet, arpDelay };
      ev.push({ kind: 'mix', time, wet, arpDelay });
    }
  }

  private enterSection(s: Section, index: number, time: number, ev: SeqEvent[]) {
    const prev = this.sectionIdx >= 0 ? this.section : null;
    this.section = s;
    this.sectionIdx = index;
    const dropIn = prev?.kind === 'build' || s.impact;
    for (const n of LAYERS) {
      if (s.layers[n] === this.active[n]) continue;
      // Drops land instantly; otherwise layers glide in/out over a bar or two.
      const ramp = dropIn ? 0.03 : n === 'drums' ? (s.layers[n] ? 0.05 : this.barDur * 0.5) : this.barDur * (s.layers[n] ? 1.5 : 2);
      ev.push({ kind: 'layer', time, layer: n, on: s.layers[n], ramp });
    }
    this.active = { ...s.layers };
    this.phrase = null;
    if (s.impact && this.r.layers.drums.level > 0) ev.push({ kind: 'impact', time });
    if (s.riser) ev.push({ kind: 'riser', time, dur: s.bars * this.barDur });
  }

  private canPush(bar: number): boolean {
    const next = bar + 1;
    const f = this.form;
    if (next >= f.totalBars || !this.harmony.attack[next]) return false;
    if (this.loop && next === f.outroStart) return false;
    return sectionAt(f, next).index === this.sectionIdx;
  }

  private barsUntilAttack(bar: number): number {
    let n = 1;
    while (bar + n < this.form.totalBars && !this.harmony.attack[bar + n]) n++;
    return n;
  }

  private bassMidi(c: Chord): number {
    return 36 + ((this.keyPc + bassPc(c)) % 12); // C2..B2
  }

  /** Strike a chord: pads (voice-led, spread at high tension) and the sub bass. */
  private attackChord(bar: number, time: number, ev: SeqEvent[], early: boolean) {
    const c = this.harmony.chords[bar];
    this.chord = c;
    const notes = chordMidi(c, this.rootMidi);
    this.voicing = voiceLeadSmooth(notes, this.voicing, this.rootMidi + 12, this.rootMidi, this.rootMidi + 11);
    const dur = this.barsUntilAttack(bar) * this.barDur + (early ? this.stepDur : 0);
    const tension = this.form.tension[bar];
    const bright = this.brightAt(bar, tension);
    const r = this.r;
    if (this.active.pad && r.layers.pad.timbre !== 'none') {
      const v = tension > 0.8 ? spreadVoicing(this.voicing) : this.voicing;
      const vel = 1 / Math.sqrt(v.length / 2);
      for (const n of v) ev.push({ kind: 'pad', time, midi: n, dur, bright, vel, bar, step: this.curStep });
    }
    if (this.active.bass && r.layers.bass.style === 'sub') {
      ev.push({ kind: 'bass', style: 'sub', time, midi: this.bassMidi(c), dur, bright, vel: 1, bar, step: this.curStep });
    }
    this.pushedBar = early ? bar : -1;
  }

  /** Plan an approach note into the next chord's bass on the last 16ths of the bar. */
  private planApproach() {
    this.approach = null;
    const style = this.r.layers.bass.style;
    const f = this.form;
    if (!this.active.bass || !this.chord || style === 'sub' || style === 'none') return;
    let next = this.formBar + 1;
    if (this.loop && next === f.outroStart) next = f.loopStart;
    if (next >= f.totalBars || !this.harmony.attack[next]) return;
    const cur = this.chord, nc = this.harmony.chords[next];
    if (bassPc(nc) === bassPc(cur) || !this.rng.chance(0.7)) return;
    const pushing = this.plan.push && this.canPush(this.formBar);
    const lastOk = pushing ? 14 : 15;
    let step = style === 'pulse' ? 14 : style === 'rolling' ? lastOk : 14;
    if (style === 'groove') {
      for (let s = lastOk; s >= 12; s--) {
        if (this.groove.onsets[s]) {
          step = s;
          break;
        }
      }
    }
    this.approach = { step, midi: approachNote(this.bassMidi(cur), this.bassMidi(nc), this.r.scale, this.keyPc) };
  }

  private playBass(step: number, s16: number, t: number, bar: number, tension: number, bright: number, ev: SeqEvent[]) {
    const style = this.r.layers.bass.style;
    const bm = this.bassMidi(this.chord!);
    const ap = this.approach && this.approach.step === s16 ? this.approach.midi : null;
    const note = (midi: number, dur: number, st: 'pulse' | 'rolling', b: number, vel: number) =>
      ev.push({ kind: 'bass', style: st, time: t, midi, dur, bright: b, vel, bar, step: this.curStep });
    if (style === 'pulse' && step % 2 === 0) {
      // Low tension thins the bass to the beats; high tension adds octave pops.
      if (tension < 0.4 && s16 % 4 !== 0 && ap === null) return;
      let n = s16 === 14 && this.rng.chance(tension > 0.9 ? 0.45 : 0.25) ? bm + 7 : bm;
      if (tension > 0.85 && s16 % 8 === 6 && this.rng.chance(0.35)) n = bm + 12;
      note(ap ?? n, this.stepDur * 1.6, 'pulse', bright, s16 % 4 === 0 ? 1 : 0.7);
    } else if (style === 'rolling' && s16 % 4 !== 0) {
      const octP = tension > 0.9 ? 0.45 : tension < 0.5 ? 0.1 : 0.25;
      const n = bm + (s16 % 4 === 3 && this.rng.chance(octP) ? 12 : 0);
      note(ap ?? n, this.stepDur * 0.9, 'rolling', bright, s16 % 4 === 2 ? 1 : 0.75);
    } else if (style === 'groove' && (this.groove.onsets[s16] || ap !== null)) {
      if (tension < 0.4 && s16 % 2 === 1 && ap === null) return;
      let len = 1;
      while (len < 3 && s16 + len < 16 && !this.groove.onsets[s16 + len]) len++;
      let off = this.groove.offsets[s16];
      if (off === 12 && tension < 0.6) off = 0; // octave pops only once the track has lifted
      note(ap ?? bm + off, this.stepDur * len * 0.92, 'pulse', bright * 0.85 + 0.1, s16 % 4 === 0 ? 0.85 : 1);
    }
  }

  private arpNotes(leadOn: boolean): number[] {
    const tones = chordMidi(this.chord!, this.rootMidi);
    // Register separation: while the lead plays, the arp keeps to one octave, below the lead.
    const oct = leadOn && this.leadBase === this.rootMidi + 12 ? 0 : 12;
    const base = tones.map((n) => n + oct);
    const all = leadOn ? base : [...base, ...base.map((n) => n + 12)];
    return all.slice(0, this.r.mood === 'sleep' ? 4 : 6);
  }

  private playArp(step: number, s16: number, t: number, bar: number, barIn: number, pos: number, leadOn: boolean, tension: number, bright: number, ev: SeqEvent[]) {
    const r = this.r;
    const sec = this.section;
    const pat = r.layers.arp.pattern;
    if (pat === 'chords') {
      if (this.stab[s16] === 'x' && !(sec.kind === 'break' && this.drumRng.chance(0.4))) {
        const notes = voiceLead(chordMidi(this.chord!, this.rootMidi).map((n) => n + 12), this.rootMidi + 19);
        const vel = 0.85 / Math.sqrt(notes.length / 2);
        for (const n of notes) ev.push({ kind: 'arp', time: t, midi: n, dur: this.stepDur * 1.4, bright, vel, bar, step: this.curStep });
      }
      return;
    }
    let every = r.layers.arp.rate === '1/16' ? 1 : r.layers.arp.rate === '1/8' ? 2 : 4;
    // Tension drives the rate: builds double it in their second half; quiet passages halve 16ths.
    if (sec.kind === 'build' && barIn >= sec.bars / 2) every = Math.max(1, every / 2);
    else if (tension < 0.4 && every === 1) every = 2;
    if (step % every !== 0) return;
    const skip = (1 - r.density) * 0.45 + (1 - tension) * 0.2 + (leadOn ? 0.12 : 0);
    if (this.rng.chance(skip)) return;
    // Make room: the arp mostly steps aside where the lead has a note.
    if (leadOn && this.phrase?.[pos] != null && this.rng.chance(0.75)) return;
    const notes = this.arpNotes(leadOn);
    let n: number;
    if (pat === 'random') n = this.rng.pick(notes);
    else if (pat === 'pulse') n = s16 % 8 === 0 ? notes[0] : notes[Math.min(notes.length - 1, s16 % 3 === 0 ? 2 : 1)];
    else {
      n = notes[((this.arpIdx % notes.length) + notes.length) % notes.length];
      if (pat === 'up') this.arpIdx++;
      else if (pat === 'down') this.arpIdx--;
      else {
        this.arpIdx += this.arpDir;
        if (this.arpIdx >= notes.length - 1 || this.arpIdx <= 0) this.arpDir *= -1;
      }
    }
    const vel = (s16 % 4 === 0 ? 1 : 0.72) * this.rng.range(0.85, 1) * (0.8 + 0.25 * tension);
    ev.push({ kind: 'arp', time: t, midi: n, dur: this.stepDur * every, bright, vel, bar, step: this.curStep });
  }

  private playLead(pos: number, t: number, bar: number, bright: number, ev: SeqEvent[]) {
    const phrase = this.phrase!;
    const deg = phrase[pos] ?? null;
    if (deg === null) return;
    const hook = this.section.hook;
    const cap = hook === 'sparse' ? 16 : 8;
    let len = 1;
    while (len < cap && (phrase[(pos + len) % 64] ?? null) === null) len++;
    const midi = degreeToMidi(this.leadBase, this.r.scale, deg);
    const vel = Math.min(1, (this.phraseVel[pos] ?? 0.85) * this.melodyRng.range(0.96, 1.03));
    ev.push({ kind: 'lead', time: t, midi, dur: len * this.stepDur, bright, vel, bar, step: this.curStep });
    // Peak doubling: an octave up, or down when up would be shrill.
    if (hook === 'octave') ev.push({ kind: 'lead', time: t, midi: midi + (midi + 12 > 96 ? -12 : 12), dur: len * this.stepDur, bright, vel: vel * 0.5, bar, step: this.curStep });
  }

  private playDrums(s16: number, t: number, sec: Section, barIn: number, tension: number, bar: number, ev: SeqEvent[]) {
    const r = this.r;
    const style = r.layers.drums.style;
    const lofi = style === 'lofi' || r.genre === 'lofi';
    const lastBar = barIn === sec.bars - 1;
    const fourish = style === 'four' || style === 'deep' || style === 'minimal';
    const hit = (h: DrumHit, vel: number) => ev.push({ kind: 'drum', time: t, hit: h, vel, bar, step: this.curStep });

    if (sec.drums === 'build') {
      // Kick + hats keep time; a snare/clap roll accelerates and swells; the last beat drops out.
      const p = (barIn * 16 + s16) / (sec.bars * 16);
      const drop = lastBar && s16 >= 12;
      if (!drop) {
        const k = this.drumSet.main.kick?.[s16];
        if (k && k !== '.' && fourish) hit('kick', 0.9);
        const hh = this.drumSet.main.hat?.[s16];
        if (hh && hh !== '.') hit('hat', (0.45 + 0.3 * p) * this.accents[s16]);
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
      let vel = (c === 'x' ? 1 : 0.55) * this.drumRng.range(0.94, 1);
      if (h === 'hat' || h === 'shaker' || h === 'openhat') vel *= this.accents[s16];
      if (h !== 'kick') vel *= 0.85 + 0.2 * tension;
      hit(h, vel);
    }
    if (sec.drums !== 'sparse') {
      // Extra 16th hats as tension rises.
      if (s16 % 2 === 1 && this.drumRng.chance(r.density * 0.3 * tension * tension)) hit('hat', 0.22 + 0.1 * tension);
      // Ghost notes around the backbeat.
      const ghost: DrumHit = fourish ? 'rim' : 'snare';
      if (this.ghosts.includes(s16) && !(pat[ghost]?.[s16] && pat[ghost]![s16] !== '.') && !fillZone && this.drumRng.chance(0.2 + 0.45 * r.density * tension)) {
        hit(ghost, 0.12 + 0.1 * tension);
      }
    }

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

  /** Tension at a step: per bar, gliding continuously through builds. */
  tensionAt(bar: number, s16 = 0): number {
    const t = this.form.tension;
    const v = t[bar] ?? 0;
    if (this.section.kind === 'build' && bar + 1 < t.length) return v + (t[bar + 1] - v) * (s16 / 16);
    return v;
  }

  /** Filter brightness: tension plus a slow drift whose depth comes from `evolution`. */
  brightAt(bar: number, tension: number): number {
    const drift = this.form.drift * (Math.sin((bar / 32) * Math.PI * 2) + 0.5 * Math.sin((bar / 13) * Math.PI * 2 + 1));
    return Math.min(1, Math.max(0.05, this.r.brightness * (0.7 + 0.45 * tension + drift)));
  }

  /**
   * Compose the lead melody: many candidate hooks, scored over the exact
   * four-bar chord windows the lead will play, one picked by weighted chance.
   */
  private makeMelody(): Melody | null {
    const r = this.r;
    if (r.layers.lead.timbre === 'none' || r.layers.lead.level <= 0.01) return null;
    const style = r.layers.lead.melody ?? 'auto';
    const mode: MelodyMode = style !== 'auto' ? style
      : (r.genre === 'house' || r.genre === 'electronic' || r.genre === 'lofi') && this.form.cls !== 'calm' ? 'hook' : 'walk';
    const defaults: Record<Recipe['mood'], number> = {
      focus: 0.15, 'deep-work': 0.15, creative: 0.45, relax: 0.2, meditate: 0.1, sleep: 0.1, energize: 0.25,
    };
    const seen = new Set<string>();
    const contexts: Chord[][] = [];
    for (const s of this.form.sections) {
      if (!s.layers.lead) continue;
      for (let b = s.start; b < s.start + s.bars; b += 4) {
        const w = [0, 1, 2, 3].map((i) => this.harmony.chords[Math.min(this.form.totalBars - 1, b + i)]);
        const k = w.map(chordKey).join('|');
        if (seen.has(k)) continue;
        seen.add(k);
        contexts.push(w);
      }
    }
    if (!contexts.length) contexts.push(this.harmony.chords.slice(0, 4));
    return new Melody(this.melodyRng.fork(3), {
      scale: r.scale,
      genre: r.genre,
      mode,
      density: r.density,
      adventure: r.layers.lead.adventure ?? defaults[r.mood],
      sevenths: r.genre === 'house' || r.genre === 'lofi',
      // At most 12 windows, spread across the track so late (reharmonised) sections count too.
      contexts: contexts.filter((_, i) => i % Math.ceil(contexts.length / 12) === 0),
      salience: this.form.salience,
    });
  }
}
