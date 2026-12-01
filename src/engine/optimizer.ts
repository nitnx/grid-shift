/**
 * GridShift deterministic microgrid dispatch engine.
 *
 * Pipeline (all hourly, 24 h, kW == kWh per step):
 *  1. Resolve renewable output (solar inverter clipping applied to solar only).
 *  2. Baseline: no battery, EV plugs in and charges immediately at max power.
 *  3. Optimized EV: flexible energy is placed hour by hour (0.1 kWh increments) into the
 *     plug-in window, preferring renewable surplus, then low-carbon / low-import hours.
 *  4. Optimized battery: exact dynamic programming over a discretised state-of-charge
 *     grid. For a ladder of grid-import caps it minimises
 *       carbon(import) + curtailment penalty + tiny cycling cost
 *     and then selects the lowest peak whose carbon is within tolerance of the best.
 *     The day must end with SoC >= initial SoC, so the battery cannot "win" by draining.
 *
 * Physical constraints honoured: SoC min/max, charge/discharge power, round-trip
 * efficiency (split symmetrically, sqrt each way), inverter clipping, export limit
 * (excess is curtailed), EV power limit & plug-in window, no battery export.
 */

export interface MicrogridInput {
  solarKW: number[];
  windKW: number[];
  loadKW: number[];
  carbonGPerKWh: number[];
  batteryCapacityKWh: number;
  maxChargeKW: number;
  maxDischargeKW: number;
  evFlexibleKWh: number;
  /** AC-to-AC round-trip efficiency, (0,1]. Default 0.9 */
  roundTripEfficiency?: number;
  /** Default 0.1 */
  minSoCFrac?: number;
  /** Default 0.95 */
  maxSoCFrac?: number;
  /** Default 0.5 */
  initialSoCFrac?: number;
  /** Solar inverter AC limit; solar above this is clipped. Default Infinity */
  inverterLimitKW?: number;
  /** Max power exportable to grid; surplus beyond is curtailed. Default Infinity */
  exportLimitKW?: number;
  /** Default 7.2 */
  evMaxKW?: number;
  /** Hour 0-23. Default 18 */
  evPlugInHour?: number;
  /** Hour 0-23 (window is plug-in .. departure, wrapping midnight). Default 7 */
  evDepartHour?: number;
}

export interface ResolvedConfig {
  eta: number;
  minSoCFrac: number;
  maxSoCFrac: number;
  initialSoCFrac: number;
  inverterLimitKW: number;
  exportLimitKW: number;
  evMaxKW: number;
  evPlugInHour: number;
  evDepartHour: number;
}

export interface BaselineSchedule {
  renewableUsedKW: number[];
  evKW: number[];
  importKW: number[];
  exportKW: number[];
  curtailedKW: number[];
}

export interface OptimizedSchedule extends BaselineSchedule {
  batteryChargeKW: number[];
  batteryDischargeKW: number[];
  /** SoC (kWh) at the END of each hour */
  socKWh: number[];
}

export interface Metrics {
  baselinePeakImportKW: number;
  optimizedPeakImportKW: number;
  peakImportReductionPct: number;
  baselineCurtailedKWh: number;
  optimizedCurtailedKWh: number;
  curtailmentAvoidedKWh: number;
  baselineCO2Kg: number;
  optimizedCO2Kg: number;
  netCO2AvoidedKg: number;
  baselineImportKWh: number;
  optimizedImportKWh: number;
  /** AC energy lost in battery round trip (kWh) */
  batteryLossKWh: number;
  batteryThroughputKWh: number;
  equivalentFullCycles: number;
  inverterClippedKWh: number;
  evRequestedKWh: number;
  evDeliveredKWh: number;
  evUnmetKWh: number;
  /** share of renewable energy (after clipping) that served load/EV/battery, 0..100 */
  baselineRenewableUtilPct: number;
  optimizedRenewableUtilPct: number;
}

export interface OptimizationResult {
  config: ResolvedConfig;
  renewableKW: number[];
  clippedKW: number[];
  baseline: BaselineSchedule;
  optimized: OptimizedSchedule;
  metrics: Metrics;
  warnings: string[];
}

export class GridShiftInputError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(`Invalid GridShift input: ${errors.join('; ')}`);
    this.name = 'GridShiftInputError';
    this.errors = errors;
  }
}

