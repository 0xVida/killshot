import type { Vec3, WeaponId } from '../shared/types';

export type FootstepSurface =
  | 'grass'
  | 'concrete'
  | 'gravel'
  | 'wood'
  | 'stairs'
  | 'dirt'
  | 'metal'
  | 'stone';

const FOOTSTEP_FILES: Record<FootstepSurface, string[]> = {
  concrete: [1, 2, 3, 4, 5].map((i) => `/assets/audio/footsteps/Footstep Concrete ${i}.ogg`),
  dirt: [1, 2, 3, 4, 5].map((i) => `/assets/audio/footsteps/Footstep Dirt ${i}.ogg`),
  grass: [1, 2, 3, 4, 5, 6].map((i) => `/assets/audio/footsteps/Footstep Grass ${i}.ogg`),
  gravel: [1, 2, 3, 4, 5].map((i) => `/assets/audio/footsteps/Footstep Gravel ${i}.ogg`),
  metal: [1, 2, 3, 4, 5].map((i) => `/assets/audio/footsteps/Foodstep Metal ${i}.ogg`),
  stairs: [1, 2, 3, 4, 5].map((i) => `/assets/audio/footsteps/Footstep Stairs ${i}.ogg`),
  stone: [1, 2, 3, 4].map((i) => `/assets/audio/footsteps/Footstep Stone ${i}.ogg`),
  wood: [1, 2, 3, 4, 5].map((i) => `/assets/audio/footsteps/Footstep Wood ${i}.ogg`),
};

const WEAPON_FILES = {
  arShot: '/assets/audio/weapons/ar.mp3',
  magReload: '/assets/audio/weapons/308 Magazine Full MP3.mp3',
  sniperShot: '/assets/audio/weapons/sniper.mp3',
  sniperHeadshot: '/assets/audio/weapons/sniper-headshot.mp3',
  boltCycle: '/assets/audio/weapons/308 Bolt Cycle MP3.mp3',
} as const;

