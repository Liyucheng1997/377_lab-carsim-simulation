// 车身贴图：按侧 / 顶 / 前 / 后四个方向的投影，在画布上以米为单位绘制漆面、车窗、灯组、格栅与缝隙。
// 每个方向三张贴图：颜色、材质（R 清漆 / G 粗糙度 / B 金属度）、自发光。
import * as THREE from 'three';
import { BodySurface } from './surface';

export interface PaintMat { color: string; cc: number; rough: number; metal: number; glow?: string }

export type View = 'side' | 'top' | 'front' | 'rear';

const GLASS: PaintMat = { color: '#0a0e13', cc: 1, rough: 0.05, metal: 0 };
const GLOSS: PaintMat = { color: '#08090a', cc: 1, rough: 0.2, metal: 0 };
const MATTE: PaintMat = { color: '#141517', cc: 0, rough: 0.8, metal: 0 };
const GAP: PaintMat = { color: '#020203', cc: 0, rough: 1, metal: 0 };
const CHROME: PaintMat = { color: '#c4c8ce', cc: 0.3, rough: 0.16, metal: 1 };
const SATIN: PaintMat = { color: '#8f959c', cc: 0, rough: 0.35, metal: 1 };
const LENS: PaintMat = { color: '#1a1d22', cc: 1, rough: 0.12, metal: 0.4 };
const LED: PaintMat = { color: '#f4f8ff', cc: 1, rough: 0.2, metal: 0, glow: '#dfeaff' };
const BEAM: PaintMat = { color: '#dfe6ee', cc: 1, rough: 0.05, metal: 0.9, glow: '#8fa6c4' };
const RED: PaintMat = { color: '#5a0508', cc: 1, rough: 0.12, metal: 0, glow: '#ff1a12' };
const RED_DIM: PaintMat = { color: '#3a0406', cc: 1, rough: 0.1, metal: 0, glow: '#3a0202' };