const HOURS = 24;
const EPS = 1e-9;

export function validateInput(input: MicrogridInput): string[] {
  const errs: string[] = [];
  if (!input || typeof input !== 'object') return ['input must be an object'];
  const series: [string, unknown][] = [
    ['solarKW', input.solarKW],
    ['windKW', input.windKW],
    ['loadKW', input.loadKW],
    ['carbonGPerKWh', input.carbonGPerKWh],
  ];
  for (const [name, arr] of series) {
    if (!Array.isArray(arr) || arr.length === 0) {
      errs.push(`${name} is empty or missing (expected 24 hourly values)`);
    } else if (arr.length !== HOURS) {
      errs.push(`${name} must have exactly 24 hourly values (got ${arr.length})`);
    } else if (arr.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0)) {
      errs.push(`${name} must contain only finite, non-negative numbers`);
    }
  }
  const scalars: [string, unknown][] = [
    ['batteryCapacityKWh', input.batteryCapacityKWh],
    ['maxChargeKW', input.maxChargeKW],
    ['maxDischargeKW', input.maxDischargeKW],
    ['evFlexibleKWh', input.evFlexibleKWh],
  ];
  for (const [name, v] of scalars) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) errs.push(`${name} must be a finite number >= 0`);
  }
  const c = resolve(input);
  if (!(c.eta > 0 && c.eta <= 1)) errs.push('roundTripEfficiency must be in (0, 1]');
  if (!(c.minSoCFrac >= 0 && c.maxSoCFrac <= 1 && c.minSoCFrac < c.maxSoCFrac))
    errs.push('SoC bounds must satisfy 0 <= minSoCFrac < maxSoCFrac <= 1');
  if (!(c.initialSoCFrac >= c.minSoCFrac && c.initialSoCFrac <= c.maxSoCFrac))
    errs.push('initialSoCFrac must lie within [minSoCFrac, maxSoCFrac]');
  if (!(c.inverterLimitKW >= 0)) errs.push('inverterLimitKW must be >= 0');
  if (!(c.exportLimitKW >= 0)) errs.push('exportLimitKW must be >= 0');
  if (!(c.evMaxKW >= 0) || !Number.isFinite(c.evMaxKW)) errs.push('evMaxKW must be a finite number >= 0');
  for (const [n, h] of [['evPlugInHour', c.evPlugInHour], ['evDepartHour', c.evDepartHour]] as const) {
    if (!Number.isInteger(h) || h < 0 || h > 23) errs.push(`${n} must be an integer 0-23`);
  }
  return errs;
}

function resolve(i: MicrogridInput): ResolvedConfig {
  return {
    eta: i.roundTripEfficiency ?? 0.9,
    minSoCFrac: i.minSoCFrac ?? 0.1,
    maxSoCFrac: i.maxSoCFrac ?? 0.95,
    initialSoCFrac: i.initialSoCFrac ?? 0.5,
    inverterLimitKW: i.inverterLimitKW ?? Infinity,
    exportLimitKW: i.exportLimitKW ?? Infinity,
    evMaxKW: i.evMaxKW ?? 7.2,
    evPlugInHour: i.evPlugInHour ?? 18,
    evDepartHour: i.evDepartHour ?? 7,
  };
}

/** Hours in the EV plug-in window, in chronological order from plug-in. */
export function evWindowHours(plugIn: number, depart: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < HOURS; k++) {
    const h = (plugIn + k) % HOURS;
    if (k > 0 && h === depart) break;
    out.push(h);
  }
  return out;
}

const sum = (a: number[]) => a.reduce((s, v) => s + v, 0);
const zeros = () => new Array<number>(HOURS).fill(0);

function gridFlows(netKW: number, exportLimit: number) {
  const imp = Math.max(0, netKW);
  const surplus = Math.max(0, -netKW);
  const exp = Math.min(surplus, exportLimit);
  return { imp, exp, cur: surplus - exp };
}

/** Immediate-charge EV schedule used for the baseline. */
function baselineEv(c: ResolvedConfig, kwh: number, window: number[]) {
  const ev = zeros();
  let rem = kwh;
  for (const h of window) {
    const e = Math.min(c.evMaxKW, rem);
    ev[h] = e;
    rem -= e;
    if (rem <= EPS) break;
  }
  return ev;
}

