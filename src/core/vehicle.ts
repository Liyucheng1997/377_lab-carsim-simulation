// 整车动力学模型：三维非线性多体（18 个动力学状态自由度 + 作动器状态）
//
// 坐标系：ISO 8855，x 向前、y 向左、z 向上；横摆逆时针为正；侧倾左侧抬起为正；俯仰点头为正。
// 自由度：
//   簧上质量     6 自由度刚体（四元数姿态，无小角度假设，可翻滚）
//   非簧载质量   4 × 轮跳，沿悬架运动学轨迹 p(z) 运动 —— 侧倾中心、抗点头/抗下蹲的
//                几何顶起力由虚功原理自然产生，不需要单独叠加
//   车轮旋转     4 × ω（含陀螺力矩）
//   动力总成     发动机转速
//   轮胎瞬态     4 × 纵向 + 4 × 侧向松弛滑移
// 方程（Kane 法，车身坐标系）：对每个车轮消去 z̈ 后得到 6×6 对称正定方程组，
//   Σ Jᵀ m P J · [a; ω̇] = F，P = I − ccᵀ/(c·c)，c = dp/dz
// 积分：0.5 ms 固定步长半隐式欧拉，松弛方程用指数积分，制动器与离合器用隐式钳位。
import type { VehicleParams, AxleSuspension, DerivedProps } from './params';
import { computeDerived } from './params';
import { TireModel, newTireOutput } from './tire';
import { PowertrainModel } from './powertrain';
import { Road, newRoadPoint } from './road';
import { AIR_DENSITY, DEG, GRAVITY, clamp } from './math';

export interface DriverInput {
  steer: number; // 方向盘转角 deg（左转为正）
  throttle: number; // 0..1
  brake: number; // 0..1 制动踏板
  handbrake?: number; // 0..1 驻车制动（作用于后轮）
  reverse?: boolean; // 倒档（仅低速时切换）
}

export const SIM_DT = 0.0005; // s 固定积分步长（2 kHz）
export const FL = 0, FR = 1, RL = 2, RR = 3;
export const WHEEL_NAMES = ['L1', 'R1', 'L2', 'R2'];
const V_LOW = 2.0; // m/s 低速附加阻尼的过渡速度
const T_CARCASS = 0.002; // s 胎体纵向阻尼时间常数
const T_AMB = 20; // °C 环境温度

const f4 = () => new Float64Array(4);

export class Vehicle {
  readonly p: VehicleParams;
  readonly road: Road;
  readonly derived: DerivedProps;

  // ---- 常量 ----
  readonly m: number;
  readonly ms: number;
  readonly hs: number;
  readonly mu = f4();
  readonly xw = f4(); // 轮心相对整车质心 x
  readonly xs = f4(); // 轮心相对簧上质心 x
  readonly yw = f4();
  readonly side = [1, -1, 1, -1];
  readonly fs0 = f4(); // 悬架静载
  readonly fz0 = f4(); // 轮胎静载
  readonly rEff = f4();
  readonly r0 = f4();
  readonly rl0 = f4(); // 静负荷半径
  readonly tires: TireModel[];
  readonly susp: AxleSuspension[];
  readonly driveShare = f4();
  private readonly cxp = f4(); // dx/dz
  private readonly cyp = f4(); // dy/dz（z = 0）
  private readonly cypp = f4(); // d²y/dz²
  private readonly thp = f4(); // 转向节俯仰角 / 轮跳
  private readonly cdx = f4();
  private readonly cdy = f4();
  private readonly kya0 = f4();
  private readonly kxk0 = f4();
  private readonly ixx: number;
  private readonly iyy: number;
  private readonly izz: number;
  private readonly driveInertia: number;
  private readonly casterAngle: number;

  // ---- 状态 ----
  t = 0;
  readonly pos = new Float64Array(3); // 簧上质心，世界坐标
  readonly vel = new Float64Array(3); // 簧上质心速度，世界坐标
  readonly quat = new Float64Array([1, 0, 0, 0]);
  readonly R = new Float64Array(9); // 车身 → 世界（行主序）
  readonly w = new Float64Array(3); // 车身角速度，车身坐标
  readonly comp = f4(); // 轮跳（压缩为正，相对静平衡）m
  readonly vcomp = f4();
  readonly omega = f4();
  readonly spin = f4();
  readonly kap = f4(); // 瞬态纵滑
  readonly alp = f4(); // 瞬态侧偏正切（ISO 符号）
  readonly pt: PowertrainModel;
  pMaster = 0;
  readonly pWheel = f4();
  readonly discTemp = f4();
  private readonly absP = f4();
  readonly absActive = [false, false, false, false];
  private readonly escP = f4();
  private readonly escTarget = f4();
  private ebdP = 0;
  private gma = 0;
  private readonly fyFilt = f4();
  private readonly mzFilt = f4();
  private readonly fxFilt = f4();
  private rRef = 0; // ESC 参考横摆角速度（滤波）
  private kpFilt = 0; // 主销力矩（滤波）
  private steerPrev = 0;
  private steerRate = 0;
  escActive = false;
  tcsFactor = 1;
  tcsActive = false;
  rolledOver = false;

  // ---- 输出（每步更新）----
  X = 0; Y = 0; psi = 0; // 整车质心位置与横摆角
  u = 0; v = 0; r = 0; // 水平航向坐标系中的整车质心速度与横摆角速度
  phi = 0; theta = 0; // 相对水平面的侧倾 / 俯仰（欧拉角 z-y-x）
  phiRoad = 0; thetaRoad = 0; // 相对路面的侧倾 / 俯仰
  zs = 0; // 车身相对路面的垂向位移
  readonly fx = f4();
  readonly fy = f4();
  readonly fz = f4();
  readonly mz = f4();
  readonly fxV = f4(); // 车辆水平坐标系
  readonly fyV = f4();
  readonly delta = f4();
  readonly camber = f4(); // 相对车身的外倾（ISO 侧倾角）rad
  readonly fsusp = f4(); // 悬架动态力（相对静载）
  readonly fdamp = f4();
  readonly slip = f4();
  readonly slipAngle = f4(); // rad，与侧向力同号
  readonly gamma = f4(); // 对地 ISO 侧倾角 rad
  readonly driveT = f4();
  readonly brakeT = f4(); // 实际作用的制动力矩
  readonly muRoad = f4();
  readonly zRoad = f4();
  readonly zHub = f4(); // 轮心世界高度
  readonly util = f4(); // 附着利用率
  private readonly hint = new Int32Array([-1, -1, -1, -1]);
  private readonly omegaDot = f4();
  ax = 0; ay = 0; azs = 0; // 整车水平加速度 / 车身垂向加速度 m/s²
  asx = 0; asy = 0; // 车身固连加速度计读数（含重力分量）
  steerSW = 0;
  steerTorque = 0; // 方向盘手力矩 N·m
  throttle = 0;
  brake = 0;
  drag = 0;
  tirePower = 0; // 轮胎滑移耗散功率 W

  // ---- 临时量 ----
  private readonly out = newTireOutput();
  private readonly rp = newRoadPoint();
  private readonly M = new Float64Array(36);
  private readonly b6 = new Float64Array(6);
  private readonly wC = Array.from({ length: 4 }, () => new Float64Array(16));

