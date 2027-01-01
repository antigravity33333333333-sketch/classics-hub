// @ts-check
/**
 * Web-Audio-SoundManager für Die Wölfe (keine externen Audiodateien).
 */

const STORAGE_KEY = "woelfe-sound-muted";

export function createSoundManager() {
  let ctx = null;
  let muted = false;
  try {
    muted = globalThis.localStorage?.getItem(STORAGE_KEY) === "1";
  } catch {}

  function ensureContext() {
    if (muted) return null;
    const AudioCtx = globalThis.AudioContext ?? /** @type {any} */ (globalThis).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx) {
      try { ctx = new AudioCtx(); } catch { return null; }
    }
    if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  function tone(freq, dur, type = "sine", vol = 0.06, delay = 0, endFreq) {
    const audio = ensureContext();
    if (!audio) return;
    const now = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  return {
    isMuted: () => muted,
    toggleMute() {
      muted = !muted;
      try { globalThis.localStorage?.setItem(STORAGE_KEY, muted ? "1" : "0"); } catch {}
      return muted;
    },
    playMove() {
      tone(240, 0.08, "triangle", 0.06, 0, 320);
      tone(320, 0.08, "triangle", 0.05, 0.06, 390);
    },
    playDen() {
      tone(210, 0.11, "triangle", 0.08, 0, 150);
    },
    playLair() {
      tone(280, 0.12, "triangle", 0.08, 0, 420);
      tone(420, 0.18, "sine", 0.07, 0.09, 560);
    },
    playHowl() {
      tone(310, 0.22, "sine", 0.07, 0, 520);
      tone(520, 0.26, "sine", 0.05, 0.18, 390);
    },
    playDominate() {
      tone(190, 0.12, "sawtooth", 0.05, 0, 130);
      tone(320, 0.16, "triangle", 0.07, 0.08, 440);
    },
    playHunt() {
      tone(523.25, 0.11, "triangle", 0.07, 0);
      tone(659.25, 0.11, "triangle", 0.07, 0.08);
      tone(783.99, 0.18, "sine", 0.08, 0.16);
    },
    playMoon() {
      tone(392, 0.18, "sine", 0.06, 0);
      tone(493.88, 0.18, "sine", 0.06, 0.12);
      tone(587.33, 0.28, "sine", 0.07, 0.24);
    },
  };
}
