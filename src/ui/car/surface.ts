// 车身曲面：由侧视轮廓、腰线、俯视宽度与截面参数放样得到的解析曲面。
// 坐标（米）：x 自后保险杠向前，y 向左，z 自静止地面向上。
import type { BodyStyle, VehicleParams } from '../../core/params';

type P2 = [number, number];

export interface StyleSpec {
  top: P2[]; // 中心线轮廓 (u, v)：u = x/L，v = z/H
  belt: P2[]; // 腰线
  plan: P2[]; // 俯视半宽系数
  bot: P2[]; // 底边
  tumble: number; // 侧窗内倾 dy/dz
  ledge: number; // 肩部台阶 m
  noseN: [number, number]; // 前端封闭曲面指数（俯视、侧视）
  tailN: [number, number];
  noseD: number; // 前端封闭段长度 m
  tailD: number;
  noseV: number; // 前端收拢中心高度 / H
  tailV: number;
  noseRake: number; // 前端上部后倾量 m
  tailRake: number;
  flare: number; // 轮眉外扩 m
  tuck: number; // 门槛内收
  crease: number; // 肩线棱 m
  waist: number; // 门板内凹 m
  cowl: number; // 前风挡下沿 u
  header: number; // 前风挡上沿 u
  backTop: number; // 后风挡上沿 u
  backBot: number; // 后风挡下沿 u
  cPillar: number; // 侧窗后端 u
  bPillar: number; // B 柱 u
  dPillar?: number; // SUV 后角窗分隔
}