  constructor(p: VehicleParams, road: Road) {
    this.p = p;
    this.road = road;
    this.derived = computeDerived(p);
    const B = p.body, d = this.derived;
    const L = B.wheelbase;
    this.ms = B.sprungMass;
    this.hs = B.cgHeight;
    const aS = B.cgToFront, bS = L - aS;
    this.susp = [p.suspFront, p.suspFront, p.suspRear, p.suspRear];
    const tf = new TireModel(p.tireFront), tr = new TireModel(p.tireRear);
    this.tires = [tf, tf, tr, tr];
    this.m = d.totalMass;
    const fsF = (this.ms * GRAVITY * bS) / L / 2, fsR = (this.ms * GRAVITY * aS) / L / 2;
    const biasF = p.brakes.frontGain / Math.max(p.brakes.frontGain + p.brakes.rearGain, 1e-6);
    const Iw = p.powertrain.wheelInertia;
    let ix = B.ixx, iz = B.izz;
    for (let i = 0; i < 4; i++) {
      const s = this.susp[i], tp = this.tires[i].p, front = i < 2;
      const half = (front ? B.trackFront : B.trackRear) / 2;
      this.mu[i] = s.unsprungMass;
      this.xs[i] = front ? aS : -bS;
      this.xw[i] = this.xs[i] - d.cgX;
      this.yw[i] = this.side[i] * half;
      this.fs0[i] = front ? fsF : fsR;
      this.fz0[i] = this.fs0[i] + this.mu[i] * GRAVITY;
      this.r0[i] = tp.unloadedRadius;
      const defl = this.fz0[i] / tp.verticalStiffness;
      this.rl0[i] = tp.unloadedRadius - defl;
      this.rEff[i] = tp.unloadedRadius - defl / 3;
      // 悬架运动学：接地点侧向运动由侧倾中心决定，轮心运动再叠加外倾变化
      const eps = s.camberGain * DEG;
      this.cyp[i] = this.side[i] * (s.rollCenterHeight / half + this.rl0[i] * eps);
      this.cypp[i] = (-this.side[i] * s.rollCenterRate) / half;
      // 抗俯仰：驱动力作用在轮心（差速器固定在车身），制动力矩由转向节承受
      const hL = d.hTotal / L;
      const sg = front ? 1 : -1;
      this.cxp[i] = sg * s.antiDrive * hL;
      const share = Math.max(front ? biasF : 1 - biasF, 0.1);
      this.thp[i] = (this.cxp[i] - (sg * s.antiPitch * hL) / share) / this.rl0[i];
      // 低速附加阻尼：轮胎"弹簧"与车轮角质量的阻尼比约 0.5
      const mc = this.m / 4;
      this.kya0[i] = this.tires[i].corneringStiffness(this.fz0[i]);
      this.kxk0[i] = this.tires[i].slipStiffness(this.fz0[i]);
      this.cdx[i] = Math.sqrt((this.kxk0[i] / tp.relaxX) * mc);
      this.cdy[i] = Math.sqrt((this.kya0[i] / tp.relaxY) * mc);
      ix += Iw / 2; iz += Iw / 2;
    }
    this.ixx = ix; this.iyy = B.iyy; this.izz = iz;
    const P = p.powertrain;
    const sf = P.driveType === 'FWD' ? 1 : P.driveType === 'RWD' ? 0 : clamp(P.frontTorqueSplit, 0, 1);
    this.driveShare[0] = this.driveShare[1] = sf / 2;
    this.driveShare[2] = this.driveShare[3] = (1 - sf) / 2;
    let ss = 0;
    for (let i = 0; i < 4; i++) ss += this.driveShare[i] ** 2;
    this.driveInertia = Iw / ss;
    this.casterAngle = Math.asin(clamp(p.steering.mechanicalTrail / this.r0[0] + 0.03, 0, 0.3));
    this.pt = new PowertrainModel(P);
  }

  /** 初始化到给定车速与位置（x, y 为整车质心） */
  reset(speed: number, x = 0, y = 0, psi = 0) {
    this.t = 0;
    const cgX = this.derived.cgX;
    // 按路面法向摆正姿态
    const rp = this.rp;
    this.hint.fill(-1);
    this.road.contact(x, y, -1, rp);
    const nx = rp.nx, ny = rp.ny, nz = rp.nz;
    let fx = Math.cos(psi), fy = Math.sin(psi), fz = -(fx * nx + fy * ny) / nz;
    const l = Math.hypot(fx, fy, fz); fx /= l; fy /= l; fz /= l;
    const lx = ny * fz - nz * fy, ly = nz * fx - nx * fz, lz = nx * fy - ny * fx;
    this.R.set([fx, lx, nx, fy, ly, ny, fz, lz, nz]);
    matToQuat(this.R, this.quat);
    const h = this.hs;
    this.pos[0] = x - cgX * fx + nx * h;
    this.pos[1] = y - cgX * fy + ny * h;
    this.pos[2] = rp.z - cgX * fz + nz * h;
    this.vel[0] = speed * fx; this.vel[1] = speed * fy; this.vel[2] = speed * fz;
    this.w.fill(0);
    for (const a of [this.comp, this.vcomp, this.spin, this.kap, this.alp, this.pWheel, this.absP, this.escP, this.fyFilt, this.mzFilt, this.fxFilt, this.fx, this.fy, this.mz, this.brakeT, this.driveT, this.omegaDot]) a.fill(0);
    for (let i = 0; i < 4; i++) {
      this.omega[i] = speed / this.rEff[i];
      this.absActive[i] = false;
      this.fz[i] = this.fz0[i];
      this.discTemp[i] = T_AMB + 40;
    }
    this.pMaster = 0; this.ebdP = this.p.brakes.maxPressure; this.gma = 0; this.kpFilt = 0; this.rRef = 0;
    this.steerPrev = 0; this.steerRate = 0; this.steerSW = 0;
    this.tcsFactor = 1; this.escActive = false; this.tcsActive = false; this.rolledOver = false;
    this.pt.init(this.axleSpeed());
    this.updateOutputs();
  }

  /** 差速器输入端等效车轮转速 */
  private axleSpeed(): number {
    const s = this.driveShare, o = this.omega;
    return s[0] * o[0] + s[1] * o[1] + s[2] * o[2] + s[3] * o[3];
  }

  /** 将期望的总驱动力（N）换算为油门开度（驾驶员模型前馈） */
  throttleForForce(force: number): number {
    return this.pt.throttleForTorque(force * (this.rEff[0] + this.rEff[2]) / 2);
  }

  /** 将期望的总制动力（N）换算为制动踏板开度 */
  pedalForForce(force: number): number {
    const b = this.p.brakes;
    const r = (this.rEff[0] + this.rEff[2]) / 2;
    return clamp((force * r) / (b.maxPressure * 2 * (b.frontGain + b.rearGain)), 0, 1);
  }

  get speed() { return Math.hypot(this.u, this.v); }
  get beta() { return Math.abs(this.u) > 0.5 ? Math.atan2(this.v, Math.abs(this.u)) : 0; }
  /** 侧倾角速度 / 俯仰角速度（车身坐标） */
  get p_() { return this.w[0]; }
  get q() { return this.w[1]; }
  /** 前后轴路面高差给出的坡度 */
  get roadGrade() {
    const z = this.zRoad;
    return (z[0] + z[1] - z[2] - z[3]) / 2 / this.p.body.wheelbase;
  }

