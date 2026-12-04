import './styles.css';
import promptText from '../prompts/track-recipe-prompt.md?raw';
import { ADVANCE_CROSSFADE, describeForm, Engine, renderOffline, type NeuralLevel } from './audio/engine';
import { randomSeed } from './audio/rng';
import { encodeShare, parseRecipeText } from './recipe/parse';
import { describeRecipe, generateRecipe, GENRE_LABEL, MOOD_INFO } from './recipe/presets';
import { BANDS, GENRES, MOODS, bandForRate, type Genre, type Mood, type Recipe } from './recipe/schema';
import {
  DEFAULT_SETTINGS, loadLibrary, loadSettings, recipeId, saveLibrary, saveSettings, type LibraryItem,
} from './storage';
import { Visualizer } from './ui/visualizer';
import { onPointer } from './ui/pointer';

// ------------------------------------------------------------------ utils --
const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => [...root.querySelectorAll(sel)] as T[];
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5-13-7.5Z"/></svg>';
const BAND_SYMBOL: Record<(typeof BANDS)[number], string> = { delta: 'δ', theta: 'θ', alpha: 'α', beta: 'β', gamma: 'γ' };

function toast(msg: string, ms = 2600) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, ms);
}

async function copy(text: string, ok = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(text);
    toast(ok);
  } catch {
    // Fallback for non-secure contexts
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    toast(ok);
  }
}