/** 以米为坐标单位的三通道画布 */
class Layer {
  readonly c: CanvasRenderingContext2D;
  readonly o: CanvasRenderingContext2D;
  readonly e: CanvasRenderingContext2D;
  readonly all: CanvasRenderingContext2D[];
  constructor(readonly w: number, readonly h: number, readonly scale: number, ox: number) {
    const mk = () => {
      const cv = document.createElement('canvas');
      cv.width = Math.round(w * scale); cv.height = Math.round(h * scale);
      const g = cv.getContext('2d')!;
      g.setTransform(scale, 0, 0, -scale, ox * scale, cv.height);
      g.lineJoin = 'round'; g.lineCap = 'round';
      return g;
    };
    this.c = mk(); this.o = mk(); this.e = mk();
    this.all = [this.c, this.o, this.e];
    this.rect(-ox, 0, w, h, { color: '#000', cc: 0, rough: 1, metal: 0 });
  }
  private style(m: PaintMat) {
    const v = (x: number) => Math.round(x * 255);
    return [m.color, `rgb(${v(m.cc)},${v(m.rough)},${v(m.metal)})`, m.glow ?? '#000'];
  }
  fill(p: Path2D, m: PaintMat) { const s = this.style(m); this.all.forEach((g, i) => { g.fillStyle = s[i]; g.fill(p); }); }
  stroke(p: Path2D, w: number, m: PaintMat) { const s = this.style(m); this.all.forEach((g, i) => { g.strokeStyle = s[i]; g.lineWidth = w; g.stroke(p); }); }
  rect(x: number, y: number, w: number, h: number, m: PaintMat) { const p = new Path2D(); p.rect(x, y, w, h); this.fill(p, m); }
  clip(p: Path2D, f: () => void) { this.all.forEach((g) => { g.save(); g.clip(p); }); f(); this.all.forEach((g) => g.restore()); }
  text(t: string, x: number, y: number, size: number, m: PaintMat, mirror = false) {
    const s = this.style(m);
    this.all.forEach((g, i) => {
      g.save(); g.translate(x, y); g.scale(mirror ? -1 : 1, -1);
      g.font = `600 ${size}px "Segoe UI", Arial, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = s[i];
      g.fillText(t, 0, 0); g.restore();
    });
  }
  textures(aniso: number) {
    return this.all.map((g, i) => {
      const t = new THREE.CanvasTexture(g.canvas);
      if (i !== 1) t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = aniso;
      return t;
    });
  }
}

const poly = (pts: [number, number][], close = true) => { const p = new Path2D(); pts.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y))); if (close) p.closePath(); return p; };
/** 圆角多边形 */
const rpoly = (pts: [number, number][], r: number) => {
  const p = new Path2D(), n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[(i + n - 1) % n], b = pts[i], c = pts[(i + 1) % n];
    const la = Math.hypot(a[0] - b[0], a[1] - b[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const k = Math.min(r, la / 2, lc / 2);
    const s: [number, number] = [b[0] + ((a[0] - b[0]) / la) * k, b[1] + ((a[1] - b[1]) / la) * k];
    const e: [number, number] = [b[0] + ((c[0] - b[0]) / lc) * k, b[1] + ((c[1] - b[1]) / lc) * k];
    if (i) p.lineTo(...s); else p.moveTo(...s);
    p.quadraticCurveTo(b[0], b[1], e[0], e[1]);
  }
  p.closePath();
  return p;
};
const ellipse = (x: number, y: number, a: number, b = a, rot = 0) => { const p = new Path2D(); p.ellipse(x, y, a, b, rot, 0, Math.PI * 2); return p; };

export interface CarMaps { map: THREE.Texture; orm: THREE.Texture; glow: THREE.Texture }

export class BodyPaint {
  readonly paint: PaintMat;
  private arc: Float64Array;
  private arcL: number;
  readonly layers: Record<View, Layer>;
  /** 灯具所在高度（米），供几何体（大灯照射）定位 */
  readonly lampZ: number;

  constructor(readonly b: BodySurface, color: string, quality = 1) {
    this.paint = { color, cc: 1, rough: 0.36, metal: 0.5 };
    const { L, W, H } = b;
    // 顶面沿中心线弧长展开，避免风挡等陡面贴图拉伸
    const N = 400;
    this.arc = new Float64Array(N + 1);
    for (let i = 1; i <= N; i++) this.arc[i] = this.arc[i - 1] + Math.hypot(L / N, b.zTop((i * L) / N) - b.zTop(((i - 1) * L) / N));
    this.arcL = this.arc[N];
    this.lampZ = H * 0.46;
    this.layers = {
      side: new Layer(L, H, (4096 * quality) / L, 0),
      top: new Layer(this.arcL, W, (3072 * quality) / this.arcL, 0),
      front: new Layer(W, H, (1536 * quality) / W, W / 2),
      rear: new Layer(W, H, (1536 * quality) / W, W / 2),
    };
    this.side(); this.top(); this.front(); this.rear();
  }

  U(x: number) { const f = Math.min(400, Math.max(0, (x / this.b.L) * 400)), i = Math.min(399, Math.floor(f)); return this.arc[i] + (this.arc[i + 1] - this.arc[i]) * (f - i); }

  uv(view: View, x: number, y: number, z: number): [number, number] {
    const { L, W, H } = this.b;
    if (view === 'side') return [x / L, z / H];
    if (view === 'top') return [this.U(x) / this.arcL, (y + W / 2) / W];
    return [(y + W / 2) / W, z / H];
  }

  maps(view: View, aniso: number): CarMaps {
    const [map, orm, glow] = this.layers[view].textures(aniso);
    return { map, orm, glow };
  }

  // ------------------------------------------------------------------ 侧面
  private side() {
    const g = this.layers.side, b = this.b, { L, H, s } = b;
    const st = b.vp.bodyStyle;
    g.rect(0, 0, L, H, this.paint);
    // 门槛 / 下护板
    const lowH = st === 'suv' ? 0.13 : 0.055;
    const low: [number, number][] = [];
    for (let i = 0; i <= 60; i++) low.push([(i / 60) * L, b.zBot((i / 60) * L) + lowH]);
    g.fill(poly([...low, [L, 0], [0, 0]]), MATTE);
    if (st === 'suv') for (const [xc, zc, r] of [[b.xF, b.zF, b.rF], [b.xR, b.zR, b.rR]]) g.fill(ellipse(xc, zc, r + 0.055), MATTE);

    // ---- 侧窗 ----
    const lo = (x: number) => b.zBelt(x) + 0.03 * (b.zRail(x) - b.zBelt(x)) + 0.008, hi = (x: number) => b.zRail(x) - 0.02;
    const xc = s.cPillar * L, slant = st === 'suv' ? 0.1 : st === 'hatch' ? 0.16 : 0.26;
    const up: [number, number][] = [], dn: [number, number][] = [];
    for (let i = 0; i <= 160; i++) {
      const x = xc + ((s.cowl * L - xc) * i) / 160;
      if (hi(x) - lo(x) < 0.012) continue;
      const zh = hi(x), zl = lo(x);
      // 后端按 C 柱斜线切齐
      const lim = zl + ((x - xc) / slant) * (hi(xc + slant) - zl) + 0.01;
      up.push([x, Math.max(zl, Math.min(zh, lim))]); dn.push([x, zl]);
    }
    const dlo = rpoly([...dn, ...up.reverse()], 0.03);
    g.stroke(dlo, 0.034, st === 'sedan' ? CHROME : GLOSS);
    g.fill(dlo, GLASS);
    g.clip(dlo, () => {
      const pillar = (x: number, w: number, lean: number) => g.fill(poly([[x - w / 2, H * 0.4], [x + w / 2, H * 0.4], [x + w / 2 - lean, H], [x - w / 2 - lean, H]]), GLOSS);
      pillar(s.bPillar * L, 0.09, 0.05);
      if (st !== 'coupe') pillar(b.xR + b.rR * 0.72, 0.035, st === 'suv' ? 0.05 : -0.1);
      if (s.dPillar) pillar(s.dPillar * L, 0.08, -0.03);
      // 三角窗分隔
      pillar(b.xF - b.rF - 0.42, 0.028, 0.02);
    });

    // ---- 车门缝 ----
    const seam = (pts: [number, number][]) => { const p = new Path2D(); p.moveTo(...pts[0]); for (let i = 1; i < pts.length - 1; i++) p.quadraticCurveTo(...pts[i], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2); p.lineTo(...pts[pts.length - 1]); g.stroke(p, 0.0075, GAP); };
    const xa = b.xF - b.rF - 0.13, xb = s.bPillar * L, zs = (x: number) => b.zBot(x) + lowH + 0.012;
    seam([[xa + 0.01, b.zBelt(xa) + 0.05], [xa - 0.02, b.zBelt(xa) - 0.22], [xa + 0.03, zs(xa) + 0.12], [xa - 0.02, zs(xa)]]);
    seam([[xb - 0.02, lo(xb)], [xb + 0.01, b.zBelt(xb) - 0.25], [xb + 0.005, zs(xb)]]);
    const xd = b.xR + b.rR * 0.35;
    if (st !== 'coupe') {
      const x2 = b.xR + b.rR + 0.06;
      seam([[xd - 0.02, lo(xd)], [xd + 0.03, b.zBelt(xd) - 0.1], [xd + 0.16, b.zR + b.rR * 0.75], [x2, b.zR + 0.12], [x2 + 0.06, zs(x2)]]);
      seam([[xa - 0.02, zs(xa)], [(xa + b.xR + b.rR) / 2, zs(xa) - 0.004], [x2 + 0.06, zs(x2)]]);
    } else seam([[xa - 0.02, zs(xa)], [(xa + xb) / 2, zs(xa) - 0.004], [xb + 0.005, zs(xb)]]);
    // 加油/充电口
    const xf = b.xR - b.rR * 0.2, zf = b.zBelt(xf) - 0.12;
    g.stroke(rpoly([[xf - 0.075, zf - 0.07], [xf + 0.075, zf - 0.07], [xf + 0.075, zf + 0.07], [xf - 0.075, zf + 0.07]], 0.03), 0.005, GAP);
    // 前保险杠与翼子板分缝、后保险杠分缝
    const zL = this.lampZ;
    seam([[b.xF + b.rF * 0.93, b.zF + b.rF * 0.52], [b.xF + b.rF + 0.12, zL - 0.09], [L - 0.2, zL - 0.075]]);
    seam([[b.xR - b.rR * 0.93, b.zR + b.rR * 0.5], [b.xR - b.rR - 0.1, H * 0.42], [0.1, H * 0.42]]);
    // 轮拱后侧转向灯/散热口
    if (st === 'coupe') { const x = xa + 0.13; g.fill(rpoly([[x, 0.62], [x + 0.035, 0.63], [x + 0.055, 0.47], [x + 0.02, 0.46]], 0.012), GLOSS); }

    // ---- 灯组的侧面延伸 ----
    g.fill(this.headSide(), LENS);
    const h = this.headSidePts();
    g.stroke(poly([h[0], h[1]], false), 0.014, LED);
    g.fill(this.tailSide(), RED_DIM);
    const t = this.tailSidePts();
    g.stroke(poly([[t[0][0], (t[0][1] + t[3][1]) / 2], [t[1][0] - 0.03, (t[1][1] + t[2][1]) / 2]], false), 0.022, RED);
    // 侧转向/反光条
    g.rect(L - 0.34, H * 0.29, 0.09, 0.018, { color: '#b05a10', cc: 1, rough: 0.2, metal: 0 });
    g.rect(0.24, H * 0.27, 0.1, 0.018, RED_DIM);
  }

  // 灯组在侧视图中的延伸轮廓
  private headSidePts(): [number, number][] {
    const { L } = this.b, z = this.lampZ, st = this.b.vp.bodyStyle;
    const len = { sedan: 0.5, hatch: 0.52, suv: 0.42, coupe: 0.62, ev: 0.5 }[st];
    const hh = st === 'coupe' ? 0.07 : st === 'ev' ? 0.03 : 0.045;
    return [[L, z - hh], [L - len * 0.72, z - hh * 0.3], [L - len, z + hh + 0.035], [L - 0.05, z + hh + 0.02]];
  }
  private headSide() { return rpoly(this.headSidePts(), 0.03); }
  private tailZ() { const { H } = this.b; return { sedan: 0.575, hatch: 0.6, suv: 0.6, coupe: 0.53, ev: 0.6 }[this.b.vp.bodyStyle] * H; }
  private tailSidePts(): [number, number][] {
    const z = this.tailZ(), st = this.b.vp.bodyStyle;
    const len = { sedan: 0.36, hatch: 0.34, suv: 0.28, coupe: 0.4, ev: 0.38 }[st];
    const hh = { sedan: 0.05, hatch: 0.075, suv: 0.08, coupe: 0.03, ev: 0.035 }[st];
    return [[0, z - hh], [len * 0.8, z - hh * 0.6], [len, z + hh * 0.8], [0, z + hh]];
  }
  private tailSide() { return rpoly(this.tailSidePts(), 0.025); }

  // ------------------------------------------------------------------ 顶面
  private top() {
    const g = this.layers.top, b = this.b, { L, W, s } = b, U = (x: number) => this.U(x), m = W / 2;
    const st = b.vp.bodyStyle;
    g.rect(0, 0, this.arcL, W, this.paint);
    const railY = (x: number) => { const q = b.point((x - s.tailD) / (L - s.noseD - s.tailD), 0.68); return Math.abs(q[1]); };
    const band = (x0: number, x1: number, inset: number, bow0: number, bow1: number, k = 1): Path2D => {
      // 由两条弓形横边与随侧梁收放的侧边围成的风挡轮廓
      const pts: [number, number][] = [], n = 24;
      const yl = (x: number) => (railY(x) - inset) * k;
      for (let i = 0; i <= n; i++) { const t = (i / n) * 2 - 1; pts.push([U(x0 + bow0 * t * t), m + t * yl(x0 + bow0)]); }
      for (let i = 1; i < n; i++) { const x = x0 + bow0 + ((x1 + bow1 - x0 - bow0) * i) / n; pts.push([U(x), m + yl(x)]); }
      for (let i = 0; i <= n; i++) { const t = 1 - (i / n) * 2; pts.push([U(x1 + bow1 * t * t), m + t * yl(x1 + bow1)]); }
      for (let i = 1; i < n; i++) { const x = x1 + bow1 + ((x0 + bow0 - x1 - bow1) * i) / n; pts.push([U(x), m - yl(x)]); }
      return rpoly(pts, 0.05);
    };
    const xc = s.cowl * L, xh = s.header * L, xt = s.backTop * L, xb = s.backBot * L;
    // 全景天窗 / 黑顶
    if (st === 'ev' || st === 'coupe') g.fill(band(xt + 0.02, xh - 0.02, 0.03, 0.03, -0.05), GLASS);
    else g.fill(band(mixn(xt, xh, 0.32), xh - 0.13, 0.13, 0.0, -0.03), GLASS);
    // 前风挡（下沿含黑色通风饰板）
    g.fill(band(xh, xc + 0.05, 0.012, -0.06, -0.17), MATTE);
    g.fill(band(xh, xc, 0.02, -0.06, -0.16), GLASS);
    // 后风挡
    if (st !== 'hatch' && st !== 'suv') g.fill(band(xb, xt, 0.03, 0.12, 0.05), GLASS);

    const seam = (pts: [number, number][]) => { for (const sg of [1, -1]) { const p = new Path2D(); pts.forEach(([x, y], i) => (i ? p.lineTo(U(x), m + sg * y) : p.moveTo(U(x), m + sg * y))); g.stroke(p, 0.0075, GAP); } };
    const half = (x: number) => Math.abs(b.point(Math.min(1, (x - s.tailD) / (L - s.noseD - s.tailD)), 0.5)[1]);
    // 发动机盖
    const xn = L - 0.21;
    const hood: [number, number][] = [];
    for (let i = 0; i <= 20; i++) { const x = mixn(xc - 0.12, xn - 0.12, i / 20); hood.push([x, half(Math.min(x, L - s.noseD)) * mixn(0.93, 0.8, (i / 20) ** 2)]); }
    hood.push([xn - 0.04, half(L - s.noseD) * 0.66], [xn, half(L - s.noseD) * 0.4], [xn + 0.012, 0]);
    seam(hood);
    // 机盖筋线（明暗差即可）
    for (const sg of [1, -1]) { const p = new Path2D(); p.moveTo(U(xc + 0.08), m + sg * 0.42); p.quadraticCurveTo(U((xc + xn) / 2), m + sg * 0.4, U(xn - 0.05), m + sg * 0.3); g.stroke(p, 0.006, { ...this.paint, color: shade(this.paint.color, 0.82) }); }
    // 行李厢盖
    if (st === 'sedan' || st === 'coupe' || st === 'ev') seam([[xb - 0.02, 0.0], [xb - 0.02, half(Math.max(xb, s.tailD)) * 0.7], [0.3, half(s.tailD) * 0.78], [0.06, half(s.tailD) * 0.8]]);
  }

  // ------------------------------------------------------------------ 前脸
  private front() {
    const g = this.layers.front, b = this.b, { W, H } = b, hw = W / 2, st = b.vp.bodyStyle, z = this.lampZ;
    // 前视投影分区的边界：进气口等图案收在其内，避免跨分区产生锯齿边
    let yLim = hw * 0.7;
    for (let p = 1.95; p > 1; p -= 0.02) {
      const a = b.point(p, 0.2), c = b.point(p - 0.02, 0.2), dx = c[0] - a[0], dy = c[1] - a[1];
      if (dy / Math.hypot(dx, dy) < 0.66) { yLim = a[1] - 0.03; break; }
    }
    g.rect(-hw, 0, W, H, this.paint);
    const sym = (f: (s: 1 | -1) => void) => { f(1); f(-1); };
    const P = (s: number, pts: [number, number][]) => pts.map(([y, zz]) => [s * (zz < z - 0.12 ? Math.min(y, yLim) : y), zz] as [number, number]);
    const zb = b.zBot(b.L);
    const mesh = (path: Path2D, dir: 'h' | 'v' | 'x', pitch: number, m: PaintMat) => {
      g.fill(path, GLOSS);
      g.clip(path, () => {
        const p = new Path2D();
        if (dir !== 'v') for (let zz = 0; zz < H; zz += pitch) { p.moveTo(-hw, zz); p.lineTo(hw, zz); }
        if (dir !== 'h') for (let y = 0; y < hw; y += pitch * (dir === 'x' ? 1.6 : 1)) for (const s of [1, -1]) { p.moveTo(s * y, 0); p.lineTo(s * y, H); }
        g.stroke(p, pitch * 0.22, m);
      });
    };
    // 下唇
    g.rect(-hw, 0, W, zb + (st === 'suv' ? 0.13 : 0.05), MATTE);
    if (st === 'suv') g.fill(rpoly([[-0.45, zb - 0.02], [0.45, zb - 0.02], [0.38, zb + 0.11], [-0.38, zb + 0.11]], 0.03), SATIN);

    if (st === 'sedan') {
      const gr = rpoly([[-0.33, z - 0.17], [0.33, z - 0.17], [0.47, z - 0.05], [0.43, z + 0.055], [-0.43, z + 0.055], [-0.47, z - 0.05]], 0.05);
      g.stroke(gr, 0.03, CHROME); mesh(gr, 'h', 0.034, SATIN);
      mesh(rpoly([[-0.62, zb + 0.05], [0.62, zb + 0.05], [0.52, zb + 0.15], [-0.52, zb + 0.15]], 0.03), 'h', 0.03, MATTE);
      sym((s) => mesh(rpoly(P(s, [[0.64, zb + 0.06], [0.86, zb + 0.08], [0.84, zb + 0.22], [0.72, zb + 0.2]]), 0.03), 'h', 0.03, MATTE));
    } else if (st === 'hatch') {
      const gr = rpoly([[-0.5, z - 0.045], [0.5, z - 0.045], [0.5, z + 0.03], [-0.5, z + 0.03]], 0.02);
      mesh(gr, 'h', 0.022, SATIN);
      const lowG = rpoly([[-0.5, zb + 0.05], [0.5, zb + 0.05], [0.66, z - 0.14], [0.56, z - 0.09], [-0.56, z - 0.09], [-0.66, z - 0.14]], 0.05);
      mesh(lowG, 'x', 0.036, MATTE);
      sym((s) => g.fill(rpoly(P(s, [[0.7, zb + 0.1], [0.84, zb + 0.13], [0.82, zb + 0.27], [0.76, zb + 0.27]]), 0.03), GLOSS));
    } else if (st === 'suv') {
      const gr = rpoly([[-0.42, z - 0.21], [0.42, z - 0.21], [0.52, z - 0.06], [0.5, z + 0.075], [-0.5, z + 0.075], [-0.52, z - 0.06]], 0.045);
      g.stroke(gr, 0.036, SATIN); mesh(gr, 'v', 0.05, CHROME);
      mesh(rpoly([[-0.6, zb + 0.13], [0.6, zb + 0.13], [0.52, zb + 0.22], [-0.52, zb + 0.22]], 0.03), 'h', 0.03, MATTE);
      sym((s) => { g.fill(rpoly(P(s, [[0.68, zb + 0.13], [0.9, zb + 0.15], [0.88, zb + 0.29], [0.7, zb + 0.25]]), 0.03), MATTE); g.fill(ellipse(s * 0.79, zb + 0.21, 0.036), BEAM); });
    } else if (st === 'coupe') {
      mesh(rpoly([[-0.36, zb + 0.05], [0.36, zb + 0.05], [0.3, zb + 0.17], [-0.3, zb + 0.17]], 0.03), 'x', 0.03, MATTE);
      sym((s) => mesh(rpoly(P(s, [[0.42, zb + 0.06], [0.85, zb + 0.09], [0.82, zb + 0.24], [0.4, zb + 0.18]]), 0.04), 'h', 0.034, MATTE));
    } else {
      mesh(rpoly([[-0.6, zb + 0.05], [0.6, zb + 0.05], [0.5, zb + 0.14], [-0.5, zb + 0.14]], 0.03), 'h', 0.03, MATTE);
      sym((s) => g.fill(rpoly(P(s, [[0.68, zb + 0.09], [0.84, zb + 0.12], [0.84, zb + 0.3], [0.76, zb + 0.28]]), 0.03), GLOSS));
    }

    // ---- 大灯 ----
    if (st === 'coupe') {
      sym((s) => {
        const h = rpoly(P(s, [[0.55, z - 0.02], [0.66, z - 0.075], [hw, z - 0.07], [hw, z + 0.1], [0.68, z + 0.085], [0.56, z + 0.045]]), 0.05);
        g.fill(h, LENS);
        g.fill(ellipse(s * 0.68, z + 0.005, 0.047), CHROME); g.fill(ellipse(s * 0.68, z + 0.005, 0.034), BEAM);
        for (const [dy, dz] of [[0, 0.068], [0.066, 0.02], [0.05, -0.05], [-0.062, 0.02]]) g.fill(rpoly(P(s, [[0.668 + dy, z - 0.004 + dz], [0.692 + dy, z - 0.004 + dz], [0.692 + dy, z + 0.01 + dz], [0.668 + dy, z + 0.01 + dz]]), 0.004), LED);
      });
    } else if (st === 'ev') {
      g.fill(rpoly([[-hw, z - 0.02], [-0.5, z - 0.03], [0.5, z - 0.03], [hw, z - 0.02], [hw, z + 0.06], [0.52, z + 0.015], [-0.52, z + 0.015], [-hw, z + 0.06]], 0.015), GLOSS);
      g.stroke(poly([[-hw, z + 0.012], [-0.5, z - 0.008], [0.5, z - 0.008], [hw, z + 0.012]], false), 0.013, LED);
      sym((s) => { const h = rpoly(P(s, [[0.6, z - 0.1], [0.82, z - 0.09], [0.84, z - 0.035], [0.6, z - 0.045]]), 0.015); g.fill(h, LENS); for (let i = 0; i < 3; i++) g.fill(rpoly(P(s, [[0.625 + i * 0.066, z - 0.086], [0.67 + i * 0.066, z - 0.084], [0.67 + i * 0.066, z - 0.054], [0.625 + i * 0.066, z - 0.056]]), 0.008), BEAM); });
    } else {
      const yi = st === 'sedan' ? 0.47 : st === 'hatch' ? 0.52 : 0.53;
      const hh = st === 'suv' ? 0.05 : 0.045;
      sym((s) => {
        const h = rpoly(P(s, [[yi, z - hh * 0.5], [hw, z - hh], [hw, z + hh + 0.03], [yi + 0.05, z + hh + 0.005], [yi, z + hh * 0.5]]), 0.02);
        g.fill(h, LENS);
        for (let i = 0; i < 2; i++) { const y = s * (yi + 0.115 + i * 0.105); g.fill(ellipse(y, z + 0.008, 0.036), CHROME); g.fill(ellipse(y, z + 0.008, 0.027), BEAM); }
        g.stroke(poly(P(s, [[yi + 0.03, z + hh * 0.4], [yi + 0.03, z - hh * 0.42], [hw, z - hh * 0.86]]), false), 0.012, LED);
      });
    }
    this.plate(g, 0, st === 'sedan' || st === 'suv' ? z - 0.24 : zb + (st === 'ev' ? 0.2 : 0.11), false);
    g.fill(ellipse(0, z + (st === 'suv' ? 0.005 : st === 'sedan' ? 0.0 : 0.075), 0.036), CHROME);
    g.text('V', 0, z + (st === 'suv' ? 0.003 : st === 'sedan' ? -0.002 : 0.073), 0.05, GLOSS);
  }

  private plate(g: Layer, y: number, z: number, rear: boolean) {
    const ev = this.b.vp.bodyStyle === 'ev';
    const bg: PaintMat = { color: ev ? '#2f9e5f' : '#0f4fb3', cc: 0.4, rough: 0.4, metal: 0 };
    g.fill(rpoly([[y - 0.225, z - 0.07], [y + 0.225, z - 0.07], [y + 0.225, z + 0.07], [y - 0.225, z + 0.07]], 0.012), bg);
    g.stroke(rpoly([[y - 0.217, z - 0.062], [y + 0.217, z - 0.062], [y + 0.217, z + 0.062], [y - 0.217, z + 0.062]], 0.01), 0.004, { color: '#ffffff', cc: 0.4, rough: 0.4, metal: 0 });
    g.text('VD·LAB', y, z, 0.098, { color: '#ffffff', cc: 0.4, rough: 0.4, metal: 0 }, rear);
  }

  // ------------------------------------------------------------------ 车尾
  private rear() {
    const g = this.layers.rear, b = this.b, { W, H, s, L } = b, hw = W / 2, st = b.vp.bodyStyle;
    const z = this.tailZ(), zb = b.zBot(0);
    g.rect(-hw, 0, W, H, this.paint);
    const sym = (f: (s: 1 | -1) => void) => { f(1); f(-1); };
    const P = (k: number, pts: [number, number][]) => pts.map(([y, zz]) => [k * y, zz] as [number, number]);
    // 下扰流
    g.fill(rpoly([[-hw, 0], [hw, 0], [hw, zb + 0.08], [0.62, zb + 0.1], [0.52, zb + 0.17], [-0.52, zb + 0.17], [-0.62, zb + 0.1], [-hw, zb + 0.08]], 0.03), MATTE);
    if (st === 'suv') g.fill(rpoly([[-0.4, zb], [0.4, zb], [0.35, zb + 0.09], [-0.35, zb + 0.09]], 0.02), SATIN);
    if (st === 'coupe' || st === 'sedan' || st === 'ev') for (let i = -2; i <= 2; i++) g.rect(i * 0.15 - 0.006, zb, 0.012, 0.15, GLOSS);
    // 尾门玻璃（两厢/SUV）
    if (st === 'hatch' || st === 'suv') {
      const z1 = b.zTop(s.backTop * L) - 0.055, z0 = b.zBelt(0.3) + 0.05;
      const y1 = Math.abs(b.point(0, 0.68)[1]) - 0.07, y0 = y1 + (z1 - z0) * s.tumble * 0.55;
      const gl = rpoly([[-y0, z0], [y0, z0], [y1, z1], [-y1, z1]], 0.07);
      g.stroke(gl, 0.03, GLOSS); g.fill(gl, GLASS);
      g.rect(-0.16, z1 + 0.012, 0.32, 0.014, RED);
      g.stroke(rpoly([[-0.62, zb + 0.24], [0.62, zb + 0.24], [y0 + 0.02, z - 0.02], [y1 + 0.05, z1 + 0.04], [-y1 - 0.05, z1 + 0.04], [-y0 - 0.02, z - 0.02]], 0.08), 0.0075, GAP);
    } else g.stroke(poly([[-0.72, z + 0.09], [-0.64, H * 0.36], [0.64, H * 0.36], [0.72, z + 0.09]], false), 0.0075, GAP);
    // 保险杠分缝
    g.stroke(poly([[-hw, H * 0.42], [-0.66, H * 0.4]], false), 0.007, GAP); g.stroke(poly([[hw, H * 0.42], [0.66, H * 0.4]], false), 0.007, GAP);

    // ---- 尾灯 ----
    const hh = { sedan: 0.05, hatch: 0.075, suv: 0.08, coupe: 0.03, ev: 0.035 }[st];
    if (st === 'coupe' || st === 'ev') {
      g.fill(rpoly([[-hw, z - hh], [hw, z - hh], [hw, z + hh], [-hw, z + hh]], 0.012), RED_DIM);
      g.stroke(poly([[-hw, z], [hw, z]], false), 0.02, RED);
      if (st === 'ev') sym((k) => g.stroke(poly(P(k, [[hw, z + 0.004], [0.6, z + 0.004], [0.56, z - hh * 0.7]]), false), 0.016, RED));
    } else {
      const yi = st === 'suv' ? 0.62 : 0.5;
      sym((k) => {
        g.fill(rpoly(P(k, [[yi, z - hh * 0.55], [hw, z - hh], [hw, z + hh], [yi + 0.03, z + hh * 0.8]]), 0.02), RED_DIM);
        g.stroke(poly(P(k, [[hw, z], [yi + 0.06, z], [yi + 0.06, z - hh * 0.35]]), false), 0.022, RED);
        g.stroke(poly(P(k, [[hw, z - hh * 0.62], [yi + 0.16, z - hh * 0.5]]), false), 0.013, RED);
        g.fill(rpoly(P(k, [[yi + 0.02, z + hh * 0.3], [yi + 0.13, z + hh * 0.35], [yi + 0.13, z + hh * 0.65], [yi + 0.04, z + hh * 0.62]]), 0.006), { color: '#d8dbe0', cc: 1, rough: 0.2, metal: 0 });
      });
      if (st === 'sedan') g.stroke(poly([[-0.44, z + 0.012], [0.44, z + 0.012]], false), 0.018, CHROME);
    }
    this.plate(g, 0, st === 'coupe' ? z - 0.17 : z - (st === 'hatch' || st === 'suv' ? 0.2 : 0.16), true);
    g.text(st === 'ev' ? 'VDLab  E·AWD' : 'VDLab', st === 'coupe' ? 0 : 0.0, z + (st === 'coupe' ? 0.075 : st === 'ev' ? 0.062 : hh + 0.03), 0.045, CHROME, true);
    sym((k) => g.fill(rpoly(P(k, [[0.62, zb + 0.12], [0.84, zb + 0.13], [0.84, zb + 0.15], [0.62, zb + 0.14]]), 0.005), RED_DIM));
  }
}

const mixn = (a: number, b: number, t: number) => a + (b - a) * t;
function shade(hex: string, k: number): string {
  const c = new THREE.Color(hex).multiplyScalar(k);
  return '#' + c.getHexString();
}