  /** 机械能（动能 + 重力势能 + 弹簧能），守恒性验证用 */
  mechanicalEnergy(): number {
    const { R, w, pos, vel } = this;
    let E = 0.5 * this.ms * (vel[0] ** 2 + vel[1] ** 2 + vel[2] ** 2) + this.ms * GRAVITY * pos[2]
      + 0.5 * (this.ixx * w[0] ** 2 + this.iyy * w[1] ** 2 + this.izz * w[2] ** 2);
    const Iw = this.p.powertrain.wheelInertia;
    for (let i = 0; i < 4; i++) {
      const k = this.wheelKin(i);
      E += 0.5 * this.mu[i] * (k.v[0] ** 2 + k.v[1] ** 2 + k.v[2] ** 2)
        + this.mu[i] * GRAVITY * (pos[2] + R[6] * k.p[0] + R[7] * k.p[1] + R[8] * k.p[2])
        + 0.5 * Iw * this.omega[i] ** 2;
      const z = this.comp[i];
      E += this.fs0[i] * z + 0.5 * this.susp[i].springRate * z * z;
    }
    const a = this.p.suspFront.arbRate, b = this.p.suspRear.arbRate;
    return E + 0.5 * a * (this.comp[0] - this.comp[1]) ** 2 + 0.5 * b * (this.comp[2] - this.comp[3]) ** 2;
  }

  /** 关于整车质心的角动量（世界坐标），守恒性验证用 */
  angularMomentum(): [number, number, number] {
    const { R, w, pos, vel } = this;
    const c = [0, 0, 0], vc = [0, 0, 0];
    const parts: { m: number; p: number[]; v: number[] }[] = [{ m: this.ms, p: [pos[0], pos[1], pos[2]], v: [vel[0], vel[1], vel[2]] }];
    const Iw = this.p.powertrain.wheelInertia;
    const hb = [this.ixx * w[0], this.iyy * w[1], this.izz * w[2]];
    for (let i = 0; i < 4; i++) {
      const k = this.wheelKin(i);
      parts.push({ m: this.mu[i], p: [0, 1, 2].map((j) => pos[j] + R[3 * j] * k.p[0] + R[3 * j + 1] * k.p[1] + R[3 * j + 2] * k.p[2]), v: k.v });
      const e = this.axleDir(i);
      for (let j = 0; j < 3; j++) hb[j] += Iw * this.omega[i] * e[j];
    }
    for (const q of parts) for (let j = 0; j < 3; j++) { c[j] += (q.m * q.p[j]) / this.m; vc[j] += (q.m * q.v[j]) / this.m; }
    const H = [0, 1, 2].map((j) => R[3 * j] * hb[0] + R[3 * j + 1] * hb[1] + R[3 * j + 2] * hb[2]);
    for (const q of parts) {
      const r = [0, 1, 2].map((j) => q.p[j] - c[j]), v = [0, 1, 2].map((j) => q.v[j] - vc[j]);
      H[0] += q.m * (r[1] * v[2] - r[2] * v[1]);
      H[1] += q.m * (r[2] * v[0] - r[0] * v[2]);
      H[2] += q.m * (r[0] * v[1] - r[1] * v[0]);
    }
    return H as [number, number, number];
  }

  private axleDir(i: number): [number, number, number] {
    const cg = Math.cos(this.camber[i]), d = this.delta[i];
    return [-Math.sin(d) * cg, Math.cos(d) * cg, Math.sin(this.camber[i])];
  }

  /** 轮心在车身坐标中的位置与世界速度 */
  private wheelKin(i: number): { p: number[]; v: number[] } {
    const z = this.comp[i], zd = this.vcomp[i], w = this.w, R = this.R;
    const p = [this.xs[i] + this.cxp[i] * z, this.yw[i] + this.cyp[i] * z + 0.5 * this.cypp[i] * z * z, -this.hs + this.rl0[i] + z];
    const c = [this.cxp[i], this.cyp[i] + this.cypp[i] * z, 1];
    const vb = [w[1] * p[2] - w[2] * p[1] + c[0] * zd, w[2] * p[0] - w[0] * p[2] + c[1] * zd, w[0] * p[1] - w[1] * p[0] + zd];
    return { p, v: [0, 1, 2].map((j) => this.vel[j] + R[3 * j] * vb[0] + R[3 * j + 1] * vb[1] + R[3 * j + 2] * vb[2]) };
  }

