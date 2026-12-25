// 从仿真结果 / 实时车辆状态提取动画帧
import type { SimResult } from '../core/types';
import type { Vehicle } from '../core/vehicle';
import { DEG, RAD } from '../core/math';
import type { CarFrame } from './carModel';
import { skidIntensity } from './world/effects';

const W = ['L1', 'R1', 'L2', 'R2'];

export function sampleIndex(r: SimResult, t: number): { i: number; f: number } {
  const n = r.n;
  if (n < 2) return { i: 0, f: 0 };
  const t0 = r.t[0];
  let x = (t - t0) / r.dtOut;
  if (x <= 0) return { i: 0, f: 0 };
  if (x >= n - 1) return { i: n - 2, f: 1 };
  // 输出步长近似均匀，局部修正
  let i = Math.floor(x);
  while (i > 0 && r.t[i] > t) i--;
  while (i < n - 2 && r.t[i + 1] < t) i++;
  const dt = r.t[i + 1] - r.t[i];
  x = dt > 0 ? (t - r.t[i]) / dt : 0;
  return { i, f: Math.min(1, Math.max(0, x)) };
}

export function chAt(r: SimResult, key: string, t: number): number {
  const a = r.ch[key];
  if (!a) return NaN;
  const { i, f } = sampleIndex(r, t);
  return a[i] + (a[i + 1] - a[i]) * f;
}

export function frameAt(r: SimResult, t: number): CarFrame {
  const { i, f } = sampleIndex(r, t);
  const g = (key: string) => {
    const a = r.ch[key];
    return a[i] + (a[i + 1] - a[i]) * f;
  };
  const w = (p: string, k = 1) => W.map((s) => g(`${p}_${s}`) * k);
  const kap = w('Kappa'), alp = w('Alpha'), fz = w('Fz'), v = g('Vx');
  return {
    X: g('X'), Y: g('Y'), Z: g('Z'), yaw: g('Yaw') * DEG, roll: g('Roll') * DEG, pitch: g('Pitch') * DEG,
    comp: w('Comp', 0.001), steer: w('Steer', DEG), camber: w('CamB', DEG), spin: w('Spin'),
    fx: w('Fx'), fy: w('Fy'), fz, util: w('Util'),
    slip: W.map((_, k) => (Math.abs(v) > 2 ? skidIntensity(kap[k], alp[k], fz[k]) : 0)),
    zRoad: w('Zroad', 0.001), brake: g('BrakePedal') / 100, discT: w('Tdisc'),
  };
}

export function frameFromVehicle(v: Vehicle): CarFrame {
  const sp = Math.abs(v.u) > 1 || Math.abs(v.omega[2] * v.rEff[2]) > 3;
  return {
    X: v.X, Y: v.Y, Z: v.pos[2], yaw: v.psi, roll: v.phi, pitch: v.theta,
    comp: Array.from(v.comp), steer: Array.from(v.delta), camber: Array.from(v.camber), spin: Array.from(v.spin),
    fx: Array.from(v.fx), fy: Array.from(v.fy), fz: Array.from(v.fz), util: Array.from(v.util),
    slip: Array.from(v.slip, (k, i) => (sp ? skidIntensity(k, v.slipAngle[i] * RAD, v.fz[i]) : 0)),
    zRoad: Array.from(v.zRoad), brake: v.brake, discT: Array.from(v.discTemp),
  };
}