/** Greedy deterministic EV placement into low-carbon / surplus / low-import hours. */
function optimizedEv(
  c: ResolvedConfig,
  kwh: number,
  window: number[],
  loadKW: number[],
  renewableKW: number[],
  carbon: number[],
) {
  const ev = zeros();
  const capacity = Math.min(kwh, window.length * c.evMaxKW);
  const maxCarbon = Math.max(1, ...carbon);
  const baseNet = loadKW.map((l, h) => l - renewableKW[h]);
  const maxNet = Math.max(1, ...baseNet.map(Math.abs));
  const STEP = 0.1;
  let rem = capacity;
  let guard = 0;
  while (rem > EPS && guard++ < 200000) {
    let best = -1;
    let bestKey = Infinity;
    for (const h of window) {
      if (c.evMaxKW - ev[h] <= EPS) continue;
      const n = baseNet[h] + ev[h];
      // Surplus hours first (free clean energy), then blend of carbon + import level.
      const key = n < 0 ? -1e6 + n : (carbon[h] / maxCarbon) * 50 + (n / maxNet) * 50;
      if (key < bestKey - EPS) {
        bestKey = key;
        best = h;
      }
    }
    if (best < 0) break;
    const add = Math.min(STEP, rem, c.evMaxKW - ev[best]);
    ev[best] += add;
    rem -= add;
  }
  return ev;
}

interface DpOutcome {
  charge: number[];
  discharge: number[];
  soc: number[];
  net: number[];
  carbonKg: number;
  peak: number;
}