export const STYLES: Record<BodyStyle, StyleSpec> = {
  sedan: {
    top: [[0, 0.655], [0.03, 0.705], [0.1, 0.728], [0.165, 0.742], [0.22, 0.795], [0.34, 0.945], [0.44, 0.993], [0.52, 1], [0.59, 0.985], [0.635, 0.95], [0.755, 0.735], [0.785, 0.706], [0.87, 0.668], [0.95, 0.61], [1, 0.545]],
    belt: [[0, 0.63], [0.12, 0.665], [0.3, 0.668], [0.55, 0.65], [0.76, 0.63], [0.88, 0.59], [1, 0.49]],
    plan: [[0, 0.9], [0.08, 0.955], [0.2, 0.995], [0.4, 0.985], [0.6, 0.985], [0.82, 0.995], [0.92, 0.96], [1, 0.88]],
    bot: [[0, 0.21], [0.1, 0.15], [0.3, 0.118], [0.7, 0.112], [0.92, 0.115], [1, 0.135]],
    tumble: 0.47, ledge: 0.035, noseN: [2.5, 5], tailN: [2.9, 5.5], noseD: 0.52, tailD: 0.4, noseV: 0.33, tailV: 0.43,
    noseRake: 0.1, tailRake: 0.09, flare: 0.022, tuck: 0.075, crease: 0.012, waist: 0.014,
    cowl: 0.775, header: 0.615, backTop: 0.345, backBot: 0.178, cPillar: 0.235, bPillar: 0.47,
  },
  hatch: {
    top: [[0, 0.63], [0.012, 0.7], [0.035, 0.79], [0.085, 0.925], [0.16, 0.962], [0.32, 0.992], [0.45, 1], [0.56, 0.988], [0.625, 0.952], [0.765, 0.722], [0.795, 0.696], [0.88, 0.655], [0.955, 0.595], [1, 0.535]],
    belt: [[0, 0.62], [0.12, 0.655], [0.35, 0.64], [0.6, 0.618], [0.78, 0.602], [0.9, 0.565], [1, 0.485]],
    plan: [[0, 0.9], [0.08, 0.955], [0.2, 0.995], [0.4, 0.985], [0.6, 0.985], [0.8, 0.995], [0.92, 0.96], [1, 0.88]],
    bot: [[0, 0.22], [0.1, 0.16], [0.3, 0.125], [0.7, 0.12], [0.92, 0.12], [1, 0.14]],
    tumble: 0.42, ledge: 0.03, noseN: [2.4, 4.6], tailN: [3, 6], noseD: 0.5, tailD: 0.34, noseV: 0.33, tailV: 0.42,
    noseRake: 0.1, tailRake: 0.03, flare: 0.02, tuck: 0.07, crease: 0.011, waist: 0.013,
    cowl: 0.785, header: 0.605, backTop: 0.088, backBot: 0.018, cPillar: 0.125, bPillar: 0.475,
  },
  suv: {
    top: [[0, 0.63], [0.01, 0.7], [0.03, 0.8], [0.068, 0.925], [0.13, 0.965], [0.3, 0.995], [0.45, 1], [0.56, 0.99], [0.62, 0.958], [0.75, 0.733], [0.78, 0.71], [0.88, 0.685], [0.955, 0.64], [1, 0.58]],
    belt: [[0, 0.61], [0.12, 0.638], [0.4, 0.632], [0.65, 0.622], [0.8, 0.615], [0.92, 0.592], [1, 0.53]],
    plan: [[0, 0.92], [0.07, 0.965], [0.18, 0.998], [0.4, 0.985], [0.6, 0.985], [0.82, 0.998], [0.92, 0.97], [1, 0.9]],
    bot: [[0, 0.235], [0.1, 0.18], [0.3, 0.155], [0.7, 0.15], [0.92, 0.155], [1, 0.185]],
    tumble: 0.36, ledge: 0.032, noseN: [2.7, 6], tailN: [3.2, 6.5], noseD: 0.46, tailD: 0.34, noseV: 0.36, tailV: 0.42,
    noseRake: 0.07, tailRake: 0.03, flare: 0.03, tuck: 0.055, crease: 0.013, waist: 0.016,
    cowl: 0.77, header: 0.6, backTop: 0.072, backBot: 0.016, cPillar: 0.095, bPillar: 0.5, dPillar: 0.255,
  },
  coupe: {
    top: [[0, 0.6], [0.03, 0.655], [0.1, 0.7], [0.2, 0.775], [0.33, 0.895], [0.43, 0.97], [0.51, 1], [0.565, 0.99], [0.61, 0.95], [0.735, 0.715], [0.765, 0.685], [0.86, 0.645], [0.95, 0.57], [1, 0.5]],
    belt: [[0, 0.61], [0.12, 0.665], [0.25, 0.675], [0.42, 0.652], [0.62, 0.628], [0.76, 0.625], [0.86, 0.605], [0.94, 0.555], [1, 0.46]],
    plan: [[0, 0.88], [0.08, 0.955], [0.2, 1], [0.33, 0.985], [0.5, 0.945], [0.65, 0.95], [0.79, 0.985], [0.9, 0.95], [1, 0.85]],
    bot: [[0, 0.24], [0.1, 0.16], [0.3, 0.105], [0.7, 0.1], [0.92, 0.095], [1, 0.11]],
    tumble: 0.58, ledge: 0.045, noseN: [2.2, 3.6], tailN: [2.6, 4.2], noseD: 0.62, tailD: 0.42, noseV: 0.3, tailV: 0.42,
    noseRake: 0.13, tailRake: 0.08, flare: 0.03, tuck: 0.095, crease: 0.007, waist: 0.02,
    cowl: 0.755, header: 0.59, backTop: 0.375, backBot: 0.165, cPillar: 0.285, bPillar: 0.44,
  },
  ev: {
    top: [[0, 0.655], [0.025, 0.715], [0.08, 0.755], [0.16, 0.822], [0.28, 0.928], [0.4, 0.985], [0.49, 1], [0.57, 0.985], [0.625, 0.95], [0.77, 0.725], [0.8, 0.697], [0.88, 0.655], [0.955, 0.59], [1, 0.525]],
    belt: [[0, 0.63], [0.12, 0.672], [0.3, 0.665], [0.55, 0.642], [0.77, 0.622], [0.9, 0.575], [1, 0.475]],
    plan: [[0, 0.89], [0.08, 0.955], [0.2, 0.998], [0.4, 0.98], [0.6, 0.98], [0.82, 0.995], [0.92, 0.955], [1, 0.865]],
    bot: [[0, 0.21], [0.1, 0.145], [0.3, 0.112], [0.7, 0.108], [0.92, 0.108], [1, 0.125]],
    tumble: 0.5, ledge: 0.034, noseN: [2.3, 4.2], tailN: [2.8, 5], noseD: 0.58, tailD: 0.42, noseV: 0.32, tailV: 0.43,
    noseRake: 0.11, tailRake: 0.08, flare: 0.022, tuck: 0.08, crease: 0.008, waist: 0.015,
    cowl: 0.79, header: 0.605, backTop: 0.3, backBot: 0.075, cPillar: 0.165, bPillar: 0.475,
  },
};