  step(dt: number, inp: DriverInput) {
    const P = this.p, S = P.steering;
    const { R, w, pos, vel, comp, vcomp, omega, rp, out, M, b6 } = this;
    const L = P.body.wheelbase;
    const wx = w[0], wy = w[1], wz = w[2];

    // ================= 转向系统 =================
    this.steerSW = clamp(inp.steer, -S.maxWheelAngle, S.maxWheelAngle);
    this.steerRate += ((this.steerSW - this.steerPrev) / dt - this.steerRate) * Math.min(1, dt / 0.01);
    this.steerPrev = this.steerSW;
    const d = (this.steerSW / S.ratio) * DEG;
    let dL = d, dR = d;
    const tfh = P.body.trackFront / 2;
    if (Math.abs(d) > 1e-4 && S.ackermann > 0) {
      const Rc = Math.max(L / Math.tan(Math.abs(d)), tfh + 0.2);
      const din = Math.atan(L / (Rc - tfh)), dout = Math.atan(L / (Rc + tfh));
      if (d > 0) { dL = d + S.ackermann * (din - d); dR = d + S.ackermann * (dout - d); }
      else { dL = d + S.ackermann * (-dout - d); dR = d + S.ackermann * (-din - d); }
    }
    // 转向系柔度：主销总力矩使齿条产生弹性位移
    const dCol = (S.compliance / 100) * DEG * this.kpFilt;

    // ================= 逐轮：运动学、接地、轮胎力 =================
    const Iw = P.powertrain.wheelInertia;
    const fl = Math.min(1, dt / 0.012);
    // 合力 / 合力矩（车身坐标，关于簧上质心）
    let Fbx = 0, Fby = 0, Fbz = 0, Mbx = 0, Mby = 0, Mbz = 0;
    let sumLoad = 0, kpSum = 0, tirePower = 0;
    const cpsi = Math.cos(this.psi), spsi = Math.sin(this.psi);
    for (let i = 0; i < 4; i++) {
      const s = this.susp[i], tp = this.tires[i].p, sd = this.side[i];
      const z = comp[i], zd = vcomp[i];
      // 柔度量（滤波避免代数环）
      this.fyFilt[i] += (this.fy[i] - this.fyFilt[i]) * fl;
      this.mzFilt[i] += (this.mz[i] - this.mzFilt[i]) * fl;
      this.fxFilt[i] += (this.fx[i] - this.fxFilt[i]) * fl;
      const comply = (i < 2 ? -1 : 1) * s.complianceSteer * this.fyFilt[i] * 1e-3
        + (s.complianceToeMz * this.mzFilt[i]) / 100
        + sd * s.complianceToeFx * Math.min(0, this.fxFilt[i]) * 1e-3;
      const base = i === FL ? dL + dCol : i === FR ? dR + dCol : 0;
      const del = base + (comply - sd * (s.toeStatic + s.bumpSteer * z)) * DEG;
      this.delta[i] = del;
      let cam = (-sd * (s.camberStatic + s.camberGain * z) + s.complianceCamber * this.fyFilt[i] * 1e-3) * DEG;
      const sdel = Math.sin(del), cdel = Math.cos(del);
      if (i < 2) cam += -this.casterAngle * sdel - sd * S.kingpinInclination * DEG * (1 - cdel);
      this.camber[i] = cam;

      // 轮心位置（车身坐标）与 dp/dz
      const px = this.xs[i] + this.cxp[i] * z;
      const py = this.yw[i] + this.cyp[i] * z + 0.5 * this.cypp[i] * z * z;
      const pz = -this.hs + this.rl0[i] + z;
      const cx = this.cxp[i], cy = this.cyp[i] + this.cypp[i] * z;
      // 轮心速度（车身坐标分量 → 世界）
      const vbx = wy * pz - wz * py + cx * zd;
      const vby = wz * px - wx * pz + cy * zd;
      const vbz = wx * py - wy * px + zd;
      const vx = vel[0] + R[0] * vbx + R[1] * vby + R[2] * vbz;
      const vy = vel[1] + R[3] * vbx + R[4] * vby + R[5] * vbz;
      const vz = vel[2] + R[6] * vbx + R[7] * vby + R[8] * vbz;
      const hx = pos[0] + R[0] * px + R[1] * py + R[2] * pz;
      const hy = pos[1] + R[3] * px + R[4] * py + R[5] * pz;
      const hz = pos[2] + R[6] * px + R[7] * py + R[8] * pz;
      this.zHub[i] = hz;
      // 车轴方向（世界）
      const cg = Math.cos(cam), sg = Math.sin(cam);
      const ebx = -sdel * cg, eby = cdel * cg, ebz = sg;
      const ex = R[0] * ebx + R[1] * eby + R[2] * ebz;
      const ey = R[3] * ebx + R[4] * eby + R[5] * ebz;
      const ez = R[6] * ebx + R[7] * eby + R[8] * ebz;
      // 路面
      this.hint[i] = this.road.contact(hx, hy, this.hint[i], rp, 0.06, cpsi, spsi);
      const nx = rp.nx, ny = rp.ny, nz = rp.nz;
      this.zRoad[i] = rp.z;
      const mu = (this.muRoad[i] = this.road.mu(hx, hy));
      const sinG = ex * nx + ey * ny + ez * nz;
      const cosG = Math.sqrt(Math.max(1 - sinG * sinG, 1e-4));
      this.gamma[i] = Math.asin(clamp(sinG, -1, 1));
      const D = (hz - rp.z) * nz; // 轮心到路面切平面的距离
      const Rl = clamp(D / cosG, 0.5 * tp.unloadedRadius, 2);
      const rho = tp.unloadedRadius - D / cosG;
      const rhoD = -(vx * nx + vy * ny + vz * nz) / cosG;
      let fz = 0;
      if (rho > 0 && cosG > 0.35) fz = Math.max(0, tp.verticalStiffness * rho + tp.verticalDamping * rhoD);
      const Re = tp.unloadedRadius - Math.max(rho, 0) / 3;
      this.rEff[i] = Re;
      this.fz[i] = fz;
      // 轮胎坐标系：X = e × n，Y = n × X
      const tx = (ey * nz - ez * ny) / cosG, ty = (ez * nx - ex * nz) / cosG, tz = (ex * ny - ey * nx) / cosG;
      const yx = ny * tz - nz * ty, yy = nz * tx - nx * tz, yz = nx * ty - ny * tx;
      // 接地点滑移速度（侧倾角速度、外倾变化率引起的附加侧向速度一并计入）
      const vxi = vx * tx + vy * ty + vz * tz;
      const wX = (R[0] * wx + R[1] * wy + R[2] * wz) * tx + (R[3] * wx + R[4] * wy + R[5] * wz) * ty + (R[6] * wx + R[7] * wy + R[8] * wz) * tz
        - sd * s.camberGain * DEG * zd;
      const vyi = vx * yx + vy * yy + vz * yz + Rl * wX;
      const vsx = omega[i] * Re - vxi;
      const avx = Math.abs(vxi);

      // 胎体阻尼（Kelvin-Voigt）：κ_eff = κ' + τ·κ̇'，稳态时 κ̇' = 0，不改变稳态特性
      const kapE = clamp(this.kap[i] + (T_CARCASS * (vsx - avx * this.kap[i])) / tp.relaxX, -5, 5);
      this.tires[i].compute(kapE, this.alp[i], sinG, fz, mu, out);
      let fx = out.fx, fy = out.fy;
      const lowW = 1 - avx / V_LOW;
      if (lowW > 0 && fz > 0) {
        const ld = fz / this.fz0[i];
        fx += lowW * this.cdx[i] * ld * vsx;
        fy -= lowW * this.cdy[i] * ld * vyi;
        const mag = Math.hypot(fx / out.dx, fy / out.dy);
        if (mag > 1) { fx /= mag; fy /= mag; }
      }
      const mzT = out.mz * (avx < 1 ? avx : 1);
      this.fx[i] = fx; this.fy[i] = fy; this.mz[i] = mzT;
      this.util[i] = fz > 1 ? Math.hypot(fx / out.dx, fy / out.dy) : 0;
      this.slip[i] = vsx / Math.max(avx, 0.5);
      this.slipAngle[i] = -Math.atan(this.alp[i]);
      tirePower += Math.abs(fx * vsx) + Math.abs(fy * vyi);

      // 世界坐标力与力矩（滚动阻力矩 My 与翻转力矩 Mx）
      // 滑移按有效滚动半径 Re 计算、力臂却是负荷半径 Rl；功率守恒要求 My 含 −Fx·(Re − Rl)
      const my = -fz * Re * tp.rollingResistance * clamp(omega[i] / 0.5, -1, 1) - fx * (Re - Rl);
      const Fx = fx * tx + fy * yx + fz * nx, Fy = fx * ty + fy * yy + fz * ny, Fz = fx * tz + fy * yz + fz * nz;
      this.fxV[i] = Fx * cpsi + Fy * spsi;
      this.fyV[i] = -Fx * spsi + Fy * cpsi;
      // 轮心 → 接地点向量（沿车轮平面向下）
      const kx = -((nx - sinG * ex) / cosG) * Rl, ky = -((ny - sinG * ey) / cosG) * Rl, kz = -((nz - sinG * ez) / cosG) * Rl;
      const Mx = out.mx * tx + my * yx + mzT * nx, My = out.mx * ty + my * yy + mzT * ny, Mz = out.mx * tz + my * yz + mzT * nz;
      // → 车身坐标
      const fbx = R[0] * Fx + R[3] * Fy + R[6] * Fz, fby = R[1] * Fx + R[4] * Fy + R[7] * Fz, fbz = R[2] * Fx + R[5] * Fy + R[8] * Fz;
      const rbx = R[0] * kx + R[3] * ky + R[6] * kz, rby = R[1] * kx + R[4] * ky + R[7] * kz, rbz = R[2] * kx + R[5] * ky + R[8] * kz;
      const mbx = R[0] * Mx + R[3] * My + R[6] * Mz, mby = R[1] * Mx + R[4] * My + R[7] * Mz, mbz = R[2] * Mx + R[5] * My + R[8] * Mz;
      const gx = px + rbx, gy = py + rby, gz = pz + rbz;
      Fbx += fbx; Fby += fby; Fbz += fbz;
      Mbx += gy * fbz - gz * fby + mbx;
      Mby += gz * fbx - gx * fbz + mby;
      Mbz += gx * fby - gy * fbx + mbz;

      // 轮跳方向广义力：接地力经运动学轨迹做的虚功 + 外倾转动 + 转向节承受的制动力矩
      const mHubX = rby * fbz - rbz * fby + mbx;
      let Q = fbx * cx + fby * cy + fbz - sd * s.camberGain * DEG * mHubX + this.brakeT[i] * this.thp[i];
      // ---- 悬架力（向下压车轮为正，扣除静载）----
      let Fd;
      const coef = zd > 0 ? s.damperBump : s.damperRebound, az = Math.abs(zd);
      Fd = az <= s.damperKnee ? coef * zd : Math.sign(zd) * coef * (s.damperKnee + s.damperHighRatio * (az - s.damperKnee));
      this.fdamp[i] = Fd;
      Fd += s.friction * Math.tanh(zd / 0.02);
      let Fk = s.springRate * z;
      if (z > s.bumpTravel) { const e = z - s.bumpTravel; Fk += s.bumpStopRate * e * (1 + 30 * e); }
      else if (z < -s.reboundTravel) Fk += s.bumpStopRate * (z + s.reboundTravel);
      const o = i ^ 1;
      Fk += s.arbRate * (z - comp[o]);
      this.fsusp[i] = Fk + Fd;
      Q -= this.fs0[i] + Fk + Fd;

      const W = this.wC[i];
      W[0] = px; W[1] = py; W[2] = pz; W[3] = cx; W[4] = cy; W[5] = Q;
      W[6] = ebx; W[7] = eby; W[8] = ebz; W[9] = Rl; W[10] = my; W[11] = vsx; W[12] = vyi; W[13] = vxi;
      W[14] = out.kya; W[15] = out.kxk;

      // 主销力矩（前轮）：回正力矩 + 机械拖距 + 主销偏移 + 重力回正 + 驱动扭矩转向
      if (i < 2) {
        const tanK = Math.tan(S.kingpinInclination * DEG);
        const rh = S.scrubRadius + Rl * tanK;
        const kp = mzT - S.mechanicalTrail * fy - sd * (S.scrubRadius * fx + ((rh - S.scrubRadius) * this.driveT[i]) / Rl)
          - fz * Math.sin(S.kingpinInclination * DEG) * Math.max(rh, 0) * sdel;
        kpSum += kp;
      }
      sumLoad += this.driveShare[i] * (fx * Rl - my);
    }
    this.kpFilt += (kpSum - this.kpFilt) * fl;
    this.tirePower = tirePower;
    // 方向盘手力矩：主销力矩经传动比与助力，叠加系统摩擦
    const assist = 1 + S.assist / (1 + Math.abs(this.u) / 25);
    this.steerTorque = -this.kpFilt / S.ratio / assist + S.friction * Math.tanh(this.steerRate / 4);

    // ================= 控制系统、动力总成、制动 =================
    this.controls(dt, inp);
    const lockSum = this.driveline(dt, sumLoad);
    void lockSum;

    // ---- 车轮旋转（制动器按静摩擦钳位）----
    const Bk = P.brakes;
    for (let i = 0; i < 4; i++) {
      const W = this.wC[i];
      const gain = i < 2 ? Bk.frontGain : Bk.rearGain;
      const fade = 1 - 0.3 * clamp((this.discTemp[i] - Bk.fadeTemp) / 200, 0, 1.5);
      let cap = this.pWheel[i] * gain * fade;
      if (i >= 2 && inp.handbrake) cap += inp.handbrake * 2500;
      const free = this.driveT[i] - W[9] * this.fx[i] + W[10];
      const wOld = omega[i];
      const wFree = wOld + (dt * free) / Iw;
      const need = (wFree * Iw) / dt;
      const tb = clamp(need, -cap, cap);
      omega[i] = Math.abs(need) <= cap ? 0 : wFree - (dt * tb) / Iw;
      this.omegaDot[i] = (omega[i] - wOld) / dt;
      this.brakeT[i] = tb;
      // 制动盘热平衡
      const C = i < 2 ? Bk.discHeatFront : Bk.discHeatRear;
      const hA = Bk.discCooling * (0.25 + 0.75 * Math.pow(Math.abs(this.u) / 30, 0.8));
      this.discTemp[i] += (dt * (0.92 * Math.abs(tb * omega[i]) - hA * (this.discTemp[i] - T_AMB))) / C;
      // 车轮角动量变化与陀螺力矩对车身的反作用
      const ex = W[6], ey = W[7], ez = W[8], H = Iw * omega[i], Hd = Iw * this.omegaDot[i];
      Mbx -= Hd * ex + H * (wy * ez - wz * ey);
      Mby -= Hd * ey + H * (wz * ex - wx * ez);
      Mbz -= Hd * ez + H * (wx * ey - wy * ex);
    }

    // ================= 空气动力 =================
    {
      const A = P.aero;
      let wxw = 0, wyw = 0;
      const wd = this.road.def.wind;
      if (wd && (wd.x0 === undefined || (this.X >= wd.x0 && this.X <= (wd.x1 ?? Infinity)))) { wxw = wd.speed * Math.cos(wd.dir); wyw = wd.speed * Math.sin(wd.dir); }
      const rx = vel[0] - wxw, ry = vel[1] - wyw, rz = vel[2];
      const ua = R[0] * rx + R[3] * ry + R[6] * rz, va = R[1] * rx + R[4] * ry + R[7] * rz;
      const q = 0.5 * AIR_DENSITY * A.area * (ua * ua + va * va);
      const bt = Math.abs(ua) > 0.1 ? clamp(Math.atan2(va, Math.abs(ua)), -0.6, 0.6) : 0;
      const drag = A.cd * q * (ua >= 0 ? 1 : -1);
      const side = -A.cyBeta * bt * q;
      const lf = A.clFront * q, lr = A.clRear * q;
      this.drag = drag;
      const xm = P.body.cgToFront - L / 2, zh = A.height - this.hs;
      Fbx -= drag; Fby += side; Fbz += lf + lr;
      Mbx += -zh * side;
      Mby += -zh * drag - this.xs[0] * lf - this.xs[2] * lr;
      Mbz += xm * side - A.cnBeta * bt * q * L;
    }

    // ---- 车身触地（翻滚后）----
    if (this.rolledOver || Math.abs(this.phi) > 0.7 || Math.abs(this.theta) > 0.7) {
      const B = P.body, hl = B.wheelbase / 2, xm = B.cgToFront - hl;
      for (let k = 0; k < 8; k++) {
        const top = k >= 4;
        const px = xm + (k & 1 ? 1 : -1) * (top ? hl * 0.55 : hl + 0.7);
        const py = (k & 2 ? 1 : -1) * B.width * (top ? 0.33 : 0.48);
        const pz = top ? B.height - 0.03 - this.hs : 0.45 - this.hs;
        const z = pos[2] + R[6] * px + R[7] * py + R[8] * pz;
        const x = pos[0] + R[0] * px + R[1] * py + R[2] * pz, y = pos[1] + R[3] * px + R[4] * py + R[5] * pz;
        const pen = this.road.height(x, y, this.hint[0]) - z;
        if (pen <= 0) continue;
        const bx = wy * pz - wz * py, by = wz * px - wx * pz, bz = wx * py - wy * px;
        const vx = vel[0] + R[0] * bx + R[1] * by + R[2] * bz, vy = vel[1] + R[3] * bx + R[4] * by + R[5] * bz, vz = vel[2] + R[6] * bx + R[7] * by + R[8] * bz;
        const N = Math.max(0, 2.2e5 * pen * (1 - clamp(1.1 * vz, -1, 0.9)));
        const sp = Math.hypot(vx, vy) + 0.2;
        const Fx = (-0.45 * N * vx) / sp, Fy = (-0.45 * N * vy) / sp;
        const fbx = R[0] * Fx + R[3] * Fy + R[6] * N, fby = R[1] * Fx + R[4] * Fy + R[7] * N, fbz = R[2] * Fx + R[5] * Fy + R[8] * N;
        Fbx += fbx; Fby += fby; Fbz += fbz;
        Mbx += py * fbz - pz * fby; Mby += pz * fbx - px * fbz; Mbz += px * fby - py * fbx;
      }
    }

    // ================= 组装并求解 6×6 方程 =================
    // 未知量 a = v̇ − g（簧上质心比力，车身坐标）、ω̇
    M.fill(0);
    M[0] = M[7] = M[14] = this.ms;
    M[21] = this.ixx; M[28] = this.iyy; M[35] = this.izz;
    b6[0] = Fbx; b6[1] = Fby; b6[2] = Fbz;
    b6[3] = Mbx - (wy * this.izz * wz - wz * this.iyy * wy);
    b6[4] = Mby - (wz * this.ixx * wx - wx * this.izz * wz);
    b6[5] = Mbz - (wx * this.iyy * wy - wy * this.ixx * wx);
    const bias = this.wBias;
    for (let i = 0; i < 4; i++) {
      const W = this.wC[i], mu = this.mu[i], zd = vcomp[i];
      const px = W[0], py = W[1], pz = W[2], cx = W[3], cy = W[4];
      const cc = cx * cx + cy * cy + 1;
      // 偏置加速度 ω×(ω×p) + 2ω×c·ż + c'·ż²
      const ax = wy * pz - wz * py, ay = wz * px - wx * pz, az = wx * py - wy * px;
      const bx = wy * az - wz * ay + 2 * zd * (wy - wz * cy);
      const by = wz * ax - wx * az + 2 * zd * (wz * cx - wx) + this.cypp[i] * zd * zd;
      const bz = wx * ay - wy * ax + 2 * zd * (wx * cy - wy * cx);
      // P = E − ccᵀ/cc
      const p00 = 1 - (cx * cx) / cc, p01 = (-cx * cy) / cc, p02 = -cx / cc, p11 = 1 - (cy * cy) / cc, p12 = -cy / cc, p22 = 1 - 1 / cc;
      const qz = W[5] / cc;
      const gx = mu * (p00 * bx + p01 * by + p02 * bz) + cx * qz;
      const gy = mu * (p01 * bx + p11 * by + p12 * bz) + cy * qz;
      const gz = mu * (p02 * bx + p12 * by + p22 * bz) + qz;
      b6[0] -= gx; b6[1] -= gy; b6[2] -= gz;
      b6[3] -= py * gz - pz * gy; b6[4] -= pz * gx - px * gz; b6[5] -= px * gy - py * gx;
      // J = [E, −p×]：a_w = a + ω̇×p。先算 P·J 的后三列
      // ω̇×p 对 ω̇ 的列：x:(0,−pz,py) y:(pz,0,−px) z:(−py,px,0)
      const c3x = -p01 * pz + p02 * py, c3y = -p11 * pz + p12 * py, c3z = -p12 * pz + p22 * py;
      const c4x = p00 * pz - p02 * px, c4y = p01 * pz - p12 * px, c4z = p02 * pz - p22 * px;
      const c5x = -p00 * py + p01 * px, c5y = -p01 * py + p11 * px, c5z = -p02 * py + p12 * px;
      // 下三角
      M[0] += mu * p00; M[6] += mu * p01; M[7] += mu * p11; M[12] += mu * p02; M[13] += mu * p12; M[14] += mu * p22;
      M[18] += mu * c3x; M[19] += mu * c3y; M[20] += mu * c3z;
      M[24] += mu * c4x; M[25] += mu * c4y; M[26] += mu * c4z;
      M[30] += mu * c5x; M[31] += mu * c5y; M[32] += mu * c5z;
      M[21] += mu * (-pz * c3y + py * c3z);
      M[27] += mu * (-pz * c4y + py * c4z); M[28] += mu * (pz * c4x - px * c4z);
      M[33] += mu * (-pz * c5y + py * c5z); M[34] += mu * (pz * c5x - px * c5z); M[35] += mu * (-py * c5x + px * c5y);
      bias[3 * i] = bx; bias[3 * i + 1] = by; bias[3 * i + 2] = bz;
    }
    cholSolve6(M, b6);
    const a0 = b6[0], a1 = b6[1], a2 = b6[2], e0 = b6[3], e1 = b6[4], e2 = b6[5];
    this.asx = a0; this.asy = a1;

    // ================= 积分：先速度 =================
    let Px = 0, Py = 0;
    for (let i = 0; i < 4; i++) {
      const W = this.wC[i];
      const px = W[0], py = W[1], pz = W[2], cx = W[3], cy = W[4];
      const cc = cx * cx + cy * cy + 1;
      const rx = a0 + e1 * pz - e2 * py + bias[3 * i], ry = a1 + e2 * px - e0 * pz + bias[3 * i + 1], rz = a2 + e0 * py - e1 * px + bias[3 * i + 2];
      const zdd = (W[5] / this.mu[i] - (cx * rx + cy * ry + rz)) / cc;
      vcomp[i] += zdd * dt;
      Px += this.fxV[i]; Py += this.fyV[i];
    }
    const awx = R[0] * a0 + R[1] * a1 + R[2] * a2, awy = R[3] * a0 + R[4] * a1 + R[5] * a2, awz = R[6] * a0 + R[7] * a1 + R[8] * a2 - GRAVITY;
    this.azs = awz;
    vel[0] += awx * dt; vel[1] += awy * dt; vel[2] += awz * dt;
    w[0] += e0 * dt; w[1] += e1 * dt; w[2] += e2 * dt;
    // 整车质心水平加速度：外力 / 总质量
    {
      const A = P.aero;
      void A;
      const Fwx = R[0] * Fbx + R[1] * Fby + R[2] * Fbz, Fwy = R[3] * Fbx + R[4] * Fby + R[5] * Fbz;
      this.ax = (Fwx * cpsi + Fwy * spsi) / this.m;
      this.ay = (-Fwx * spsi + Fwy * cpsi) / this.m;
    }

    // ================= 再位置 =================
    pos[0] += vel[0] * dt; pos[1] += vel[1] * dt; pos[2] += vel[2] * dt;
    integrateQuat(this.quat, w, dt);
    quatToMat(this.quat, R);
    for (let i = 0; i < 4; i++) {
      const W = this.wC[i], tp = this.tires[i].p;
      comp[i] += vcomp[i] * dt;
      this.spin[i] += omega[i] * dt;
      // 轮胎松弛：σ dκ/dt + |Vx| κ = Vsx（指数积分，无条件稳定）
      // σ = 松弛刚度比 C/K 随载荷变化；进入饱和后按割线刚度缩短
      const avx = Math.abs(W[13]);
      const fzr = this.fz[i];
      if (fzr <= 1) { // 离地：滑移状态释放
        this.kap[i] *= 1 - Math.min(1, dt / 0.01); this.alp[i] *= 1 - Math.min(1, dt / 0.01);
        continue;
      }
      const kx = W[15], ky = W[14];
      const fk = Math.abs(this.kap[i]) > 1e-3 ? clamp(Math.abs(this.fx[i]) / (kx * Math.abs(this.kap[i])), 0.3, 1) : 1;
      const fa = Math.abs(this.alp[i]) > 1e-3 ? clamp(Math.abs(this.fy[i]) / (ky * Math.abs(this.alp[i])), 0.3, 1) : 1;
      const sx = Math.max(0.03, tp.relaxX * (kx / this.kxk0[i]) * fk);
      const sy = Math.max(0.06, tp.relaxY * (ky / this.kya0[i]) * fa);
      const vEps = Math.max(avx, 1e-3);
      const ex = Math.exp((-vEps * dt) / sx), ey = Math.exp((-vEps * dt) / sy);
      const kss = W[11] / vEps, ass = W[12] / vEps;
      this.kap[i] = kss + (this.kap[i] - kss) * ex;
      this.alp[i] = ass + (this.alp[i] - ass) * ey;
      // 低速时变形量以附着极限为界（静止时相当于带滑动的弹簧）
      const lk = avx < 1.5 ? (2.2 * this.muRoad[i] * tp.muX * fzr) / kx + avx * 2 : 5;
      const la = avx < 1.5 ? (2.2 * this.muRoad[i] * tp.muY * fzr) / ky + avx * 2 : 5;
      this.kap[i] = clamp(this.kap[i], -lk, lk);
      this.alp[i] = clamp(this.alp[i], -la, la);
    }
    this.t += dt;
    this.updateOutputs();
  }
  private readonly wBias = new Float64Array(12);