export function optimize(input: MicrogridInput): OptimizationResult {
  const errs = validateInput(input);
  if (errs.length) throw new GridShiftInputError(errs);
  const c = resolve(input);
  const warnings: string[] = [];

  const clippedKW = input.solarKW.map((s) => Math.max(0, s - c.inverterLimitKW));
  const renewableKW = input.solarKW.map((s, h) => Math.min(s, c.inverterLimitKW) + input.windKW[h]);
  const clippedKWh = sum(clippedKW);
  if (clippedKWh > 0.01)
    warnings.push(
      `Inverter clipping removes ${clippedKWh.toFixed(1)} kWh of solar before dispatch; this loss is unavoidable with an AC-coupled battery and is NOT counted as avoided curtailment.`,
    );

  const window = evWindowHours(c.evPlugInHour, c.evDepartHour);
  const evRequested = input.evFlexibleKWh;
  const evFeasible = window.length * c.evMaxKW;
  if (evRequested > evFeasible + EPS)
    warnings.push(
      `EV request of ${evRequested.toFixed(1)} kWh exceeds what the ${window.length} h plug-in window at ${c.evMaxKW} kW can deliver (${evFeasible.toFixed(1)} kWh); the remainder is reported as unmet.`,
    );

  // ---- Baseline (no battery, immediate EV charge)
  const evBase = baselineEv(c, evRequested, window);
  const baseline: BaselineSchedule = {
    renewableUsedKW: zeros(),
    evKW: evBase,
    importKW: zeros(),
    exportKW: zeros(),
    curtailedKW: zeros(),
  };
  for (let h = 0; h < HOURS; h++) {
    const net = input.loadKW[h] + evBase[h] - renewableKW[h];
    const f = gridFlows(net, c.exportLimitKW);
    baseline.importKW[h] = f.imp;
    baseline.exportKW[h] = f.exp;
    baseline.curtailedKW[h] = f.cur;
    baseline.renewableUsedKW[h] = Math.min(renewableKW[h], input.loadKW[h] + evBase[h]);
  }

  // ---- Optimized EV
  const evOpt = optimizedEv(c, evRequested, window, input.loadKW, renewableKW, input.carbonGPerKWh);
  const netPreBattery = input.loadKW.map((l, h) => l + evOpt[h] - renewableKW[h]);

  // ---- Battery dispatch
  const hasBattery = input.batteryCapacityKWh > 0 && (input.maxChargeKW > 0 || input.maxDischargeKW > 0);
  if (input.batteryCapacityKWh === 0) warnings.push('Battery capacity is 0 kWh: only EV load shifting is applied.');
  const baseCarbonKg = baseline.importKW.reduce((s, v, h) => s + (v * input.carbonGPerKWh[h]) / 1000, 0);

  let outcome: DpOutcome;
  if (hasBattery) {
    outcome = dispatchBattery(input, c, netPreBattery, baseCarbonKg);
  } else {
    outcome = evaluate(input, c, netPreBattery, zeros(), zeros(), zeros());
  }

  const optimized: OptimizedSchedule = {
    renewableUsedKW: zeros(),
    evKW: evOpt,
    importKW: zeros(),
    exportKW: zeros(),
    curtailedKW: zeros(),
    batteryChargeKW: outcome.charge,
    batteryDischargeKW: outcome.discharge,
    socKWh: outcome.soc,
  };
  for (let h = 0; h < HOURS; h++) {
    const net = outcome.net[h];
    const f = gridFlows(net, c.exportLimitKW);
    optimized.importKW[h] = f.imp;
    optimized.exportKW[h] = f.exp;
    optimized.curtailedKW[h] = f.cur;
    optimized.renewableUsedKW[h] = Math.min(renewableKW[h], input.loadKW[h] + evOpt[h] + outcome.charge[h]);
  }

  const evDelivered = sum(evOpt);
  const evUnmet = Math.max(0, evRequested - evDelivered);
  const throughput = sum(outcome.charge) + sum(outcome.discharge);
  const sq = Math.sqrt(c.eta);
  const acIn = sum(outcome.charge);
  const acOut = sum(outcome.discharge);
  // Chemical energy change; whatever AC energy is not stored or delivered was lost as heat.
  const storedDelta = acIn * sq - acOut / sq;
  const batteryLoss = hasBattery ? Math.max(0, acIn - acOut - storedDelta) : 0;

  const renewTotal = sum(renewableKW);
  const baseCurt = sum(baseline.curtailedKW);
  const optCurt = sum(optimized.curtailedKW);
  const baseCO2 = baseCarbonKg;
  const optCO2 = optimized.importKW.reduce((s, v, h) => s + (v * input.carbonGPerKWh[h]) / 1000, 0);
  const basePeak = Math.max(0, ...baseline.importKW);
  const optPeak = Math.max(0, ...optimized.importKW);

  if (optCO2 > baseCO2 + 1e-6)
    warnings.push('Optimized plan emits slightly more CO2 than baseline for this profile (peak shaving was prioritised or losses outweigh gains).');
  if (basePeak <= EPS) warnings.push('Baseline never imports from the grid, so peak reduction is reported as 0%.');

  const metrics: Metrics = {
    baselinePeakImportKW: basePeak,
    optimizedPeakImportKW: optPeak,
    peakImportReductionPct: basePeak > EPS ? ((basePeak - optPeak) / basePeak) * 100 : 0,
    baselineCurtailedKWh: baseCurt,
    optimizedCurtailedKWh: optCurt,
    curtailmentAvoidedKWh: baseCurt - optCurt,
    baselineCO2Kg: baseCO2,
    optimizedCO2Kg: optCO2,
    netCO2AvoidedKg: baseCO2 - optCO2,
    baselineImportKWh: sum(baseline.importKW),
    optimizedImportKWh: sum(optimized.importKW),
    batteryLossKWh: batteryLoss,
    batteryThroughputKWh: throughput,
    equivalentFullCycles:
      input.batteryCapacityKWh > 0 ? sum(outcome.discharge) / sq / (input.batteryCapacityKWh * (c.maxSoCFrac - c.minSoCFrac)) : 0,
    inverterClippedKWh: clippedKWh,
    evRequestedKWh: evRequested,
    evDeliveredKWh: evDelivered,
    evUnmetKWh: evUnmet,
    baselineRenewableUtilPct: renewTotal > EPS ? (sum(baseline.renewableUsedKW) / renewTotal) * 100 : 0,
    optimizedRenewableUtilPct: renewTotal > EPS ? (sum(optimized.renewableUsedKW) / renewTotal) * 100 : 0,
  };

  return { config: c, renewableKW, clippedKW, baseline, optimized, metrics, warnings };
}

function initialSoc(input: MicrogridInput, c: ResolvedConfig) {
  return c.initialSoCFrac * input.batteryCapacityKWh;
}