function fmtTime(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ state --
const settings = loadSettings();
let library: LibraryItem[] = loadLibrary();
let current: Recipe | null = null;
let isCustom = false;
const trackHistory: { recipe: Recipe; custom: boolean }[] = [];
let historyIdx = -1;
let timerRemaining = 0; // ms; 0 = no timer
let timerEndingFade = false;

const engine = new Engine({ onStateChange: () => syncPlaying(), onTrackEnding: () => nextTrack({ auto: true }) });
engine.setVolume(settings.volume);
engine.setNeuralLevel(settings.neural);
engine.setBinaural(settings.binaural);
engine.setAutoAdvance(settings.autoAdvance);

const persist = () => saveSettings(settings);

// ---------------------------------------------------------------- theming --
function applyTheme(mood: Mood) {
  const [c1, c2, c3] = MOOD_INFO[mood].colors;
  const root = document.documentElement.style;
  root.setProperty('--c1', c1);
  root.setProperty('--c2', c2);
  root.setProperty('--c3', c3);
  visualizer.setColors([c1, c2, c3]);
}

function greeting() {
  const h = new Date().getHours();
  const part = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  $('#greeting').textContent = `${part}. What are you doing?`;
}

// ------------------------------------------------------------------ moods --
function renderMoods() {
  $('#moods').innerHTML = MOODS.map((id) => {
    const m = MOOD_INFO[id];
    const rate = id === 'deep-work' ? 18 : id === 'energize' ? 20 : id === 'creative' ? 10 : id === 'relax' ? 9 : id === 'meditate' ? 6 : id === 'sleep' ? 2 : 16;
    return `<button class="mood" data-mood="${id}" style="--c1:${m.colors[0]};--c2:${m.colors[1]};--c3:${m.colors[2]}">
      <span class="icon"><svg viewBox="0 0 24 24"><path d="${m.icon}"/></svg></span>
      <span class="band" title="${m.band} band">${BAND_SYMBOL[m.band]} ${rate} Hz</span>
      <span><h3>${m.label}</h3><p>${m.tagline}</p></span>
      <span class="go">${PLAY_ICON}</span>
    </button>`;
  }).join('');
}

function renderLibrary() {
  const el = $('#library');
  if (!library.length) {
    el.innerHTML = `<div class="empty">Tracks you save (♡) or create show up here.</div>`;
    return;
  }
  const curId = current ? recipeId(current) : '';
  el.innerHTML = library.map((item) => {
    const r = item.recipe;
    const m = MOOD_INFO[r.mood];
    return `<div class="track ${item.id === curId ? 'playing' : ''}" data-id="${item.id}" style="--c1:${m.colors[0]};--c2:${m.colors[1]};--c3:${m.colors[2]}">
      <button class="art" data-act="play" aria-label="Play ${esc(r.title)}">${PLAY_ICON}</button>
      <div class="info"><b>${esc(r.title)}</b><small>${item.source === 'created' ? '<span class="badge">AI</span> · ' : ''}${m.label} · ${esc(describeRecipe(r))}</small></div>
      <button class="icon-btn" data-act="share" aria-label="Copy share link" title="Copy share link"><svg viewBox="0 0 24 24"><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/></svg></button>
      <button class="icon-btn" data-act="delete" aria-label="Remove" title="Remove"><svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>
    </div>`;
  }).join('');
}

function renderStyles() {
  const opts: (Genre | 'auto')[] = ['auto', 'house', 'electronic', 'ambient', 'lofi', 'cinematic'];
  $('#styles').innerHTML = opts.map((g) => `<button role="radio" data-action="style" data-genre="${g}" aria-checked="${settings.preferredGenre === g}">${g === 'auto' ? 'Auto' : GENRE_LABEL[g]}</button>`).join('');
  $('#styles').title = settings.preferredGenre === 'auto' ? 'Each mood uses its own best-fitting sound' : `Every mood plays ${GENRE_LABEL[settings.preferredGenre]} (Sleep and Meditate stay drum-free)`;
}

function renderGenres() {
  $('#genres').innerHTML = GENRES.map((g) => `<button role="radio" data-genre="${g}" aria-checked="${!isCustom && current?.genre === g}">${GENRE_LABEL[g]}</button>`).join('')
    + (isCustom ? `<button role="radio" aria-checked="true" disabled>Custom</button>` : '');
}

// ----------------------------------------------------------------- player --
const player = $('#player');
const mini = $('#mini');
// The background clouds lean a little with the pointer.
const aurora = $('.aurora');
onPointer((x, y, p) => {
  aurora.style.setProperty('--mx', x.toFixed(4));
  aurora.style.setProperty('--my', y.toFixed(4));
  aurora.style.setProperty('--mp', p.toFixed(3));
});

const visualizer = new Visualizer($<HTMLCanvasElement>('#orb'), () => engine.analyser, () => engine.playing);

function openPlayer() {
  player.classList.add('open');
  player.setAttribute('aria-hidden', 'false');
  document.body.classList.add('player-open');
  visualizer.start();
}

function closePlayer() {
  player.classList.remove('open');
  player.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('player-open');
  setTimeout(() => !player.classList.contains('open') && visualizer.stop(), 600);
}

function syncNowPlaying() {
  if (!current) return;
  const m = MOOD_INFO[current.mood];
  $('#p-title').textContent = current.title;
  $('#p-mood').textContent = m.label;
  $('#p-meta').textContent = current.description && isCustom ? current.description : describeRecipe(current);
  $('#m-title').textContent = current.title;
  $('#m-sub').textContent = `${m.label} · ${GENRE_LABEL[current.genre]}`;
  syncNeuralBadge();
  renderGenres();
  renderLibrary();
  $$('.mood').forEach((el) => el.classList.toggle('playing', el.dataset.mood === current!.mood && engine.playing));
  const saved = library.some((i) => i.id === recipeId(current!));
  $('#save-btn').classList.toggle('on', saved);
  $('#save-btn span').textContent = saved ? 'Saved' : 'Save';
  updateMediaSession();
  mini.classList.add('show');
  mini.setAttribute('aria-hidden', 'false');
}

function syncNeuralBadge() {
  if (!current) return;
  const rate = engine.neuralRate || estimateRate(current);
  const band = bandForRate(rate);
  const off = settings.neural === 'off';
  document.body.classList.toggle('neural-off', off);
  $('#p-neural').textContent = off
    ? 'Neural effect off'
    : `${BAND_SYMBOL[band]} ${band} · ${rate.toFixed(rate < 4 ? 2 : 1)} Hz · ${settings.neural}`;
}

function estimateRate(r: Recipe) {
  // Mirrors syncedNeuralRate without importing engine internals for UI before first play.
  const target = r.neural.rate ?? { delta: 2, theta: 6, alpha: 10, beta: 16, gamma: 40 }[r.neural.band];
  const beat = r.tempo / 60;
  return target < beat ? beat / Math.max(1, Math.round(beat / target)) : beat * Math.max(1, Math.round(target / beat));
}

function syncPlaying() {
  const p = engine.playing;
  document.body.classList.toggle('playing', p);
  $('#play-btn').setAttribute('aria-label', p ? 'Pause' : 'Play');
  if (current) document.title = `${p ? '▶ ' : ''}${current.title} · openfm`;
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = p ? 'playing' : 'paused';
  $$('.mood').forEach((el) => el.classList.toggle('playing', !!current && el.dataset.mood === current.mood && p));
}

async function startPlayback() {
  const btn = $('#play-btn');
  btn.classList.add('loading');
  try {
    await engine.play();
  } catch (e) {
    toast(`Audio couldn't start: ${(e as Error).message}`);
  } finally {
    btn.classList.remove('loading');
  }
  syncNeuralBadge();
}

/** Switch to a recipe (crossfading if something is playing) and start playback. */
async function playRecipe(recipe: Recipe, opts: { custom?: boolean; open?: boolean; pushHistory?: boolean; autoplay?: boolean; crossfade?: number } = {}) {
  const { custom = false, open = true, pushHistory = true, autoplay = true, crossfade = 4 } = opts;
  current = recipe;
  isCustom = custom;
  if (pushHistory) {
    trackHistory.splice(historyIdx + 1);
    trackHistory.push({ recipe, custom });
    if (trackHistory.length > 30) trackHistory.shift();
    historyIdx = trackHistory.length - 1;
  }
  applyTheme(recipe.mood);
  await engine.load(recipe, { crossfade });
  syncNowPlaying();
  if (open) openPlayer();
  if (autoplay && !engine.playing) await startPlayback();
  syncNowPlaying();
  syncPlaying();
}

function playMood(mood: Mood) {
  settings.lastMood = mood;
  persist();
  const genre = settings.preferredGenre !== 'auto' ? settings.preferredGenre : settings.genreByMood[mood] ?? MOOD_INFO[mood].defaultGenre;
  void playRecipe(generateRecipe(mood, genre, randomSeed()));
}

/** "Neon Rain" → "Neon Rain II" → "Neon Rain III"… for variations of a custom track. */
function variationTitle(title: string) {
  const numerals = ['II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
  const m = title.match(/^(.*) (II|III|IV|V|VI|VII|VIII|IX|X)$/);
  const baseTitle = m ? m[1] : title;
  const i = m ? numerals.indexOf(m[2]) + 1 : 0;
  return i < numerals.length ? `${baseTitle} ${numerals[i]}` : baseTitle;
}

function nextTrack({ auto = false }: { auto?: boolean } = {}) {
  if (!current) return;
  const crossfade = auto ? ADVANCE_CROSSFADE : 4;
  if (!auto && historyIdx < trackHistory.length - 1) {
    historyIdx++;
    const h = trackHistory[historyIdx];
    void playRecipe(h.recipe, { custom: h.custom, open: false, pushHistory: false });
    return;
  }
  if (isCustom) {
    // Same recipe, new seed: a fresh take that keeps the custom sound.
    void playRecipe({ ...current, seed: randomSeed(), title: variationTitle(current.title) }, { custom: true, open: false, crossfade });
    if (!auto) toast('New variation');
  } else {
    void playRecipe(generateRecipe(current.mood, current.genre, randomSeed()), { open: false, crossfade });
  }
}

function prevTrack() {
  if (historyIdx > 0) {
    historyIdx--;
    const h = trackHistory[historyIdx];
    void playRecipe(h.recipe, { custom: h.custom, open: false, pushHistory: false });
  } else toast('No previous track');
}

async function togglePlay() {
  if (!current) {
    playMood(settings.lastMood ?? 'focus');
    return;
  }
  if (engine.playing) await engine.pause();
  else await startPlayback();
  syncPlaying();
}

function saveCurrent(source: 'saved' | 'created' = 'saved', quiet = false) {
  if (!current) return;
  const id = recipeId(current);
  const existing = library.findIndex((i) => i.id === id);
  if (existing >= 0 && source === 'saved' && !quiet) {
    library.splice(existing, 1);
    toast('Removed from your tracks');
  } else if (existing < 0) {
    library.unshift({ id, savedAt: Date.now(), source, recipe: current });
    if (!quiet) toast('Saved to your tracks');
  }
  saveLibrary(library);
  syncNowPlaying();
}

function shareLink(r: Recipe) {
  const url = new URL(location.href);
  url.hash = `r=${encodeShare(r)}`;
  return url.toString();
}

// --------------------------------------------------------------- progress --
const SECTION_LABEL: Record<string, string> = { intro: 'Intro', groove: 'Groove', lift: 'Lift', break: 'Breakdown', build: 'Build', peak: 'Peak', outro: 'Outro' };

function syncProgress() {
  const p = engine.progress;
  const bar = $('#progress');
  if (!p || !current) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const frac = p.looping ? 0 : Math.min(1, p.elapsed / p.duration);
  $('#prog-fill').style.width = `${(frac * 100).toFixed(2)}%`;
  $('#m-prog').style.width = `${(frac * 100).toFixed(2)}%`;
  $('#prog-elapsed').textContent = fmtTime(p.elapsed * 1000);
  $('#prog-total').textContent = p.looping ? '∞' : fmtTime(p.duration * 1000);
  $('#prog-section').textContent = SECTION_LABEL[p.section] ?? '';
  bar.classList.toggle('looping', p.looping);
}
setInterval(syncProgress, 500);

// ------------------------------------------------------------------ timer --
const TIMER_OPTIONS = [0, 15, 25, 45, 60, 90, 120, 240];

function renderTimerOptions() {
  $('#timer-options').innerHTML = TIMER_OPTIONS.map((m) => `<button role="radio" data-min="${m}" aria-checked="${settings.timerMinutes === m}">${m === 0 ? '∞' : m >= 60 && m % 60 === 0 ? `${m / 60}h` : m}<small>${m === 0 ? 'Infinite' : m === 25 ? 'Pomodoro' : m >= 60 && m % 60 === 0 ? (m === 60 ? 'hour' : 'hours') : 'min'}</small></button>`).join('');
}

function setTimer(min: number) {
  settings.timerMinutes = min;
  persist();
  timerRemaining = min * 60_000;
  timerEndingFade = false;
  syncTimer();
}

function syncTimer() {
  const label = settings.timerMinutes ? fmtTime(timerRemaining) : '∞';
  $('#timer-label').textContent = label;
  $('#timer-btn').classList.toggle('on', settings.timerMinutes > 0);
  $('#m-timer').textContent = settings.timerMinutes ? label : '';
}

let lastTick = performance.now();
setInterval(() => {
  const now = performance.now();
  const dt = now - lastTick;
  lastTick = now;
  if (!settings.timerMinutes || !engine.playing) return;
  timerRemaining -= dt;
  if (timerRemaining <= 10_000 && !timerEndingFade) {
    timerEndingFade = true;
  }
  if (timerRemaining <= 0) {
    timerRemaining = settings.timerMinutes * 60_000;
    timerEndingFade = false;
    void engine.pause(8).then(() => syncPlaying());
    setTimeout(() => engine.chime(), 200);
    toast('Session complete. Nice work.', 5000);
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
      new Notification('openfm', { body: 'Session complete.', icon: './icon.svg' });
    }
  }
  syncTimer();
}, 250);

// ----------------------------------------------------------- media session --
function updateMediaSession() {
  if (!('mediaSession' in navigator) || !current) return;
  const m = MOOD_INFO[current.mood];
  navigator.mediaSession.metadata = new MediaMetadata({
    title: current.title,
    artist: `openfm · ${m.label}`,
    album: GENRE_LABEL[current.genre],
    artwork: [{ src: new URL('./icon-512.png', location.href).toString(), sizes: '512x512', type: 'image/png' }],
  });
}

if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  const safe = (action: MediaSessionAction, fn: () => void) => {
    try { ms.setActionHandler(action, fn); } catch { /* unsupported */ }
  };
  safe('play', () => void startPlayback().then(syncPlaying));
  safe('pause', () => void engine.pause().then(syncPlaying));
  safe('nexttrack', nextTrack);
  safe('previoustrack', prevTrack);
}

