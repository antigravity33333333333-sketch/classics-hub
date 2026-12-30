// @ts-check
/**
 * Stufe 4B+5: ResNet-MLP Value-Netzwerk in reinem Vanilla JavaScript (0 Abhängigkeiten).
 *
 * Architektur:
 *   V_θ(s) = (w_lin · ψ(s)) + (w2 · tanh(W1 · ψ_norm(s) + b1) + b2)
 *
 * Warum diese ResNet-Architektur (Linear Skip-Connection + 24 tanh-Neuronen)?
 * 1. Die Skip-Connection w_lin startet direkt mit den bewährten 50-Punkte-Gewichten aus v5 ->
 *    sofort stark ab Generation 0, kein Kaltstart-Problem!
 * 2. Die 24 versteckten tanh-Neuronen lernen gezielt die nicht-linearen Kombinationen obendrauf
 *    (z. B. "volle Stadt + Schloss + gewöhnliche Bauwerke", "Herbst + Besuchsort + Handkarten",
 *    "knapper Kiesel + Palast auf Hand").
 * 3. Enthält echte analytische Backpropagation (`trainStep`) für Online-Lernen im Browser
 *    UND `getFlatParams`/`setFlatParams` für paralleles Antithetic-NES-Training auf 8 CPU-Kernen!
 */

import { DEFAULT_VALUE_WEIGHTS, VALUE_FEATURE_NAMES, VALUE_FEATURE_SCALES, valueWeightsToArray } from "./stateEval.js";

/**
 * Erstellt ein ResNet-MLP Value-Modell (36 -> 24 -> 1 + Linear Skip-Connection).
 * @param {{
 *   hiddenDim?: number,
 *   linearWeights?: Record<string, number> | Float64Array,
 *   seed?: number,
 * }} [options]
 */
