// SoundManager — dezente Web-Audio-Soundeffekte für Puerto Rico 1897.
export class SoundManager {
  constructor() {
    this.enabled = true;
    this.ctx = null;
  }
  _ensure() {
    if (!this.enabled) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }
  toggle() {
    this.enabled = !this.enabled;
    return this.enabled;
  }
  tone(freq, dur = 0.08, type = 'sine', vol = 0.06, delay = 0) {
    const ctx = this._ensure();
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(vol, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }
  click() { this.tone(520, 0.05, 'triangle', 0.05); }
  role() { this.tone(392, 0.09, 'triangle', 0.06); this.tone(523, 0.12, 'triangle', 0.05, 0.06); }
  coin() { this.tone(988, 0.07, 'sine', 0.05); this.tone(1319, 0.11, 'sine', 0.04, 0.05); }
  build() { this.tone(196, 0.08, 'square', 0.04); this.tone(262, 0.11, 'triangle', 0.05, 0.06); }
  ship() { this.tone(294, 0.12, 'sine', 0.06); this.tone(392, 0.16, 'sine', 0.05, 0.08); this.tone(494, 0.18, 'sine', 0.04, 0.16); }
  error() { this.tone(160, 0.14, 'sawtooth', 0.04); }
  win() {
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.22, 'triangle', 0.06, i * 0.09));
  }
}
