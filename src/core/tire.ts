// 轮胎模型：Magic Formula 6.1（Pacejka, Tire and Vehicle Dynamics, 3rd ed., §4.3.2）
//
// 两种参数来源，共用同一套方程：
//   1. 设计参数（附着系数、刚度、拖距等直观量）→ designToMF() 换算成 MF 系数；
//   2. 直接导入 .tir 轮胎属性文件（MF5.2 / MF6.1），见 parseTir()。
// 方程内部使用 ISO-W 坐标系：侧偏角 α 与侧倾角 γ 均按 ISO 定义，因此 α > 0 时 Fy < 0。
// 未实现：胎压项（PPX/PPY/PPZ）与转弯滑移项（ζi = 1）。
import type { TireParams } from './params';
import { clamp } from './math';

export interface TireOutput {
  fx: number; // 纵向力 N（轮胎坐标系，向前为正）
  fy: number; // 侧向力 N（向左为正）
  mz: number; // 回正力矩 N·m（逆时针为正）
  mx: number; // 翻转力矩 N·m
  kya: number; // 当前载荷下的侧偏刚度 N/rad（取正值）
  kxk: number; // 当前载荷下的纵滑刚度 N
  dx: number; // 纵向峰值力 N
  dy: number; // 侧向峰值力 N
}

export const newTireOutput = (): TireOutput => ({ fx: 0, fy: 0, mz: 0, mx: 0, kya: 0, kxk: 0, dx: 0, dy: 0 });

/** 魔术公式基本形式 */
export function magicFormula(x: number, B: number, C: number, D: number, E: number): number {
  const bx = B * x;
  return D * Math.sin(C * Math.atan(bx - E * (bx - Math.atan(bx))));
}

const KEYS = [
  'FNOMIN', 'UNLOADED_RADIUS',
  'PCX1', 'PDX1', 'PDX2', 'PDX3', 'PEX1', 'PEX2', 'PEX3', 'PEX4', 'PKX1', 'PKX2', 'PKX3', 'PHX1', 'PHX2', 'PVX1', 'PVX2',
  'PCY1', 'PDY1', 'PDY2', 'PDY3', 'PEY1', 'PEY2', 'PEY3', 'PEY4', 'PEY5', 'PKY1', 'PKY2', 'PKY3', 'PKY4', 'PKY5', 'PKY6', 'PKY7',
  'PHY1', 'PHY2', 'PHY3', 'PVY1', 'PVY2', 'PVY3', 'PVY4',
  'RBX1', 'RBX2', 'RBX3', 'RCX1', 'REX1', 'REX2', 'RHX1',
  'RBY1', 'RBY2', 'RBY3', 'RBY4', 'RCY1', 'REY1', 'REY2', 'RHY1', 'RHY2', 'RVY1', 'RVY2', 'RVY3', 'RVY4', 'RVY5', 'RVY6',
  'QBZ1', 'QBZ2', 'QBZ3', 'QBZ4', 'QBZ5', 'QBZ9', 'QBZ10', 'QCZ1', 'QDZ1', 'QDZ2', 'QDZ3', 'QDZ4', 'QDZ6', 'QDZ7', 'QDZ8', 'QDZ9',
  'QEZ1', 'QEZ2', 'QEZ3', 'QEZ4', 'QEZ5', 'QHZ1', 'QHZ2', 'QHZ3', 'QHZ4', 'SSZ1', 'SSZ2', 'SSZ3', 'SSZ4',
  'QSX1', 'QSX2', 'QSX3',
] as const;
type MFKey = (typeof KEYS)[number];
export type MFCoeffs = Record<MFKey, number>;