// ---------------------------------------------------------------- dialogs --
function openDialog(id: string) {
  const d = $<HTMLDialogElement>(id);
  if (!d.open) d.showModal();
}

function selectTab(name: string) {
  $$('#create-dialog [role=tab]').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
  $$('#create-dialog .tab-panel').forEach((p) => (p.hidden = p.dataset.panel !== name));
}

function openCreate(tab = 'describe') {
  selectTab(tab);
  syncCreateState();
  openDialog('#create-dialog');
  setTimeout(() => (tab === 'paste' ? $('#paste') : $('#vibe')).focus(), 50);
}

function syncCreateState() {
  const hasKey = !!settings.apiKey;
  $('#gen-claude').toggleAttribute('disabled', false);
  $('#create-dialog').classList.toggle('keyed', hasKey);
  $('#gen-hint').innerHTML = hasKey
    ? `Uses your API key with <code>${esc(settings.model)}</code>. A track costs roughly a cent.`
    : `Have an Anthropic API key? Add it in <a href="#" data-goto="settings">Settings</a> to generate here in one click.`;
}

const EXAMPLES = [
  'Late-night coding in a rainy neon city',
  'Sunday morning reading with coffee',
  'Deep space station, slow and vast',
  'Fall asleep on a night train',
  'Upbeat Berlin techno for a sprint',
  'Forest cabin fire, calm and warm',
];