  private updateOutputs() {
    const { R, pos, vel, w } = this;
    this.psi = unwrap(Math.atan2(R[3], R[0]), this.psi);
    this.theta = Math.asin(clamp(-R[6], -1, 1));
    this.phi = Math.atan2(R[7], R[8]);
    if (Math.abs(this.phi) > 1.0) this.rolledOver = true;
    // 整车质心
    let sx = this.ms * pos[0], sy = this.ms * pos[1], svx = this.ms * vel[0], svy = this.ms * vel[1];
    for (let i = 0; i < 4; i++) {
      const z = this.comp[i], zd = this.vcomp[i], mu = this.mu[i];
      const px = this.xs[i] + this.cxp[i] * z, py = this.yw[i] + this.cyp[i] * z, pz = -this.hs + this.rl0[i] + z;
      const vbx = w[1] * pz - w[2] * py + this.cxp[i] * zd, vby = w[2] * px - w[0] * pz + this.cyp[i] * zd, vbz = w[0] * py - w[1] * px + zd;
      sx += mu * (pos[0] + R[0] * px + R[1] * py + R[2] * pz);
      sy += mu * (pos[1] + R[3] * px + R[4] * py + R[5] * pz);
      svx += mu * (vel[0] + R[0] * vbx + R[1] * vby + R[2] * vbz);
      svy += mu * (vel[1] + R[3] * vbx + R[4] * vby + R[5] * vbz);
    }
    this.X = sx / this.m; this.Y = sy / this.m;
    const vx = svx / this.m, vy = svy / this.m;
    const c = Math.cos(this.psi), s = Math.sin(this.psi);
    this.u = vx * c + vy * s;
    this.v = -vx * s + vy * c;
    // 欧拉角速率：ψ̇ = (ωy sinφ + ωz cosφ)/cosθ
    const ct = Math.max(Math.cos(this.theta), 0.05);
    this.r = (w[1] * Math.sin(this.phi) + w[2] * Math.cos(this.phi)) / ct;
    // 相对路面的姿态：由四轮下方路面高度拟合平面
    const z = this.zRoad, B = this.p.body;
    this.phiRoad = this.phi - ((z[0] - z[1]) / B.trackFront + (z[2] - z[3]) / B.trackRear) / 2;
    this.thetaRoad = this.theta + (z[0] + z[1] - z[2] - z[3]) / 2 / B.wheelbase;
    const zm = (z[0] + z[1]) / 2 + ((z[2] + z[3] - z[0] - z[1]) / 2) * (B.cgToFront / B.wheelbase);
    this.zs = pos[2] - zm - this.hs;
  }