/** 设计参数 → MF6.1 系数。直观参数之外的系数取乘用车轮胎的典型值 */
export function designToMF(p: TireParams): MFCoeffs {
  const c = Object.fromEntries(KEYS.map((k) => [k, 0])) as MFCoeffs;
  c.FNOMIN = p.nominalLoad;
  c.UNLOADED_RADIUS = p.unloadedRadius;
  // 纯纵滑
  c.PCX1 = p.cx; c.PDX1 = p.muX; c.PDX2 = p.muX * p.loadSensitivity; c.PEX1 = p.ex; c.PKX1 = p.kxCoeff;
  // 纯侧偏：kyCoeff 定义为名义载荷下的 Kyα/Fz0
  c.PKY4 = 2;
  c.PKY2 = p.kyPeakLoad;
  c.PCY1 = p.cy; c.PDY1 = p.muY; c.PDY2 = p.muY * p.loadSensitivity; c.PEY1 = p.ey;
  c.PKY1 = -p.kyCoeff / Math.sin(2 * Math.atan(1 / p.kyPeakLoad));
  c.PDY3 = 1.2; // 外倾使侧向附着略降
  c.PKY6 = -p.camberCoeff;
  c.PVY3 = -0.35 * p.camberCoeff;
  // 联合滑移
  c.RBX1 = p.combinedX; c.RBX2 = -9; c.RCX1 = 1.08;
  c.RBY1 = p.combinedY; c.RBY2 = 3.6; c.RCY1 = 1.07;
  // 回正力矩：名义载荷、小侧偏角时的拖距 = pneumaticTrail
  c.QBZ1 = 9; c.QCZ1 = 1.18; c.QDZ1 = p.pneumaticTrail / p.unloadedRadius; c.QEZ1 = -1.6;
  c.SSZ2 = 0.01;
  c.QSX3 = 0.05; // 侧向变形使接地中心内移
  return c;
}

/** 解析 .tir 轮胎属性文件（TeimOrbit 格式：[SECTION] 与 KEY = VALUE $注释） */
export function parseTir(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[$!].*$/, '').trim();
    const m = line.match(/^([A-Za-z_][\w]*)\s*=\s*([-+]?[\d.]+(?:[eEdD][-+]?\d+)?)\s*$/);
    if (m) out[m[1].toUpperCase()] = parseFloat(m[2].replace(/[dD]/, 'e'));
  }
  for (const need of ['PCX1', 'PDX1', 'PKX1', 'PCY1', 'PDY1', 'PKY1', 'PKY2']) {
    if (!(need in out)) throw new Error(`缺少魔术公式系数 ${need}，不是 MF5.2 / MF6.1 轮胎文件`);
  }
  return out;
}

/** .tir 字段 → 完整系数；补齐 MF5.2 与 6.1 的差异 */
export function tirToMF(t: Record<string, number>, p: TireParams): MFCoeffs {
  const c = Object.fromEntries(KEYS.map((k) => [k, t[k] ?? 0])) as MFCoeffs;
  if (!c.FNOMIN) c.FNOMIN = p.nominalLoad;
  if (!c.UNLOADED_RADIUS) c.UNLOADED_RADIUS = p.unloadedRadius;
  if (!c.PKY4) c.PKY4 = 2; // MF5.2 把 2 写死在方程里
  if (!c.RCX1) c.RCX1 = 1;
  if (!c.RCY1) c.RCY1 = 1;
  // MF5.2 用 PHY3 描述外倾平移：S_H = PHY3·γ，等效外倾刚度 = Kyα0·PHY3 + Fz·PVY3
  if (!t.PKY6 && t.PHY3) {
    const k0 = c.PKY1 * c.FNOMIN * Math.sin(c.PKY4 * Math.atan(1 / c.PKY2));
    c.PKY6 = (k0 * t.PHY3) / c.FNOMIN + c.PVY3;
  }
  return c;
}

export class TireModel {
  readonly c: MFCoeffs;
  /** 正侧偏角产生的侧向力符号（ISO 数据为 −1），用于兼容不同符号约定的 .tir */
  constructor(public p: TireParams) {
    this.c = p.tir ? tirToMF(p.tir, p) : designToMF(p);
  }

