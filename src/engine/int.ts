/**
 * Motore INT (carico di fatica dello stint, scala 0–1): funzioni PURE.
 * Tempi in ingresso in millisecondi; internamente si ragiona in minuti. Modello in `intConfig.ts`.
 */
import { INT_CONFIG, INT_LEVELS, type IntConfig } from './intConfig';

const MIN = 60_000;
const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** Velocità istantanea λ (per minuto) del carico acuto in campo. */
export function lambdaPerMin(consecutiveMs: number, totalMs: number, cfg: IntConfig = INT_CONFIG): number {
  return cfg.riseRate * (1 + cfg.consecutiveCoef * (consecutiveMs / MIN)) * (1 + cfg.totalCoef * (totalMs / MIN));
}

/** Integrale di λ su `gameMs` di gioco (min consecutivi e totali crescono insieme al tempo). */
function lambdaIntegral(consecutiveMs: number, totalMs: number, gameMs: number, cfg: IntConfig): number {
  const t = gameMs / MIN;
  const a = 1 + cfg.consecutiveCoef * (consecutiveMs / MIN);
  const b = cfg.consecutiveCoef;
  const p = 1 + cfg.totalCoef * (totalMs / MIN);
  const q = cfg.totalCoef;
  return cfg.riseRate * (a * p * t + ((a * q + b * p) * t * t) / 2 + (b * q * t * t * t) / 3);
}

/** a) Carico acuto dopo `gameMs` di gioco in campo (soluzione esatta: 1 − (1 − A0)·e^(−∫λ)). */
export function riseAcute(a0: number, consecutiveMs: number, totalMs: number, gameMs: number, cfg: IntConfig = INT_CONFIG): number {
  if (gameMs <= 0) return clamp01(a0);
  return clamp01(1 - (1 - clamp01(a0)) * Math.exp(-lambdaIntegral(consecutiveMs, totalMs, gameMs, cfg)));
}

/** Inverso di `riseAcute` per una correzione all'indietro di `gameMs` (±5 s). */
export function unriseAcute(a: number, consecutiveMs: number, totalMs: number, gameMs: number, cfg: IntConfig = INT_CONFIG): number {
  if (gameMs <= 0) return clamp01(a);
  const c0 = Math.max(0, consecutiveMs - gameMs);
  const t0 = Math.max(0, totalMs - gameMs);
  return clamp01(1 - (1 - clamp01(a)) * Math.exp(lambdaIntegral(c0, t0, gameMs, cfg)));
}

export function decay(a0: number, realMs: number, tauMin: number): number {
  if (realMs <= 0) return clamp01(a0);
  return clamp01(a0 * Math.exp(-realMs / MIN / tauMin));
}

/** b) In campo a cronometro fermo: il carico acuto scende piano (`realMs` = tempo di recupero effettivo). */
export const decayCourtStopped = (a0: number, realMs: number, cfg: IntConfig = INT_CONFIG) => decay(a0, realMs, cfg.tauCourtStoppedMin);

/**
 * Tempo di recupero effettivo di un'interruzione iniziata in `stoppedAt`, nell'intervallo [from, to]:
 * i primi `stopGraceSec` secondi non contano (fallo, rimessa, tiri liberi).
 */
export function stopRecoveryMs(stoppedAt: number, from: number, to: number, cfg: IntConfig = INT_CONFIG): number {
  const g = stoppedAt + cfg.stopGraceSec * 1000;
  return Math.max(0, to - Math.max(from, g));
}

/** τ del recupero in panchina: più lento se si è giocato tanto. */
export const tauBenchMin = (totalMs: number, cfg: IntConfig = INT_CONFIG) => cfg.tauBenchMin * (1 + cfg.tauBenchTotalCoef * (totalMs / MIN));

/** c) In panchina: il carico acuto scende dal valore di uscita, in tempo reale. */
export const decayBench = (aExit: number, realMs: number, totalMs: number, cfg: IntConfig = INT_CONFIG) => decay(aExit, realMs, tauBenchMin(totalMs, cfg));

/** Fatica residua dovuta ai minuti giocati (non si recupera durante la partita). */
export const residual = (totalMs: number, cfg: IntConfig = INT_CONFIG) => Math.min(cfg.residualMax, cfg.residualPerMin * (totalMs / MIN));

