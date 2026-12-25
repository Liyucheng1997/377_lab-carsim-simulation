// 动力总成：发动机（外特性 + 倒拖 + 怠速 + 断油）或电机 → 变矩器 / 离合器 → 变速器 → 主减速器
// 发动机转速是独立的状态量；闭锁离合器、双离合与电机刚性连接统一用隐式积分的摩擦元件表示，
// 因此闭锁、解锁、换挡时发动机转动惯量的影响自然包含在内，不需要"折算惯量"。
import type { Powertrain } from './params';
import { RPM, clamp, interp1, lerp } from './math';

// 变矩器容量系数（相对失速点）与速比 SR = ω涡轮/ω泵轮 的关系；SR>1 为反拖
const SR_TABLE = [0, 0.5, 0.7, 0.8, 0.87, 0.92, 0.96, 1.0, 1.04, 1.1, 1.3];
const CAP_TABLE = [1, 0.97, 0.9, 0.82, 0.7, 0.55, 0.32, 0, -0.4, -0.8, -1.2];
const SR_COUPLING = 0.85; // 耦合点速比：以上变矩比为 1

export class PowertrainModel {
  readonly p: Powertrain;
  gear = 1;
  shiftTimer = 0;
  sinceShift = 10;
  locked = false; // 摩擦元件已同步
  engineW = 0; // rad/s
  engineTorque = 0; // N·m
  turbineTorque = 0;
  outputTorque = 0; // 差速器输入扭矩（已含主减速比）
  slipRpm = 0;
  private c0: number;
  private clutchCap = 0;
  private readonly clutchMax: number;

  constructor(p: Powertrain) {
    this.p = p;
    const k = 60 / (2 * Math.PI);
    this.c0 = (k * k) / (p.converterK * p.converterK);
    this.engineW = p.idleRpm * RPM;
    this.clutchMax = 1.6 * Math.max(...p.engineTorque);
  }

  get nGears() { return this.p.gearRatios.length; }
  get isEV() { return this.p.transmission === 'EV'; }

  reverse = false; // 倒档
  regenScale = 1; // ABS/ESC 工作时退出能量回馈

  ratio(gear = this.gear) {
    if (this.reverse) return -(this.isEV ? 1 : 0.9) * this.p.gearRatios[0] * this.p.finalDrive;
    return this.p.gearRatios[gear - 1] * this.p.finalDrive;
  }

  get engineRpm() { return this.engineW / RPM; }

  /** 发动机/电机轴端扭矩：油门在倒拖（或回馈）与外特性之间插值 */
  engineTorqueAt(w: number, throttle: number): number {
    const p = this.p;
    const rpm = w / RPM;
    let thr = clamp(throttle, 0, 1);
    if (this.isEV) {
      const fade = clamp(Math.abs(rpm) / 400, 0, 1); // 接近停车时回馈力矩退出
      const tMin = -(p.regenTorque * this.regenScale + p.frictionTorque0 + (p.frictionTorqueK * Math.abs(rpm)) / 1000) * fade * Math.sign(rpm || 1);
      const tMax = rpm > p.redlineRpm ? 0 : interp1(p.engineRpm, p.engineTorque, Math.max(rpm, 0));
      return thr * tMax + (1 - thr) * tMin;
    }
    const idleThr = clamp((p.idleRpm * 1.02 - rpm) / 120, 0, 1) * 0.6;
    thr = Math.max(thr, idleThr);
    thr *= clamp((p.redlineRpm + 60 - rpm) / 60, 0, 1); // 断油（60 rpm 内线性退出）
    const tMax = interp1(p.engineRpm, p.engineTorque, rpm);
    const tFric = -(p.frictionTorque0 + (p.frictionTorqueK * Math.max(rpm, 0)) / 1000);
    return thr * tMax + (1 - thr) * tFric;
  }

  /** 变矩器泵轮扭矩 */
  pumpTorque(we: number, wt: number): number {
    const sr = Math.max(0, wt) / Math.max(we, 1);
    return this.c0 * interp1(SR_TABLE, CAP_TABLE, sr) * we * we;
  }

  torqueRatio(sr: number): number {
    if (sr >= SR_COUPLING) return 1;
    return lerp(this.p.converterTorqueRatio, 1, Math.max(sr, 0) / SR_COUPLING);
  }

  /** 按当前车速选择初始档位 */
  init(wAxle: number) {
    const p = this.p;
    this.gear = 1;
    this.reverse = false;
    this.regenScale = 1;
    for (let g = 1; g <= this.nGears; g++) {
      const rpm = (wAxle * this.ratio(g)) / RPM;
      this.gear = g;
      if (rpm < lerp(p.upshiftRpmLight, p.upshiftRpmFull, 0.25)) break;
    }
    const wt = wAxle * this.ratio();
    this.locked = this.isEV || (this.gear >= p.lockupGear && wt / RPM > p.lockupRpm);
    this.engineW = this.locked ? wt : Math.max(p.idleRpm * RPM, wt);
    this.clutchCap = this.locked ? this.clutchMax : 0;
    this.shiftTimer = 0;
    this.sinceShift = 10;
  }