  /** 侧偏刚度（正值，N/rad） */
  corneringStiffness(fz: number, gamma = 0): number {
    const c = this.c;
    const g = Math.abs(Math.sin(gamma));
    return Math.abs(c.PKY1 * c.FNOMIN * (1 - c.PKY3 * g) * Math.sin(c.PKY4 * Math.atan(fz / c.FNOMIN / (c.PKY2 + c.PKY5 * g * g))));
  }

  /** 纵滑刚度（N） */
  slipStiffness(fz: number): number {
    const c = this.c;
    const df = (fz - c.FNOMIN) / c.FNOMIN;
    return fz * (c.PKX1 + c.PKX2 * df) * Math.exp(c.PKX3 * df);
  }

  /** 外倾刚度（正值，N/rad） */
  camberStiffness(fz: number): number {
    const c = this.c;
    return Math.abs(fz * (c.PKY6 + (c.PKY7 * (fz - c.FNOMIN)) / c.FNOMIN));
  }

  /**
   * 计算稳态轮胎力
   * @param kappa   纵向滑移率（驱动为正、制动为负）
   * @param tanAlpha ISO 侧偏角正切 Vcy/|Vcx|（正值产生负侧向力）
   * @param sinGamma ISO 侧倾角正弦（轮胎顶部向右倾为正）
   * @param fz      垂向载荷 N
   * @param muScale 路面附着比例（干沥青 = 1）
   */
  compute(kappa: number, tanAlpha: number, sinGamma: number, fz: number, muScale: number, out: TireOutput): TireOutput {
    if (fz <= 1) {
      out.fx = out.fy = out.mz = out.mx = 0;
      out.kya = out.kxk = 0;
      out.dx = out.dy = 0;
      return out;
    }
    const c = this.c;
    const Fz0 = c.FNOMIN, R0 = c.UNLOADED_RADIUS;
    // 载荷归一化增量限幅，防止拟合范围之外的外推失真
    const df = clamp((fz - Fz0) / Fz0, -0.95, 2.5);
    const g = sinGamma, g2 = g * g, ga = Math.abs(g);
    const cosA = 1 / Math.sqrt(1 + tanAlpha * tanAlpha);

    // ---- 纯纵滑 ----
    const kx = kappa + c.PHX1 + c.PHX2 * df;
    const Cx = c.PCX1;
    const Dx = Math.max((c.PDX1 + c.PDX2 * df) * (1 - c.PDX3 * g2), 0.05) * fz * muScale;
    const Ex = Math.min(1, (c.PEX1 + c.PEX2 * df + c.PEX3 * df * df) * (1 - c.PEX4 * Math.sign(kx)));
    const Kx = fz * (c.PKX1 + c.PKX2 * df) * Math.exp(c.PKX3 * df);
    const Bx = Kx / (Cx * Dx);
    const Fx0 = magicFormula(kx, Bx, Cx, Dx, Ex) + fz * (c.PVX1 + c.PVX2 * df) * muScale;

    // ---- 纯侧偏 ----
    const Kya = c.PKY1 * Fz0 * (1 - c.PKY3 * ga) * Math.sin(c.PKY4 * Math.atan(fz / Fz0 / (c.PKY2 + c.PKY5 * g2)));
    const Kyg = fz * (c.PKY6 + c.PKY7 * df);
    const SVyg = fz * (c.PVY3 + c.PVY4 * df) * g * muScale;
    const SVy = fz * (c.PVY1 + c.PVY2 * df) * muScale + SVyg;
    const KyaS = Math.abs(Kya) < 1 ? (Kya < 0 ? -1 : 1) : Kya;
    const SHy = c.PHY1 + c.PHY2 * df + (Kyg * g * muScale - SVyg) / KyaS;
    const ay = tanAlpha + SHy;
    const Cy = c.PCY1;
    const muY = (c.PDY1 + c.PDY2 * df) * (1 - c.PDY3 * g2);
    const Dy = (Math.abs(muY) < 0.05 ? 0.05 * (Math.sign(muY) || 1) : muY) * fz * muScale;
    const Ey = Math.min(1, (c.PEY1 + c.PEY2 * df) * (1 + c.PEY5 * g2 - (c.PEY3 + c.PEY4 * g) * Math.sign(ay)));
    const By = Kya / (Cy * Dy);
    const Fy0 = magicFormula(ay, By, Cy, Dy, Ey) + SVy;

    // ---- 联合滑移 ----
    const Bxa = (c.RBX1 + c.RBX3 * g2) * Math.cos(Math.atan(c.RBX2 * kappa));
    const Exa = Math.min(1, c.REX1 + c.REX2 * df);
    const wG = (x: number, B: number, C: number, E: number) => {
      const bx = B * x;
      return Math.cos(C * Math.atan(bx - E * (bx - Math.atan(bx))));
    };
    const Gxa = Math.max(0, wG(tanAlpha + c.RHX1, Bxa, c.RCX1, Exa) / (c.RHX1 ? wG(c.RHX1, Bxa, c.RCX1, Exa) : 1));
    const fx = Fx0 * Gxa;
    const SHyk = c.RHY1 + c.RHY2 * df;
    const Byk = (c.RBY1 + c.RBY4 * g2) * Math.cos(Math.atan(c.RBY2 * (tanAlpha - c.RBY3)));
    const Eyk = Math.min(1, c.REY1 + c.REY2 * df);
    const Gyk = Math.max(0, wG(kappa + SHyk, Byk, c.RCY1, Eyk) / (SHyk ? wG(SHyk, Byk, c.RCY1, Eyk) : 1));
    const DVyk = c.RVY1 || c.RVY2 || c.RVY3 ? Math.abs(Dy) * (c.RVY1 + c.RVY2 * df + c.RVY3 * g) * Math.cos(Math.atan(c.RVY4 * tanAlpha)) : 0;
    const SVyk = DVyk ? DVyk * Math.sin(c.RVY5 * Math.atan(c.RVY6 * kappa)) : 0;
    const fyP = Gyk * Fy0;
    const fy = fyP + SVyk;

    // ---- 回正力矩（联合滑移用等效侧偏角）----
    const SHt = c.QHZ1 + c.QHZ2 * df + (c.QHZ3 + c.QHZ4 * df) * g;
    const at = tanAlpha + SHt;
    const rk = (Kx / KyaS) * kappa;
    const aeq = Math.sqrt(at * at + rk * rk) * (at < 0 ? -1 : 1);
    const Bt = (c.QBZ1 + c.QBZ2 * df + c.QBZ3 * df * df) * (1 + c.QBZ4 * g + c.QBZ5 * ga) / muScale;
    const Dt = fz * (R0 / Fz0) * (c.QDZ1 + c.QDZ2 * df) * (1 + c.QDZ3 * g + c.QDZ4 * g2);
    const Et = Math.min(1, (c.QEZ1 + c.QEZ2 * df + c.QEZ3 * df * df) * (1 + (c.QEZ4 + c.QEZ5 * g) * (2 / Math.PI) * Math.atan(Bt * c.QCZ1 * at)));
    const bt = Bt * aeq;
    const trail = Dt * Math.cos(c.QCZ1 * Math.atan(bt - Et * (bt - Math.atan(bt)))) * cosA;
    const Dr = fz * R0 * (c.QDZ6 + c.QDZ7 * df + (c.QDZ8 + c.QDZ9 * df) * g) * muScale;
    const Mzr = Dr ? Dr * Math.cos(Math.atan((c.QBZ9 + c.QBZ10 * By * Cy) * (tanAlpha + SHy))) * cosA : 0;
    const s = R0 * (c.SSZ1 + (c.SSZ2 * fy) / Fz0 + (c.SSZ3 + c.SSZ4 * df) * g);

    out.fx = fx;
    out.fy = fy;
    out.mz = -trail * fyP + Mzr + s * fx;
    out.mx = fz * R0 * (c.QSX1 - c.QSX2 * g + (c.QSX3 * fy) / Fz0);
    out.kya = Math.abs(Kya);
    out.kxk = Kx;
    out.dx = Dx;
    out.dy = Math.abs(Dy);
    return out;
  }
}
