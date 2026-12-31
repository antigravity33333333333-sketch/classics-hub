// @ts-check
/**
 * Web-Audio-SoundManager für Hafenspiel (keine externen Audiodateien).
 */

const STORAGE_KEY = "hafenspiel-sound-muted";

export function createSoundManager() {
  /** @type {AudioContext | null} */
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
    gain.gain.linearRampToValueAtTime(vol, now + 0.015);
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
    playMancala() {
      tone(330, 0.07, "triangle", 0.06, 0, 440);
      tone(440, 0.08, "triangle", 0.05, 0.06, 523);
    },
    playSail() {
      tone(280, 0.12, "sine", 0.06, 0, 390);
    },
    playBuild() {
      tone(220, 0.09, "triangle", 0.08, 0, 150);
    },
    playCoin() {
      tone(740, 0.08, "sine", 0.06, 0, 980);
    },
    playReward() {
      tone(523.25, 0.12, "triangle", 0.07, 0);
      tone(659.25, 0.12, "triangle", 0.07, 0.08);
      tone(783.99, 0.18, "sine", 0.08, 0.16);
    },
  };
}
