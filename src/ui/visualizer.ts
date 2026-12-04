import { pointer } from './pointer';

/**
 * The player "orb": layered, softly deforming gradient blobs that breathe with
 * the music's loudness and drift slowly. Deliberately calm: it never flickers
 * at the neural modulation rate (that would be visually fatiguing).
 */
export class Visualizer {
  private ctx: CanvasRenderingContext2D;
  private raf = 0;
  private running = false;
  private level = 0;
  private bass = 0;
  private time = 0;
  private last = 0;
  private colors: [string, string, string] = ['#4f46e5', '#06b6d4', '#0f172a'];
  private timeData = new Uint8Array(2048);
  private freqData = new Uint8Array(1024);

  constructor(private canvas: HTMLCanvasElement, private getAnalyser: () => AnalyserNode | null, private isPlaying: () => boolean) {
    this.ctx = canvas.getContext('2d')!;
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(canvas);
    this.resize();
  }

  setColors(c: [string, string, string]) {
    this.colors = c;
  }

  private resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const { width, height } = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const loop = (now: number) => {
      if (!this.running) return;
      this.frame(now);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private sample() {
    const a = this.getAnalyser();
    let rms = 0;
    let low = 0;
    if (a && this.isPlaying()) {
      if (this.timeData.length !== a.fftSize) this.timeData = new Uint8Array(a.fftSize);
      if (this.freqData.length !== a.frequencyBinCount) this.freqData = new Uint8Array(a.frequencyBinCount);
      a.getByteTimeDomainData(this.timeData);
      a.getByteFrequencyData(this.freqData);
      let sum = 0;
      for (let i = 0; i < this.timeData.length; i++) {
        const v = (this.timeData[i] - 128) / 128;
        sum += v * v;
      }
      rms = Math.sqrt(sum / this.timeData.length);
      for (let i = 1; i < 12; i++) low += this.freqData[i];
      low /= 11 * 255;
    }
    // Slow smoothing: calm motion.
    this.level += (Math.min(1, rms * 3.2) - this.level) * 0.06;
    this.bass += (low - this.bass) * 0.08;
  }

  private frame(now: number) {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.time += dt * (this.isPlaying() ? 1 : 0.35);
    this.sample();

    const { ctx, canvas } = this;
    const w = canvas.width, h = canvas.height;
    const cx = w / 2, cy = h / 2;
    const base = Math.min(w, h) * 0.26;
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';

    const [c1, c2] = this.colors;
    const blobs = [
      { color: c1, r: 1.0, speed: 0.13, phase: 0, wob: 0.09 },
      { color: c2, r: 0.86, speed: -0.17, phase: 2.1, wob: 0.12 },
      { color: c1, r: 0.66, speed: 0.23, phase: 4.2, wob: 0.14 },
      { color: '#ffffff', r: 0.34, speed: -0.3, phase: 1.3, wob: 0.18 },
    ];
    // The orb leans gently towards the pointer: inner layers more, like depth.
    const ptr = pointer();
    for (const [bi, b] of blobs.entries()) {
      const R = base * b.r * (1 + this.level * 0.22 + this.bass * 0.08);
      const lean = base * 0.09 * (1.15 - b.r);
      const ox = Math.cos(this.time * b.speed * 2 + b.phase) * base * 0.06 + ptr.x * lean;
      const oy = Math.sin(this.time * b.speed * 1.7 + b.phase) * base * 0.06 + ptr.y * lean;
      const grad = ctx.createRadialGradient(cx + ox, cy + oy, 0, cx + ox, cy + oy, R * 1.25);
      const alpha = bi === 3 ? 0.18 + this.level * 0.2 : 0.42;
      grad.addColorStop(0, hexA(b.color, alpha));
      grad.addColorStop(0.6, hexA(b.color, alpha * 0.45));
      grad.addColorStop(1, hexA(b.color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      const N = 96;
      for (let i = 0; i <= N; i++) {
        const a = (i / N) * Math.PI * 2;
        const wob = Math.sin(a * 3 + this.time * b.speed * 6 + b.phase) * b.wob
          + Math.sin(a * 5 - this.time * b.speed * 4) * b.wob * 0.5 * (0.4 + this.level);
        const rr = R * (1 + wob * 0.5);
        const x = cx + ox + Math.cos(a) * rr;
        const y = cy + oy + Math.sin(a) * rr;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.fill();
    }

    // Thin orbit rings
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < 3; i++) {
      const rr = base * (1.35 + i * 0.22) * (1 + this.level * 0.05 * (i + 1));
      ctx.strokeStyle = hexA('#ffffff', 0.06 - i * 0.015);
      ctx.lineWidth = Math.max(1, w / 900);
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.stroke();
      const a = this.time * (0.2 + i * 0.07) * (i % 2 ? -1 : 1);
      ctx.fillStyle = hexA('#ffffff', 0.5 - i * 0.12);
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr, Math.max(1.5, w / 500), 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function hexA(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}
