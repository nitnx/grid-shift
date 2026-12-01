import type { MicrogridInput, OptimizationResult } from '../engine/optimizer';

interface Props {
  input: MicrogridInput;
  result: OptimizationResult;
  hour: number;
  onHour: (h: number) => void;
}

const W = 920;
const L = 52;
const R = 52;
const PW = W - L - R;

const xAt = (h: number) => L + ((h + 0.5) / 24) * PW;
const line = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

function niceMax(v: number) {
  if (v <= 0) return 10;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

export default function DispatchChart({ input, result, hour, onHour }: Props) {
  const { baseline: b, optimized: o, renewableKW } = result;

  // ---- Top panel: power flows + carbon
  const TOP = { y: 16, h: 250 };
  const maxKW = niceMax(Math.max(...renewableKW, ...b.importKW, ...o.importKW, ...input.loadKW.map((l, h) => l + o.evKW[h])) * 1.05);
  const maxCI = niceMax(Math.max(...input.carbonGPerKWh) * 1.05);
  const yKW = (v: number) => TOP.y + TOP.h - (v / maxKW) * TOP.h;
  const yCI = (v: number) => TOP.y + TOP.h - (v / maxCI) * TOP.h;
  const stepPath = (arr: number[], y: (v: number) => number) =>
    line(arr.flatMap((v, h): [number, number][] => [[L + (h / 24) * PW, y(v)], [L + ((h + 1) / 24) * PW, y(v)]]));
  const areaPath =
    stepPath(renewableKW, yKW) + ` L${L + PW},${yKW(0)} L${L},${yKW(0)} Z`;
  const demand = input.loadKW.map((l, h) => l + o.evKW[h]);

  // ---- Bottom panel: battery & EV
  const BOT = { y: TOP.y + TOP.h + 56, h: 130 };
  const maxBat = niceMax(Math.max(1, ...o.batteryChargeKW, ...o.batteryDischargeKW, ...o.evKW, ...b.evKW));
  const yMid = BOT.y + BOT.h / 2;
  const yBat = (v: number) => yMid - (v / maxBat) * (BOT.h / 2);
  const cap = Math.max(1, input.batteryCapacityKWh);
  const ySoc = (v: number) => BOT.y + BOT.h - (v / cap) * BOT.h;
  const H = BOT.y + BOT.h + 34;
  const slot = PW / 24;
  const gridTicks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <figure className="chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="24-hour dispatch chart comparing baseline and optimized grid import against renewable generation and grid carbon intensity, with battery and EV schedule below"
      >
        {/* grid + axes */}
        {gridTicks.map((t) => (
          <g key={t}>
            <line x1={L} x2={L + PW} y1={yKW(t * maxKW)} y2={yKW(t * maxKW)} className="gridline" />
            <text x={L - 8} y={yKW(t * maxKW) + 4} textAnchor="end" className="tick">{Math.round(t * maxKW)}</text>
            <text x={L + PW + 8} y={yCI(t * maxCI) + 4} className="tick carbon-tick">{Math.round(t * maxCI)}</text>
          </g>
        ))}
        <text x={L - 8} y={TOP.y - 4} textAnchor="end" className="axis-title">kW</text>
        <text x={L + PW + 8} y={TOP.y - 4} className="axis-title carbon-tick">gCO₂/kWh</text>

        <path d={areaPath} className="area-renew" />
        <path d={stepPath(renewableKW, yKW)} className="line-renew" />
        <path d={stepPath(demand, yKW)} className="line-demand" />
        <path d={stepPath(b.importKW, yKW)} className="line-base" />
        <path d={stepPath(o.importKW, yKW)} className="line-opt" />
        <path d={line(input.carbonGPerKWh.map((v, h) => [xAt(h), yCI(v)]))} className="line-carbon" />
        {input.carbonGPerKWh.map((v, h) => (
          <circle key={h} cx={xAt(h)} cy={yCI(v)} r={h === hour ? 4 : 2} className="dot-carbon" />
        ))}

        {/* x labels for top panel */}
        {Array.from({ length: 24 }, (_, h) =>
          h % 3 === 0 ? (
            <text key={h} x={xAt(h)} y={TOP.y + TOP.h + 16} textAnchor="middle" className="tick">{String(h).padStart(2, '0')}</text>
          ) : null,
        )}

        {/* bottom panel */}
        <text x={L - 8} y={BOT.y - 8} textAnchor="end" className="axis-title">kW</text>
        <text x={L + PW + 8} y={BOT.y - 8} className="axis-title soc-tick">SoC kWh</text>
        <line x1={L} x2={L + PW} y1={yMid} y2={yMid} className="gridline strong" />
        <text x={L - 8} y={BOT.y + 4} textAnchor="end" className="tick">+{maxBat}</text>
        <text x={L - 8} y={yMid + 4} textAnchor="end" className="tick">0</text>
        <text x={L - 8} y={BOT.y + BOT.h + 4} textAnchor="end" className="tick">−{maxBat}</text>
        <text x={L + PW + 8} y={BOT.y + 4} className="tick soc-tick">{Math.round(cap)}</text>
        <text x={L + PW + 8} y={BOT.y + BOT.h + 4} className="tick soc-tick">0</text>
        {Array.from({ length: 24 }, (_, h) => {
          const x = L + h * slot;
          return (
            <g key={h}>
              <rect x={x + slot * 0.06} width={slot * 0.28} y={yBat(b.evKW[h])} height={Math.max(0, yMid - yBat(b.evKW[h]))} className="bar-ev-base" />
              <rect x={x + slot * 0.36} width={slot * 0.28} y={yBat(o.evKW[h])} height={Math.max(0, yMid - yBat(o.evKW[h]))} className="bar-ev" />
              {/* battery: charge above the axis, discharge below */}
              <rect x={x + slot * 0.66} width={slot * 0.28} y={yBat(o.batteryChargeKW[h])} height={Math.max(0, yMid - yBat(o.batteryChargeKW[h]))} className="bar-chg" />
              <rect x={x + slot * 0.66} width={slot * 0.28} y={yMid} height={Math.max(0, yMid - yBat(o.batteryDischargeKW[h]))} className="bar-dis" />
            </g>
          );
        })}
        <path d={line(o.socKWh.map((v, h) => [xAt(h), ySoc(v)]))} className="line-soc" />

        {Array.from({ length: 24 }, (_, h) =>
          h % 3 === 0 ? (
            <text key={h} x={xAt(h)} y={BOT.y + BOT.h + 20} textAnchor="middle" className="tick">{String(h).padStart(2, '0')}:00</text>
          ) : null,
        )}

        {/* hover/selection */}
        <rect x={L + hour * slot} y={TOP.y} width={slot} height={BOT.y + BOT.h - TOP.y} className="hour-band" />
        {Array.from({ length: 24 }, (_, h) => (
          <rect
            key={h}
            x={L + h * slot}
            y={TOP.y}
            width={slot}
            height={BOT.y + BOT.h - TOP.y}
            fill="transparent"
            onMouseEnter={() => onHour(h)}
            onClick={() => onHour(h)}
          />
        ))}
      </svg>
      <figcaption className="legend">
        <span><i className="sw renew" /> Renewable output</span>
        <span><i className="sw demand" /> Demand (load + EV)</span>
        <span><i className="sw base" /> Grid import – baseline</span>
        <span><i className="sw opt" /> Grid import – optimized</span>
        <span><i className="sw carbon" /> Carbon intensity</span>
        <span><i className="sw chg" /> Battery charge</span>
        <span><i className="sw dis" /> Battery discharge</span>
        <span><i className="sw ev" /> EV (outline = baseline)</span>
        <span><i className="sw soc" /> SoC</span>
      </figcaption>
    </figure>
  );
}