function promptForVibe(vibe: string) {
  return `${promptText}\n\n---\n\nVibe: ${vibe.trim() || '(ask me for a vibe)'}`;
}

async function generateFromVibe() {
  const vibe = $<HTMLTextAreaElement>('#vibe').value.trim();
  const err = $('#gen-error');
  err.textContent = '';
  if (!vibe) {
    err.textContent = 'Describe the vibe first.';
    $('#vibe').focus();
    return;
  }
  if (!settings.apiKey) {
    $<HTMLDialogElement>('#create-dialog').close();
    openDialog('#settings-dialog');
    setTimeout(() => $('#api-key').focus(), 50);
    toast('Add your Anthropic API key to generate in-app');
    return;
  }
  const btn = $('#gen-claude');
  const label = $('#gen-claude span');
  btn.classList.add('loading');
  label.textContent = 'Composing…';
  try {
    const { generateWithClaude } = await import('./ai/claude');
    const { recipe, warnings } = await generateWithClaude(settings.apiKey, vibe, settings.model);
    $<HTMLDialogElement>('#create-dialog').close();
    await playRecipe(recipe, { custom: true });
    saveCurrent('created', true);
    toast(warnings.length ? `“${recipe.title}” (adjusted ${warnings.length} field${warnings.length > 1 ? 's' : ''})` : `Now playing “${recipe.title}”`);
  } catch (e) {
    err.textContent = (e as Error).message;
  } finally {
    btn.classList.remove('loading');
    label.textContent = 'Generate with Claude';
  }
}

