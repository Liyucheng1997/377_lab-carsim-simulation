// 三维路面：高程 + 法向 + 附着系数。
// 组成：基础面（水平 / 恒定坡度 / 沿路径的高程与超高）+ 附加起伏（凸块、正弦、ISO 8608 随机路面）
import { seededRandom } from './math';

export interface MuPatch {
  x0: number; x1: number; y0: number; y1: number;
  mu: number;
  label?: string;
}

export type RoughnessClass = 'A' | 'B' | 'C' | 'D' | 'E';

/** 沿参考线定义的三维路面：z(s, e) = z(s) + e·tan(bank(s))，e 为横向偏移（左正） */
export interface RoadSurface {
  x: number[];
  y: number[];
  z: number[];
  bank: number[]; // rad，左侧高为正
  closed: boolean;
  halfWidth: number; // 超高只在该半宽内线性变化，之外保持边缘高度
}

export interface WindDef {
  speed: number; // m/s
  dir: number; // rad，风吹去的方向（世界坐标）
  x0?: number; // 只在 x0..x1 区段内有风（侧风带）
  x1?: number;
}

export interface RoadDef {
  mu: number; // 基础附着系数
  muPatches?: MuPatch[];
  grade?: number; // 沿 +x 的坡度（tan），上坡为正
  crossSlope?: number; // 沿 +y 的横坡（tan），左侧高为正
  surface?: RoadSurface;
  bump?: { x0: number; length: number; height: number; side: 'both' | 'left' | 'right' };
  random?: { cls: RoughnessClass; x0: number; x1: number; seed: number };
  sine?: { x0: number; x1: number; amplitude: number; wavelength: number; phase?: number /* 左右相位差 rad */ };
  wind?: WindDef;
}

/** ISO 8608 各等级路面在 n0 = 0.1 cycle/m 处的位移功率谱密度（几何平均值）m³ */
export const ISO8608_GD: Record<RoughnessClass, number> = {
  A: 16e-6, B: 64e-6, C: 256e-6, D: 1024e-6, E: 4096e-6,
};

const TRACK_HALF = 0.8; // 左右轮辙横向位置

export interface RoadPoint { z: number; nx: number; ny: number; nz: number }
export const newRoadPoint = (): RoadPoint => ({ z: 0, nx: 0, ny: 0, nz: 1 });

export class Road {
  readonly def: RoadDef;
  /** 完全水平光滑时跳过所有计算 */
  readonly flat: boolean;
  readonly rough: boolean;
  private rx0 = 0;
  private rdx = 0.02;
  private zL: Float32Array | null = null;
  private zR: Float32Array | null = null;
  // 沿路径三维路面的预计算
  private sx: Float64Array | null = null;
  private sy!: Float64Array;
  private sz!: Float64Array;
  private sb!: Float64Array; // tan(bank)
  private sl!: Float64Array; // 段长
  private dz!: Float64Array; // 节点处 dz/ds
  private n = 0;

  constructor(def: RoadDef) {
    this.def = def;
    if (def.random) this.buildRandom(def.random);
    if (def.surface && def.surface.x.length > 2) this.buildSurface(def.surface);
    this.rough = !!(def.bump || def.sine || def.random);
    this.flat = !this.rough && !this.sx && !def.grade && !def.crossSlope;
  }

  private buildSurface(s: RoadSurface) {
    const n = (this.n = s.x.length);
    this.sx = Float64Array.from(s.x);
    this.sy = Float64Array.from(s.y);
    this.sz = Float64Array.from(s.z);
    this.sb = Float64Array.from(s.bank, Math.tan);
    this.sl = new Float64Array(n);
    this.dz = new Float64Array(n);
    for (let i = 0; i < n - 1; i++) this.sl[i] = Math.hypot(s.x[i + 1] - s.x[i], s.y[i + 1] - s.y[i]) || 1e-6;
    for (let i = 0; i < n; i++) {
      const a = i > 0 ? i - 1 : s.closed ? n - 2 : 0;
      const b = i < n - 1 ? i + 1 : s.closed ? 1 : n - 1;
      const la = i > 0 ? this.sl[i - 1] : s.closed ? this.sl[n - 2] : 0;
      const lb = i < n - 1 ? this.sl[i] : s.closed ? this.sl[0] : 0;
      this.dz[i] = la + lb > 0 ? (s.z[b] - s.z[a]) / (la + lb) : 0;
    }
  }

