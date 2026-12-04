/**
 * A gently smoothed pointer position, for small touches of interactivity in
 * the background art. Values are -1…1 across the viewport and ease towards
 * the cursor (and back to the centre when it leaves). Mouse and pen only:
 * touch drags are for scrolling. Off when the user prefers reduced motion.
 */
type Listener = (x: number, y: number, presence: number) => void;

const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const listeners = new Set<Listener>();
let tx = 0, ty = 0, tp = 0; // targets
let x = 0, y = 0, p = 0; // smoothed
let raf = 0;
let last = 0;

function tick(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000 || 0.016);
  last = now;
  const k = 1 - Math.exp(-dt * 2.2); // ~0.5 s to settle halfway: calm, never twitchy
  x += (tx - x) * k;
  y += (ty - y) * k;
  p += (tp - p) * k;
  for (const l of listeners) l(x, y, p);
  const settled = Math.abs(tx - x) < 1e-3 && Math.abs(ty - y) < 1e-3 && Math.abs(tp - p) < 1e-3;
  raf = settled ? 0 : requestAnimationFrame(tick);
}

function wake() {
  if (!raf) {
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }
}

window.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch' || reduced.matches) return;
  tx = (e.clientX / window.innerWidth) * 2 - 1;
  ty = (e.clientY / window.innerHeight) * 2 - 1;
  tp = 1;
  wake();
}, { passive: true });
document.documentElement.addEventListener('pointerleave', () => {
  tx = 0;
  ty = 0;
  tp = 0;
  wake();
});

/** Subscribe to the smoothed pointer. */
export function onPointer(l: Listener): void {
  listeners.add(l);
}

/** The current smoothed pointer (for render loops that already run every frame). */
export function pointer(): { x: number; y: number; presence: number } {
  return { x, y, presence: p };
}