async function playPasted() {
  const err = $('#paste-error');
  err.textContent = '';
  try {
    const { recipe, warnings } = parseRecipeText($<HTMLTextAreaElement>('#paste').value);
    $<HTMLDialogElement>('#create-dialog').close();
    await playRecipe(recipe, { custom: true });
    saveCurrent('created', true);
    $<HTMLTextAreaElement>('#paste').value = '';
    if (warnings.length) toast(`Loaded, with ${warnings.length} field${warnings.length > 1 ? 's' : ''} adjusted to valid values`, 4000);
    else toast(`Now playing “${recipe.title}”`);
  } catch (e) {
    err.textContent = (e as Error).message;
  }
}

function openRecipe() {
  if (!current) return;
  $<HTMLTextAreaElement>('#recipe-json').value = JSON.stringify(current, null, 2);
  $('#recipe-error').textContent = '';
  openDialog('#recipe-dialog');
}

function openSettings() {
  $<HTMLInputElement>('#api-key').value = settings.apiKey;
  $<HTMLInputElement>('#model').value = settings.model;
  openDialog('#settings-dialog');
}

// ----------------------------------------------------------------- events --
document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  const goto = target.closest<HTMLElement>('[data-goto]');
  if (goto) {
    e.preventDefault();
    if (goto.dataset.goto === 'settings') {
      $<HTMLDialogElement>('#create-dialog').close();
      openSettings();
    } else selectTab(goto.dataset.goto!);
    return;
  }

  const moodEl = target.closest<HTMLElement>('.mood');
  if (moodEl) {
    const mood = moodEl.dataset.mood as Mood;
    if (current?.mood === mood && engine.playing && !isCustom) openPlayer();
    else playMood(mood);
    return;
  }

  const trackEl = target.closest<HTMLElement>('.track');
  if (trackEl) {
    const item = library.find((i) => i.id === trackEl.dataset.id);
    const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (!item) return;
    if (act === 'delete') {
      library = library.filter((i) => i !== item);
      saveLibrary(library);
      renderLibrary();
      if (current) syncNowPlaying();
      toast('Removed');
    } else if (act === 'share') void copy(shareLink(item.recipe), 'Share link copied');
    else void playRecipe(item.recipe, { custom: item.source === 'created' || !isGeneratedLike(item.recipe) });
    return;
  }

  const genreEl = target.closest<HTMLElement>('#genres [data-genre]');
  if (genreEl && current) {
    const genre = genreEl.dataset.genre as Genre;
    settings.genreByMood[current.mood] = genre;
    persist();
    void playRecipe(generateRecipe(current.mood, genre, randomSeed()), { open: false });
    return;
  }

  const levelEl = target.closest<HTMLElement>('[data-level]');
  if (levelEl) {
    settings.neural = levelEl.dataset.level as NeuralLevel;
    persist();
    engine.setNeuralLevel(settings.neural);
    syncNeural();
    return;
  }

  const minEl = target.closest<HTMLElement>('[data-min]');
  if (minEl) {
    setTimer(Number(minEl.dataset.min));
    renderTimerOptions();
    $<HTMLDialogElement>('#timer-dialog').close();
    if (settings.timerMinutes) toast(`Timer set for ${settings.timerMinutes} minutes`);
    if ('Notification' in window && Notification.permission === 'default' && settings.timerMinutes) void Notification.requestPermission();
    return;
  }

  const tab = target.closest<HTMLElement>('[role=tab]');
  if (tab?.dataset.tab) {
    selectTab(tab.dataset.tab);
    return;
  }

  const ex = target.closest<HTMLElement>('[data-example]');
  if (ex) {
    $<HTMLTextAreaElement>('#vibe').value = ex.dataset.example!;
    return;
  }

  const actionEl = target.closest<HTMLElement>('[data-action]');
  if (!actionEl) return;
  const action = actionEl.dataset.action;
  if (actionEl.tagName === 'A') e.preventDefault();
  switch (action) {
    case 'home': closePlayer(); window.scrollTo({ top: 0, behavior: 'smooth' }); break;
    case 'create': openCreate(); break;
    case 'settings': openSettings(); break;
    case 'minimize': closePlayer(); break;
    case 'expand': openPlayer(); break;
    case 'toggle': void togglePlay(); break;
    case 'next': nextTrack(); break;
    case 'style': {
      settings.preferredGenre = actionEl.dataset.genre as Genre | 'auto';
      persist();
      renderStyles();
      break;
    }
    case 'prev': prevTrack(); break;
    case 'save': saveCurrent('saved'); break;
    case 'share': if (current) void copy(shareLink(current), 'Share link copied'); break;
    case 'recipe': openRecipe(); break;
    case 'timer': renderTimerOptions(); openDialog('#timer-dialog'); break;
    case 'explain-neural': openDialog('#neural-dialog'); break;
  }
});

