import { useMemo, useState } from 'react';
import DispatchChart from './components/DispatchChart';
import { PRESETS } from './data/presets';
import { GridShiftInputError, optimize, type MicrogridInput, type OptimizationResult } from './engine/optimizer';
import { buildJsonReport, buildMarkdownReport } from './engine/report';

function download(filename: string, text: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const n = (v: number, d = 0) => v.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });

function Stat({ label, value, unit, sub, tone }: { label: string; value: string; unit: string; sub: string; tone?: 'good' | 'warn' }) {
  return (
    <div className={`stat ${tone ?? ''}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">
        {value}
        <small>{unit}</small>
      </span>
      <span className="stat-sub">{sub}</span>
    </div>
  );
}

export default function App() {
  const [presetId, setPresetId] = useState(PRESETS[0].id);
  const preset = PRESETS.find((p) => p.id === presetId)!;
  const [battery, setBattery] = useState(preset.input.batteryCapacityKWh);
  const [ev, setEv] = useState(preset.input.evFlexibleKWh);
  const [eff, setEff] = useState(Math.round((preset.input.roundTripEfficiency ?? 0.9) * 100));
  const [hour, setHour] = useState(19);
  const [copied, setCopied] = useState(false);

  const choose = (id: string) => {
    const p = PRESETS.find((x) => x.id === id)!;
    setPresetId(id);
    setBattery(p.input.batteryCapacityKWh);
    setEv(p.input.evFlexibleKWh);
    setEff(Math.round((p.input.roundTripEfficiency ?? 0.9) * 100));
  };

  const input: MicrogridInput = useMemo(
    () => ({
      ...preset.input,
      batteryCapacityKWh: battery,
      maxChargeKW: battery * preset.cRate,
      maxDischargeKW: battery * preset.cRate,
      evFlexibleKWh: ev,
      roundTripEfficiency: eff / 100,
    }),
    [preset, battery, ev, eff],
  );

  const { result, error } = useMemo<{ result: OptimizationResult | null; error: string | null }>(() => {
    try {
      return { result: optimize(input), error: null };
    } catch (e) {
      return { result: null, error: e instanceof GridShiftInputError ? e.errors.join('; ') : String(e) };
    }
  }, [input]);

  const md = useMemo(() => (result ? buildMarkdownReport(preset.name, input, result) : ''), [result, preset, input]);

  if (!result) {
    return (
      <main className="wrap">
        <p role="alert" className="error">Input error: {error}</p>
      </main>
    );
  }
  const m = result.metrics;
  const o = result.optimized;
  const b = result.baseline;
  const carbonPct = m.baselineCO2Kg > 0 ? (m.netCO2AvoidedKg / m.baselineCO2Kg) * 100 : 0;
  // Everyday equivalence: ~0.4 kgCO2 per km driven by an average petrol car (rough, labelled as such).
  const kmEq = Math.max(0, m.netCO2AvoidedKg) / 0.2;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="wrap">
      <header className="hero">
        <div>
          <p className="eyebrow">Green Shift Hacks · energy, grid &amp; climate resilience</p>
          <h1>
            <span className="bolt" aria-hidden="true">⚡</span> GridShift
          </h1>
          <p className="lede">
            Smart microgrid dispatch that stores renewable surplus, shifts EV charging, and cuts carbon and peak demand —
            computed entirely in your browser with a deterministic, physics-honest optimizer.
          </p>
        </div>
      </header>

      <section aria-label="Scenario presets" className="presets">
        {PRESETS.map((p) => (
          <button key={p.id} className={`preset ${p.id === presetId ? 'active' : ''}`} onClick={() => choose(p.id)} aria-pressed={p.id === presetId}>
            <strong>{p.name}</strong>
            <span>{p.tagline}</span>
          </button>
        ))}
      </section>
      <p className="desc">{preset.description}</p>

      <div className="grid">
        <section className="card controls" aria-label="Controls">
          <h2>Tune the microgrid</h2>
          <label>
            <span>Battery size <b>{n(battery)} kWh</b></span>
            <input type="range" min={0} max={1200} step={10} value={battery} onChange={(e) => setBattery(+e.target.value)} />
            <em>Power rating {n(battery * preset.cRate, 0)} kW ({preset.cRate}C), SoC window 10–95%</em>
          </label>
          <label>
            <span>Flexible EV load <b>{n(ev)} kWh</b></span>
            <input type="range" min={0} max={300} step={5} value={ev} onChange={(e) => setEv(+e.target.value)} />
            <em>
              Plugged in {String(preset.input.evPlugInHour).padStart(2, '0')}:00 → {String(preset.input.evDepartHour).padStart(2, '0')}:00, max {preset.input.evMaxKW} kW
            </em>
          </label>
          <label>
            <span>Battery round-trip efficiency <b>{eff}%</b></span>
            <input type="range" min={60} max={98} step={1} value={eff} onChange={(e) => setEff(+e.target.value)} />
            <em>Losses are charged against the CO₂ result.</em>
          </label>
          <dl className="facts">
            <div><dt>Inverter limit</dt><dd>{preset.input.inverterLimitKW} kW</dd></div>
            <div><dt>Export limit</dt><dd>{preset.input.exportLimitKW} kW</dd></div>
          </dl>
        </section>

        <section className="card outcome" aria-label="Outcome comparison">
          <h2>Safer, greener outcome</h2>
          <div className="stats">
            <Stat label="Net CO₂ avoided" value={n(m.netCO2AvoidedKg, 1)} unit=" kg" sub={`${n(carbonPct, 1)}% of baseline ${n(m.baselineCO2Kg, 0)} kg`} tone={m.netCO2AvoidedKg > 0 ? 'good' : 'warn'} />
            <Stat label="Peak import cut" value={n(m.peakImportReductionPct, 1)} unit="%" sub={`${n(m.baselinePeakImportKW, 0)} → ${n(m.optimizedPeakImportKW, 0)} kW`} tone={m.peakImportReductionPct > 0 ? 'good' : 'warn'} />
            <Stat label="Curtailment avoided" value={n(m.curtailmentAvoidedKWh, 1)} unit=" kWh" sub={`${n(m.baselineCurtailedKWh, 0)} → ${n(m.optimizedCurtailedKWh, 0)} kWh wasted`} tone={m.curtailmentAvoidedKWh > 0 ? 'good' : undefined} />
            <Stat label="Renewable use" value={n(m.optimizedRenewableUtilPct, 1)} unit="%" sub={`was ${n(m.baselineRenewableUtilPct, 1)}%`} />
          </div>
          <table className="compare">
            <thead>
              <tr><th></th><th>Baseline</th><th>Optimized</th></tr>
            </thead>
            <tbody>
              <tr><th scope="row">Grid import</th><td>{n(m.baselineImportKWh)} kWh</td><td>{n(m.optimizedImportKWh)} kWh</td></tr>
              <tr><th scope="row">Grid CO₂</th><td>{n(m.baselineCO2Kg, 1)} kg</td><td>{n(m.optimizedCO2Kg, 1)} kg</td></tr>
              <tr><th scope="row">Evening 18–22h EV load</th><td>{n(b.evKW.slice(18, 22).reduce((s, v) => s + v, 0))} kWh</td><td>{n(o.evKW.slice(18, 22).reduce((s, v) => s + v, 0))} kWh</td></tr>
              <tr><th scope="row">Battery cycles / losses</th><td>–</td><td>{n(m.equivalentFullCycles, 2)} cycles / {n(m.batteryLossKWh, 1)} kWh</td></tr>
              <tr><th scope="row">EV energy delivered</th><td>{n(b.evKW.reduce((s, v) => s + v, 0))} kWh</td><td>{n(m.evDeliveredKWh)} kWh</td></tr>
            </tbody>
          </table>
          <p className="so-what">
            <b>Safer:</b> {n(m.baselinePeakImportKW - m.optimizedPeakImportKW, 0)} kW less peak stress on the feeder when the grid is tightest.{' '}
            <b>Greener:</b> {n(Math.max(0, m.netCO2AvoidedKg), 0)} kg CO₂ not emitted today (≈ {n(kmEq, 0)} km of average car driving, rough 0.2 kg/km).
          </p>
          {(m.inverterClippedKWh > 0.01 || m.evUnmetKWh > 0.01) && (
            <ul className="warnings" aria-label="Physical constraints">
              {result.warnings.map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
        </section>
      </div>

      <section className="card" aria-label="Dispatch chart">
        <div className="chart-head">
          <h2>24-hour dispatch &amp; carbon intensity</h2>
          <label className="hour-pick">
            Inspect hour
            <input type="range" min={0} max={23} value={hour} onChange={(e) => setHour(+e.target.value)} aria-valuetext={`${hour}:00`} />
          </label>
        </div>
        <DispatchChart input={input} result={result} hour={hour} onHour={setHour} />
        <table className="readout" aria-live="polite">
          <caption>{String(hour).padStart(2, '0')}:00 detail (kW)</caption>
          <tbody>
            <tr>
              <td>Renewable <b>{n(result.renewableKW[hour], 1)}</b></td>
              <td>Load <b>{n(input.loadKW[hour], 1)}</b></td>
              <td>Carbon <b>{input.carbonGPerKWh[hour]}</b> g/kWh</td>
              <td>Import base <b>{n(b.importKW[hour], 1)}</b></td>
              <td>Import opt <b>{n(o.importKW[hour], 1)}</b></td>
              <td>EV opt <b>{n(o.evKW[hour], 1)}</b></td>
              <td>Battery <b>{n(o.batteryChargeKW[hour] - o.batteryDischargeKW[hour], 1)}</b></td>
              <td>SoC <b>{n(o.socKWh[hour], 0)}</b> kWh</td>
              <td>Curtailed <b>{n(b.curtailedKW[hour], 1)} → {n(o.curtailedKW[hour], 1)}</b></td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="card" aria-label="Impact report">
        <div className="chart-head">
          <h2>Impact report</h2>
          <div className="btns">
            <button onClick={() => download('gridshift-report.md', md, 'text/markdown')}>Download Markdown</button>
            <button onClick={() => download('gridshift-report.json', buildJsonReport(preset.name, input, result), 'application/json')}>Download JSON</button>
            <button onClick={copy}>{copied ? 'Copied ✓' : 'Copy Markdown'}</button>
          </div>
        </div>
        <pre className="report" tabIndex={0}>{md.split('\n').slice(0, 24).join('\n')}{'\n…'}</pre>
      </section>

      <footer>
        Deterministic hourly model, no network calls. Not a substitute for site-specific engineering study — see README limitations.{' '}
        <a href="https://github.com/nitnx/grid-shift">Source (MIT)</a>
      </footer>
    </div>
  );
}