  /**
   * 推进一步
   * @param wAxle 差速器输入端等效车轮转速 rad/s
   * @param wheelInertia 差速器输入端可见的车轮总惯量 kg·m²（隐式求解离合器用）
   * @param loadTorque 车轮侧阻力矩（轮胎力 + 制动，折算到差速器输入端）N·m
   * @returns 差速器输入扭矩（N·m，车轮侧）
   */
  update(dt: number, wAxle: number, throttle: number, wheelInertia: number, loadTorque = 0): number {
    const p = this.p;
    this.sinceShift += dt;
    if (this.shiftTimer > 0) this.shiftTimer -= dt;

    const rpmT = (wAxle * this.ratio()) / RPM;
    if (!this.isEV && !this.reverse && this.shiftTimer <= 0 && this.sinceShift > 0.8) {
      const up = lerp(p.upshiftRpmLight, p.upshiftRpmFull, throttle);
      const down = lerp(p.downshiftRpmLight, p.downshiftRpmFull, throttle);
      if (this.gear < this.nGears && rpmT > up) this.shift(1);
      else if (this.gear > 1 && rpmT < down) this.shift(-1);
    }
    const G = this.ratio();
    const wt = wAxle * G;
    const rpmT2 = wt / RPM;
    const shifting = this.shiftTimer > 0;
    // 换挡期间发动机降扭
    const Te = this.engineTorqueAt(this.engineW, shifting ? Math.min(throttle, 0.25) : throttle);
    this.engineTorque = Te;
    const Ie = p.engineInertia;
    const It = Math.max(wheelInertia, 0.05) / (G * G); // 折算到涡轮轴的车轮惯量

    // ---- 摩擦元件容量 ----
    let capTarget = 0;
    if (this.isEV) capTarget = 1e5;
    else if (p.transmission === 'DCT') {
      // 起步：离合器容量随发动机转速升高而接合，稳定在 launch 转速附近
      const launch = lerp(p.idleRpm + 300, Math.min(3200, p.redlineRpm * 0.45), throttle);
      const w = this.engineW / RPM;
      const engaged = rpmT2 > launch * 0.95;
      capTarget = engaged ? this.clutchMax : throttle < 0.02 && rpmT2 < p.idleRpm ? 0 : this.clutchMax * clamp((w - p.idleRpm - 80) / Math.max(launch - p.idleRpm, 200), 0, 1) ** 1.5;
      if (shifting) capTarget = this.clutchMax * 0.5;
    } else {
      const can = !shifting && this.gear >= p.lockupGear && rpmT2 > (this.locked ? p.lockupRpm * 0.8 : p.lockupRpm);
      capTarget = can ? this.clutchMax : 0;
    }
    const tau = p.transmission === 'AT' ? 0.12 : 0.03;
    this.clutchCap = this.isEV ? capTarget : capTarget === 0 && p.transmission === 'AT' ? 0 : this.clutchCap + (capTarget - this.clutchCap) * Math.min(1, dt / tau);

    // ---- 变矩器 ----
    let Tp = 0, Tt = 0;
    if (p.transmission === 'AT') {
      Tp = this.pumpTorque(this.engineW, wt);
      Tt = Tp * this.torqueRatio(wt / Math.max(this.engineW, 1));
    }
    // ---- 离合器：求使下一步转速差为零所需的扭矩，再按容量限幅（隐式，无条件稳定）----
    const slip = this.engineW - wt;
    const need = (slip / dt + (Te - Tp) / Ie - (Tt - loadTorque / G) / It) / (1 / Ie + 1 / It);
    const Tc = clamp(need, -this.clutchCap, this.clutchCap);
    this.locked = this.clutchCap > 0 && Math.abs(need) <= this.clutchCap;
    this.engineW += (dt * (Te - Tp - Tc)) / Ie;
    if (!this.isEV) this.engineW = Math.max(this.engineW, 30);
    this.slipRpm = slip / RPM;

    this.turbineTorque = Tt + Tc;
    let out = this.turbineTorque * G;
    // 传动损失：驱动时减小输出，反拖时增大阻力
    out *= out * wAxle >= 0 ? p.efficiency : 1 / p.efficiency;
    this.outputTorque = out;
    return out;
  }

  private shift(d: number) {
    this.gear += d;
    this.shiftTimer = this.p.shiftTime;
    this.sinceShift = 0;
    this.locked = false;
  }

  /** 当前工况下，期望驱动力矩对应的油门开度（供驾驶员模型前馈） */
  throttleForTorque(tOut: number): number {
    const G = this.ratio();
    const tEng = tOut / (G * this.p.efficiency);
    const w = this.engineW;
    const tMax = this.engineTorqueAt(w, 1);
    const tMin = this.engineTorqueAt(w, 0);
    if (tMax - tMin < 1) return tEng > 0 ? 1 : 0;
    return clamp((tEng - tMin) / (tMax - tMin), 0, 1);
  }
}
