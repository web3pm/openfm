import type { ArpTimbre, LeadTimbre, PadTimbre, Texture } from '../recipe/schema';
import { Rng } from './rng';

/**
 * Synth voices built from raw Web Audio nodes. Every voice is created for one
 * note, scheduled sample-accurately at time `t`, and cleans itself up after
 * it stops. No samples are used: everything here is synthesized.
 */

export interface SharedBuffers {
  white: AudioBuffer;
  pink: AudioBuffer;
  brown: AudioBuffer;
}

export function makeNoiseBuffers(ctx: BaseAudioContext, seconds = 4): SharedBuffers {
  const len = Math.floor(ctx.sampleRate * seconds);
  const mk = () => ctx.createBuffer(2, len, ctx.sampleRate);
  const white = mk(), pink = mk(), brown = mk();
  const rng = new Rng(0x5eed); // fixed: the same noise every time, so renders are reproducible
  for (let ch = 0; ch < 2; ch++) {
    const w = white.getChannelData(ch), p = pink.getChannelData(ch), b = brown.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < len; i++) {
      const x = rng.next() * 2 - 1;
      w[i] = x;
      // Paul Kellet's pink noise filter
      b0 = 0.99886 * b0 + x * 0.0555179; b1 = 0.99332 * b1 + x * 0.0750759; b2 = 0.969 * b2 + x * 0.153852;
      b3 = 0.8665 * b3 + x * 0.3104856; b4 = 0.55 * b4 + x * 0.5329522; b5 = -0.7616 * b5 - x * 0.016898;
      p[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + x * 0.5362) * 0.11;
      b6 = x * 0.115926;
      last = (last + 0.02 * x) / 1.02;
      b[i] = last * 3.5;
    }
    // Crossfade the loop seam so looping noise never clicks.
    const fade = Math.floor(ctx.sampleRate * 0.05);
    for (const d of [w, p, b]) for (let i = 0; i < fade; i++) {
      const g = i / fade;
      d[len - fade + i] = d[len - fade + i] * (1 - g) + d[i] * g;
    }
  }
  return { white, pink, brown };
}

/** Generated stereo reverb impulse response: decaying, slowly darkening noise. */
export function makeImpulse(ctx: BaseAudioContext, seconds: number, decay = 2.5): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  const rng = new Rng(0x1e7b);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const tt = i / len;
      const coef = 0.25 + 0.7 * tt; // more lowpass as tail decays
      lp = lp * coef + (rng.next() * 2 - 1) * (1 - coef);
      const pre = i < ctx.sampleRate * 0.012 ? i / (ctx.sampleRate * 0.012) : 1;
      d[i] = lp * Math.pow(1 - tt, decay) * pre * 1.6;
    }
  }
  return buf;
}

/** A deterministic start offset into a shared noise buffer (so a recipe always renders identically). */
function noiseOffset(t: number, max: number): number {
  return ((t * 7.31) % 1) * max;
}

function cleanup(src: AudioScheduledSourceNode, ...nodes: AudioNode[]) {
  src.onended = () => {
    src.disconnect();
    nodes.forEach((n) => n.disconnect());
  };
}

function env(g: GainNode, t: number, attack: number, peak: number, hold: number, release: number) {
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.setValueAtTime(peak, t + Math.max(attack, hold));
  g.gain.setTargetAtTime(0, t + Math.max(attack, hold), release / 4);
}

// ---------------------------------------------------------------- pad ----