  // ---------------------------------------------------------------------------
  /** ABS / EBD / ESC / TCS：输出各轮缸压力 pWheel 与油门修正 */
  private controls(dt: number, inp: DriverInput) {
    const P = this.p, Bk = P.brakes, C = P.controls;
    const L = P.body.wheelbase;
    let throttle = clamp(inp.throttle, 0, 1);

    // ---- ESC：跟踪线性参考横摆角速度，按附着限幅 ----
    this.escActive = false;
    const tgt = this.escTarget;
    tgt.fill(0);
    if (C.esc && this.u > 5) {
      const dAvg = (this.steerSW / P.steering.ratio) * DEG;
      const kus = Math.max(this.derived.kus, 0);
      const muEst = this.road.mu(this.X, this.Y);
      const rMax = (0.85 * muEst * GRAVITY) / this.u;
      // 稳态参考值经一阶滞后，模拟正常车辆的横摆响应，避免快速转向时误触发
      this.rRef += (clamp((this.u * dAvg) / (L + kus * this.u * this.u), -rMax, rMax) - this.rRef) * Math.min(1, dt / 0.11);
      const rRef = this.rRef;
      const e = this.r - rRef;
      const db = 0.04 + 0.12 * Math.abs(rRef);
      const beta = this.beta;
      const betaEx = Math.abs(beta) > 0.09 && beta * this.r < 0;
      if (Math.abs(e) > db || betaEx) {
        const over = Math.abs(this.r) > Math.abs(rRef) || this.r * rRef < 0 || betaEx;
        const mag = Math.max(Math.abs(e) - db, 0) + (betaEx ? (Math.abs(beta) - 0.09) * 3 : 0);
        const pr = Math.min(Bk.maxPressure, 70 * mag);
        const dir = betaEx ? this.r : e;
        if (over) tgt[dir > 0 ? FR : FL] = pr; // 过度转向：制动外前轮
        else tgt[e < 0 ? RL : RR] = pr * 0.6; // 不足转向：制动内后轮
        if (pr > 0.5) { this.escActive = true; throttle *= 0.3; }
      }
    }

    // ---- TCS：发动机降扭 + 对打滑轮施加制动 ----
    this.tcsActive = false;
    if (C.tcs && throttle > 0) {
      let maxS = -1;
      for (let i = 0; i < 4; i++) {
        if (this.driveShare[i] <= 0) continue;
        const vx = this.wC[i][13];
        maxS = Math.max(maxS, (Math.abs(this.omega[i]) * this.rEff[i] - Math.abs(vx)) / Math.max(Math.abs(vx), 2.5));
      }
      this.tcsFactor = clamp(this.tcsFactor + (maxS > 0.12 ? -(2 + 14 * (maxS - 0.12)) : 1.6) * dt, 0.08, 1);
      throttle *= this.tcsFactor;
      this.tcsActive = this.tcsFactor < 0.97;
      for (let a = 0; a < 4; a += 2) {
        if (this.driveShare[a] <= 0 || Math.abs(this.u) > 22) continue;
        const dv = this.omega[a] * this.rEff[a] - this.omega[a + 1] * this.rEff[a + 1] + this.r * (this.yw[a] - this.yw[a + 1]);
        if (Math.abs(dv) > 0.8) { const k = dv > 0 ? a : a + 1; tgt[k] = Math.max(tgt[k], Math.min(5, 2.2 * (Math.abs(dv) - 0.8))); this.tcsActive = true; }
      }
    } else this.tcsFactor = Math.min(1, this.tcsFactor + dt);
    this.throttle = throttle;
    for (let i = 0; i < 4; i++) this.escP[i] += (tgt[i] - this.escP[i]) * Math.min(1, dt / 0.04);

    // ---- 液压 + ABS ----
    this.brake = clamp(inp.brake, 0, 1);
    this.pMaster += (this.brake * Bk.maxPressure - this.pMaster) * Math.min(1, dt / Bk.timeConstant);
    const pw = this.pWheel, s = this.slip;
    const moving = Math.abs(this.u) > 1.5;
    let any = false;
    // EBD：后轮滑移大于前轮时限制后轴压力
    if (C.abs && moving && this.pMaster > 0.2) {
      const sF = Math.min(s[0], s[1]), sR = Math.min(s[2], s[3]);
      if (sR < Math.min(sF, -0.01) - 0.004) this.ebdP = Math.max(0.3, Math.min(this.ebdP, this.pMaster) - 40 * dt);
      else this.ebdP = Math.min(Bk.maxPressure, this.ebdP + 12 * dt);
    } else this.ebdP = Bk.maxPressure;
    for (let i = 0; i < 4; i++) {
      let p = this.pMaster;
      if (C.abs && i >= 2) p = Math.min(p, this.ebdP);
      if (C.abs && moving && p > 0.2) {
        if (!this.absActive[i] && s[i] < -0.12) { this.absActive[i] = true; this.absP[i] = pw[i]; }
        if (this.absActive[i]) {
          any = true;
          // 减压 / 保压 / 增压三相，速率随滑移偏差变化
          if (s[i] < -0.13) this.absP[i] -= Math.min(260, 60 + 1400 * (-0.13 - s[i])) * dt;
          else if (s[i] > -0.095) this.absP[i] += (30 + 500 * Math.min(0.095 + s[i], 0.095)) * dt;
          this.absP[i] = clamp(this.absP[i], 0, p);
          if (this.absP[i] >= p - 1e-3 && s[i] > -0.06) this.absActive[i] = false;
          p = this.absP[i];
        }
      } else this.absActive[i] = false;
      pw[i] = p;
    }
    if (C.abs) {
      if (this.absActive[RL] || this.absActive[RR]) pw[RL] = pw[RR] = Math.min(pw[RL], pw[RR]); // 后轴低选
      if (this.absActive[FL] !== this.absActive[FR] || Math.abs(this.absP[FL] - this.absP[FR]) > 1) {
        // 横摆力矩延迟（GMA）：对开路面上高附着侧压力缓慢建立
        if (this.absActive[FL] || this.absActive[FR]) {
          this.gma = Math.min(this.gma + 5 * dt, Bk.maxPressure);
          const lo = pw[FL] < pw[FR] ? FL : FR, hi = lo ^ 1;
          pw[hi] = Math.min(pw[hi], pw[lo] + 1.2 + this.gma);
        } else this.gma = 0;
      }
    }
    this.pt.regenScale = any || this.escActive ? 0 : 1;
    for (let i = 0; i < 4; i++) pw[i] = Math.max(pw[i], this.escP[i]);
    if (inp.reverse !== undefined && inp.reverse !== this.pt.reverse && Math.abs(this.u) < 1) this.pt.reverse = inp.reverse;
  }