export function createMlpValueModel(options = {}) {
  const inputDim = options.inputDim ?? VALUE_FEATURE_NAMES.length;
  const hiddenDim = options.hiddenDim ?? 24;

  const fullLin = valueWeightsToArray(options.linearWeights ?? DEFAULT_VALUE_WEIGHTS);
  const wLin = new Float64Array(inputDim);
  wLin.set(fullLin.subarray(0, Math.min(inputDim, fullLin.length)));
  const W1 = new Float64Array(hiddenDim * inputDim);
  const b1 = new Float64Array(hiddenDim);
  const w2 = new Float64Array(hiddenDim);
  let b2 = 0;

  // Kleine deterministische Xavier-Initialisierung für W1, w2 nahe 0 (sauberer ResNet-Start!)
  let s = (options.seed ?? 1337) >>> 0;
  const nextRand = () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const scale1 = Math.sqrt(1 / inputDim) * 0.4;
  for (let i = 0; i < W1.length; i += 1) {
    W1[i] = (nextRand() * 2 - 1) * scale1;
  }
  for (let h = 0; h < hiddenDim; h += 1) {
    w2[h] = (nextRand() * 2 - 1) * 0.02;
  }

  // Vorgefertigte Puffer -> null GC-Overhead in der 2-Ply-Suche
  const xNorm = new Float64Array(inputDim);
  const hidden = new Float64Array(hiddenDim);
  const totalParams = inputDim + hiddenDim * inputDim + hiddenDim + hiddenDim + 1;

  /**
   * Vorwärtspass: berechnet V_θ(s) aus den rohen Zustandsmerkmalen ψ(s).
   * @param {Float64Array} psi
   * @returns {number}
   */
  function forward(psi) {
    // 1) Linear Skip-Connection + Normalisierung für MLP
    let linSum = 0;
    for (let i = 0; i < inputDim; i += 1) {
      const val = psi[i];
      linSum += wLin[i] * val;
      const sc = VALUE_FEATURE_SCALES[i] || 1;
      const norm = val / sc;
      xNorm[i] = norm > 3 ? 3 : norm < -3 ? -3 : norm;
    }

    // 2) Hidden Layer: h = tanh(W1 · x_norm + b1) + Output: w2 · h + b2
    let mlpOut = b2;
    for (let h = 0; h < hiddenDim; h += 1) {
      let acc = b1[h];
      const rowOff = h * inputDim;
      for (let i = 0; i < inputDim; i += 1) {
        acc += W1[rowOff + i] * xNorm[i];
      }
      const act = Math.tanh(acc);
      hidden[h] = act;
      mlpOut += w2[h] * act;
    }

    return linSum + mlpOut;
  }

  /**
   * Analytische Backpropagation (1 Schritt SGD mit Gradient-Clipping) für Online-Lernen im Browser.
   * @param {Float64Array} psi
   * @param {number} targetValue
   * @param {{ lrLin?: number, lrMlp?: number, weight?: number, baseLinear?: Float64Array }} [opts]
   */
  function trainStep(psi, targetValue, opts = {}) {
    const lrLin = opts.lrLin ?? 0.008;
    const lrMlp = opts.lrMlp ?? 0.004;
    const wgt = opts.weight ?? 1.0;

    const pred = forward(psi);
    const err = Math.max(-14, Math.min(14, targetValue - pred)) * wgt;

    // Normierung für stabilen linearen Schritt
    let normSq = 25;
    for (let i = 0; i < inputDim; i += 1) normSq += psi[i] * psi[i];
    const linScale = (lrLin * err) / normSq;

    // 1) Update Linear Skip-Connection
    for (let i = 0; i < inputDim; i += 1) {
      let delta = linScale * psi[i];
      if (opts.baseLinear) delta += 0.0008 * (opts.baseLinear[i] - wLin[i]);
      wLin[i] += Math.max(-0.12, Math.min(0.12, delta));
      if (wLin[i] > 8) wLin[i] = 8;
      else if (wLin[i] < -8) wLin[i] = -8;
    }

    // 2) Backprop durch Output-Layer & Hidden tanh-Layer
    const dOut = err * lrMlp;
    b2 += Math.max(-0.08, Math.min(0.08, dOut * 0.25));
    for (let h = 0; h < hiddenDim; h += 1) {
      const a = hidden[h];
      const dHidden = dOut * w2[h] * (1 - a * a); // tanh'(z) = 1 - tanh(z)^2
      w2[h] += Math.max(-0.08, Math.min(0.08, dOut * a));
      b1[h] += Math.max(-0.05, Math.min(0.05, dHidden));
      const rowOff = h * inputDim;
      for (let i = 0; i < inputDim; i += 1) {
        W1[rowOff + i] += Math.max(-0.05, Math.min(0.05, dHidden * xNorm[i]));
      }
    }

    return { pred, err };
  }

  /** Packt alle 949 Parameter in ein einzelnes Float64Array (für NES-Evolution). */
  function getFlatParams() {
    const flat = new Float64Array(totalParams);
    let off = 0;
    flat.set(wLin, off);
    off += inputDim;
    flat.set(W1, off);
    off += W1.length;
    flat.set(b1, off);
    off += hiddenDim;
    flat.set(w2, off);
    off += hiddenDim;
    flat[off] = b2;
    return flat;
  }

  /** Lädt alle Parameter aus einem Float64Array zurück ins Netz. */
  function setFlatParams(flat) {
    if (flat.length !== totalParams) {
      throw new Error(`Ungültige Parameterlänge: ${flat.length} statt ${totalParams}`);
    }
    let off = 0;
    wLin.set(flat.subarray(off, off + inputDim));
    off += inputDim;
    W1.set(flat.subarray(off, off + W1.length));
    off += W1.length;
    b1.set(flat.subarray(off, off + hiddenDim));
    off += hiddenDim;
    w2.set(flat.subarray(off, off + hiddenDim));
    off += hiddenDim;
    b2 = flat[off];
  }

  function exportJson(meta = {}) {
    const round = (arr) => Array.from(arr, (v) => Number(v.toFixed(5)));
    const weightObj = {};
    for (let i = 0; i < inputDim; i += 1) {
      weightObj[VALUE_FEATURE_NAMES[i]] = Number(wLin[i].toFixed(5));
    }
    return {
      version: "6.0.0",
      algorithm: "KI v6: Mini-AlphaZero (2-Ply Beam-Search + ResNet-MLP 36→24→1)",
      architecture: { inputDim, hiddenDim, totalParams },
      depth: 2,
      gamesTrained: meta.gamesTrained ?? 0,
      featureCount: inputDim,
      weights: weightObj, // Linear-Skip-Gewichte (direkt ablesbar im KI-Monitor!)
      mlp: {
        W1: round(W1),
        b1: round(b1),
        w2: round(w2),
        b2: Number(b2.toFixed(5)),
      },
    };
  }

  function importJson(json) {
    if (!json) return;
    if (json.weights) {
      const loaded = valueWeightsToArray(json.weights);
      wLin.set(loaded.subarray(0, Math.min(inputDim, loaded.length)));
    }
    if (json.mlp) {
      if (Array.isArray(json.mlp.W1) && json.mlp.W1.length === W1.length) W1.set(json.mlp.W1);
      if (Array.isArray(json.mlp.b1) && json.mlp.b1.length === b1.length) b1.set(json.mlp.b1);
      if (Array.isArray(json.mlp.w2) && json.mlp.w2.length === w2.length) w2.set(json.mlp.w2);
      if (typeof json.mlp.b2 === "number") b2 = json.mlp.b2;
    }
  }

  return {
    inputDim,
    hiddenDim,
    totalParams,
    wLin,
    W1,
    b1,
    w2,
    get b2() {
      return b2;
    },
    forward,
    trainStep,
    getFlatParams,
    setFlatParams,
    exportJson,
    importJson,
  };
}
