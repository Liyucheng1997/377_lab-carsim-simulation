// 模型验证：每一项都把整车仿真结果与解析解、守恒律或标准给定值对比。
// 测试（tests/verify.test.ts）与界面"模型验证"页共用这份代码。
import { BUILTIN_VEHICLES, cloneVehicle, computeDerived, steadyRoll, type VehicleParams } from './params';
import { Vehicle, SIM_DT, type DriverInput } from './vehicle';
import { Road, ISO8608_GD, type RoadDef } from './road';
import { TireModel, newTireOutput } from './tire';
import { PathFollower, SpeedController } from './driver';
import { Path, type PathPoint } from './path';
import { psd, transferFunction, wkGain } from './signal';
import { AIR_DENSITY, DEG, GRAVITY, RAD } from './math';

export interface VerifyResult {
  label?: string;
  theory: number;
  sim: number;
  unit: string;
  tol: number; // 允许相对误差（absTol 时为绝对误差）
  absTol?: boolean;
  decimals?: number;
}
export interface VerifyCase {
  id: string;
  group: string;
  name: string;
  basis: string; // 理论依据
  run: () => VerifyResult[] | VerifyResult;
}

export function errorOf(r: VerifyResult): number {
  return r.absTol ? Math.abs(r.sim - r.theory) : Math.abs(r.sim / r.theory - 1);
}
export const passed = (r: VerifyResult) => Number.isFinite(r.sim) && errorOf(r) <= r.tol;

const ZERO: DriverInput = { steer: 0, throttle: 0, brake: 0 };

function drive(v: Vehicle, sec: number, f: (t: number) => DriverInput, each?: (t: number) => void, dt = SIM_DT) {
  const n = Math.round(sec / dt);
  for (let i = 0; i < n; i++) { v.step(dt, f(i * dt)); each?.(i * dt); }
}

/** 去掉柔度、外倾、摩擦、空气动力与电控的"教科书"车辆，便于与经典公式一一对应 */
function plain(over?: (p: VehicleParams) => void): VehicleParams {
  const p = cloneVehicle(BUILTIN_VEHICLES[1]);
  for (const s of [p.suspFront, p.suspRear]) {
    s.camberStatic = s.camberGain = s.toeStatic = s.bumpSteer = s.complianceSteer = s.complianceToeMz = s.complianceToeFx = s.complianceCamber = 0;
    s.friction = 0; s.antiPitch = s.antiDrive = 0; s.rollCenterRate = 0;
  }
  Object.assign(p.steering, { ackermann: 0, compliance: 0, mechanicalTrail: 0, scrubRadius: 0, kingpinInclination: 0, friction: 0 });
  Object.assign(p.aero, { cd: 0, clFront: 0, clRear: 0, cyBeta: 0, cnBeta: 0 });
  p.controls = { abs: false, esc: false, tcs: false };
  // 自由滚动：无动力、无倒拖
  Object.assign(p.powertrain, { transmission: 'EV', gearRatios: [1], frictionTorque0: 0, frictionTorqueK: 0, regenTorque: 0, engineInertia: 1e-5, lsdBias: 0, lsdPreload: 0, lsdCoupling: 0 });
  over?.(p);
  return p;
}
const veh = (p: VehicleParams, road: RoadDef = { mu: 1 }) => new Vehicle(p, new Road(road));

/** 用速度闭环保持车速，方向盘角由函数给定 */
function cruise(v: Vehicle, sec: number, speed: number, steer: (t: number) => number, each?: (t: number) => void) {
  const sc = new SpeedController(0.8, 0.3);
  drive(v, sec, (t) => ({ steer: steer(t), ...sc.update(v, speed, SIM_DT) }), each);
}