/** Library items saved from a mood preset replay as presets (genre chips stay active). */
function isGeneratedLike(r: Recipe) {
  const g = generateRecipe(r.mood, r.genre, r.seed);
  return recipeId(g) === recipeId(r);
}

function syncNeural() {
  $$('#neural [data-level]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.level === settings.neural)));
  syncNeuralBadge();
}

const vol = $<HTMLInputElement>('#volume');
const syncVol = () => vol.style.setProperty('--fill', `${Number(vol.value) * 100}%`);
vol.value = String(settings.volume);
syncVol();
vol.addEventListener('input', () => {
  settings.volume = Number(vol.value);
  engine.setVolume(settings.volume);
  syncVol();
  persist();
});

const autoAdv = $<HTMLInputElement>('#autoadvance');
autoAdv.checked = settings.autoAdvance;
autoAdv.addEventListener('change', () => {
  settings.autoAdvance = autoAdv.checked;
  engine.setAutoAdvance(settings.autoAdvance);
  persist();
  syncProgress();
  toast(settings.autoAdvance ? 'Tracks end after 6–8 min and the next one fades in' : 'This track will keep playing');
});

const binaural = $<HTMLInputElement>('#binaural');
binaural.checked = settings.binaural;
binaural.addEventListener('change', () => {
  settings.binaural = binaural.checked;
  engine.setBinaural(settings.binaural);
engine.setAutoAdvance(settings.autoAdvance);
  persist();
  if (settings.binaural) toast('Binaural beat on: use headphones');
});

$('#gen-claude').addEventListener('click', () => void generateFromVibe());
const copyPrompt = () => void copy(promptForVibe($<HTMLTextAreaElement>('#vibe').value), 'Prompt copied. Paste it into your AI chat');
$('#copy-prompt').addEventListener('click', copyPrompt);
$('#copy-prompt-alt').addEventListener('click', copyPrompt);
$('#vibe').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void generateFromVibe();
});
$('#paste-play').addEventListener('click', () => void playPasted());
$('#paste-clipboard').addEventListener('click', async () => {
  try {
    $<HTMLTextAreaElement>('#paste').value = await navigator.clipboard.readText();
  } catch {
    $('#paste-error').textContent = 'Clipboard access was blocked. Paste with Ctrl/Cmd+V instead.';
  }
});
$('#copy-skill').addEventListener('click', async () => {
  const res = await fetch('./openfm-track-SKILL.md');
  void copy(await res.text(), 'Skill copied');
});

