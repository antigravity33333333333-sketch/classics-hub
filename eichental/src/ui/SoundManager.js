// @ts-check
/**
 * Leichtgewichtiger Web-Audio-SoundManager für Eichental (keine externen Audiodateien).
 */

const STORAGE_KEY = "eichental-sound-muted";

function readMuted() {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

/** @param {boolean} val */
function saveMuted(val) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, val ? "1" : "0");
  } catch {
    // ignorieren
  }
}

export function createSoundManager() {
  /** @type {AudioContext | null} */
  let ctx = null;
  let muted = readMuted();

  function ensureContext() {
    if (muted) return null;
    const AudioCtx = globalThis.AudioContext ?? /** @type {any} */ (globalThis).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx) {
      try {
        ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  /**
   * @param {number} freq
   * @param {number} dur
   * @param {OscillatorType} [type]
   * @param {number} [vol]
   * @param {number} [delay]
   * @param {number} [endFreq]
   */
  function tone(freq, dur, type = "sine", vol = 0.07, delay = 0, endFreq) {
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
      saveMuted(muted);
      return muted;
    },
    playWorker() {
      tone(310, 0.08, "triangle", 0.07, 0, 220);
    },
    playCard() {
      tone(440, 0.09, "triangle", 0.07, 0, 560);
    },
    playEvent() {
      tone(523.25, 0.14, "triangle", 0.08, 0);
      tone(659.25, 0.14, "triangle", 0.08, 0.08);
      tone(783.99, 0.22, "sine", 0.09, 0.16);
    },
    playSeason() {
      tone(392, 0.14, "sine", 0.07, 0);
      tone(493.88, 0.16, "sine", 0.07, 0.09);
      tone(587.33, 0.24, "triangle", 0.08, 0.18);
    },
    playGameEnd() {
      tone(523.25, 0.16, "triangle", 0.08, 0);
      tone(659.25, 0.16, "triangle", 0.08, 0.1);
      tone(783.99, 0.18, "triangle", 0.08, 0.2);
      tone(1046.5, 0.36, "sine", 0.09, 0.3);
    },
  };
}