export function padNote(
  ctx: BaseAudioContext, dest: AudioNode, freq: number, t: number, dur: number,
  timbre: PadTimbre, bright: number, vel: number,
) {
  if (timbre === 'none') return;
  const out = ctx.createGain();
  const filt = ctx.createBiquadFilter();
  filt.type = 'lowpass';
  const attack = Math.min(dur * 0.45, 0.8 + (1 - bright) * 1.6);
  const release = 1.6 + (1 - bright) * 2;
  const end = t + dur + release * 1.5;

  type Osc = [OscillatorType, number, number, number]; // type, ratio, detune cents, gain
  const voices: Record<Exclude<PadTimbre, 'none'>, Osc[]> = {
    warm: [['sawtooth', 1, -7, 0.35], ['triangle', 1, 6, 0.6], ['sine', 0.5, 0, 0.35]],
    glass: [['sine', 1, -4, 0.55], ['sine', 1, 4, 0.55], ['sine', 2, 2, 0.18], ['triangle', 3, -3, 0.06]],
    choir: [['sawtooth', 1, -11, 0.3], ['sawtooth', 1, 0, 0.3], ['sawtooth', 1, 12, 0.3], ['sine', 2, 0, 0.1]],
    saw: [['sawtooth', 1, -14, 0.3], ['sawtooth', 1, 0, 0.3], ['sawtooth', 1, 15, 0.3], ['square', 0.5, 0, 0.12]],
  };
  const baseCut = { warm: 380, glass: 1400, choir: 700, saw: 500 }[timbre];
  const cut = baseCut + bright * (timbre === 'glass' ? 4500 : 2600);
  filt.frequency.setValueAtTime(cut * 0.55, t);
  filt.frequency.linearRampToValueAtTime(cut, t + attack * 1.3);
  filt.frequency.linearRampToValueAtTime(cut * 0.75, t + dur + release);
  filt.Q.value = timbre === 'choir' ? 2.2 : 0.6;

  let last: OscillatorNode | null = null;
  for (const [type, ratio, det, gain] of voices[timbre]) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq * ratio;
    o.detune.value = det;
    const g = ctx.createGain();
    g.gain.value = gain;
    o.connect(g).connect(filt);
    o.start(t);
    o.stop(end);
    cleanup(o, g);
    last = o;
  }
  // Formant-ish peak gives the choir pad its "aah".
  let tail: AudioNode = filt;
  if (timbre === 'choir') {
    const pk = ctx.createBiquadFilter();
    pk.type = 'peaking';
    pk.frequency.value = 850;
    pk.Q.value = 1.5;
    pk.gain.value = 7;
    filt.connect(pk);
    tail = pk;
  }
  tail.connect(out).connect(dest);
  env(out, t, attack, 0.14 * vel, dur, release);
  if (last) {
    const prev = last.onended;
    last.onended = (e) => {
      prev?.call(last!, e);
      filt.disconnect();
      tail.disconnect();
      out.disconnect();
    };
  }
}

// --------------------------------------------------------------- bass ----

export function bassNote(
  ctx: BaseAudioContext, dest: AudioNode, freq: number, t: number, dur: number,
  style: 'sub' | 'pulse' | 'rolling', bright: number, vel: number,
) {
  const o = ctx.createOscillator();
  const o2 = ctx.createOscillator();
  const filt = ctx.createBiquadFilter();
  const g = ctx.createGain();
  const g2 = ctx.createGain();
  o.type = 'sine';
  o2.type = style === 'rolling' ? 'sawtooth' : 'triangle';
  o.frequency.value = freq;
  o2.frequency.value = freq;
  g2.gain.value = style === 'sub' ? 0.25 : 0.5;
  filt.type = 'lowpass';
  filt.Q.value = style === 'rolling' ? 3 : 0.7;
  const cut = 140 + bright * (style === 'rolling' ? 900 : 450);
  o.connect(g);
  o2.connect(g2).connect(filt).connect(g);
  g.connect(dest);

  const peak = 0.42 * vel;
  if (style === 'sub') {
    filt.frequency.value = cut;
    env(g, t, Math.min(0.25, dur * 0.3), peak, dur, 0.8);
  } else {
    filt.frequency.setValueAtTime(cut * 2.2, t);
    filt.frequency.exponentialRampToValueAtTime(cut, t + 0.12);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.006);
    g.gain.setTargetAtTime(peak * 0.55, t + 0.02, 0.08);
    g.gain.setTargetAtTime(0, t + dur * 0.85, 0.03);
  }
  const end = t + dur + (style === 'sub' ? 2 : 0.3);
  o.start(t); o2.start(t);
  o.stop(end); o2.stop(end);
  cleanup(o, g);
  cleanup(o2, g2, filt);
}

// ---------------------------------------------------------- arp/lead ----