$('#recipe-copy').addEventListener('click', () => void copy($<HTMLTextAreaElement>('#recipe-json').value, 'Recipe copied'));
$('#recipe-apply').addEventListener('click', async () => {
  try {
    const { recipe, warnings } = parseRecipeText($<HTMLTextAreaElement>('#recipe-json').value);
    $<HTMLDialogElement>('#recipe-dialog').close();
    await playRecipe(recipe, { custom: true, open: false });
    if (warnings.length) toast(warnings[0], 4000);
  } catch (e) {
    $('#recipe-error').textContent = (e as Error).message;
  }
});

$('#api-key').addEventListener('change', (e) => {
  settings.apiKey = (e.target as HTMLInputElement).value.trim();
  persist();
  syncCreateState();
  toast(settings.apiKey ? 'API key saved in this browser' : 'API key removed');
});
$('#model').addEventListener('change', (e) => {
  settings.model = (e.target as HTMLInputElement).value.trim() || DEFAULT_SETTINGS.model;
  persist();
});
$('#toggle-key').addEventListener('click', () => {
  const i = $<HTMLInputElement>('#api-key');
  i.type = i.type === 'password' ? 'text' : 'password';
  $('#toggle-key').textContent = i.type === 'password' ? 'Show' : 'Hide';
});
$('#export-lib').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(library.map((i) => i.recipe), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'openfm-tracks.json';
  a.click();
  URL.revokeObjectURL(a.href);
});
$('#import-lib').addEventListener('click', () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const arr = Array.isArray(data) ? data : [data];
      let added = 0;
      for (const raw of arr) {
        const { recipe } = parseRecipeText(JSON.stringify(raw));
        const id = recipeId(recipe);
        if (!library.some((i) => i.id === id)) {
          library.push({ id, savedAt: Date.now(), source: 'created', recipe });
          added++;
        }
      }
      saveLibrary(library);
      renderLibrary();
      toast(`Imported ${added} track${added === 1 ? '' : 's'}`);
    } catch {
      toast("That file isn't an openfm export");
    }
  };
  input.click();
});
$('#reset').addEventListener('click', () => {
  if (!confirm('Delete all saved tracks, settings and your API key from this browser?')) return;
  localStorage.removeItem('openfm.settings.v1');
  localStorage.removeItem('openfm.library.v1');
  location.hash = '';
  location.reload();
});

