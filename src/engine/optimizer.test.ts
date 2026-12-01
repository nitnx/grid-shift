import { describe, expect, it } from 'vitest';
import { GridShiftInputError, evWindowHours, optimize, validateInput, type MicrogridInput } from './optimizer';
import { PRESETS } from '../data/presets';
import { buildJsonReport, buildMarkdownReport } from './report';

const flat = (v: number) => new Array<number>(24).fill(v);
const sumA = (a: number[]) => a.reduce((s, v) => s + v, 0);

/** Midday solar surplus + evening peak, with a tight export limit. */
function duckInput(over: Partial<MicrogridInput> = {}): MicrogridInput {
  return {
    solarKW: Array.from({ length: 24 }, (_, h) => (h >= 9 && h <= 15 ? 100 : 0)),
    windKW: flat(0),
    loadKW: Array.from({ length: 24 }, (_, h) => (h >= 18 && h <= 21 ? 80 : 30)),
    carbonGPerKWh: Array.from({ length: 24 }, (_, h) => (h >= 18 && h <= 21 ? 600 : 300)),
    batteryCapacityKWh: 300,
    maxChargeKW: 80,
    maxDischargeKW: 80,
    evFlexibleKWh: 0,
    exportLimitKW: 10,
    ...over,
  };
}