function fmVoice(
  ctx: BaseAudioContext, dest: AudioNode, freq: number, t: number,
  ratio: number, index: number, decay: number, peak: number, attack = 0.004,
) {
  const car = ctx.createOscillator();
  const mod = ctx.createOscillator();
  const modG = ctx.createGain();
  const g = ctx.createGain();
  car.frequency.value = freq;
  mod.frequency.value = freq * ratio;
  modG.gain.setValueAtTime(freq * index, t);
  modG.gain.exponentialRampToValueAtTime(Math.max(1, freq * index * 0.05), t + decay * 0.6);
  mod.connect(modG).connect(car.frequency);
  car.connect(g).connect(dest);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + attack);
  g.gain.setTargetAtTime(0, t + attack, decay / 4);
  const end = t + decay * 1.6 + 0.1;
  car.start(t); mod.start(t);
  car.stop(end); mod.stop(end);
  cleanup(car, g);
  cleanup(mod, modG);
}

/** Marimba-ish mallet: a bright 4:1 FM strike over a soft fundamental, quick decay. */
export function mallet(ctx: BaseAudioContext, dest: AudioNode, freq: number, t: number, dur: number, bright: number, vel: number) {
  fmVoice(ctx, dest, freq, t, 4, 0.45 + bright * 0.7, 0.28 + Math.min(dur, 0.6) * 0.4, 0.1 * vel, 0.002);
  fmVoice(ctx, dest, freq, t, 1, 0.12, 0.55 + Math.min(dur, 0.8) * 0.5, 0.07 * vel, 0.003);
}

export function arpNote(
  ctx: BaseAudioContext, dest: AudioNode, freq: number, t: number, dur: number,
  timbre: ArpTimbre, bright: number, vel: number,
) {
  if (timbre === 'mallet') {
    mallet(ctx, dest, freq, t, dur, bright, vel);
    return;
  }
  if (timbre === 'bell') {
    fmVoice(ctx, dest, freq, t, 3.5, 1.2 + bright * 1.5, 0.9 + dur, 0.09 * vel);
    return;
  }
  const o = ctx.createOscillator();
  const filt = ctx.createBiquadFilter();
  const g = ctx.createGain();
  filt.type = 'lowpass';
  if (timbre === 'pluck') {
    o.type = 'sawtooth';
    const top = 500 + bright * 5500 * vel;
    filt.frequency.setValueAtTime(top, t);
    filt.frequency.exponentialRampToValueAtTime(Math.max(180, top * 0.12), t + 0.18 + dur * 0.4);
    filt.Q.value = 4;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.13 * vel, t + 0.003);
    g.gain.setTargetAtTime(0, t + 0.004, 0.07 + dur * 0.25);
  } else {
    o.type = 'triangle';
    filt.frequency.value = 900 + bright * 2400;
    filt.Q.value = 0.5;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.15 * vel, t + 0.02);
    g.gain.setTargetAtTime(0, t + 0.03, 0.12 + dur * 0.35);
  }
  o.frequency.value = freq;
  o.connect(filt).connect(g).connect(dest);
  const end = t + 1.2 + dur;
  o.start(t);
  o.stop(end);
  cleanup(o, filt, g);
}

