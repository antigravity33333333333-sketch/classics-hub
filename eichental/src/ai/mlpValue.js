// @ts-check
/**
 * ResNet-MLP Value-Netzwerk in reinem Vanilla JavaScript (0 Abhängigkeiten).
 *
 * Unterstützt sowohl:
 * - 1 Hidden Layer (`36→24→1` für KI v6, `42→28→1` für KI v7)
 * - 2 Hidden Layers (`42→64→32→1` für AlphaZero v8, ~4.875 Parameter)
 *
 * Formel (2 Hidden Layers + Linear Skip-Connection):
 *   h1 = tanh(W1 · ψ_norm + b1)
 *   h2 = tanh(W2 · h1 + b2)
 *   V_θ(s) = (w_lin · ψ) + (w_out · h2 + b_out)
 *
 * Enthält:
 * - Null-Allokations-Vorwärtspass `forward(psi)` (< 0.03 ms im Browser)
 * - Analytische Online-Backpropagation `trainStep(psi, target)`
 * - Echten Adam-Mini-Batch-Optimizer `trainDatasetAdam(samples, opts)` für AlphaZero-Replay-Buffer!
 */

import { DEFAULT_VALUE_WEIGHTS, VALUE_FEATURE_NAMES, VALUE_FEATURE_SCALES, valueWeightsToArray } from "./stateEval.js";

/**
 * Erstellt ein ResNet-MLP Value-Modell (1 oder 2 versteckte Schichten + Linear Skip-Connection).
 * @param {{
 *   inputDim?: number,
 *   hiddenDim?: number,
 *   hiddenDim2?: number,
 *   linearWeights?: Record<string, number> | Float64Array,
 *   seed?: number,
 * }} [options]
 */