  /** 动力总成与差速器：更新各轮驱动力矩 */
  private driveline(dt: number, tireLoad: number): number {
    const P = this.p.powertrain, sh = this.driveShare, o = this.omega;
    let ld = tireLoad, brk = 0;
    for (let i = 0; i < 4; i++) brk += sh[i] * this.brakeT[i];
    ld += brk;
    const wA = this.axleSpeed();
    // 负载按 Σ share·L 折算：ω̇_in = Σ share_i (T·share_i − L_i)/Iw = (T − L_eq)/I_eq
    const T = this.pt.update(dt, wA, this.throttle, this.driveInertia, (ld * this.driveInertia) / P.wheelInertia);
    for (let i = 0; i < 4; i++) this.driveT[i] = T * sh[i];
    // 限滑差速器：粘性耦合 + 预紧 + 与输入力矩成比例的摩擦锁止
    for (let a = 0; a < 4; a += 2) {
      if (sh[a] <= 0) continue;
      const dw = o[a] - o[a + 1];
      const cap = P.lsdPreload + P.lsdBias * Math.abs(T * sh[a] * 2);
      // 摩擦锁止按隐式钳位：不超过使两轮同步所需的力矩
      const tl = P.lsdCoupling * dw + clamp((dw * P.wheelInertia) / (2 * dt) * 0.2, -cap, cap);
      if (tl !== 0) { this.driveT[a] -= tl / 2; this.driveT[a + 1] += tl / 2; }
    }
    return T;
  }
}