export function leadNote(
  ctx: BaseAudioContext, dest: AudioNode, freq: number, t: number, dur: number,
  timbre: LeadTimbre, bright: number, vel: number, buffers: SharedBuffers,
) {
  if (timbre === 'none') return;
  if (timbre === 'bell') {
    fmVoice(ctx, dest, freq, t, 2.0, 1 + bright, 1.6 + dur, 0.1 * vel);
    return;
  }
  if (timbre === 'mallet') {
    mallet(ctx, dest, freq, t, dur, bright, vel * 1.15);
    return;
  }
  if (timbre === 'keys') {
    // FM electric piano: 1:1 tine plus a quiet 14:1 "bark" on the attack.
    fmVoice(ctx, dest, freq, t, 1, 0.9 + bright * 0.8, 0.8 + dur * 0.8, 0.11 * vel, 0.003);
    fmVoice(ctx, dest, freq, t, 14, 0.25, 0.08, 0.025 * vel, 0.001);
    return;
  }
  // flute: sine + gentle vibrato + breath noise
  const o = ctx.createOscillator();
  const vib = ctx.createOscillator();
  const vibG = ctx.createGain();
  const g = ctx.createGain();
  o.type = 'sine';
  o.frequency.value = freq;
  vib.frequency.value = 5;
  vibG.gain.setValueAtTime(0, t);
  vibG.gain.linearRampToValueAtTime(freq * 0.006, t + Math.min(0.6, dur));
  vib.connect(vibG).connect(o.frequency);
  const breath = ctx.createBufferSource();
  breath.buffer = buffers.white;
  const bf = ctx.createBiquadFilter();
  bf.type = 'bandpass';
  bf.frequency.value = freq * 2;
  bf.Q.value = 2;
  const bg = ctx.createGain();
  bg.gain.value = 0.08;
  breath.connect(bf).connect(bg).connect(g);
  o.connect(g).connect(dest);
  env(g, t, 0.09, 0.12 * vel, Math.max(0.1, dur - 0.1), 0.35);
  const end = t + dur + 0.8;
  o.start(t); vib.start(t); breath.start(t, noiseOffset(t, 2));
  o.stop(end); vib.stop(end); breath.stop(end);
  cleanup(o, g);
  cleanup(vib, vibG);
  cleanup(breath, bf, bg);
}

// -------------------------------------------------------------- drums ----

export type DrumHit = 'kick' | 'snare' | 'clap' | 'hat' | 'openhat' | 'rim' | 'shaker' | 'conga' | 'congalo' | 'tom';

export function drum(
  ctx: BaseAudioContext, dest: AudioNode, hit: DrumHit, t: number, vel: number,
  buffers: SharedBuffers, lofi: boolean, rng: Rng,
) {
  const noise = (dur: number, type: BiquadFilterType, f: number, q: number, peak: number, decay: number, hp?: number) => {
    const s = ctx.createBufferSource();
    s.buffer = buffers.white;
    const flt = ctx.createBiquadFilter();
    flt.type = type;
    flt.frequency.value = lofi ? Math.min(f, 6000) : f;
    flt.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak * vel, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + decay);
    let chain: AudioNode = s.connect(flt);
    let hpf: BiquadFilterNode | null = null;
    if (hp) {
      hpf = ctx.createBiquadFilter();
      hpf.type = 'highpass';
      hpf.frequency.value = hp;
      chain = chain.connect(hpf);
    }
    chain.connect(g).connect(dest);
    s.start(t, rng.range(0, 3));
    s.stop(t + dur);
    cleanup(s, flt, g, ...(hpf ? [hpf] : []));
  };

  switch (hit) {
    case 'kick': {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(lofi ? 110 : 150, t);
      o.frequency.exponentialRampToValueAtTime(lofi ? 50 : 46, t + 0.11);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.95 * vel, t + 0.002);
      g.gain.setTargetAtTime(0, t + 0.03, lofi ? 0.09 : 0.12);
      o.connect(g).connect(dest);
      o.start(t);
      o.stop(t + 0.8);
      cleanup(o, g);
      noise(0.02, 'highpass', 2500, 0.7, lofi ? 0.05 : 0.12, 0.015);
      break;
    }
    case 'snare': {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(220, t);
      o.frequency.exponentialRampToValueAtTime(160, t + 0.08);
      g.gain.setValueAtTime(0.35 * vel, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      o.connect(g).connect(dest);
      o.start(t);
      o.stop(t + 0.2);
      cleanup(o, g);
      noise(0.3, 'bandpass', lofi ? 1500 : 2200, 0.8, 0.45, lofi ? 0.16 : 0.22);
      break;
    }
    case 'clap':
      for (let i = 0; i < 3; i++) {
        const tt = t + i * 0.011;
        const s = ctx.createBufferSource();
        s.buffer = buffers.white;
        const f = ctx.createBiquadFilter();
        f.type = 'bandpass';
        f.frequency.value = 1300;
        f.Q.value = 1.2;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.4 * vel, tt);
        g.gain.exponentialRampToValueAtTime(0.001, tt + (i === 2 ? 0.2 : 0.03));
        s.connect(f).connect(g).connect(dest);
        s.start(tt, rng.range(0, 3));
        s.stop(tt + 0.25);
        cleanup(s, f, g);
      }
      break;
    case 'hat':
      noise(0.08, 'bandpass', 10000, 1, 0.22, lofi ? 0.035 : 0.045, 6500);
      break;
    case 'openhat':
      noise(0.4, 'bandpass', 9500, 1, 0.16, 0.28, 6500);
      break;
    case 'shaker':
      noise(0.1, 'bandpass', 7000, 1.5, 0.08, 0.06, 4000);
      break;
    case 'conga':
    case 'congalo':
    case 'tom': {
      // Pitched skin: short sine with a fast downward bend, plus a little slap noise.
      const f0 = hit === 'conga' ? 330 : hit === 'congalo' ? 220 : 120;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(f0 * 1.35, t);
      o.frequency.exponentialRampToValueAtTime(f0, t + 0.03);
      const decay = hit === 'tom' ? 0.35 : 0.16;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime((hit === 'tom' ? 0.45 : 0.3) * vel, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.001, t + decay);
      o.connect(g).connect(dest);
      o.start(t);
      o.stop(t + decay + 0.05);
      cleanup(o, g);
      noise(0.03, 'bandpass', hit === 'tom' ? 1800 : 3200, 1.2, 0.08, 0.02);
      break;
    }
    case 'rim': {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'square';
      o.frequency.value = 1750;
      g.gain.setValueAtTime(0.08 * vel, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.035);
      const f = ctx.createBiquadFilter();
      f.type = 'highpass';
      f.frequency.value = 900;
      o.connect(f).connect(g).connect(dest);
      o.start(t);
      o.stop(t + 0.06);
      cleanup(o, f, g);
      break;
    }
  }
}