class SoundFX {
  private ctx: AudioContext | null = null;
  private loadingStarted = false;
  private sampleCache = new Map<string, AudioBuffer>();
  private lastStepIdx: Partial<Record<FootstepSurface, number>> = {};
  private activeReloadNodes: AudioBufferSourceNode[] = [];

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx?.state === 'suspended') {
      void this.ctx.resume();
    }
    if (this.ctx && !this.loadingStarted) {
      this.loadingStarted = true;
      void this.preloadSamples(this.ctx);
    }
    return this.ctx;
  }

  private async loadSample(ctx: AudioContext, url: string) {
    try {
      const res = await fetch(encodeURI(url));
      if (!res.ok) return;
      const arr = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr);
      this.sampleCache.set(url, decoded);
    } catch {
    }
  }

  private async preloadSamples(ctx: AudioContext) {
    const urls: string[] = [
      ...Object.values(WEAPON_FILES),
      ...Object.values(FOOTSTEP_FILES).flat(),
    ];
    await Promise.all(urls.map((u) => this.loadSample(ctx, u)));
  }

  private playUrl(
    ctx: AudioContext,
    url: string,
    volume: number,
    rate = 1,
    rateJitter = 0,
    delaySec = 0,
  ): AudioBufferSourceNode | null {
    const buf = this.sampleCache.get(url);
    if (!buf) return null;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate + (rateJitter > 0 ? (Math.random() - 0.5) * 2 * rateJitter : 0);
    const gain = ctx.createGain();
    gain.gain.value = volume;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start(ctx.currentTime + delaySec);
    return src;
  }

  public playShot(weapon: WeaponId) {
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (weapon === 'sniper') {
      this.playUrl(ctx, WEAPON_FILES.sniperShot, 0.56, 1, 0.02);
    } else {
      this.playUrl(ctx, WEAPON_FILES.arShot, 0.44, 1, 0.03);
    }
  }

  public playSniperHeadshot() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.playUrl(ctx, WEAPON_FILES.sniperHeadshot, 0.52, 1, 0.01);
  }

  public playSpatialShot(weapon: WeaponId, sourcePos: Vec3, listenerPos: Vec3, listenerYaw: number) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const dx = sourcePos.x - listenerPos.x;
    const dy = sourcePos.y - listenerPos.y;
    const dz = sourcePos.z - listenerPos.z;
    const dist = Math.hypot(dx, dy, dz);
    const maxDist = weapon === 'sniper' ? 75 : 58;
    if (dist > maxDist || dist < 0.3) return;

    const url = weapon === 'sniper' ? WEAPON_FILES.sniperShot : WEAPON_FILES.arShot;
    const buf = this.sampleCache.get(url);
    if (!buf) return;

    const dotRight = dx * Math.cos(listenerYaw) - dz * Math.sin(listenerYaw);
    const pan = Math.max(-1, Math.min(1, dotRight / Math.max(dist, 2.0)));
    const falloff = Math.pow(Math.max(0, 1 - dist / maxDist), 1.35);
    const vol = (weapon === 'sniper' ? 0.52 : 0.38) * falloff;
    if (vol < 0.015) return;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 0.96 + Math.random() * 0.08;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = Math.max(1100, 9500 * (1 - (dist / maxDist) * 0.78));

    const gain = ctx.createGain();
    gain.gain.value = vol;

    src.connect(filter);
    filter.connect(gain);

    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      gain.connect(panner);
      panner.connect(ctx.destination);
    } else {
      gain.connect(ctx.destination);
    }
    src.start(ctx.currentTime);
  }

  public stopReload() {
    for (const n of this.activeReloadNodes) {
      try {
        n.stop();
      } catch {
      }
    }
    this.activeReloadNodes = [];
  }

  public playReload(weapon: WeaponId = 'ar', reloadMs = 1850) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.stopReload();

    const durSec = Math.max(0.8, reloadMs / 1000);
    const magBuf = this.sampleCache.get(WEAPON_FILES.magReload);
    const magRate = magBuf ? Math.max(0.85, Math.min(1.45, magBuf.duration / (durSec * 0.85))) : 1.15;
    const magNode = this.playUrl(ctx, WEAPON_FILES.magReload, 0.36, magRate, 0.01, 0.02);
    if (magNode) this.activeReloadNodes.push(magNode);

    const boltDelay = weapon === 'sniper' ? durSec * 0.62 : durSec * 0.72;
    const boltRate = weapon === 'sniper' ? 1.1 : 1.38;
    const boltNode = this.playUrl(ctx, WEAPON_FILES.boltCycle, weapon === 'sniper' ? 0.34 : 0.24, boltRate, 0.02, boltDelay);
    if (boltNode) this.activeReloadNodes.push(boltNode);
  }

  private pickStepUrl(surface: FootstepSurface): string | null {
    const list = FOOTSTEP_FILES[surface] || FOOTSTEP_FILES.grass;
    if (list.length === 0) return null;
    const prev = this.lastStepIdx[surface] ?? -1;
    let idx = Math.floor(Math.random() * list.length);
    if (list.length > 1 && idx === prev) {
      idx = (idx + 1) % list.length;
    }
    this.lastStepIdx[surface] = idx;
    return list[idx];
  }

  public playFootstep(surface: FootstepSurface, volume = 0.26) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const url = this.pickStepUrl(surface);
    if (!url) return;
    this.playUrl(ctx, url, volume, 1, 0.06);
  }

  public playSpatialFootstep(surface: FootstepSurface, sourcePos: Vec3, listenerPos: Vec3, listenerYaw: number) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const dx = sourcePos.x - listenerPos.x;
    const dy = sourcePos.y - listenerPos.y;
    const dz = sourcePos.z - listenerPos.z;
    const dist = Math.hypot(dx, dy, dz);
    const maxDist = 26;
    if (dist > maxDist || dist < 0.2) return;

    const url = this.pickStepUrl(surface);
    if (!url) return;
    const buf = this.sampleCache.get(url);
    if (!buf) return;

    const dotRight = dx * Math.cos(listenerYaw) - dz * Math.sin(listenerYaw);
    const dotFwd = -dx * Math.sin(listenerYaw) - dz * Math.cos(listenerYaw);
    const pan = Math.max(-1, Math.min(1, dotRight / Math.max(dist, 1.4)));

    const falloff = Math.pow(Math.max(0, 1 - dist / maxDist), 1.65);
    const vol = 0.34 * falloff;
    if (vol < 0.01) return;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = 0.96 + Math.random() * 0.1;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    const baseCutoff = dotFwd < 0 ? 2200 : 6200;
    filter.frequency.value = Math.max(700, baseCutoff * (1 - (dist / maxDist) * 0.65));

    const gain = ctx.createGain();
    gain.gain.value = vol;

    src.connect(filter);
    filter.connect(gain);

    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      gain.connect(panner);
      panner.connect(ctx.destination);
    } else {
      gain.connect(ctx.destination);
    }
    src.start(ctx.currentTime);
  }

  public playHitmarker(killed: boolean, headshot = false) {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(headshot ? 1650 : killed ? 1200 : 880, now);
    osc.frequency.exponentialRampToValueAtTime(killed ? 1900 : 620, now + 0.05);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.065);
  }

  public playDamage() {
    const ctx = this.ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.12);
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  }
}

export const soundFX = new SoundFX();