// ---------------------------------------------------------------------------
function unwrap(a: number, ref: number): number {
  const k = Math.round((ref - a) / (2 * Math.PI));
  return a + k * 2 * Math.PI;
}

function quatToMat(q: Float64Array, R: Float64Array) {
  const w = q[0], x = q[1], y = q[2], z = q[3];
  R[0] = 1 - 2 * (y * y + z * z); R[1] = 2 * (x * y - w * z); R[2] = 2 * (x * z + w * y);
  R[3] = 2 * (x * y + w * z); R[4] = 1 - 2 * (x * x + z * z); R[5] = 2 * (y * z - w * x);
  R[6] = 2 * (x * z - w * y); R[7] = 2 * (y * z + w * x); R[8] = 1 - 2 * (x * x + y * y);
}

function matToQuat(R: Float64Array, q: Float64Array) {
  const tr = R[0] + R[4] + R[8];
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    q[0] = s / 4; q[1] = (R[7] - R[5]) / s; q[2] = (R[2] - R[6]) / s; q[3] = (R[3] - R[1]) / s;
  } else if (R[0] > R[4] && R[0] > R[8]) {
    const s = Math.sqrt(1 + R[0] - R[4] - R[8]) * 2;
    q[0] = (R[7] - R[5]) / s; q[1] = s / 4; q[2] = (R[1] + R[3]) / s; q[3] = (R[2] + R[6]) / s;
  } else if (R[4] > R[8]) {
    const s = Math.sqrt(1 + R[4] - R[0] - R[8]) * 2;
    q[0] = (R[2] - R[6]) / s; q[1] = (R[1] + R[3]) / s; q[2] = s / 4; q[3] = (R[5] + R[7]) / s;
  } else {
    const s = Math.sqrt(1 + R[8] - R[0] - R[4]) * 2;
    q[0] = (R[3] - R[1]) / s; q[1] = (R[2] + R[6]) / s; q[2] = (R[5] + R[7]) / s; q[3] = s / 4;
  }
}

/** 四元数按车身角速度指数积分 */
function integrateQuat(q: Float64Array, w: Float64Array, dt: number) {
  const wn = Math.sqrt(w[0] * w[0] + w[1] * w[1] + w[2] * w[2]);
  const h = 0.5 * wn * dt;
  const s = wn > 1e-12 ? Math.sin(h) / wn : 0.5 * dt, c = Math.cos(h);
  const x = w[0] * s, y = w[1] * s, z = w[2] * s;
  const a = q[0], b = q[1], cc = q[2], d = q[3];
  q[0] = a * c - b * x - cc * y - d * z;
  q[1] = a * x + b * c + cc * z - d * y;
  q[2] = a * y - b * z + cc * c + d * x;
  q[3] = a * z + b * y - cc * x + d * c;
  const n = 1 / Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
  q[0] *= n; q[1] *= n; q[2] *= n; q[3] *= n;
}

/** 6×6 对称正定方程组（下三角存储）Cholesky 求解，结果写回 b */
function cholSolve6(A: Float64Array, b: Float64Array) {
  for (let j = 0; j < 6; j++) {
    let s = A[7 * j];
    for (let k = 0; k < j; k++) s -= A[6 * j + k] * A[6 * j + k];
    const d = Math.sqrt(s);
    A[7 * j] = d;
    for (let i = j + 1; i < 6; i++) {
      let t = A[6 * i + j];
      for (let k = 0; k < j; k++) t -= A[6 * i + k] * A[6 * j + k];
      A[6 * i + j] = t / d;
    }
  }
  for (let i = 0; i < 6; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= A[6 * i + k] * b[k];
    b[i] = s / A[7 * i];
  }
  for (let i = 5; i >= 0; i--) {
    let s = b[i];
    for (let k = i + 1; k < 6; k++) s -= A[6 * k + i] * b[k];
    b[i] = s / A[7 * i];
  }
}
