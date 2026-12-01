import type { MicrogridInput } from '../engine/optimizer';

export interface Preset {
  id: string;
  name: string;
  tagline: string;
  description: string;
  /** battery kW per kWh (C-rate) used when the capacity slider changes */
  cRate: number;
  input: MicrogridInput;
}

const H = Array.from({ length: 24 }, (_, h) => h);
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Smooth daylight bell between sunrise and sunset. */
const bell = (h: number, rise: number, set: number, power = 1.3) => {
  const x = (h + 0.5 - rise) / (set - rise);
  return x <= 0 || x >= 1 ? 0 : Math.pow(Math.sin(Math.PI * x), power);
};
const gauss = (h: number, mu: number, sigma: number) => Math.exp(-((h - mu) ** 2) / (2 * sigma ** 2));

const duck: MicrogridInput = {
  solarKW: H.map((h) => r1(240 * bell(h, 6, 18.5))),
  windKW: H.map((h) => r1(12 + 8 * gauss(h, 2, 3))),
  loadKW: H.map((h) => r1(70 + 25 * gauss(h, 8, 1.5) + 85 * gauss(h, 19.5, 2) + 10 * gauss(h, 13, 3))),
  carbonGPerKWh: H.map((h) => Math.round(430 - 280 * gauss(h, 12.5, 3.2) + 150 * gauss(h, 19.5, 2))),
  batteryCapacityKWh: 400,
  maxChargeKW: 100,
  maxDischargeKW: 100,
  evFlexibleKWh: 120,
  roundTripEfficiency: 0.9,
  inverterLimitKW: 210,
  exportLimitKW: 40,
  evMaxKW: 22,
  evPlugInHour: 17,
  evDepartHour: 7,
};

// Deterministic cloud-passage multipliers for a monsoon afternoon.
const cloud = [1, 1, 1, 1, 1, 1, 0.55, 0.5, 0.6, 0.35, 0.8, 0.25, 0.6, 0.2, 0.7, 0.3, 0.45, 0.4, 0.5, 1, 1, 1, 1, 1];
const monsoon: MicrogridInput = {
  solarKW: H.map((h) => r1(170 * bell(h, 6.5, 18) * cloud[h])),
  windKW: H.map((h) => r1(20 + 38 * gauss(h, 20, 4) + 15 * gauss(h, 5, 3))),
  loadKW: H.map((h) => r1(85 + 20 * gauss(h, 9, 2) + 45 * gauss(h, 14, 3) + 60 * gauss(h, 20, 2))),
  carbonGPerKWh: H.map((h) => Math.round(640 + 60 * gauss(h, 20, 2.5) - 70 * gauss(h, 13, 3))),
  batteryCapacityKWh: 250,
  maxChargeKW: 62.5,
  maxDischargeKW: 62.5,
  evFlexibleKWh: 80,
  roundTripEfficiency: 0.88,
  inverterLimitKW: 160,
  exportLimitKW: 30,
  evMaxKW: 11,
  evPlugInHour: 18,
  evDepartHour: 7,
};

const industrial: MicrogridInput = {
  solarKW: H.map((h) => r1(150 * bell(h, 6, 18, 1.2))),
  windKW: H.map((h) => r1(30 + 10 * gauss(h, 3, 4))),
  loadKW: H.map((h) =>
    r1(130 + (h >= 7 && h <= 19 ? 120 : 0) + 200 * gauss(h, 14.5, 1.3) + 40 * gauss(h, 10, 1.5)),
  ),
  carbonGPerKWh: H.map((h) => Math.round(480 + 120 * gauss(h, 15, 3) + 90 * gauss(h, 20, 2) - 80 * gauss(h, 3, 3))),
  batteryCapacityKWh: 800,
  maxChargeKW: 200,
  maxDischargeKW: 200,
  evFlexibleKWh: 200,
  roundTripEfficiency: 0.9,
  inverterLimitKW: 150,
  exportLimitKW: 0,
  evMaxKW: 44,
  evPlugInHour: 17,
  evDepartHour: 6,
};

export const PRESETS: Preset[] = [
  {
    id: 'duck',
    name: 'Solar Duck Curve',
    tagline: 'Midday solar glut, steep evening ramp',
    description:
      'A commercial campus with 240 kW of solar behind a 210 kW inverter and a 40 kW export cap. Midday surplus is curtailed while the evening peak runs on carbon-heavy grid power.',
    cRate: 0.25,
    input: duck,
  },
  {
    id: 'monsoon',
    name: 'Monsoon Cloud Transient',
    tagline: 'Fast cloud-driven solar swings, coal-heavy grid',
    description:
      'A coastal microgrid under monsoon cloud: solar output flickers hour to hour, evening wind picks up, and grid carbon intensity stays high all day.',
    cRate: 0.25,
    input: monsoon,
  },
  {
    id: 'industrial',
    name: 'Industrial Peak Shave',
    tagline: 'Factory afternoon demand spike, no export allowed',
    description:
      'A light-industrial site with a sharp 14:30 demand spike, zero export allowed, and an EV fleet that can charge flexibly overnight. Target: shave the import peak.',
    cRate: 0.25,
    input: industrial,
  },
];