/** Evaluate a fixed battery schedule against pre-battery net load. */
function evaluate(
  input: MicrogridInput,
  c: ResolvedConfig,
  net0: number[],
  charge: number[],
  discharge: number[],
  soc: number[],
): DpOutcome {
  const net = net0.map((n, h) => n + charge[h] - discharge[h]);
  let carbonKg = 0;
  let peak = 0;
  for (let h = 0; h < HOURS; h++) {
    const imp = Math.max(0, net[h]);
    carbonKg += (imp * input.carbonGPerKWh[h]) / 1000;
    peak = Math.max(peak, imp);
  }
  void c;
  const socOut = soc.length ? soc : new Array<number>(HOURS).fill(initialSoc(input, c));
  return { charge, discharge, soc: socOut, net, carbonKg, peak };
}

function dispatchBattery(input: MicrogridInput, c: ResolvedConfig, net0: number[], baseCarbonKg: number): DpOutcome {
  const N = 100;
  const cap = input.batteryCapacityKWh;
  const socMin = c.minSoCFrac * cap;
  const usable = (c.maxSoCFrac - c.minSoCFrac) * cap;
  const step = usable / N;
  const sq = Math.sqrt(c.eta);
  const i0 = Math.min(N, Math.max(0, Math.round((initialSoc(input, c) - socMin) / step)));
  const CURTAIL_PEN = 0.05; // kgCO2e-equivalent per wasted clean kWh
  const CYCLE_PEN = 0.0005; // tiny tie-break against pointless cycling
  const CAP_PEN = 100; // per kW above the cap

  const peak0 = Math.max(0, ...net0);
  const caps: number[] = [Infinity];
  if (peak0 > EPS) for (let k = 1; k <= 18; k++) caps.push(peak0 * (1 - k * 0.05));

  const run = (P: number): DpOutcome => {
    const V = new Float64Array((HOURS + 1) * (N + 1)).fill(Infinity);
    const pol = new Int16Array(HOURS * (N + 1)).fill(-1);
    for (let j = i0; j <= N; j++) V[HOURS * (N + 1) + j] = 0;
    for (let h = HOURS - 1; h >= 0; h--) {
      const n = net0[h];
      const ci = input.carbonGPerKWh[h] / 1000;
      for (let i = 0; i <= N; i++) {
        let best = Infinity;
        let bj = -1;
        for (let j = 0; j <= N; j++) {
          const next = V[(h + 1) * (N + 1) + j];
          if (next === Infinity) continue;
          const dE = (j - i) * step;
          let ch = 0;
          let dis = 0;
          if (dE > 0) {
            ch = dE / sq;
            if (ch > input.maxChargeKW + 1e-7) continue;
          } else if (dE < 0) {
            dis = -dE * sq;
            if (dis > input.maxDischargeKW + 1e-7 || dis > Math.max(0, n) + 1e-7) continue;
          }
          const f = gridFlows(n + ch - dis, c.exportLimitKW);
          const cost =
            f.imp * ci + CURTAIL_PEN * f.cur + CYCLE_PEN * (ch + dis) + CAP_PEN * Math.max(0, f.imp - P) + next;
          if (cost < best - 1e-12) {
            best = cost;
            bj = j;
          }
        }
        V[h * (N + 1) + i] = best;
        pol[h * (N + 1) + i] = bj;
      }
    }
    const charge = zeros();
    const discharge = zeros();
    const soc = zeros();
    let i = i0;
    for (let h = 0; h < HOURS; h++) {
      const j = pol[h * (N + 1) + i];
      const dE = (j - i) * step;
      if (dE > 0) charge[h] = dE / sq;
      else if (dE < 0) discharge[h] = -dE * sq;
      soc[h] = socMin + j * step;
      i = j;
    }
    return evaluate(input, c, net0, charge, discharge, soc);
  };

  const outcomes = caps.map(run);
  const cMin = Math.min(...outcomes.map((o) => o.carbonKg));
  const tol = Math.max(0.05 * baseCarbonKg, 0.01);
  let pick = outcomes[0];
  for (const o of outcomes) {
    if (o.carbonKg > cMin + tol) continue;
    if (o.peak < pick.peak - 1e-6 || (Math.abs(o.peak - pick.peak) <= 1e-6 && o.carbonKg < pick.carbonKg)) pick = o;
  }
  if (pick.carbonKg > cMin + tol) pick = outcomes.find((o) => o.carbonKg === cMin) ?? outcomes[0];
  return pick;
}