/** 保单调三次插值（PCHIP），返回求值函数 */
function pchip(pts: P2[]): (x: number) => number {
  const n = pts.length;
  const h: number[] = [], d: number[] = [], m: number[] = [];
  for (let i = 0; i < n - 1; i++) { h.push(pts[i + 1][0] - pts[i][0]); d.push((pts[i + 1][1] - pts[i][1]) / h[i]); }
  m.push(d[0]);
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) m.push(0);
    else { const a = 2 * h[i] + h[i - 1], b = h[i] + 2 * h[i - 1]; m.push((a + b) / (a / d[i - 1] + b / d[i])); }
  }
  m.push(d[n - 2]);
  return (x) => {
    if (x <= pts[0][0]) return pts[0][1];
    if (x >= pts[n - 1][0]) return pts[n - 1][1];
    let i = 0;
    while (i < n - 2 && x > pts[i + 1][0]) i++;
    const t = (x - pts[i][0]) / h[i], t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * pts[i][1] + (t3 - 2 * t2 + t) * h[i] * m[i] + (-2 * t3 + 3 * t2) * pts[i + 1][1] + (t3 - t2) * h[i] * m[i + 1];
  };
}
const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** 截面参数 q 的分区：0..Q_SILL 底面，..Q_BELT 车身侧面，..Q_RAIL 侧窗，..1 顶面 */
export const Q_SILL = 0.1, Q_BELT = 0.5, Q_RAIL = 0.68;

export class BodySurface {
  readonly s: StyleSpec;
  readonly L: number; readonly W: number; readonly H: number;
  readonly xF: number; readonly xR: number; // 前后轮心 x
  readonly rF: number; readonly rR: number; // 轮拱半径
  readonly zF: number; readonly zR: number; // 轮心高度
  private top: (u: number) => number;
  private beltF: (u: number) => number;
  private planF: (u: number) => number;
  private botF: (u: number) => number;

  constructor(readonly vp: VehicleParams) {
    const B = vp.body;
    this.s = STYLES[vp.bodyStyle] ?? STYLES.sedan;
    this.L = B.length; this.W = B.width; this.H = B.height;
    this.xF = B.length - B.frontOverhang;
    this.xR = this.xF - B.wheelbase;
    this.zF = vp.tireFront.unloadedRadius - 0.012;
    this.zR = vp.tireRear.unloadedRadius - 0.012;
    this.rF = vp.tireFront.unloadedRadius + 0.052;
    this.rR = vp.tireRear.unloadedRadius + 0.052;
    this.top = pchip(this.s.top); this.beltF = pchip(this.s.belt); this.planF = pchip(this.s.plan); this.botF = pchip(this.s.bot);
  }

  zTop(x: number) { return this.top(x / this.L) * this.H; }
  zBelt(x: number) { return Math.min(this.beltF(x / this.L) * this.H, this.zTop(x) - 0.035); }
  zBot(x: number) { return this.botF(x / this.L) * this.H; }
  /** 座舱存在程度 0（机盖）..1（座舱） */
  cabin(x: number) { return smooth(0.1, 0.34, this.zTop(x) - this.zBelt(x)); }
  /** 车顶侧梁高度：A/C 柱比中心线更靠内，取前后偏移处的较低值 */
  zRail(x: number) {
    const d = 0.13, zb = this.zBelt(x);
    const zt = Math.min(this.zTop(x), this.zTop(Math.min(this.L, x + d)), this.zTop(Math.max(0, x - d)));
    const crown = mix(0.85 * Math.max(zt - zb, 0.02), 0.075, this.cabin(x));
    return Math.max(zb + 0.004, zt - crown);
  }

  /** 车身侧面半宽（腰线以下），t = 0 门槛 .. 1 腰线 */
  private sideY(x: number, z: number, t: number) {
    const s = this.s;
    let y = this.planF(x / this.L) * this.W / 2;
    y -= s.tuck * Math.pow(1 - t, 2.4) + 0.028 * Math.pow(t, 5);
    y -= s.waist * Math.exp(-(((t - 0.36) / 0.17) ** 2));
    // 肩线棱：上缘陡、下缘缓
    const c = t - 0.84;
    y += s.crease * (c > 0 ? Math.exp(-((c / 0.045) ** 2)) : Math.exp(-((c / 0.16) ** 2)));
    // 轮眉
    for (const [xc, zc, r] of [[this.xF, this.zF, this.rF], [this.xR, this.zR, this.rR]]) {
      const d = Math.hypot(x - xc, z - zc) - r;
      y += s.flare * Math.exp(-((Math.max(d, 0) / 0.11) ** 2)) * smooth(-0.35, 0.15, z - zc + 0.25);
    }
    return y;
  }