  /** 谐波叠加法生成 ISO 8608 随机路面（左右轮辙低频相干，高频独立） */
  private buildRandom(r: NonNullable<RoadDef['random']>) {
    const gd = ISO8608_GD[r.cls];
    const n0 = 0.1;
    const nMin = 0.011, nMax = 2.83;
    const N = 320;
    const rnd = seededRandom(r.seed);
    const amps: number[] = [], ns: number[] = [], phL: number[] = [], phR: number[] = [];
    // 频带按对数划分，低频段也有足够的谱线；频点在带内随机取，避免周期重复
    const ratio = Math.pow(nMax / nMin, 1 / N);
    for (let i = 0; i < N; i++) {
      const a = nMin * Math.pow(ratio, i), b = a * ratio;
      const n = a + (b - a) * rnd();
      // 带内功率 ∫Gd·(n/n0)^-2 dn 的解析值
      const power = gd * n0 * n0 * (1 / a - 1 / b);
      amps.push(Math.sqrt(2 * power));
      ns.push(n);
      const ph = rnd() * 2 * Math.PI;
      phL.push(ph);
      const coh = Math.exp(-n / 0.15);
      phR.push(ph + (1 - coh) * (rnd() * 2 - 1) * Math.PI);
    }
    this.rx0 = r.x0;
    const count = Math.ceil((r.x1 - r.x0) / this.rdx) + 1;
    this.zL = new Float32Array(count);
    this.zR = new Float32Array(count);
    // 用旋转递推代替逐点 cos，长路段生成速度提高一个量级
    for (let i = 0; i < N; i++) {
      const w = 2 * Math.PI * ns[i] * this.rdx;
      const cw = Math.cos(w), sw = Math.sin(w);
      let cl = Math.cos(phL[i]), sl = Math.sin(phL[i]);
      let cr = Math.cos(phR[i]), sr = Math.sin(phR[i]);
      const A = amps[i];
      for (let k = 0; k < count; k++) {
        this.zL[k] += A * cl;
        this.zR[k] += A * cr;
        const c1 = cl * cw - sl * sw; sl = sl * cw + cl * sw; cl = c1;
        const c2 = cr * cw - sr * sw; sr = sr * cw + cr * sw; cr = c2;
      }
    }
    // 入口/出口 5 m 渐变
    for (let k = 0; k < count; k++) {
      const x = k * this.rdx;
      const fade = Math.max(0, Math.min(1, x / 5, (r.x1 - r.x0 - x) / 5));
      this.zL[k] *= fade;
      this.zR[k] *= fade;
    }
  }

  /** 附加起伏高度 */
  private roughness(x: number, y: number): number {
    const d = this.def;
    let z = 0;
    if (d.bump) {
      const b = d.bump;
      const s = (x - b.x0) / b.length;
      if (s > 0 && s < 1) {
        const inSide = b.side === 'both' || (b.side === 'left' ? y > 0 : y < 0);
        if (inSide) z += b.height * Math.sin(Math.PI * s);
      }
    }
    if (d.sine) {
      const s = d.sine;
      if (x > s.x0 && x < s.x1) {
        const fade = Math.min(1, (x - s.x0) / s.wavelength, (s.x1 - x) / s.wavelength);
        const ph = s.phase && y < 0 ? s.phase : 0;
        z += s.amplitude * Math.sin((2 * Math.PI * (x - s.x0)) / s.wavelength + ph) * fade;
      }
    }
    if (this.zL && this.zR) {
      const f = (x - this.rx0) / this.rdx;
      if (f >= 0 && f < this.zL.length - 1) {
        const i = Math.floor(f);
        const t = f - i;
        const zl = this.zL[i] + (this.zL[i + 1] - this.zL[i]) * t;
        const zr = this.zR[i] + (this.zR[i + 1] - this.zR[i]) * t;
        const w = Math.min(1, Math.max(0, (y + TRACK_HALF) / (2 * TRACK_HALF)));
        z += zr + (zl - zr) * w;
      }
    }
    return z;
  }

  /** 最近段索引：从 hint 开始沿段行走；hint < 0 时全局搜索 */
  private locate(x: number, y: number, hint: number): number {
    const sx = this.sx!, sy = this.sy;
    const last = this.n - 2;
    const closed = this.def.surface!.closed;
    if (hint < 0 || hint > last) {
      let best = Infinity, bi = 0;
      for (let i = 0; i <= last; i++) {
        const mx = (sx[i] + sx[i + 1]) / 2 - x, my = (sy[i] + sy[i + 1]) / 2 - y;
        const d2 = mx * mx + my * my;
        if (d2 < best) { best = d2; bi = i; }
      }
      hint = bi;
    }
    let i = hint, dir = 0;
    for (let k = 0; k < 60; k++) {
      const dx = sx[i + 1] - sx[i], dy = sy[i + 1] - sy[i];
      const t = ((x - sx[i]) * dx + (y - sy[i]) * dy) / (dx * dx + dy * dy || 1);
      if (t > 1 && dir >= 0) { dir = 1; if (i === last) { if (!closed) break; i = 0; } else i++; }
      else if (t < 0 && dir <= 0) { dir = -1; if (i === 0) { if (!closed) break; i = last; } else i--; }
      else break;
    }
    return i;
  }