// ----------------------------------------------------------- textures ----

/** A continuously running ambience bed. Returns a stop function. */
export function startTexture(
  ctx: BaseAudioContext, dest: AudioNode, type: Texture, t: number, buffers: SharedBuffers,
): (at: number) => void {
  if (type === 'none') return () => {};
  const srcs: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];
  const loop = (buf: AudioBuffer) => {
    const s = ctx.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.start(t, noiseOffset(t, 2));
    srcs.push(s);
    return s;
  };
  const filter = (type: BiquadFilterType, f: number, q = 0.7) => {
    const n = ctx.createBiquadFilter();
    n.type = type;
    n.frequency.value = f;
    n.Q.value = q;
    nodes.push(n);
    return n;
  };
  const gain = (v: number) => {
    const g = ctx.createGain();
    g.gain.value = v;
    nodes.push(g);
    return g;
  };
  const lfo = (freq: number, amount: number, target: AudioParam) => {
    const o = ctx.createOscillator();
    o.frequency.value = freq;
    const g = gain(amount);
    o.connect(g).connect(target);
    o.start(t);
    srcs.push(o);
  };

  switch (type) {
    case 'rain': {
      const s = loop(buffers.pink);
      const g = gain(0.5);
      s.connect(filter('highpass', 500)).connect(filter('lowpass', 7000)).connect(g).connect(dest);
      lfo(0.07, 0.08, g.gain);
      const s2 = loop(buffers.brown);
      s2.connect(filter('lowpass', 300)).connect(gain(0.25)).connect(dest);
      break;
    }
    case 'vinyl': {
      const s = loop(buffers.white);
      s.connect(filter('bandpass', 4500, 0.6)).connect(gain(0.05)).connect(dest);
      const s2 = loop(buffers.brown);
      s2.connect(filter('lowpass', 120)).connect(gain(0.2)).connect(dest);
      break;
    }
    case 'ocean': {
      const s = loop(buffers.brown);
      const f = filter('lowpass', 700);
      const g = gain(0.45);
      s.connect(f).connect(g).connect(dest);
      lfo(0.09, 0.35, g.gain);
      lfo(0.09, 350, f.frequency);
      const s2 = loop(buffers.pink);
      const g2 = gain(0.12);
      s2.connect(filter('highpass', 1500)).connect(g2).connect(dest);
      lfo(0.09, 0.1, g2.gain);
      break;
    }
    case 'wind': {
      const s = loop(buffers.pink);
      const f = filter('bandpass', 600, 2.5);
      s.connect(f).connect(gain(0.7)).connect(dest);
      lfo(0.043, 350, f.frequency);
      const s2 = loop(buffers.pink);
      const f2 = filter('bandpass', 1400, 4);
      s2.connect(f2).connect(gain(0.25)).connect(dest);
      lfo(0.061, 500, f2.frequency);
      break;
    }
    case 'fire': {
      const s = loop(buffers.brown);
      s.connect(filter('lowpass', 450)).connect(gain(0.5)).connect(dest);
      break;
    }
  }
  return (at: number) => {
    for (const s of srcs) {
      try { s.stop(at); } catch { /* already stopped */ }
    }
    const last = srcs[0];
    if (last) last.onended = () => { srcs.forEach((s) => s.disconnect()); nodes.forEach((n) => n.disconnect()); };
  };
}