/** INT finale 0–1 = residuo + (1 − residuo) · carico acuto. */
export const combineInt = (acute: number, totalMs: number, cfg: IntConfig = INT_CONFIG) => {
  const r = residual(totalMs, cfg);
  return clamp01(r + (1 - r) * clamp01(acute));
};

/** INT dopo `gameMs` di gioco consecutivo partendo da riposato (per test e taratura). */
export const intAfterPlay = (gameMs: number, cfg: IntConfig = INT_CONFIG) => combineInt(riseAcute(0, 0, 0, gameMs, cfg), gameMs, cfg);

/** Minuti di gioco consecutivo per raggiungere `target` partendo da riposato. */
export function minutesToReach(target: number, cfg: IntConfig = INT_CONFIG): number {
  let lo = 0;
  let hi = 120 * MIN;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (intAfterPlay(mid, cfg) >= target) hi = mid;
    else lo = mid;
  }
  return hi / MIN;
}

/** "0,65" */
export const fmtInt = (v: number) => clamp01(v).toFixed(2).replace('.', ',');

export function intLevel(v: number): string {
  let label: string = INT_LEVELS[0].label;
  for (const l of INT_LEVELS) if (v >= l.from) label = l.label;
  return label;
}

/**
 * Integrale dell'INT su `gameMs` di gioco in campo (INT·ms), partendo dal carico acuto `a0`
 * con `consecutiveMs` di stint e `totalMs` giocati (regola di Simpson, passo ≤ 5 s).
 */
export function loadIntegral(a0: number, consecutiveMs: number, totalMs: number, gameMs: number, cfg: IntConfig = INT_CONFIG): number {
  if (!(gameMs > 0)) return 0;
  const n = Math.max(2, 2 * Math.ceil(gameMs / 10_000));
  const h = gameMs / n;
  const f = (x: number) => combineInt(riseAcute(a0, consecutiveMs, totalMs, x, cfg), totalMs + x, cfg);
  let sum = f(0) + f(gameMs);
  for (let i = 1; i < n; i++) sum += (i % 2 ? 4 : 2) * f(i * h);
  return (sum * h) / 3;
}

/** Pause tra i quarti della partita di riferimento (minuti): Q1-Q2, intervallo, Q3-Q4. */
const REF_BREAKS_MIN = [2, 10, 2];
const refCache = new Map<string, number>();
/**
 * Carico di riferimento (INT·ms) = 100: giocare tutti i quarti interi senza mai uscire,
 * con le pause normali tra i quarti (in pausa si recupera e lo stint riparte da zero).
 */
export function referenceLoad(quarterMs: number, quarters: number, cfg: IntConfig = INT_CONFIG): number {
  const key = `${quarterMs}|${quarters}|${JSON.stringify(cfg)}`;
  const hit = refCache.get(key);
  if (hit != null) return hit;
  let a = 0;
  let played = 0;
  let load = 0;
  for (let q = 0; q < quarters; q++) {
    load += loadIntegral(a, 0, played, quarterMs, cfg);
    a = riseAcute(a, 0, played, quarterMs, cfg);
    played += quarterMs;
    if (q < quarters - 1) a = decayBench(a, (REF_BREAKS_MIN[q] ?? 2) * MIN, played, cfg);
  }
  refCache.set(key, load);
  return load;
}

/** Fasce del carico partita (0–100). */
export const LOAD_LEVELS = [
  { from: 0, label: 'Basso' },
  { from: 15, label: 'Medio' },
  { from: 35, label: 'Alto' },
  { from: 60, label: 'Molto alto' },
] as const;

export function loadLevel(score: number): string {
  let label: string = LOAD_LEVELS[0].label;
  for (const l of LOAD_LEVELS) if (score >= l.from) label = l.label;
  return label;
}

/** Carico 0–100 sulla scala dei colori dell'INT (0–1), con le fasce allineate: 15 → 0,35, 35 → 0,6, 60 → 0,8. */
export function loadToIntScale(score: number): number {
  const pts: [number, number][] = [
    [0, 0],
    [15, 0.35],
    [35, 0.6],
    [60, 0.8],
    [100, 1],
  ];
  if (!(score > 0)) return 0;
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x0, y0] = pts[i - 1];
    if (score <= x1) return y0 + ((score - x0) / (x1 - x0)) * (y1 - y0);
  }
  return 1;
}

/** "37" (– se non calcolabile) */
export const fmtLoad = (v: number) => (Number.isFinite(v) ? String(Math.round(v)) : '–');
