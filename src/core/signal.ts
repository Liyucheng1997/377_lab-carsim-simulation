// 频域工具：传递函数估计、功率谱密度、ISO 2631-1 频率计权
export interface Curve { label: string; x: number[]; y: number[]; dash?: boolean }
export interface CurveSet { xLabel: string; yLabel: string; logX?: boolean; logY?: boolean; curves: Curve[] }

type Arr = ArrayLike<number>;

/** 等比频率序列 */
export function logspace(f0: number, f1: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => f0 * Math.pow(f1 / f0, i / (n - 1)));
}

/** 单频点离散傅里叶变换（去均值） */
export function dftAt(y: Arr, dt: number, f: number, i0 = 0, i1 = y.length): { re: number; im: number } {
  let m = 0;
  for (let i = i0; i < i1; i++) m += y[i];
  m /= Math.max(1, i1 - i0);
  const w = 2 * Math.PI * f * dt;
  const cw = Math.cos(w), sw = Math.sin(w);
  let c = 1, s = 0, re = 0, im = 0;
  for (let i = i0; i < i1; i++) {
    const v = y[i] - m;
    re += v * c; im -= v * s;
    const c1 = c * cw - s * sw; s = s * cw + c * sw; c = c1;
  }
  return { re: re * dt, im: im * dt };
}

/** 扫频激励下的频响函数 H = Y/U；幅值与连续化的相位（deg） */
export function transferFunction(u: Arr, y: Arr, dt: number, freqs: number[], i0 = 0, i1 = u.length) {
  const mag: number[] = [], phase: number[] = [];
  let prev = 0;
  for (const f of freqs) {
    const U = dftAt(u, dt, f, i0, i1), Y = dftAt(y, dt, f, i0, i1);
    const d = U.re * U.re + U.im * U.im || 1e-30;
    const re = (Y.re * U.re + Y.im * U.im) / d, im = (Y.im * U.re - Y.re * U.im) / d;
    mag.push(Math.hypot(re, im));
    let p = (Math.atan2(im, re) * 180) / Math.PI;
    while (p - prev > 180) p -= 360;
    while (p - prev < -180) p += 360;
    phase.push(p);
    prev = p;
  }
  return { mag, phase };
}

/** Welch 法单边功率谱密度（Hann 窗、50% 重叠），在给定频点上取值 */
export function psd(y: Arr, dt: number, freqs: number[], segSec = 4, i0 = 0, i1 = y.length): number[] {
  const n = Math.min(i1 - i0, Math.round(segSec / dt));
  const hop = Math.max(1, n >> 1);
  const win = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  const U = win.reduce((s, w) => s + w * w, 0) * dt;
  const seg = new Float64Array(n);
  const acc = freqs.map(() => 0);
  let cnt = 0;
  for (let a = i0; a + n <= i1; a += hop) {
    let m = 0;
    for (let i = 0; i < n; i++) m += y[a + i];
    m /= n;
    for (let i = 0; i < n; i++) seg[i] = (y[a + i] - m) * win[i];
    freqs.forEach((f, k) => { const d = dftAt(seg, dt, f); acc[k] += (2 * (d.re * d.re + d.im * d.im)) / U; });
    cnt++;
  }
  return acc.map((x) => x / Math.max(1, cnt));
}

// ---------------------------------------------------------------------------
// ISO 2631-1 附录 A：垂向计权 Wk = 带限 × (加速度-速度过渡) × 上升段
const WK = { f1: 0.4, f2: 100, f3: 12.5, f4: 12.5, q4: 0.63, f5: 2.37, q5: 0.91, f6: 3.35, q6: 0.91 };

/** Wk 计权幅频特性 */
export function wkGain(f: number): number {
  const hp = 1 / Math.sqrt(1 + (WK.f1 / f) ** 4);
  const lp = 1 / Math.sqrt(1 + (f / WK.f2) ** 4);
  const q = (f0: number, Q: number) => Math.hypot(1 - (f / f0) ** 2, f / (Q * f0));
  const ht = Math.hypot(1, f / WK.f3) / q(WK.f4, WK.q4);
  const hs = (q(WK.f5, WK.q5) / q(WK.f6, WK.q6)) * (WK.f5 / WK.f6) ** 2;
  return hp * lp * ht * hs;
}

/** Wk 计权加速度均方根：时域双二阶滤波（双线性变换，带频率预畸变） */
export function wkRms(a: Arr, dt: number, i0 = 0, i1 = a.length): number {
  const w = (f: number) => (2 / dt) * Math.tan(Math.PI * f * dt); // 预畸变
  const lim = 0.45 / dt; // 采样率不足时把上限频率压到奈奎斯特以内
  const secs: [number, number, number, number, number, number][] = [];
  const add = (b0: number, b1: number, b2: number, a0: number, a1: number, a2: number) => {
    // s 域系数 (b0 s² + b1 s + b2)/(a0 s² + a1 s + a2) → z 域
    const K = 2 / dt, K2 = K * K;
    const n0 = b0 * K2 + b1 * K + b2, n1 = 2 * (b2 - b0 * K2), n2 = b0 * K2 - b1 * K + b2;
    const d0 = a0 * K2 + a1 * K + a2, d1 = 2 * (a2 - a0 * K2), d2 = a0 * K2 - a1 * K + a2;
    secs.push([n0 / d0, n1 / d0, n2 / d0, d1 / d0, d2 / d0, 0]);
  };
  const w1 = w(WK.f1), w2 = w(Math.min(WK.f2, lim)), w3 = w(WK.f3), w4 = w(WK.f4), w5 = w(WK.f5), w6 = w(WK.f6);
  add(1, 0, 0, 1, Math.SQRT2 * w1, w1 * w1);
  add(0, 0, w2 * w2, 1, Math.SQRT2 * w2, w2 * w2);
  add(0, 1 / w3, 1, 1 / (w4 * w4), 1 / (WK.q4 * w4), 1);
  const g = (w5 / w6) ** 2;
  add(g / (w5 * w5), g / (WK.q5 * w5), g, 1 / (w6 * w6), 1 / (WK.q6 * w6), 1);
  let y = Float64Array.from({ length: i1 - i0 }, (_, i) => a[i0 + i]);
  for (const [b0, b1, b2, a1, a2] of secs) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    const o = new Float64Array(y.length);
    for (let i = 0; i < y.length; i++) {
      const v = b0 * y[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = y[i]; y2 = y1; y1 = v; o[i] = v;
    }
    y = o;
  }
  const s0 = Math.min(y.length >> 2, Math.round(1 / dt)); // 去掉滤波器起始瞬态
  let s = 0;
  for (let i = s0; i < y.length; i++) s += y[i] * y[i];
  return Math.sqrt(s / Math.max(1, y.length - s0));
}