export function createMlpValueModel(options = {}) {
  const inputDim = options.inputDim ?? VALUE_FEATURE_NAMES.length;
  const hiddenDim = options.hiddenDim ?? 24;
  const hiddenDim2 = options.hiddenDim2 ?? 0; // 0 = 1 Hidden Layer, >0 = 2 Hidden Layers (AlphaZero!)

  const fullLin = valueWeightsToArray(options.linearWeights ?? DEFAULT_VALUE_WEIGHTS);
  const wLin = new Float64Array(inputDim);
  wLin.set(fullLin.subarray(0, Math.min(inputDim, fullLin.length)));

  const W1 = new Float64Array(hiddenDim * inputDim);
  const b1 = new Float64Array(hiddenDim);
  const W2 = hiddenDim2 > 0 ? new Float64Array(hiddenDim2 * hiddenDim) : new Float64Array(0);
  const b2 = hiddenDim2 > 0 ? new Float64Array(hiddenDim2) : new Float64Array(0);
  const lastHiddenDim = hiddenDim2 > 0 ? hiddenDim2 : hiddenDim;
  const wOut = new Float64Array(lastHiddenDim);
  let bOut = 0;

  // Deterministische Xavier-Initialisierung (wOut klein für sanften ResNet-Start!)
  let s = (options.seed ?? 1337) >>> 0;
  const nextRand = () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const sc1 = Math.sqrt(1 / inputDim) * 0.6;
  for (let i = 0; i < W1.length; i += 1) W1[i] = (nextRand() * 2 - 1) * sc1;
  if (hiddenDim2 > 0) {
    const sc2 = Math.sqrt(1 / hiddenDim) * 0.6;
    for (let i = 0; i < W2.length; i += 1) W2[i] = (nextRand() * 2 - 1) * sc2;
  }
  for (let h = 0; h < lastHiddenDim; h += 1) wOut[h] = (nextRand() * 2 - 1) * 0.03;

  // Vorgefertigte Puffer -> null GC-Overhead in der MCTS-Suche
  const xNorm = new Float64Array(inputDim);
  const h1Buf = new Float64Array(hiddenDim);
  const h2Buf = hiddenDim2 > 0 ? new Float64Array(hiddenDim2) : h1Buf;

  const totalParams =
    inputDim + W1.length + b1.length + W2.length + b2.length + wOut.length + 1;

  /**
   * Vorwärtspass: berechnet V_θ(s) aus den rohen Zustandsmerkmalen ψ(s).
   * @param {Float64Array} psi
   * @returns {number}
   */
  function forward(psi) {
    let linSum = 0;
    for (let i = 0; i < inputDim; i += 1) {
      const val = psi[i];
      linSum += wLin[i] * val;
      const sc = VALUE_FEATURE_SCALES[i] || 1;
      const norm = val / sc;
      xNorm[i] = norm > 3 ? 3 : norm < -3 ? -3 : norm;
    }

    for (let h = 0; h < hiddenDim; h += 1) {
      let acc = b1[h];
      const off = h * inputDim;
      for (let i = 0; i < inputDim; i += 1) acc += W1[off + i] * xNorm[i];
      h1Buf[h] = Math.tanh(acc);
    }

    if (hiddenDim2 > 0) {
      for (let h2 = 0; h2 < hiddenDim2; h2 += 1) {
        let acc = b2[h2];
        const off = h2 * hiddenDim;
        for (let h1 = 0; h1 < hiddenDim; h1 += 1) acc += W2[off + h1] * h1Buf[h1];
        h2Buf[h2] = Math.tanh(acc);
      }
    }

    let mlpOut = bOut;
    for (let k = 0; k < lastHiddenDim; k += 1) mlpOut += wOut[k] * h2Buf[k];
    return linSum + mlpOut;
  }

  /**
   * Akkumuliert die exakten Gradienten für 1 Sample (Huber-Loss) in `grads`.
   */
  const dh2Buf = new Float64Array(lastHiddenDim);
  const dh1Buf = new Float64Array(hiddenDim);

  function accumulateGrad(psi, targetValue, weight, gLin, gW1, gb1, gW2, gb2, gOut) {
    const pred = forward(psi);
    const diff = pred - targetValue; // d/dpred (0.5 * (pred - target)^2) = pred - target
    // Huber-Clipping bei ±12 für Robustheit gegen Ausreißer-Partien
    const dPred = Math.max(-12, Math.min(12, diff)) * weight;

    // 1) Skip-Connection (normalisiert durch Feature-Skala für stabiles Adam!)
    for (let i = 0; i < inputDim; i += 1) {
      gLin[i] += dPred * psi[i] * 0.05;
    }

    // 2) Output-Layer
    gOut[lastHiddenDim] += dPred; // bOut
    for (let k = 0; k < lastHiddenDim; k += 1) {
      gOut[k] += dPred * h2Buf[k];
      dh2Buf[k] = dPred * wOut[k] * (1 - h2Buf[k] * h2Buf[k]);
    }

    // 3) Hidden Layer 2 (falls vorhanden) -> Hidden Layer 1
    if (hiddenDim2 > 0) {
      dh1Buf.fill(0);
      for (let h2 = 0; h2 < hiddenDim2; h2 += 1) {
        const g2 = dh2Buf[h2];
        gb2[h2] += g2;
        const off = h2 * hiddenDim;
        for (let h1 = 0; h1 < hiddenDim; h1 += 1) {
          gW2[off + h1] += g2 * h1Buf[h1];
          dh1Buf[h1] += g2 * W2[off + h1];
        }
      }
      for (let h1 = 0; h1 < hiddenDim; h1 += 1) {
        dh1Buf[h1] *= 1 - h1Buf[h1] * h1Buf[h1];
      }
    } else {
      dh1Buf.set(dh2Buf);
    }

    // 4) Hidden Layer 1
    for (let h1 = 0; h1 < hiddenDim; h1 += 1) {
      const g1 = dh1Buf[h1];
      gb1[h1] += g1;
      const off = h1 * inputDim;
      for (let i = 0; i < inputDim; i += 1) {
        gW1[off + i] += g1 * xNorm[i];
      }
    }

    return 0.5 * diff * diff;
  }

  /**
   * Echter Adam-Mini-Batch-Optimizer über ein gesamtes Replay-Buffer-Dataset.
   * @param {Array<{ psi: Float64Array, target: number, weight?: number }>} samples
   * @param {{ lr?: number, epochs?: number, batchSize?: number, weightDecay?: number }} [opts]
   */
  function trainDatasetAdam(samples, opts = {}) {
    if (!samples || samples.length === 0) return { avgLoss: 0 };
    const lr = opts.lr ?? 0.003;
    const epochs = opts.epochs ?? 6;
    const batchSize = opts.batchSize ?? 64;
    const wd = opts.weightDecay ?? 1e-4;
    const beta1 = 0.9;
    const beta2 = 0.999;
    const eps = 1e-8;

    const gLin = new Float64Array(inputDim);
    const gW1 = new Float64Array(W1.length);
    const gb1 = new Float64Array(b1.length);
    const gW2 = new Float64Array(W2.length);
    const gb2 = new Float64Array(b2.length);
    const gOut = new Float64Array(lastHiddenDim + 1);

    // Adam-Momente für alle Parameter als ein flacher Puffer
    const m = new Float64Array(totalParams);
    const v = new Float64Array(totalParams);
    let stepT = 0;

    const indices = Int32Array.from({ length: samples.length }, (_, i) => i);
    let lastLoss = 0;

    for (let ep = 0; ep < epochs; ep += 1) {
      // Fisher-Yates Shuffle pro Epoche
      for (let i = indices.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = indices[i];
        indices[i] = indices[j];
        indices[j] = tmp;
      }

      let lossSum = 0;
      for (let start = 0; start < indices.length; start += batchSize) {
        const end = Math.min(indices.length, start + batchSize);
        const bs = end - start;
        gLin.fill(0);
        gW1.fill(0);
        gb1.fill(0);
        gW2.fill(0);
        gb2.fill(0);
        gOut.fill(0);

        for (let idx = start; idx < end; idx += 1) {
          const smp = samples[indices[idx]];
          lossSum += accumulateGrad(smp.psi, smp.target, smp.weight ?? 1.0, gLin, gW1, gb1, gW2, gb2, gOut);
        }

        stepT += 1;
        const b1Corr = 1 - Math.pow(beta1, stepT);
        const b2Corr = 1 - Math.pow(beta2, stepT);
        const invBs = 1 / bs;

        let pOff = 0;
        const applyAdam = (arr, gradArr, limit, decay) => {
          for (let k = 0; k < arr.length; k += 1) {
            const g = gradArr[k] * invBs + decay * arr[k];
            const mi = (m[pOff] = beta1 * m[pOff] + (1 - beta1) * g);
            const vi = (v[pOff] = beta2 * v[pOff] + (1 - beta2) * g * g);
            arr[k] -= (lr * (mi / b1Corr)) / (Math.sqrt(vi / b2Corr) + eps);
            if (arr[k] > limit) arr[k] = limit;
            else if (arr[k] < -limit) arr[k] = -limit;
            pOff += 1;
          }
        };

        applyAdam(wLin, gLin, 8, wd * 0.25);
        applyAdam(W1, gW1, 3.5, wd);
        applyAdam(b1, gb1, 3.5, 0);
        if (hiddenDim2 > 0) {
          applyAdam(W2, gW2, 3.5, wd);
          applyAdam(b2, gb2, 3.5, 0);
        }
        applyAdam(wOut, gOut.subarray(0, lastHiddenDim), 4.0, wd);
        // bOut
        {
          const g = gOut[lastHiddenDim] * invBs;
          const mi = (m[pOff] = beta1 * m[pOff] + (1 - beta1) * g);
          const vi = (v[pOff] = beta2 * v[pOff] + (1 - beta2) * g * g);
          bOut -= (lr * (mi / b1Corr)) / (Math.sqrt(vi / b2Corr) + eps);
          if (bOut > 10) bOut = 10;
          else if (bOut < -10) bOut = -10;
        }
      }
      lastLoss = lossSum / samples.length;
    }

    return { avgLoss: lastLoss, rmse: Math.sqrt(lastLoss * 2) };
  }

  /**
   * Schneller Online-SGD-Backpropagation-Schritt für das Lernen im Browser nach einer Partie.
   */
  function trainStep(psi, targetValue, opts = {}) {
    const lrLin = opts.lrLin ?? 0.008;
    const lrMlp = opts.lrMlp ?? 0.0025;
    const wgt = opts.weight ?? 1.0;

    const pred = forward(psi);
    const err = Math.max(-14, Math.min(14, targetValue - pred)) * wgt;

    let normSq = 25;
    for (let i = 0; i < inputDim; i += 1) normSq += psi[i] * psi[i];
    const linScale = (lrLin * err) / normSq;

    for (let i = 0; i < inputDim; i += 1) {
      let delta = linScale * psi[i];
      if (opts.baseLinear) delta += 0.0008 * (opts.baseLinear[i] - wLin[i]);
      wLin[i] += Math.max(-0.12, Math.min(0.12, delta));
      if (wLin[i] > 8) wLin[i] = 8;
      else if (wLin[i] < -8) wLin[i] = -8;
    }

    // Backprop durch Output + Hidden Layers
    const dOut = err * lrMlp;
    bOut += Math.max(-0.08, Math.min(0.08, dOut * 0.25));
    for (let k = 0; k < lastHiddenDim; k += 1) {
      const a = h2Buf[k];
      dh2Buf[k] = dOut * wOut[k] * (1 - a * a);
      wOut[k] += Math.max(-0.06, Math.min(0.06, dOut * a));
    }

    if (hiddenDim2 > 0) {
      dh1Buf.fill(0);
      for (let h2 = 0; h2 < hiddenDim2; h2 += 1) {
        const g2 = dh2Buf[h2];
        b2[h2] += Math.max(-0.04, Math.min(0.04, g2));
        const off = h2 * hiddenDim;
        for (let h1 = 0; h1 < hiddenDim; h1 += 1) {
          dh1Buf[h1] += g2 * W2[off + h1];
          W2[off + h1] += Math.max(-0.04, Math.min(0.04, g2 * h1Buf[h1]));
        }
      }
      for (let h1 = 0; h1 < hiddenDim; h1 += 1) dh1Buf[h1] *= 1 - h1Buf[h1] * h1Buf[h1];
    } else {
      dh1Buf.set(dh2Buf);
    }

    for (let h1 = 0; h1 < hiddenDim; h1 += 1) {
      const g1 = dh1Buf[h1];
      b1[h1] += Math.max(-0.04, Math.min(0.04, g1));
      const off = h1 * inputDim;
      for (let i = 0; i < inputDim; i += 1) {
        W1[off + i] += Math.max(-0.04, Math.min(0.04, g1 * xNorm[i]));
      }
    }

    return { pred, err };
  }

  function getFlatParams() {
    const flat = new Float64Array(totalParams);
    let off = 0;
    flat.set(wLin, off);
    off += inputDim;
    flat.set(W1, off);
    off += W1.length;
    flat.set(b1, off);
    off += b1.length;
    if (hiddenDim2 > 0) {
      flat.set(W2, off);
      off += W2.length;
      flat.set(b2, off);
      off += b2.length;
    }
    flat.set(wOut, off);
    off += wOut.length;
    flat[off] = bOut;
    return flat;
  }

  function setFlatParams(flat) {
    if (flat.length !== totalParams) {
      throw new Error(`Ungültige Parameterlänge: ${flat.length} statt ${totalParams}`);
    }
    let off = 0;
    wLin.set(flat.subarray(off, off + inputDim));
    off += inputDim;
    W1.set(flat.subarray(off, off + W1.length));
    off += W1.length;
    b1.set(flat.subarray(off, off + b1.length));
    off += b1.length;
    if (hiddenDim2 > 0) {
      W2.set(flat.subarray(off, off + W2.length));
      off += W2.length;
      b2.set(flat.subarray(off, off + b2.length));
      off += b2.length;
    }
    wOut.set(flat.subarray(off, off + wOut.length));
    off += wOut.length;
    bOut = flat[off];
  }

  function exportJson(meta = {}) {
    const round = (arr) => Array.from(arr, (v) => Number(v.toFixed(5)));
    const weightObj = {};
    for (let i = 0; i < inputDim; i += 1) {
      weightObj[VALUE_FEATURE_NAMES[i]] = Number(wLin[i].toFixed(5));
    }
    const mlpObj =
      hiddenDim2 > 0
        ? {
            W1: round(W1),
            b1: round(b1),
            W2: round(W2),
            b2: round(b2),
            wOut: round(wOut),
            bOut: Number(bOut.toFixed(5)),
          }
        : {
            W1: round(W1),
            b1: round(b1),
            w2: round(wOut),
            b2: Number(bOut.toFixed(5)),
          };
    return {
      version: hiddenDim2 > 0 ? "8.0.0" : "6.0.0",
      algorithm:
        hiddenDim2 > 0
          ? `AlphaZero ResNet-MLP (${inputDim}→${hiddenDim}→${hiddenDim2}→1)`
          : `ResNet-MLP (${inputDim}→${hiddenDim}→1)`,
      architecture: { inputDim, hiddenDim, hiddenDim2, totalParams },
      depth: 2,
      gamesTrained: meta.gamesTrained ?? 0,
      featureCount: inputDim,
      weights: weightObj,
      mlp: mlpObj,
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
      if (hiddenDim2 > 0) {
        if (Array.isArray(json.mlp.W2) && json.mlp.W2.length === W2.length) W2.set(json.mlp.W2);
        if (Array.isArray(json.mlp.b2) && json.mlp.b2.length === b2.length) b2.set(json.mlp.b2);
        if (Array.isArray(json.mlp.wOut) && json.mlp.wOut.length === wOut.length) wOut.set(json.mlp.wOut);
        if (typeof json.mlp.bOut === "number") bOut = json.mlp.bOut;
      } else {
        const outW = json.mlp.wOut ?? json.mlp.w2;
        if (Array.isArray(outW) && outW.length === wOut.length) wOut.set(outW);
        const outB = typeof json.mlp.bOut === "number" ? json.mlp.bOut : json.mlp.b2;
        if (typeof outB === "number") bOut = outB;
      }
    }
  }

  return {
    inputDim,
    hiddenDim,
    hiddenDim2,
    totalParams,
    wLin,
    W1,
    b1,
    W2,
    b2,
    wOut,
    get bOut() {
      return bOut;
    },
    forward,
    trainStep,
    trainDatasetAdam,
    getFlatParams,
    setFlatParams,
    exportJson,
    importJson,
  };
}