export const VERIFY_CASES: VerifyCase[] = [
  {
    id: 'static', group: '静力学', name: '静态轮荷分配', basis: '杠杆定理：Fz,f = m·g·b/L',
    run: () => BUILTIN_VEHICLES.slice(0, 3).map((p) => {
      const v = veh(p); v.reset(0);
      drive(v, 1.5, () => ({ steer: 0, throttle: 0, brake: 0.5 }));
      const d = computeDerived(p);
      return { label: `${p.name} 前轴`, theory: (d.totalMass * GRAVITY * d.b) / p.body.wheelbase, sim: v.fz[0] + v.fz[1], unit: 'N', tol: 0.005, decimals: 0 };
    }),
  },
  {
    id: 'flight', group: '刚体动力学', name: '腾空：动量矩守恒与抛体运动',
    basis: '无外力矩时整车动量矩矢量守恒（含车轮陀螺效应）；质心按 z = z₀ + v₀t − gt²/2 运动',
    run: () => {
      const p = plain((q) => { for (const s of [q.suspFront, q.suspRear]) { s.damperBump = s.damperRebound = 0; s.reboundTravel = s.bumpTravel = 10; } });
      const v = veh(p); v.reset(25);
      v.pos[2] += 60;
      v.w.set([0.9, 0.5, 1.4]);
      const cgz = () => { let z = v.ms * v.pos[2]; for (let i = 0; i < 4; i++) z += v.mu[i] * (v.zHub[i] || 0); return z / v.m; };
      drive(v, SIM_DT, () => ZERO);
      const H0 = v.angularMomentum(), E0 = v.mechanicalEnergy(), z0 = cgz();
      drive(v, 2, () => ZERO);
      const H1 = v.angularMomentum();
      // 轮心高度记录滞后一步，按同一口径取差
      const h0 = Math.hypot(...H0);
      const dH = Math.hypot(H1[0] - H0[0], H1[1] - H0[1], H1[2] - H0[2]);
      const zdot0 = -GRAVITY * SIM_DT;
      void zdot0;
      return [
        { label: '动量矩', theory: h0, sim: h0 + dH, unit: 'kg·m²/s', tol: 0.005, decimals: 1 },
        { label: '2 s 下落距离', theory: 0.5 * GRAVITY * 4, sim: z0 - cgz(), unit: 'm', tol: 0.005, decimals: 3 },
        { label: '机械能', theory: E0 / 1000, sim: v.mechanicalEnergy() / 1000, unit: 'kJ', tol: 0.005, decimals: 1 },
      ];
    },
  },
  {
    id: 'energy', group: '刚体动力学', name: '全油门加速的能量平衡',
    basis: '驱动功 = 机械能增量 + 轮胎滑移耗散 + 滚动阻力 + 空气阻力 + 减振器耗散',
    run: () => {
      const p = cloneVehicle(BUILTIN_VEHICLES[1]);
      const v = veh(p); v.reset(8);
      drive(v, 0.5, () => ({ steer: 0, throttle: 0.2, brake: 0 }));
      const E0 = v.mechanicalEnergy();
      let Wd = 0, loss = 0;
      drive(v, 5, () => ({ steer: 0, throttle: 1, brake: 0 }), () => {
        for (let i = 0; i < 4; i++) {
          Wd += v.driveT[i] * v.omega[i] * SIM_DT;
          loss += (v.fz[i] * v.rEff[i] * p.tireFront.rollingResistance * v.omega[i] + v.fdamp[i] * v.vcomp[i] + 40 * Math.abs(v.vcomp[i] * Math.tanh(v.vcomp[i] / 0.02))) * SIM_DT;
        }
        loss += (v.tirePower + v.drag * v.u) * SIM_DT;
      });
      return { theory: Wd / 1000, sim: (v.mechanicalEnergy() - E0 + loss) / 1000, unit: 'kJ', tol: 0.01, decimals: 1 };
    },
  },
  {
    id: 'coast', group: '纵向动力学', name: '滑行时间 120 → 60 km/h', basis: '解析积分 m′·dv/dt = −(A + B·v²)，m′ 含车轮转动惯量',
    run: () => {
      const p = plain((q) => { q.aero.cd = 0.3; q.aero.height = 0.5; });
      const v = veh(p); v.reset(125 / 3.6);
      let t1 = NaN, t2 = NaN;
      drive(v, 90, () => ZERO, (t) => { const k = v.u * 3.6; if (Number.isNaN(t1) && k <= 120) t1 = t; if (Number.isNaN(t2) && k <= 60) t2 = t; });
      const A = p.tireFront.rollingResistance * v.m * GRAVITY, B = 0.5 * AIR_DENSITY * p.aero.cd * p.aero.area;
      const mE = v.m + (4 * p.powertrain.wheelInertia) / v.rEff[0] ** 2;
      const f = (x: number) => Math.atan(x * Math.sqrt(B / A));
      return { theory: (mE / Math.sqrt(A * B)) * (f(120 / 3.6) - f(60 / 3.6)), sim: t2 - t1, unit: 's', tol: 0.01 };
    },
  },
  {
    id: 'grade', group: '纵向动力学', name: '坡道自由下滑加速度', basis: 'a = g·sinθ·m/m′，坡度 15 %',
    run: () => {
      const p = plain((q) => { q.tireFront.rollingResistance = q.tireRear.rollingResistance = 0; });
      const v = veh(p, { mu: 1, grade: -0.15 }); v.reset(2);
      drive(v, 1, () => ZERO);
      const s = () => Math.hypot(v.vel[0], v.vel[2]);
      const u0 = s();
      drive(v, 3, () => ZERO);
      const mE = v.m + (4 * p.powertrain.wheelInertia) / v.rEff[0] ** 2;
      return { theory: (GRAVITY * Math.sin(Math.atan(0.15)) * v.m) / mE, sim: (s() - u0) / 3, unit: 'm/s²', tol: 0.005, decimals: 4 };
    },
  },
  {
    id: 'locked', group: '纵向动力学', name: '车轮抱死制动距离', basis: 's = v²/(2a)，a 由魔术公式在 κ = −1 处的滑动摩擦与轴荷转移联立求解',
    run: () => {
      const p = plain((q) => { q.brakes.timeConstant = 0.001; q.brakes.maxPressure = 60; q.brakes.fadeTemp = 1e6; });
      const v = veh(p); const u0 = 80 / 3.6; v.reset(u0);
      const x0 = v.X;
      for (let i = 0; i < 20000 && v.u > 0.05; i++) v.step(SIM_DT, { steer: 0, throttle: 0, brake: 1 });
      const d = v.derived, L = p.body.wheelbase, tf = new TireModel(p.tireFront), tr = new TireModel(p.tireRear), o = newTireOutput();
      let a = 8;
      for (let k = 0; k < 50; k++) {
        const tr1 = (v.m * a * d.hTotal) / L;
        const F = 2 * -tf.compute(-1, 0, 0, (v.m * GRAVITY * d.b / L + tr1) / 2, 1, o).fx + 2 * -tr.compute(-1, 0, 0, (v.m * GRAVITY * d.a / L - tr1) / 2, 1, o).fx;
        a = F / v.m;
      }
      return { theory: (u0 * u0) / (2 * a), sim: v.X - x0, unit: 'm', tol: 0.02 };
    },
  },
  {
    id: 'pitch', group: '纵向动力学', name: '制动轴荷转移', basis: 'ΔFz = m·ax·[h + (Re − Rl)]/L，含轮胎滚动力矩项',
    run: () => {
      const v = veh(plain()); v.reset(120 / 3.6);
      drive(v, 0.5, () => ZERO);
      const f0 = v.fz[0] + v.fz[1];
      let dF = 0, ax = 0, n = 0;
      drive(v, 2.5, () => ({ steer: 0, throttle: 0, brake: 0.3 }), (t) => { if (t > 1.5) { dF += v.fz[0] + v.fz[1] - f0; ax -= v.ax; n++; } });
      return { theory: ((v.m * ax) / n) * (v.derived.hTotal + v.rEff[0] - v.rl0[0]) / v.p.body.wheelbase, sim: dF / n, unit: 'N', tol: 0.02, decimals: 0 };
    },
  },
  {
    id: 'ackermann', group: '横向动力学', name: '低速转向半径', basis: '阿克曼几何：R = L/tan δ',
    run: () => {
      const p = plain((q) => { q.steering.ackermann = 1; q.tireFront.pneumaticTrail = q.tireRear.pneumaticTrail = 1e-4; });
      const v = veh(p); v.reset(2.5);
      const sw = 150;
      cruise(v, 6, 2.5, () => sw);
      // 后轴中心的转弯半径（低速时后轴侧偏角近似为零）
      return { theory: p.body.wheelbase / Math.tan((sw / p.steering.ratio) * DEG), sim: v.u / v.r, unit: 'm', tol: 0.02 };
    },
  },
  {
    id: 'understeer', group: '横向动力学', name: '不足转向度（完整车型）',
    basis: '线性两自由度模型：K = 轮胎 + 回正力矩 + 转向系柔度 + 悬架柔度 + 侧倾转向 + 外倾 + 静态定位 各项之和',
    run: () => BUILTIN_VEHICLES.map((q) => {
      const p = cloneVehicle(q);
      p.controls.esc = false;
      p.powertrain.lsdPreload = p.powertrain.lsdBias = 0; // 线性模型不含限滑差速器的横摆力矩
      const run = (sw: number) => {
        const v = veh(p); const u = 100 / 3.6; v.reset(u);
        cruise(v, 7, u, (t) => sw * Math.min(1, t));
        return { ay: v.ay, k: (sw / p.steering.ratio) * DEG - (p.body.wheelbase * v.r) / v.u };
      };
      const a = run(6), b = run(-6);
      return { label: p.name, theory: computeDerived(p).understeerGradient, sim: (((a.k - b.k) / (a.ay - b.ay)) * GRAVITY) * RAD, unit: 'deg/g', tol: 0.06 };
    }),
  },
  {
    id: 'bicycle', group: '横向动力学', name: '横摆频响（0.5 / 1 / 2 Hz）', basis: '线性两自由度模型传递函数的解析幅值与相位',
    run: () => {
      const p = plain((q) => {
        q.suspFront.rollCenterHeight = q.suspRear.rollCenterHeight = q.body.cgHeight; // 消除侧倾耦合
        q.tireFront.pneumaticTrail = q.tireRear.pneumaticTrail = 1e-5;
        q.tireFront.relaxY = q.tireRear.relaxY = 0.06;
      });
      const d = computeDerived(p), u = 100 / 3.6;
      const { a, b, totalMass: m } = d, I = d.yawInertia, C1 = d.corneringStiffFront, C2 = d.corneringStiffRear;
      const out: VerifyResult[] = [];
      for (const f of [0.5, 1, 2]) {
        const v = veh(p); v.reset(u);
        const T = 1 / f, sw: number[] = [], r: number[] = [];
        cruise(v, 3 + 4 * T, u, (t) => 5 * Math.sin(2 * Math.PI * f * t), (t) => { if (t >= 3) { sw.push((v.steerSW / p.steering.ratio) * DEG); r.push(v.r); } });
        const H = transferFunction(sw, r, SIM_DT, [f]);
        // [jωE − A]x = B
        const w = 2 * Math.PI * f;
        const a11 = -(C1 + C2) / (m * u), a12 = -(a * C1 - b * C2) / (m * u) - u, a21 = -(a * C1 - b * C2) / (I * u), a22 = -(a * a * C1 + b * b * C2) / (I * u);
        const b1 = C1 / m, b2 = (a * C1) / I;
        // r/δ = ((jω − a11)b2 + a21 b1)/((jω − a11)(jω − a22) − a12 a21)
        const nr = -a11 * b2 + a21 * b1, ni = w * b2;
        const dr = -w * w + a11 * a22 - a12 * a21, di = -w * (a11 + a22);
        out.push({ label: `${f} Hz 增益`, theory: Math.hypot(nr, ni) / Math.hypot(dr, di), sim: H.mag[0], unit: '1/s', tol: 0.03, decimals: 3 });
        out.push({ label: `${f} Hz 相位`, theory: (Math.atan2(ni, nr) - Math.atan2(di, dr)) * RAD, sim: H.phase[0], unit: 'deg', tol: 3.5, absTol: true, decimals: 1 });
      }
      return out;
    },
  },
  {
    id: 'roll', group: '横向动力学', name: '稳态侧倾角与前/后轴载荷转移', basis: '侧倾中心几何 + 侧倾刚度 + 轮胎径向刚度 + 车轮力偶（独立悬架外倾补偿比）的解析平衡方程',
    run: () => {
      const p = plain((q) => { q.suspFront.camberGain = -35; q.suspRear.camberGain = -25; });
      const v = veh(p); const u = 80 / 3.6; v.reset(u);
      cruise(v, 7, u, (t) => 12 * Math.min(1, t));
      const s = steadyRoll(p, v.ay);
      return [
        { label: '侧倾角', theory: s.phi * RAD, sim: v.phi * RAD, unit: 'deg', tol: 0.02, decimals: 3 },
        { label: '前轴转移', theory: s.dFzFront, sim: (v.fz[1] - v.fz[0]) / 2, unit: 'N', tol: 0.03, decimals: 0 },
        { label: '后轴转移', theory: s.dFzRear, sim: (v.fz[3] - v.fz[2]) / 2, unit: 'N', tol: 0.03, decimals: 0 },
      ];
    },
  },
  {
    id: 'bank', group: '横向动力学', name: '超高弯道的侧向力需求', basis: 'ΣFy = m(v²/R·cosβ − g·sinβ)，R = 150 m，超高 8°',
    run: () => {
      const R = 150, bank = 8 * DEG;
      const pts: PathPoint[] = Array.from({ length: 943 }, (_, i) => {
        const a = -Math.PI / 2 + (2 * Math.PI * i) / 943;
        return { x: R * Math.cos(a), y: R + R * Math.sin(a), z: 0, bank: -bank };
      });
      const path = new Path(pts, true);
      const p = plain();
      const road: RoadDef = { mu: 1, surface: { x: Array.from(path.xs), y: Array.from(path.ys), z: Array.from(path.zs!), bank: Array.from(path.banks!), closed: true, halfWidth: 8 } };
      return [0.7, 1, 1.4].map((k): VerifyResult => {
        const u = k * Math.sqrt(GRAVITY * R * Math.tan(bank));
        const v = veh(p, road); v.reset(u, 0, 0, 0);
        const pf = new PathFollower(path, v), sc = new SpeedController(0.8, 0.3);
        let F = 0, n = 0, Rm = 0, um = 0;
        drive(v, 9, () => ({ steer: pf.update(v, SIM_DT), ...sc.update(v, u, SIM_DT) }), (t) => {
          if (t > 6) { for (let i = 0; i < 4; i++) F += v.fy[i] * Math.cos(v.delta[i]) + v.fx[i] * Math.sin(v.delta[i]); Rm += Math.hypot(v.X, v.Y - R); um += v.u; n++; }
        });
        F /= n; Rm /= n; um /= n;
        return { label: `${(um * 3.6).toFixed(0)} km/h`, theory: v.m * ((um * um) / Rm * Math.cos(bank) - GRAVITY * Math.sin(bank)) / 1000, sim: F / 1000, unit: 'kN', tol: 0.08, absTol: true };
      });
    },
  },
  {
    id: 'tilt', group: '横向动力学', name: '侧倾台上坡侧载荷', basis: '刚性车静力平衡：Fz = m·g(cosα/2 − sinα·h/T)，横坡 50 %',
    run: () => {
      const p = plain((q) => {
        for (const s of [q.suspFront, q.suspRear]) { s.springRate = 8e5; s.damperBump = s.damperRebound = 9000; s.damperKnee = 10; s.arbRate = 0; }
        q.tireFront.verticalStiffness = q.tireRear.verticalStiffness = 1.5e6; q.tireFront.verticalDamping = q.tireRear.verticalDamping = 1500;
        q.body.trackRear = q.body.trackFront;
      });
      const v = veh(p, { mu: 2, crossSlope: 0.5 }); v.reset(0);
      drive(v, 2.5, () => ({ steer: 0, throttle: 0, brake: 1 }));
      const al = Math.atan(0.5), T = p.body.trackFront;
      return { theory: v.m * GRAVITY * (Math.cos(al) / 2 - (Math.sin(al) * v.derived.hTotal) / T), sim: v.fz[0] + v.fz[2], unit: 'N', tol: 0.02, decimals: 0 };
    },
  },
  {
    id: 'ride', group: '垂向动力学', name: '车身偏频与车轮跳动频率', basis: '二自由度四分之一车辆无阻尼特征频率',
    run: () => {
      const p = plain((q) => {
        q.body.cgToFront = q.body.wheelbase / 2; // 前后对称 → 垂向与俯仰解耦
        q.suspRear = JSON.parse(JSON.stringify(q.suspFront)); q.tireRear = JSON.parse(JSON.stringify(q.tireFront));
        for (const s of [q.suspFront, q.suspRear]) { s.damperBump = s.damperRebound = 0; s.arbRate = 0; s.rollCenterHeight = 0; }
        q.tireFront.verticalDamping = q.tireRear.verticalDamping = 0;
      });
      const ms = p.body.sprungMass / 4, mu = p.suspFront.unsprungMass, ks = p.suspFront.springRate, kt = p.tireFront.verticalStiffness;
      const A = ms * mu, B = -(ms * (ks + kt) + mu * ks), C = ks * kt, q = Math.sqrt(B * B - 4 * A * C);
      return [Math.sqrt((-B - q) / (2 * A)), Math.sqrt((-B + q) / (2 * A))].map((w, mi): VerifyResult => {
        const v = veh(p); v.reset(0);
        // 按该阶振型给初始位移：zu/zs = (ks − ms ω²)/ks
        const zs = w * w * ms < ks ? 0.01 : 0.0001, zu = ((ks - ms * w * w) / ks) * zs;
        v.pos[2] += zs;
        for (let i = 0; i < 4; i++) v.comp[i] = zu - zs;
        let prev = zu - zs, first = NaN, last = NaN, n = 0;
        drive(v, 3, () => ({ steer: 0, throttle: 0, brake: 0 }), (t) => {
          const c = v.comp[0];
          if (prev < 0 !== c < 0) { const tc = t - (SIM_DT * c) / (c - prev); if (Number.isNaN(first)) first = tc; else n++; last = tc; }
          prev = c;
        });
        return { label: mi ? '车轮跳动' : '车身偏频', theory: w / (2 * Math.PI), sim: n / 2 / (last - first), unit: 'Hz', tol: 0.005, decimals: 3 };
      });
    },
  },
  {
    id: 'tire', group: '轮胎', name: '魔术公式：侧偏刚度与峰值', basis: 'dFy/dα|₀ = Kyα；max|Fy| = μy·Fz；κ 方向同理',
    run: () => {
      const tp = BUILTIN_VEHICLES[1].tireFront, tm = new TireModel(tp), o = newTireOutput();
      const fz = tp.nominalLoad, e = 1e-5;
      const ky = Math.abs(tm.compute(0, e, 0, fz, 1, o).fy) / e;
      const kx = tm.compute(e, 0, 0, fz, 1, o).fx / e;
      let py = 0, px = 0;
      for (let x = 0; x < 0.5; x += 0.0005) { py = Math.max(py, Math.abs(tm.compute(0, x, 0, fz, 1, o).fy)); px = Math.max(px, tm.compute(x, 0, 0, fz, 1, o).fx); }
      return [
        { label: '侧偏刚度', theory: tp.kyCoeff * fz, sim: ky, unit: 'N/rad', tol: 0.002, decimals: 0 },
        { label: '纵滑刚度', theory: tp.kxCoeff * fz, sim: kx, unit: 'N', tol: 0.002, decimals: 0 },
        { label: '侧向峰值', theory: tp.muY * fz, sim: py, unit: 'N', tol: 0.005, decimals: 0 },
        { label: '纵向峰值', theory: tp.muX * fz, sim: px, unit: 'N', tol: 0.005, decimals: 0 },
      ];
    },
  },
  {
    id: 'relax', group: '轮胎', name: '侧向松弛长度', basis: '侧偏角阶跃后，滚动一个松弛长度时侧向力达到当前侧偏角稳态值的 63.2 %',
    run: () => {
      const p = plain((q) => { q.tireFront.pneumaticTrail = 1e-4; q.body.izz = 1e6; });
      const v = veh(p); const u = 20; v.reset(u);
      drive(v, 0.5, () => ZERO);
      const sw = 3, del = (sw / p.steering.ratio) * DEG;
      const K = new TireModel(p.tireFront).corneringStiffness(v.fz[0]);
      const x0 = v.X; let xs = NaN;
      drive(v, 0.3, () => ({ steer: sw, throttle: 0, brake: 0 }), () => { if (Number.isNaN(xs) && v.fy[0] >= (1 - Math.exp(-1)) * K * (del - (v.v + v.r * v.xw[0]) / v.u)) xs = v.X - x0; });
      return { theory: p.tireFront.relaxY * (new TireModel(p.tireFront).corneringStiffness(v.fz[0]) / new TireModel(p.tireFront).corneringStiffness(v.fz0[0])), sim: xs, unit: 'm', tol: 0.06, decimals: 3 };
    },
  },
  {
    id: 'road', group: '路面与信号', name: 'ISO 8608 路面功率谱（C 级）', basis: 'Gd(n) = Gd(n₀)·(n/n₀)⁻²，0.05–1.5 c/m 频带平均',
    run: () => {
      const L = 1500, dx = 0.05;
      const road = new Road({ mu: 1, random: { cls: 'C', x0: 0, x1: L, seed: 11 } });
      const z = new Float64Array(Math.floor((L - 20) / dx));
      for (let i = 0; i < z.length; i++) z[i] = road.height(10 + i * dx, 0.8);
      const n = Array.from({ length: 40 }, (_, i) => 0.05 * Math.pow(30, i / 39));
      const g = psd(z, dx, n, 100);
      const ratio = g.map((x, i) => x / (ISO8608_GD.C * (n[i] / 0.1) ** -2));
      return { theory: 1, sim: ratio.reduce((a, b) => a + b, 0) / ratio.length, unit: '×', tol: 0.12, decimals: 3 };
    },
  },
  {
    id: 'wk', group: '路面与信号', name: 'ISO 2631-1 Wk 计权', basis: '15.915 Hz（100 rad/s）处公布的计权系数 0.7718',
    run: () => ({ theory: 0.7718, sim: wkGain(100 / (2 * Math.PI)), unit: '', tol: 0.001, decimals: 4 }),
  },
  {
    id: 'dt', group: '数值', name: '积分步长收敛', basis: '极限转向工况下，0.5 ms 与 0.125 ms 步长的横摆角速度与侧倾角峰值一致',
    run: () => {
      const run = (dt: number) => {
        const p = cloneVehicle(BUILTIN_VEHICLES[2]); p.controls.esc = false;
        const v = veh(p); v.reset(80 / 3.6);
        let r = 0, ph = 0;
        drive(v, 3, (t) => ({ steer: 150 * Math.sin(2 * Math.PI * 0.7 * t), throttle: 0, brake: 0 }), () => { r = Math.max(r, Math.abs(v.r)); ph = Math.max(ph, Math.abs(v.phi)); }, dt);
        return [r * RAD, ph * RAD];
      };
      const a = run(SIM_DT), b = run(SIM_DT / 4);
      return [
        { label: '横摆角速度峰值', theory: b[0], sim: a[0], unit: 'deg/s', tol: 0.005 },
        { label: '侧倾角峰值', theory: b[1], sim: a[1], unit: 'deg', tol: 0.01 },
      ];
    },
  },
];