/** Occasional discrete events layered on top of the textures: drops, pops, crackles. */
export function textureEvent(
  ctx: BaseAudioContext, dest: AudioNode, type: Texture, t: number, buffers: SharedBuffers, rng: Rng,
) {
  const blip = (f: number, q: number, peak: number, decay: number) => {
    const s = ctx.createBufferSource();
    s.buffer = buffers.white;
    const flt = ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.value = f;
    flt.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.0005, t + decay);
    const pan = ctx.createStereoPanner();
    pan.pan.value = rng.range(-0.8, 0.8);
    s.connect(flt).connect(g).connect(pan).connect(dest);
    s.start(t, rng.range(0, 3));
    s.stop(t + decay + 0.02);
    cleanup(s, flt, g, pan);
  };
  if (type === 'rain' && rng.chance(0.5)) blip(rng.range(2500, 6000), 8, rng.range(0.05, 0.15), 0.03);
  if (type === 'vinyl' && rng.chance(0.18)) blip(rng.range(1500, 5000), 3, rng.range(0.1, 0.35), 0.008);
  if (type === 'fire' && rng.chance(0.35)) blip(rng.range(800, 3500), 4, rng.range(0.1, 0.4), rng.range(0.005, 0.03));
}

// ------------------------------------------------------- transitions ----

/** Filtered-noise sweep that rises into the next section. */
export function riser(ctx: BaseAudioContext, dest: AudioNode, t: number, dur: number, buffers: SharedBuffers, peak = 0.1) {
  const s = ctx.createBufferSource();
  s.buffer = buffers.white;
  s.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = 'bandpass';
  f.Q.value = 1.6;
  f.frequency.setValueAtTime(300, t);
  f.frequency.exponentialRampToValueAtTime(7000, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + dur * 0.97);
  g.gain.linearRampToValueAtTime(0, t + dur);
  s.connect(f).connect(g).connect(dest);
  s.start(t, noiseOffset(t, 2));
  s.stop(t + dur + 0.02);
  cleanup(s, f, g);
}

/** Soft crash + low boom on the downbeat of a big section. */
export function impact(ctx: BaseAudioContext, dest: AudioNode, t: number, buffers: SharedBuffers, vel = 1) {
  const s = ctx.createBufferSource();
  s.buffer = buffers.white;
  const f = ctx.createBiquadFilter();
  f.type = 'highpass';
  f.frequency.value = 4500;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.09 * vel, t);
  g.gain.exponentialRampToValueAtTime(0.0005, t + 2.2);
  s.connect(f).connect(g).connect(dest);
  s.start(t, noiseOffset(t, 1.5));
  s.stop(t + 2.3);
  cleanup(s, f, g);
  const o = ctx.createOscillator();
  const og = ctx.createGain();
  o.frequency.setValueAtTime(70, t);
  o.frequency.exponentialRampToValueAtTime(40, t + 0.6);
  og.gain.setValueAtTime(0.25 * vel, t);
  og.gain.exponentialRampToValueAtTime(0.001, t + 1);
  o.connect(og).connect(dest);
  o.start(t);
  o.stop(t + 1.05);
  cleanup(o, og);
}
