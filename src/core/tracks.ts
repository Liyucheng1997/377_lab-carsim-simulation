// 赛道库：控制点样条 → 等距重采样路径（可带高程与弯道超高）
import { Path, type PathPoint } from './path';
import type { RoadSurface } from './road';

export interface TrackDef {
  id: string;
  name: string;
  width: number;
  points: PathPoint[];
  autoBank?: number; // 弯道超高系数：bank = autoBank × 曲率（限幅）
  maxBank?: number; // rad
  smooth?: number; // m 坐标平滑半窗
}

/** 平面操控赛道 */
export const TRACK_CONTROL_POINTS: PathPoint[] = [
  { x: 0, y: 0 }, { x: 250, y: 0 }, { x: 330, y: 40 }, { x: 340, y: 120 }, { x: 280, y: 170 },
  { x: 200, y: 150 }, { x: 150, y: 190 }, { x: 160, y: 260 }, { x: 90, y: 300 }, { x: -20, y: 280 },
  { x: -80, y: 200 }, { x: -60, y: 120 }, { x: -100, y: 60 }, { x: -70, y: 10 },
];

/** 三维山地赛道：起伏约 26 m，弯道带超高 */
const HILL_POINTS: PathPoint[] = [
  { x: 0, y: 0, z: 0 }, { x: 180, y: 0, z: 1 }, { x: 360, y: 10, z: 5 }, { x: 480, y: 60, z: 10 }, { x: 520, y: 160, z: 15 },
  { x: 460, y: 240, z: 19 }, { x: 360, y: 250, z: 22 }, { x: 290, y: 310, z: 25 }, { x: 300, y: 410, z: 26 }, { x: 230, y: 480, z: 23 },
  { x: 120, y: 460, z: 17 }, { x: 80, y: 370, z: 12 }, { x: 130, y: 280, z: 10 }, { x: 100, y: 190, z: 12 }, { x: 0, y: 160, z: 13 },
  { x: -110, y: 200, z: 11 }, { x: -200, y: 160, z: 6 }, { x: -210, y: 70, z: 2 }, { x: -130, y: 10, z: 0 },
];

export const TRACKS: TrackDef[] = [
  { id: 'handling', name: '操控赛道 1.3 km（平面）', width: 12, points: TRACK_CONTROL_POINTS, smooth: 20 },
  { id: 'hill', name: '山地赛道 2.1 km（三维：起伏 + 超高）', width: 11, points: HILL_POINTS, autoBank: 4, maxBank: 0.09, smooth: 32 },
];

/** 闭合 Catmull-Rom 样条 + 等距重采样 */
export function buildSplineTrack(ctrl: PathPoint[], ds = 1, autoBank = 0, maxBank = 0.1, win = 14): Path {
  const n = ctrl.length;
  const dense: PathPoint[] = [];
  const f = (a: number, b: number, c: number, d: number, t: number) =>
    0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
  const has3d = ctrl.some((p) => p.z);
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n], p1 = ctrl[i], p2 = ctrl[(i + 1) % n], p3 = ctrl[(i + 2) % n];
    for (let j = 0; j < 400; j++) {
      const t = j / 400;
      dense.push({ x: f(p0.x, p1.x, p2.x, p3.x, t), y: f(p0.y, p1.y, p2.y, p3.y, t), z: has3d ? f(p0.z ?? 0, p1.z ?? 0, p2.z ?? 0, p3.z ?? 0, t) : 0 });
    }
  }
  const raw = new Path(dense, true);
  const out: PathPoint[] = [];
  const m = Math.floor(raw.length / ds);
  let k = 0;
  for (let i = 0; i < m; i++) {
    const s = (i * raw.length) / m;
    const q = raw.pointAt(s);
    let z = 0;
    if (raw.zs) {
      while (k < raw.s.length - 2 && raw.s[k + 1] < s) k++;
      const t = (s - raw.s[k]) / (raw.s[k + 1] - raw.s[k] || 1);
      z = raw.zs[k] + (raw.zs[k + 1] - raw.zs[k]) * t;
    }
    out.push({ x: q.x, y: q.y, z });
  }
  // Catmull-Rom 在控制点处曲率不连续：对坐标做周期平滑，使曲率变化接近缓和曲线
  const smooth = (a: number[], w: number) => a.map((_, i) => {
    let s = 0, ws = 0;
    for (let j = -w; j <= w; j++) { const g = w + 1 - Math.abs(j); s += g * a[(i + j + m * 4) % m]; ws += g; }
    return s / ws;
  });
  for (let pass = 0; pass < 3; pass++) {
    const xs = smooth(out.map((p) => p.x), win), ys = smooth(out.map((p) => p.y), win);
    out.forEach((p, i) => { p.x = xs[i]; p.y = ys[i]; });
  }
  if (has3d) {
    const zs = smooth(out.map((p) => p.z!), 20);
    out.forEach((p, i) => (p.z = zs[i]));
  }
  if (autoBank) {
    // 左转曲率为正时右侧（外侧）应更高，即 bank 取负
    const kap = Array.from(new Path(out, true).curvature()).slice(0, m);
    const b = smooth(smooth(kap, 15).map((c) => Math.max(-maxBank, Math.min(maxBank, -autoBank * c))), 12);
    out.forEach((p, i) => (p.bank = b[i]));
  }
  return new Path(out, true);
}

const cache = new Map<string, Path>();
export function trackPath(id: string): Path {
  let p = cache.get(id);
  if (!p) {
    const t = trackDef(id);
    p = buildSplineTrack(t.points, 1, t.autoBank, t.maxBank, t.smooth);
    cache.set(id, p);
  }
  return p;
}
export function trackDef(id: string): TrackDef {
  return TRACKS.find((t) => t.id === id) ?? TRACKS[0];
}

/** 三维路径 → 路面；平面路径返回 undefined */
export function surfaceOf(path: Path, halfWidth: number): RoadSurface | undefined {
  if (!path.zs) return undefined;
  return { x: Array.from(path.xs), y: Array.from(path.ys), z: Array.from(path.zs), bank: Array.from(path.banks!), closed: path.closed, halfWidth };
}