describe('GridShift optimizer', () => {
  it('keeps battery SoC within configured bounds every hour', () => {
    for (const p of PRESETS) {
      const r = optimize(p.input);
      const cap = p.input.batteryCapacityKWh;
      for (const s of r.optimized.socKWh) {
        expect(s).toBeGreaterThanOrEqual(r.config.minSoCFrac * cap - 1e-6);
        expect(s).toBeLessThanOrEqual(r.config.maxSoCFrac * cap + 1e-6);
      }
    }
  });

  it('respects battery charge/discharge power limits', () => {
    const r = optimize(duckInput({ maxChargeKW: 25, maxDischargeKW: 15 }));
    expect(Math.max(...r.optimized.batteryChargeKW)).toBeLessThanOrEqual(25 + 1e-6);
    expect(Math.max(...r.optimized.batteryDischargeKW)).toBeLessThanOrEqual(15 + 1e-6);
  });

  it('applies round-trip efficiency loss: energy out never exceeds energy in x efficiency', () => {
    const eta = 0.8;
    const r = optimize(duckInput({ roundTripEfficiency: eta }));
    const o = r.optimized;
    const acIn = sumA(o.batteryChargeKW);
    const acOut = sumA(o.batteryDischargeKW);
    expect(acIn).toBeGreaterThan(0);
    // end SoC >= start SoC, so delivered energy is bounded by charged energy * eta
    expect(acOut).toBeLessThanOrEqual(acIn * eta + 1e-6);
    expect(r.metrics.batteryLossKWh).toBeGreaterThan(0);
  });

  it('a lossier battery avoids less CO2 than a more efficient one', () => {
    const good = optimize(duckInput({ roundTripEfficiency: 0.95 })).metrics.netCO2AvoidedKg;
    const bad = optimize(duckInput({ roundTripEfficiency: 0.6 })).metrics.netCO2AvoidedKg;
    expect(good).toBeGreaterThan(bad);
  });

  it('conserves energy every hour (sources == sinks)', () => {
    for (const p of PRESETS) {
      const r = optimize(p.input);
      const o = r.optimized;
      for (let h = 0; h < 24; h++) {
        const sources = o.importKW[h] + r.renewableKW[h] + o.batteryDischargeKW[h];
        const sinks = p.input.loadKW[h] + o.evKW[h] + o.batteryChargeKW[h] + o.exportKW[h] + o.curtailedKW[h];
        expect(sources).toBeCloseTo(sinks, 6);
      }
    }
  });

  it('reduces renewable curtailment when a battery can absorb midday surplus', () => {
    const r = optimize(duckInput());
    expect(r.metrics.baselineCurtailedKWh).toBeGreaterThan(0);
    expect(r.metrics.curtailmentAvoidedKWh).toBeGreaterThan(100);
    expect(r.metrics.optimizedCurtailedKWh).toBeLessThan(r.metrics.baselineCurtailedKWh);
  });

  it('avoids net CO2 on the Solar Duck Curve preset, including losses', () => {
    const p = PRESETS.find((x) => x.id === 'duck')!;
    const r = optimize(p.input);
    expect(r.metrics.netCO2AvoidedKg).toBeGreaterThan(0);
    expect(r.metrics.curtailmentAvoidedKWh).toBeGreaterThan(0);
  });

  it('shaves the grid import peak on the Industrial Peak Shave preset', () => {
    const p = PRESETS.find((x) => x.id === 'industrial')!;
    const r = optimize(p.input);
    expect(r.metrics.optimizedPeakImportKW).toBeLessThan(r.metrics.baselinePeakImportKW);
    expect(r.metrics.peakImportReductionPct).toBeGreaterThan(10);
  });

  it('shifts flexible EV load out of the evening peak window', () => {
    const input = duckInput({ evFlexibleKWh: 60, evMaxKW: 20, evPlugInHour: 17, evDepartHour: 7 });
    const r = optimize(input);
    expect(sumA(r.optimized.evKW)).toBeCloseTo(60, 3);
    const eveningBase = sumA(r.baseline.evKW.slice(18, 22));
    const eveningOpt = sumA(r.optimized.evKW.slice(18, 22));
    expect(eveningOpt).toBeLessThan(eveningBase);
    for (const e of r.optimized.evKW) expect(e).toBeLessThanOrEqual(20 + 1e-6);
  });

  it('never charges EV outside the plug-in window and reports unmet energy honestly', () => {
    const r = optimize(duckInput({ evFlexibleKWh: 500, evMaxKW: 7.2, evPlugInHour: 22, evDepartHour: 6 }));
    const win = evWindowHours(22, 6);
    r.optimized.evKW.forEach((e, h) => {
      if (!win.includes(h)) expect(e).toBe(0);
    });
    expect(r.metrics.evUnmetKWh).toBeCloseTo(500 - win.length * 7.2, 3);
    expect(r.warnings.some((w) => w.includes('unmet'))).toBe(true);
  });

  it('reports inverter clipping separately and never counts it as avoided curtailment', () => {
    const r = optimize(duckInput({ inverterLimitKW: 60 }));
    expect(r.metrics.inverterClippedKWh).toBeCloseTo(7 * 40, 6);
    expect(r.renewableKW[12]).toBeCloseTo(60, 6);
    expect(r.warnings.some((w) => w.toLowerCase().includes('clipping'))).toBe(true);
  });

  it('with zero battery and zero EV, optimized equals baseline', () => {
    const r = optimize(duckInput({ batteryCapacityKWh: 0 }));
    expect(r.optimized.importKW).toEqual(r.baseline.importKW);
    expect(r.metrics.netCO2AvoidedKg).toBeCloseTo(0, 9);
    expect(r.metrics.batteryThroughputKWh).toBe(0);
  });

  it('is deterministic', () => {
    const p = PRESETS[1].input;
    expect(optimize(p)).toEqual(optimize(p));
  });

  it('rejects empty, wrong-length, negative and NaN input', () => {
    const ok = duckInput();
    expect(() => optimize({ ...ok, solarKW: [] })).toThrow(GridShiftInputError);
    expect(() => optimize({ ...ok, loadKW: flat(1).slice(0, 23) })).toThrow(/exactly 24/);
    expect(() => optimize({ ...ok, windKW: flat(-1) })).toThrow(/non-negative/);
    expect(() => optimize({ ...ok, carbonGPerKWh: [NaN, ...flat(1).slice(1)] })).toThrow(GridShiftInputError);
    expect(() => optimize({ ...ok, batteryCapacityKWh: -5 })).toThrow(GridShiftInputError);
    expect(() => optimize({ ...ok, roundTripEfficiency: 1.2 })).toThrow(/roundTripEfficiency/);
    expect(() => optimize({ ...ok, minSoCFrac: 0.9, maxSoCFrac: 0.2 })).toThrow(/SoC bounds/);
    expect(validateInput(undefined as unknown as MicrogridInput)).toHaveLength(1);
  });

  it('handles an all-zero day without NaN', () => {
    const r = optimize({
      solarKW: flat(0),
      windKW: flat(0),
      loadKW: flat(0),
      carbonGPerKWh: flat(0),
      batteryCapacityKWh: 100,
      maxChargeKW: 50,
      maxDischargeKW: 50,
      evFlexibleKWh: 0,
    });
    expect(r.metrics.peakImportReductionPct).toBe(0);
    for (const v of Object.values(r.metrics)) expect(Number.isFinite(v)).toBe(true);
  });

  it('produces parseable JSON and Markdown reports', () => {
    const p = PRESETS[0];
    const r = optimize(p.input);
    const json = JSON.parse(buildJsonReport(p.name, p.input, r));
    expect(json.metrics.netCO2AvoidedKg).toBeCloseTo(r.metrics.netCO2AvoidedKg, 9);
    const md = buildMarkdownReport(p.name, p.input, r);
    expect(md).toContain('# GridShift Impact Report');
    expect(md.split('\n').filter((l) => /^\| \d\d:00/.test(l))).toHaveLength(24);
  });
});
