// @ts-check
/**
 * AlphaZero Policy-Netzwerk P_φ(s, a) in reinem Vanilla JavaScript (54 → 24 → 1).
 *
 * Bewertet Aktionsmerkmale φ(s, a) aus `features.js` und liefert Logits für die
 * Softmax-Wahrscheinlichkeiten P(s, a) im MCTS-PUCT-Suchbaum (insbesondere für
 * tiefere Baumebenen 2..8, wo kein 1-Ply-Rollout stattfindet!).
 *
 * Wird im AlphaZero-Loop direkt auf den MCTS-Besuchsverteilungen π_MCTS(s, a)
 * mittels Cross-Entropy-Loss und Adam-Optimizer trainiert.
 */

import { FEATURE_NAMES, extractActionFeatures } from "./features.js";

/**
 * @param {{ hiddenDim?: number, seed?: number }} [options]
 */
export function createPolicyNet(options = {}) {
  const inputDim = FEATURE_NAMES.length;
  const hiddenDim = options.hiddenDim ?? 24;

  const wLin = new Float64Array(inputDim);
  const W1 = new Float64Array(hiddenDim * inputDim);
  const b1 = new Float64Array(hiddenDim);
  const wOut = new Float64Array(hiddenDim);

  let s = (options.seed ?? 4242) >>> 0;
  const nextRand = () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const sc1 = Math.sqrt(1 / inputDim) * 0.4;
  for (let i = 0; i < W1.length; i += 1) W1[i] = (nextRand() * 2 - 1) * sc1;
  for (let h = 0; h < hiddenDim; h += 1) wOut[h] = (nextRand() * 2 - 1) * 0.05;

  const hBuf = new Float64Array(hiddenDim);
  const totalParams = inputDim + W1.length + b1.length + wOut.length;

  /** Berechnet den Logit z_φ(s, a) für einen Aktions-Merkmalsvektor. */
  function scoreFeatures(feat) {
    let lin = 0;
    for (let i = 0; i < inputDim; i += 1) lin += wLin[i] * feat[i];
    let mlp = 0;
    for (let h = 0; h < hiddenDim; h += 1) {
      let acc = b1[h];
      const off = h * inputDim;
      for (let i = 0; i < inputDim; i += 1) acc += W1[off + i] * feat[i];
      const a = Math.tanh(acc);
      hBuf[h] = a;
      mlp += wOut[h] * a;
    }
    return lin + mlp;
  }

  /** Berechnet den Logit direkt für `(obs, action, catalog)`. */
  function scoreAction(obs, action, catalog) {
    const feat = extractActionFeatures(obs, action, catalog);
    return scoreFeatures(feat);
  }

  /**
   * Trainiert das Policy-Netz per Cross-Entropy-Loss + Adam auf MCTS-Besuchsverteilungen.
   * @param {Array<{ featuresList: Float64Array[], targetProbs: number[] }>} samples
   * @param {{ lr?: number, epochs?: number, batchSize?: number, weightDecay?: number }} [opts]
   */
  function trainPolicyAdam(samples, opts = {}) {
    if (!samples || samples.length === 0) return { avgLoss: 0 };
    const lr = opts.lr ?? 0.004;
    const epochs = opts.epochs ?? 5;
    const batchSize = opts.batchSize ?? 32;
    const wd = opts.weightDecay ?? 1e-4;
    const beta1 = 0.9;
    const beta2 = 0.999;
    const eps = 1e-8;

    const gLin = new Float64Array(inputDim);
    const gW1 = new Float64Array(W1.length);
    const gb1 = new Float64Array(b1.length);
    const gOut = new Float64Array(hiddenDim);
    const m = new Float64Array(totalParams);
    const v = new Float64Array(totalParams);
    let stepT = 0;

    const indices = Int32Array.from({ length: samples.length }, (_, i) => i);
    let lastLoss = 0;

    for (let ep = 0; ep < epochs; ep += 1) {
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
        gOut.fill(0);

        for (let idx = start; idx < end; idx += 1) {
          const smp = samples[indices[idx]];
          const K = smp.featuresList.length;
          if (K < 2) continue;

          // Vorwärtspass für alle K Aktionen
          const logits = new Float64Array(K);
          const hiddens = Array.from({ length: K }, () => new Float64Array(hiddenDim));
          let maxL = -Infinity;
          for (let a = 0; a < K; a += 1) {
            const feat = smp.featuresList[a];
            let lin = 0;
            for (let i = 0; i < inputDim; i += 1) lin += wLin[i] * feat[i];
            let mlp = 0;
            for (let h = 0; h < hiddenDim; h += 1) {
              let acc = b1[h];
              const off = h * inputDim;
              for (let i = 0; i < inputDim; i += 1) acc += W1[off + i] * feat[i];
              const act = Math.tanh(acc);
              hiddens[a][h] = act;
              mlp += wOut[h] * act;
            }
            logits[a] = lin + mlp;
            if (logits[a] > maxL) maxL = logits[a];
          }

          let sumExp = 0;
          const probs = new Float64Array(K);
          for (let a = 0; a < K; a += 1) {
            probs[a] = Math.exp(logits[a] - maxL);
            sumExp += probs[a];
          }

          for (let a = 0; a < K; a += 1) {
            const p = probs[a] / sumExp;
            const targetP = smp.targetProbs[a];
            if (targetP > 1e-6) lossSum -= targetP * Math.log(Math.max(1e-9, p));

            // Cross-Entropy-Gradient nach Logit: dL/dz_a = p_a - target_a
            const dz = p - targetP;
            const feat = smp.featuresList[a];
            for (let i = 0; i < inputDim; i += 1) gLin[i] += dz * feat[i];

            const ha = hiddens[a];
            for (let h = 0; h < hiddenDim; h += 1) {
              gOut[h] += dz * ha[h];
              const dh = dz * wOut[h] * (1 - ha[h] * ha[h]);
              gb1[h] += dh;
              const off = h * inputDim;
              for (let i = 0; i < inputDim; i += 1) gW1[off + i] += dh * feat[i];
            }
          }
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

        applyAdam(wLin, gLin, 5, wd);
        applyAdam(W1, gW1, 3, wd);
        applyAdam(b1, gb1, 3, 0);
        applyAdam(wOut, gOut, 3, wd);
      }
      lastLoss = lossSum / samples.length;
    }

    return { avgLoss: lastLoss };
  }

  function exportJson() {
    const round = (arr) => Array.from(arr, (v) => Number(v.toFixed(5)));
    return {
      inputDim,
      hiddenDim,
      totalParams,
      wLin: round(wLin),
      W1: round(W1),
      b1: round(b1),
      wOut: round(wOut),
    };
  }

  function importJson(json) {
    if (!json) return;
    if (Array.isArray(json.wLin) && json.wLin.length === wLin.length) wLin.set(json.wLin);
    if (Array.isArray(json.W1) && json.W1.length === W1.length) W1.set(json.W1);
    if (Array.isArray(json.b1) && json.b1.length === b1.length) b1.set(json.b1);
    if (Array.isArray(json.wOut) && json.wOut.length === wOut.length) wOut.set(json.wOut);
  }

  return {
    inputDim,
    hiddenDim,
    totalParams,
    scoreFeatures,
    scoreAction,
    trainPolicyAdam,
    exportJson,
    importJson,
  };
}
