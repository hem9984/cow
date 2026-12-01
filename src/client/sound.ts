// Procedural sound effects (WebAudio). All sounds are synthesised at runtime —
// no external audio assets. Played only for effects the player is allowed to see.

import { settings } from './ui/common';

let ctx: AudioContext | null = null;
let noise: AudioBuffer | null = null;
const lastPlayed = new Map<string, number>();

function audio(): AudioContext | null {
  if (!settings.sound) return null;
  if (!ctx) {
    const AC = (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) as typeof AudioContext | undefined;
    if (!AC) return null;
    try {
      ctx = new AC();
    } catch {
      return null;
    }
  }
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  if (!noise) {
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return ctx;
}

/** Unlock audio on the first user gesture (mobile browsers require it). */
export function unlockAudio(): void {
  audio();
}

function burst(c: AudioContext, opts: { dur: number; freq: number; q?: number; gain: number; type?: BiquadFilterType; delay?: number }): void {
  const src = c.createBufferSource();
  src.buffer = noise!;
  const f = c.createBiquadFilter();
  f.type = opts.type ?? 'lowpass';
  f.frequency.value = opts.freq;
  f.Q.value = opts.q ?? 0.7;
  const g = c.createGain();
  const t = c.currentTime + (opts.delay ?? 0);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(opts.gain * settings.volume, t + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, t + opts.dur);
  src.connect(f).connect(g).connect(c.destination);
  src.start(t, Math.random() * 0.5, opts.dur + 0.05);
}

export type SoundKind = 'gun' | 'artillery' | 'flak' | 'explosion' | 'plane' | 'ui';

/** Play a sound; `near` (0..1) scales loudness by distance from the camera. */
export function play(kind: SoundKind, near = 1): void {
  const c = audio();
  if (!c || near <= 0.05) return;
  const now = performance.now();
  const gap = kind === 'gun' ? 120 : kind === 'flak' ? 150 : 250;
  if (now - (lastPlayed.get(kind) ?? 0) < gap) return;
  lastPlayed.set(kind, now);
  const v = Math.min(1, near);
  switch (kind) {
    case 'gun':
      for (let i = 0; i < 3; i++) burst(c, { dur: 0.07, freq: 2400, gain: 0.25 * v, type: 'bandpass', q: 1.2, delay: i * 0.06 });
      break;
    case 'artillery':
      burst(c, { dur: 0.6, freq: 260, gain: 0.7 * v });
      break;
    case 'flak':
      burst(c, { dur: 0.18, freq: 1200, gain: 0.35 * v, type: 'bandpass', q: 0.8 });
      burst(c, { dur: 0.18, freq: 900, gain: 0.25 * v, type: 'bandpass', q: 0.8, delay: 0.12 });
      break;
    case 'explosion':
      burst(c, { dur: 1.1, freq: 160, gain: 0.9 * v });
      break;
    case 'plane': {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(90, c.currentTime);
      o.frequency.linearRampToValueAtTime(140, c.currentTime + 0.8);
      g.gain.setValueAtTime(0.0001, c.currentTime);
      g.gain.linearRampToValueAtTime(0.06 * v * settings.volume, c.currentTime + 0.3);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 1);
      o.connect(g).connect(c.destination);
      o.start();
      o.stop(c.currentTime + 1.05);
      break;
    }
    case 'ui': {
      const o = c.createOscillator();
      const g = c.createGain();
      o.frequency.value = 660;
      g.gain.setValueAtTime(0.05 * settings.volume, c.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.08);
      o.connect(g).connect(c.destination);
      o.start();
      o.stop(c.currentTime + 0.1);
      break;
    }
  }
}