  /** 基础面高程与梯度；返回段索引供下次查询使用 */
  private base(x: number, y: number, hint: number, out: { z: number; gx: number; gy: number }): number {
    const d = this.def;
    const gr = d.grade ?? 0, cs = d.crossSlope ?? 0;
    out.z = gr * x + cs * y; out.gx = gr; out.gy = cs;
    if (!this.sx) return -1;
    const i = this.locate(x, y, hint);
    const L = this.sl[i];
    const tx = (this.sx[i + 1] - this.sx[i]) / L, ty = (this.sy[i + 1] - this.sy[i]) / L;
    const rx = x - this.sx[i], ry = y - this.sy[i];
    const s = Math.max(0, Math.min(L, rx * tx + ry * ty));
    let e = -rx * ty + ry * tx;
    const hw = this.def.surface!.halfWidth;
    const inside = Math.abs(e) < hw;
    if (!inside) e = Math.sign(e) * hw;
    const t = s / L, t2 = t * t, t3 = t2 * t;
    const z0 = this.sz[i], z1 = this.sz[i + 1], m0 = this.dz[i] * L, m1 = this.dz[i + 1] * L;
    const zc = (2 * t3 - 3 * t2 + 1) * z0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * z1 + (t3 - t2) * m1;
    const dzc = ((6 * t2 - 6 * t) * z0 + (3 * t2 - 4 * t + 1) * m0 + (-6 * t2 + 6 * t) * z1 + (3 * t2 - 2 * t) * m1) / L;
    const b = this.sb[i] + (this.sb[i + 1] - this.sb[i]) * t;
    const db = (this.sb[i + 1] - this.sb[i]) / L;
    const gs = dzc + e * db, ge = inside ? b : 0;
    out.z += zc + e * b;
    out.gx += gs * tx - ge * ty;
    out.gy += gs * ty + ge * tx;
    return i;
  }

  private readonly tmp = { z: 0, gx: 0, gy: 0 };

  height(x: number, y: number, hint = -1): number {
    if (this.flat) return 0;
    this.base(x, y, hint, this.tmp);
    return this.tmp.z + (this.rough ? this.roughness(x, y) : 0);
  }

  /**
   * 轮胎接地查询：高程与法向。
   * 起伏部分在接地印迹长度内取三点加权平均，近似轮胎的包容（低通）作用。
   */
  contact(x: number, y: number, hint: number, out: RoadPoint, halfPatch = 0.06, cos = 1, sin = 0): number {
    if (this.flat) { out.z = 0; out.nx = 0; out.ny = 0; out.nz = 1; return -1; }
    const t = this.tmp;
    const idx = this.base(x, y, hint, t);
    let z = t.z, gx = t.gx, gy = t.gy;
    if (this.rough) {
      const a = this.roughness(x + halfPatch * cos, y + halfPatch * sin);
      const b = this.roughness(x, y);
      const c = this.roughness(x - halfPatch * cos, y - halfPatch * sin);
      z += 0.25 * a + 0.5 * b + 0.25 * c;
      const gl = (a - c) / (2 * halfPatch);
      gx += gl * cos; gy += gl * sin;
    }
    const nz = 1 / Math.sqrt(1 + gx * gx + gy * gy);
    out.z = z; out.nx = -gx * nz; out.ny = -gy * nz; out.nz = nz;
    return idx;
  }

  mu(x: number, y: number): number {
    const ps = this.def.muPatches;
    if (ps) {
      for (let i = 0; i < ps.length; i++) {
        const p = ps[i];
        if (x >= p.x0 && x <= p.x1 && y >= p.y0 && y <= p.y1) return p.mu;
      }
    }
    return this.def.mu;
  }

  /** 非平整路段的 x 范围（动画中生成起伏路面网格用） */
  unevenRange(): [number, number] | null {
    const d = this.def;
    let lo = Infinity, hi = -Infinity;
    if (d.bump) { lo = Math.min(lo, d.bump.x0 - 1); hi = Math.max(hi, d.bump.x0 + d.bump.length + 1); }
    if (d.sine) { lo = Math.min(lo, d.sine.x0); hi = Math.max(hi, d.sine.x1); }
    if (d.random) { lo = Math.min(lo, d.random.x0); hi = Math.max(hi, d.random.x1); }
    return lo < hi ? [lo, hi] : null;
  }
}