  /** 未收拢的截面点 */
  private section(x: number, q: number): [number, number] {
    const zb = this.zBot(x), zs = this.zBelt(x);
    if (q <= Q_SILL) {
      const y1 = this.sideY(x, zb, 0) - 0.05;
      return [(q / Q_SILL) * y1, zb];
    }
    if (q <= Q_BELT) {
      const k = (q - Q_SILL) / (Q_BELT - Q_SILL);
      const t = k;
      const z = mix(zb, zs, t);
      // 底边圆角
      const r = Math.min(1, k / 0.1);
      return [this.sideY(x, z, t) - 0.05 * (1 - Math.sqrt(1 - (1 - r) ** 2)), z];
    }
    const yb = this.sideY(x, zs, 1);
    const g = this.cabin(x);
    const zr = this.zRail(x), zt = this.zTop(x);
    const y0 = yb - this.s.ledge * g;
    const yr = y0 - this.s.tumble * (zr - zs) - 0.012 * (1 - g);
    if (q <= Q_RAIL) {
      const k = (q - Q_BELT) / (Q_RAIL - Q_BELT);
      // 前 12% 为肩部台阶，其后为略带外凸的侧窗
      if (k < 0.12) { const e = k / 0.12; return [mix(yb, y0, Math.sin((e * Math.PI) / 2)), zs + (zr - zs) * 0.03 * e * e]; }
      const e = (k - 0.12) / 0.88;
      return [mix(y0, yr, e) + 0.022 * g * Math.sin(Math.PI * e), mix(zs + (zr - zs) * 0.03, zr, e)];
    }
    const k = (q - Q_RAIL) / (1 - Q_RAIL);
    const th = (k * Math.PI) / 2;
    const n = mix(2.1, 2.5, g);
    return [yr * Math.pow(Math.cos(th), 2 / n), zr + (zt - zr) * Math.pow(Math.sin(th), 2 / n)];
  }

  /** 曲面点：p ∈ [−1, 2]，0..1 为主体，[−1,0] 尾部封闭段，[1,2] 前部封闭段 */
  point(p: number, q: number): [number, number, number] {
    const { s, L } = this;
    const x0 = s.tailD, x1 = L - s.noseD;
    if (p >= 0 && p <= 1) {
      const x = mix(x0, x1, p);
      const [y, z] = this.section(x, q);
      return [this.lean(x, z), y, z];
    }
    const front = p > 1;
    const e = front ? p - 1 : -p; // 0..1
    const xi = Math.sin((e * Math.PI) / 2) ** 0.92;
    const D = front ? s.noseD : s.tailD;
    const x = front ? x1 + D * xi : x0 - D * xi;
    const [ny, nz] = front ? s.noseN : s.tailN;
    const fy = Math.pow(Math.max(0, 1 - Math.pow(xi, ny)), 1 / ny);
    const fz = Math.pow(Math.max(0, 1 - Math.pow(xi, nz)), 1 / nz);
    const [y, z] = this.section(x, q);
    const zc = (front ? s.noseV : s.tailV) * this.H;
    const zz = zc + (z - zc) * fz;
    return [this.lean(x, zz), y * fy, zz];
  }

  /** 前后端按高度后倾，形成前格栅/尾门的倾斜 */
  private lean(x: number, z: number): number {
    const { s, L, H } = this;
    const f = smooth(L - s.noseD * 1.5, L, x), r = smooth(s.tailD * 1.5, 0, x);
    const up = Math.max(0, z - s.noseV * H) / (0.25 * H), dn = Math.max(0, s.noseV * H * 0.8 - z) / (0.2 * H);
    const upR = Math.max(0, z - s.tailV * H) / (0.25 * H), dnR = Math.max(0, s.tailV * H * 0.75 - z) / (0.2 * H);
    return x - f * (s.noseRake * up * up * 0.8 + 0.035 * dn * dn) + r * (s.tailRake * upR * upR * 0.7 + 0.06 * dnR * dnR);
  }

  /** 侧面某 (x, z) 处的车身半宽，用于安装把手、后视镜、轮拱 */
  yAt(x: number, z: number): number {
    const zb = this.zBot(x), zs = this.zBelt(x);
    const t = Math.min(1, Math.max(0, (z - zb) / (zs - zb)));
    const k = Q_SILL + t * (Q_BELT - Q_SILL);
    let y = this.section(x, k)[0];
    if (x > this.L - this.s.noseD) { const xi = (x - this.L + this.s.noseD) / this.s.noseD; y *= Math.pow(Math.max(0, 1 - Math.pow(xi, this.s.noseN[0])), 1 / this.s.noseN[0]); }
    if (x < this.s.tailD) { const xi = (this.s.tailD - x) / this.s.tailD; y *= Math.pow(Math.max(0, 1 - Math.pow(xi, this.s.tailN[0])), 1 / this.s.tailN[0]); }
    return y;
  }
}
