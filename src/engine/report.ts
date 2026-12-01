import type { MicrogridInput, OptimizationResult } from './optimizer';

const f = (v: number, d = 1) => v.toFixed(d);

export function buildJsonReport(name: string, input: MicrogridInput, r: OptimizationResult): string {
  return JSON.stringify(
    {
      tool: 'GridShift',
      scenario: name,
      input,
      assumptions: r.config,
      metrics: r.metrics,
      warnings: r.warnings,
      schedule: {
        baseline: r.baseline,
        optimized: r.optimized,
      },
    },
    (_k, v) => (v === Infinity ? 'Infinity' : v),
    2,
  );
}

export function buildMarkdownReport(name: string, input: MicrogridInput, r: OptimizationResult): string {
  const m = r.metrics;
  const rows = Array.from({ length: 24 }, (_, h) => {
    const b = r.baseline;
    const o = r.optimized;
    return `| ${String(h).padStart(2, '0')}:00 | ${f(r.renewableKW[h])} | ${f(input.loadKW[h])} | ${input.carbonGPerKWh[h]} | ${f(b.importKW[h])} | ${f(o.importKW[h])} | ${f(o.evKW[h])} | ${f(o.batteryChargeKW[h] - o.batteryDischargeKW[h])} | ${f(o.socKWh[h])} |`;
  });
  return [
    `# GridShift Impact Report: ${name}`,
    '',
    `Battery: ${input.batteryCapacityKWh} kWh (${input.maxChargeKW}/${input.maxDischargeKW} kW, ${(r.config.eta * 100).toFixed(0)}% round-trip) | Flexible EV load: ${input.evFlexibleKWh} kWh`,
    '',
    '## Outcome (baseline vs optimized)',
    '',
    '| Metric | Baseline | Optimized | Change |',
    '|---|---:|---:|---:|',
    `| Peak grid import (kW) | ${f(m.baselinePeakImportKW)} | ${f(m.optimizedPeakImportKW)} | -${f(m.peakImportReductionPct)}% |`,
    `| Renewable curtailed (kWh) | ${f(m.baselineCurtailedKWh)} | ${f(m.optimizedCurtailedKWh)} | ${f(m.curtailmentAvoidedKWh)} kWh avoided |`,
    `| Grid CO2 (kg) | ${f(m.baselineCO2Kg)} | ${f(m.optimizedCO2Kg)} | ${f(m.netCO2AvoidedKg)} kg avoided |`,
    `| Grid import (kWh) | ${f(m.baselineImportKWh)} | ${f(m.optimizedImportKWh)} | ${f(m.baselineImportKWh - m.optimizedImportKWh)} kWh |`,
    `| Renewable utilisation (%) | ${f(m.baselineRenewableUtilPct)} | ${f(m.optimizedRenewableUtilPct)} | |`,
    '',
    '## Physical accounting',
    '',
    `- Battery round-trip loss: ${f(m.batteryLossKWh)} kWh (already included in net CO2)`,
    `- Battery throughput: ${f(m.batteryThroughputKWh)} kWh, ${f(m.equivalentFullCycles, 2)} equivalent full cycles`,
    `- Inverter clipping (unavoidable): ${f(m.inverterClippedKWh)} kWh`,
    `- EV energy delivered: ${f(m.evDeliveredKWh)} / ${f(m.evRequestedKWh)} kWh (unmet ${f(m.evUnmetKWh)} kWh)`,
    '',
    ...(r.warnings.length ? ['## Warnings', '', ...r.warnings.map((w) => `- ${w}`), ''] : []),
    '## Hourly schedule (kW unless noted)',
    '',
    '| Hour | Renewable | Load | gCO2/kWh | Import (base) | Import (opt) | EV (opt) | Battery net (+chg/-dis) | SoC kWh |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...rows,
    '',
    '_Generated client-side by GridShift. Deterministic model; see README for limitations._',
    '',
  ].join('\n');
}
