// 驾驶员模型：最优预瞄路径跟踪（转向）+ PI 车速控制（油门/制动）
import type { Vehicle } from './vehicle';
import type { Path } from './path';
import { RAD, clamp, GRAVITY, AIR_DENSITY, wrapAngle } from './math';

export interface PathFollowerOptions {
  previewTime: number; // s 预瞄时间
  minPreview: number; // m 最小预瞄距离
  lag: number; // s 神经肌肉滞后
  maxRate: number; // deg/s 方向盘最大转速
  gain: number; // 转向增益修正
}

export const DEFAULT_PATH_FOLLOWER: PathFollowerOptions = {
  previewTime: 0.9,
  minPreview: 5,
  lag: 0.05,
  maxRate: 1000,
  gain: 1,
};

const N = 12; // 预瞄点数
const SAMPLE = 0.01; // s 驾驶员决策周期

/**
 * MacAdam 最优预瞄控制（1981）：用线性两自由度模型预测预瞄时间内的侧向轨迹，
 * 求使预测轨迹与参考路径偏差平方和最小的（恒定）前轮转角。解析解：
 *   δ* = Σ g_j (y_ref,j − y_free,j) / Σ g_j²
 * y_free 为当前状态的零输入响应，g 为单位转角的阶跃响应。
 */
export class PathFollower {
  idx = -1;
  station = 0;
  error = 0;
  steer = 0;
  private hold = 0; // 当前决策的目标方向盘角
  private timer = 0;
  private uCache = -1;
  private readonly g = new Float64Array(N + 1);
  private readonly fv = new Float64Array(N + 1); // y_free 对初始 v 的响应
  private readonly fr = new Float64Array(N + 1); // y_free 对初始 r 的响应
  private readonly mdl: { m: number; iz: number; a: number; b: number; cf: number; cr: number };

  constructor(public path: Path, veh: Vehicle, public opt: PathFollowerOptions = DEFAULT_PATH_FOLLOWER) {
    const d = veh.derived;
    const L = veh.p.body.wheelbase;
    // 前轴等效侧偏刚度：把转向系、悬架柔度与侧倾转向并入，使模型不足转向度与整车一致
    const inv = (d.kus * L) / d.totalMass + d.a / d.corneringStiffRear;
    const cf = inv > 0 ? Math.min(d.b / inv, d.corneringStiffFront) : d.corneringStiffFront;
    this.mdl = { m: d.totalMass, iz: d.yawInertia, a: d.a, b: d.b, cf, cr: d.corneringStiffRear };
    const pr = path.project(veh.X, veh.Y);
    this.idx = pr.idx;
    this.station = pr.s;
  }

  /** 预测矩阵：RK4 积分两自由度模型，分别对 δ、v0、r0 的单位激励 */
  private predict(u: number, T: number) {
    const { m, iz, a, b, cf, cr } = this.mdl;
    const a11 = -(cf + cr) / (m * u), a12 = -u - (a * cf - b * cr) / (m * u);
    const a21 = -(a * cf - b * cr) / (iz * u), a22 = -(a * a * cf + b * b * cr) / (iz * u);
    const b1 = cf / m, b2 = (a * cf) / iz;
    const run = (v0: number, r0: number, del: number, out: Float64Array) => {
      let y = 0, v = v0, ps = 0, r = r0;
      const sub = Math.max(2, Math.ceil((T / N) * Math.abs(a11 + a22) * 0.8));
      const h = T / N / sub;
      out[0] = 0;
      for (let j = 1; j <= N; j++) {
        for (let k = 0; k < sub; k++) {
          const f = (vv: number, rr: number) => [a11 * vv + a12 * rr + b1 * del, a21 * vv + a22 * rr + b2 * del];
          const [k1v, k1r] = f(v, r);
          const [k2v, k2r] = f(v + (h / 2) * k1v, r + (h / 2) * k1r);
          const [k3v, k3r] = f(v + (h / 2) * k2v, r + (h / 2) * k2r);
          const [k4v, k4r] = f(v + h * k3v, r + h * k3r);
          const nv = v + (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v), nr = r + (h / 6) * (k1r + 2 * k2r + 2 * k3r + k4r);
          const nps = ps + (h * (r + nr)) / 2;
          y += (h * (v + nv + u * (ps + nps))) / 2;
          v = nv; r = nr; ps = nps;
        }
        out[j] = y;
      }
    };
    run(0, 0, 1, this.g);
    run(1, 0, 0, this.fv);
    run(0, 1, 0, this.fr);
    this.uCache = u;
  }