// Close dialogs when clicking the backdrop.
$$<HTMLDialogElement>('dialog').forEach((d) =>
  d.addEventListener('click', (e) => {
    if (e.target === d) d.close();
  }),
);

document.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (t.matches('input, textarea') || document.querySelector('dialog[open]')) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'Space') {
    e.preventDefault();
    void togglePlay();
  } else if (e.key === 'n' || e.key === 'N') nextTrack();
  else if (e.key === 'Escape') closePlayer();
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    settings.volume = Math.max(0, Math.min(1, settings.volume + (e.key === 'ArrowUp' ? 0.05 : -0.05)));
    vol.value = String(settings.volume);
    syncVol();
    engine.setVolume(settings.volume);
    persist();
  }
});

// ----------------------------------------------------------- share links --
function loadFromHash() {
  const m = location.hash.match(/r=([A-Za-z0-9_-]+)/);
  if (!m) return;
  try {
    const { recipe } = parseRecipeText(location.hash);
    trackHistory.length = 0;
    historyIdx = -1;
    // Browsers block audio until a click, so open paused and let the user press play.
    void playRecipe(recipe, { custom: !isGeneratedLike(recipe), autoplay: false });
    toast('Shared track loaded. Press play');
  } catch (e) {
    toast((e as Error).message);
  }
  window.history.replaceState(null, '', location.pathname + location.search);
}

// ------------------------------------------------------------------- init --
greeting();
renderStyles();
renderMoods();
renderLibrary();
syncNeural();
setTimer(settings.timerMinutes);
$('#examples').innerHTML = EXAMPLES.map((x) => `<button type="button" data-example="${esc(x)}">${esc(x)}</button>`).join('');
applyTheme(settings.lastMood ?? 'focus');
loadFromHash();
window.addEventListener('hashchange', loadFromHash);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('./sw.js').catch(() => {}));
}

// Expose for debugging / automated smoke tests.
Object.assign(window, { openfm: { engine, get current() { return current; }, playMood, playRecipe, renderOffline, generateRecipe, describeForm } });
