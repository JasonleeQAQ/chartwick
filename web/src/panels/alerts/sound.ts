import { alertPrefs } from './prefs';

type Wave = OscillatorType;
/** One tone: when it starts, its pitch, how long it rings, all in seconds and hertz */
type Tone = [at: number, hz: number, length: number, wave?: Wave, level?: number];

/** Tones made on the spot; `every` is when the next round starts while a sound goes on. */
export const SOUNDS: Record<string, { every: number; tones: Tone[] }> = {
  bell: { every: 1.6, tones: [[0, 1046.5, 1.2], [0, 2093, 0.7, 'sine', 0.35], [0, 3140, 0.35, 'sine', 0.15]] },
  chime: { every: 1.5, tones: [[0, 783.99, 0.5], [0.16, 987.77, 0.5], [0.32, 1318.5, 0.9]] },
  ping: { every: 0.9, tones: [[0, 1760, 0.25]] },
  double: { every: 1, tones: [[0, 880, 0.12, 'triangle'], [0.18, 880, 0.16, 'triangle']] },
  rise: { every: 1.2, tones: [[0, 523.25, 0.14, 'triangle'], [0.13, 659.25, 0.14, 'triangle'], [0.26, 783.99, 0.14, 'triangle'], [0.39, 1046.5, 0.35, 'triangle']] },
  fall: { every: 1.2, tones: [[0, 1046.5, 0.14, 'triangle'], [0.13, 783.99, 0.14, 'triangle'], [0.26, 523.25, 0.4, 'triangle']] },
  siren: { every: 0.8, tones: [[0, 740, 0.35, 'square', 0.35], [0.4, 988, 0.35, 'square', 0.35]] },
};

/** When each round of a sound starts: once for 0 seconds, else as often as fits. */
export function rounds(id: string, seconds: number): number[] {
  const { every } = SOUNDS[id] ?? SOUNDS.bell;
  const n = Math.max(1, Math.ceil(Math.min(seconds, 60) / every));
  return Array.from({ length: n }, (_, i) => i * every);
}

let ctx: AudioContext | null = null;
let playing: GainNode | null = null;
let timer = 0;

/** Browsers allow sound only after the user has touched the page: the first touch readies it. */
export function unlockSound(): () => void {
  const go = (): void => {
    ctx ??= new AudioContext();
    void ctx.resume().then(off, () => undefined);
  };
  const off = (): void => {
    window.removeEventListener('pointerdown', go, true);
    window.removeEventListener('keydown', go, true);
  };
  if (typeof AudioContext === 'undefined') return () => undefined;
  window.addEventListener('pointerdown', go, true);
  window.addEventListener('keydown', go, true);
  return off;
}

export function stopSound(): void {
  window.clearTimeout(timer);
  playing?.disconnect();
  playing = null;
}

/** Plays a sound at the volume of the settings; false when it cannot be heard. */
export function playSound(id: string, seconds = 0, force = false): boolean {
  const { volume, mute } = alertPrefs.settings();
  if ((mute && !force) || volume <= 0 || typeof AudioContext === 'undefined') return false;
  ctx ??= new AudioContext();
  if (ctx.state !== 'running') {
    void ctx.resume();
    if (!force) return false;
  }
  stopSound();
  const out = ctx.createGain();
  out.gain.value = (volume / 100) ** 2 * 0.6;
  out.connect(ctx.destination);
  const start = ctx.currentTime + 0.02;
  const sound = SOUNDS[id] ?? SOUNDS.bell;
  let end = 0;
  for (const at of rounds(id, seconds)) {
    for (const [delay, hz, length, wave = 'sine', level = 1] of sound.tones) {
      const t = start + at + delay;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = wave;
      osc.frequency.value = hz;
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(level, t + 0.008);
      env.gain.exponentialRampToValueAtTime(0.001, t + length);
      osc.connect(env).connect(out);
      osc.start(t);
      osc.stop(t + length + 0.02);
      end = Math.max(end, at + delay + length);
    }
  }
  playing = out;
  timer = window.setTimeout(stopSound, (end + 0.2) * 1000);
  return true;
}

/** Of several open tabs only one plays the sound of an event. */
export function playOnce(key: string, id: string, seconds: number): void {
  const play = (): void => void playSound(id, seconds);
  if (!navigator.locks) return play();
  void navigator.locks.request(`chartwick.sound.${key}`, { ifAvailable: true }, (lock) => {
    if (!lock) return;
    play();
    return new Promise<void>((done) => setTimeout(done, 5000));
  });
}
