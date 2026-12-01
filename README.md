# ⚡ GridShift

**Smart microgrid renewable dispatch & carbon-curtailment optimizer**, built for Green Shift Hacks (practical sustainability tech for energy, grid optimization and climate resilience).

**Live demo:** https://nitnx.github.io/grid-shift/ · **Repo:** https://github.com/nitnx/grid-shift

GridShift takes a 24-hour hourly profile (solar, wind, building load, grid carbon intensity, battery, flexible EV load) and compares an **unoptimized baseline** against an **optimized battery + EV load-shifting schedule**. Everything runs client-side: no APIs, no keys, no backend, fully deterministic.

## What it reports
- Renewable curtailment avoided (kWh)
- Peak grid-import reduction (%)
- Net CO₂ avoided (kg), with battery round-trip losses already charged against it
- Hourly schedules, battery SoC, EV delivered/unmet energy, inverter clipping, battery cycles
- Exportable **Markdown** and **JSON** impact reports

## Presets
| Preset | Story |
|---|---|
| Solar Duck Curve | Midday solar glut behind an export cap, steep carbon-heavy evening ramp |
| Monsoon Cloud Transient | Hour-to-hour cloud-driven solar swings, coal-heavy grid, evening wind |
| Industrial Peak Shave | Sharp afternoon demand spike, zero export, flexible EV fleet |

Sliders: battery size, flexible EV load, battery round-trip efficiency.

## How the optimizer works (`src/engine/optimizer.ts`)
1. **Resources:** solar is clipped at the inverter limit and wind is added. Clipping is reported separately and never counted as "avoided curtailment".
2. **Baseline:** no battery; EV charges at max power immediately on plug-in.
3. **EV shifting:** flexible energy is placed in 0.1 kWh increments inside the plug-in window, preferring renewable surplus, then low-carbon / low-import hours, subject to EV power limits.
4. **Battery:** dynamic programming over a 100-step SoC grid, run for a ladder of grid-import caps. It minimises grid CO₂ + a curtailment penalty + a tiny cycling cost, then picks the lowest peak whose CO₂ is within a tolerance (5% of baseline CO₂) of the best found. The day must end at or above the starting SoC, so the battery cannot "win" by draining itself.
5. **Constraints enforced:** SoC min/max (default 10–95%), charge/discharge power, round-trip efficiency (√η each way), export limit (excess is curtailed), no battery export, EV window.

Invalid input (empty, wrong-length, negative or NaN series, bad efficiency or SoC bounds) throws `GridShiftInputError` listing every problem.

## Setup
```bash
npm install
npm run dev      # local dev server
npm test         # Vitest unit tests (engine)
npm run build    # typecheck + production build into dist/
npm run preview  # serve the production build
```
Deploy: `npx --yes gh-pages -d dist` (Vite `base` is `/grid-shift/`).

## Limitations
- Preset profiles are synthetic and illustrative, not measured site data. You can call the engine with your own 24 values.
- Hourly resolution: no sub-hour ramping, transients, or frequency/voltage effects.
- Carbon accounting is import-only using average grid intensity; exports earn no credit and marginal emissions are not modelled.
- Single day, single battery, no degradation or temperature model, no tariffs. Peak shaving targets one day's import peak, not a billing-period demand charge.
- The battery is AC-coupled; DC-coupled designs could recover some clipped solar, which is not modelled.
- Efficiency is a constant round-trip figure; real efficiency varies with power and SoC.
- The SoC discretisation and greedy EV placement make results near-optimal, not provably globally optimal.
- Not engineering advice; validate with a site-specific study before procurement or control deployment.

## OSS credits
[React](https://react.dev), [Vite](https://vite.dev), [Vitest](https://vitest.dev), [TypeScript](https://www.typescriptlang.org), [gh-pages](https://github.com/tschaub/gh-pages). Licensed under MIT (see `LICENSE`).