  private decide(veh: Vehicle): number {
    const pr = this.path.project(veh.X, veh.Y, this.idx);
    this.idx = pr.idx;
    this.station = pr.s;
    this.error = pr.e;
    const u = Math.max(Math.abs(veh.u), 2.5);
    const T = Math.max(this.opt.previewTime, this.opt.minPreview / u);
    if (Math.abs(u - this.uCache) > 0.02 * u) this.predict(u, T);
    // 参考路径：按与车身当前航向的夹角积分，和预测模型采用相同的线性化
    const h = T / N;
    let yr = -pr.e, prev = wrapAngle(pr.heading - veh.psi);
    let num = 0, den = 0;
    for (let j = 1; j <= N; j++) {
      const hd = prev + wrapAngle(this.path.headingAt(pr.s + u * h * j, this.idx) - veh.psi - prev);
      yr += (u * h * (prev + hd)) / 2;
      prev = hd;
      const free = this.fv[j] * veh.v + this.fr[j] * veh.r;
      num += this.g[j] * (yr - free);
      den += this.g[j] * this.g[j];
    }
    let del = num / den;
    // 前轮转角不超过附着极限所需转角 + 峰值侧偏角附近
    const mu = veh.muRoad[0] || 1;
    const lim = (veh.p.body.wheelbase * mu * GRAVITY) / (u * u) + 0.16;
    del = clamp(del, -lim, lim);
    const max = veh.p.steering.maxWheelAngle;
    return clamp(del * veh.p.steering.ratio * RAD * this.opt.gain, -max, max);
  }

  update(veh: Vehicle, dt: number): number {
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer += SAMPLE;
      this.hold = this.decide(veh);
    }
    const step = (this.hold - this.steer) * Math.min(1, dt / Math.max(this.opt.lag, dt));
    const maxStep = this.opt.maxRate * dt;
    this.steer += clamp(step, -maxStep, maxStep);
    return this.steer;
  }
}

/** 车速 PI 控制器，带基于动力总成/制动/坡度的前馈 */
export class SpeedController {
  integ = 0;
  constructor(public kp = 1.2, public ki = 0.35) {}

  update(veh: Vehicle, vTarget: number, dt: number): { throttle: number; brake: number } {
    const e = vTarget - veh.u;
    this.integ = clamp(this.integ + e * dt, -4, 4);
    const aCmd = this.kp * e + this.ki * this.integ;
    const p = veh.p;
    const fr = (p.tireFront.rollingResistance + p.tireRear.rollingResistance) / 2;
    const resist = 0.5 * AIR_DENSITY * p.aero.cd * p.aero.area * veh.u * Math.abs(veh.u) + fr * veh.m * GRAVITY
      + veh.m * GRAVITY * veh.roadGrade;
    const F = veh.m * aCmd + resist;
    if (F >= 0) return { throttle: veh.throttleForForce(F), brake: 0 };
    // 小减速度先靠倒拖 / 能量回馈，不足部分再制动
    const coast = veh.throttleForForce(F);
    if (coast > 0.001) return { throttle: coast, brake: 0 };
    const eng = Math.min(0, veh.pt.outputTorque) / veh.rEff[2];
    return { throttle: 0, brake: veh.pedalForForce(Math.max(0, -F + eng)) };
  }
}
