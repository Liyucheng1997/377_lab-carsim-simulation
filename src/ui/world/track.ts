// 试验场场景：路面、标线、路肩、护栏、地形、树木、桩桶、附着分区与起伏路面
import * as THREE from 'three';
import type { SceneDesc } from '../../core/types';
import { Road } from '../../core/road';
import { seededRandom } from '../../core/math';
import { groundMaterial, tileNoise } from './textures';
import type { Mood } from './environment';

type V3 = [number, number, number]; // 物理坐标 (x, y, z)

/** 沿参考线的坐标系：给定索引与横向偏移返回物理坐标 */
class Ribbon {
  readonly n: number;
  readonly s: Float64Array;
  readonly tx: Float64Array; readonly ty: Float64Array; readonly kap: Float64Array;
  constructor(readonly p: NonNullable<SceneDesc['path']>) {
    const n = (this.n = p.x.length);
    this.s = new Float64Array(n); this.tx = new Float64Array(n); this.ty = new Float64Array(n); this.kap = new Float64Array(n);
    for (let i = 1; i < n; i++) this.s[i] = this.s[i - 1] + Math.hypot(p.x[i] - p.x[i - 1], p.y[i] - p.y[i - 1]);
    for (let i = 0; i < n; i++) {
      const a = i > 0 ? i - 1 : p.closed ? n - 2 : 0, b = i < n - 1 ? i + 1 : p.closed ? 1 : n - 1;
      const dx = p.x[b] - p.x[a], dy = p.y[b] - p.y[a], l = Math.hypot(dx, dy) || 1;
      this.tx[i] = dx / l; this.ty[i] = dy / l;
    }
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 2), b = Math.min(n - 1, i + 2);
      let d = Math.atan2(this.ty[b], this.tx[b]) - Math.atan2(this.ty[a], this.tx[a]);
      while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
      this.kap[i] = d / Math.max(0.1, this.s[b] - this.s[a]);
    }
  }
  at(i: number, e: number, h = 0): V3 {
    const p = this.p, z = (p.z?.[i] ?? 0) + e * Math.tan(p.bank?.[i] ?? 0);
    return [p.x[i] - this.ty[i] * e, p.y[i] + this.tx[i] * e, z + h];
  }
}

const push = (a: number[], v: V3) => a.push(v[0], v[2], -v[1]);

/** 由横截面点列沿参考线拉出的带状网格；skip 返回 true 的段不生成 */
function sweep(r: Ribbon, prof: [number, number][], skip?: (i: number) => boolean, color?: (i: number, j: number) => THREE.Color): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = [], col: number[] = [];
  const m = prof.length;
  for (let i = 0; i < r.n; i++) {
    prof.forEach(([e, h], j) => { push(pos, r.at(i, e, h)); if (color) { const c = color(i, j); col.push(c.r, c.g, c.b); } });
    if (i < r.n - 1 && !skip?.(i)) for (let j = 0; j < m - 1; j++) { const a = i * m + j, b = a + m; idx.push(a, b, a + 1, a + 1, b, b + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  if (color) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export function buildScene(desc: SceneDesc, road: Road, mood: Mood): { group: THREE.Group; range: [number, number] | null } {
  const root = new THREE.Group(), g = new THREE.Group();
  root.add(g);
  const d = desc.road;
  // 恒定坡度：整个平面场景做剪切变换
  const gr = d.grade ?? 0, cs = d.crossSlope ?? 0;
  if (gr || cs) { g.matrixAutoUpdate = false; g.matrix.set(1, 0, 0, 0, gr, 1, -cs, 0, 0, 0, 1, 0, 0, 0, 0, 1); }

  const rib = desc.path ? new Ribbon(desc.path) : null;
  const len = rib ? rib.s[rib.n - 1] : 0;
  const is3d = !!d.surface;
  const pad = !rib || (desc.path!.closed ? len < 700 : !!desc.cones?.length);
  const ur = road.unevenRange();
  const W = desc.ribbonWidth ?? 8;
  const lineM = new THREE.MeshStandardMaterial({ color: mood.line, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide });
  const mesh = (geo: THREE.BufferGeometry, m: THREE.Material, shadow = true) => { const o = new THREE.Mesh(geo, m); o.receiveShadow = shadow; g.add(o); return o; };
  const skipUneven = ur && rib ? (i: number) => rib.p.x[i + 1] > ur[0] && rib.p.x[i] < ur[1] : undefined;

  // ---- 大地 ----
  const grassM = groundMaterial('grass', mood.grass, 7, { rough: 1, macro: 0.42, normal: 0.7 });
  const sink = ur ? -0.35 : -0.07;
  if (is3d) g.add(terrain(rib!, W, grassM));
  else { const o = mesh(new THREE.PlaneGeometry(9000, 9000), grassM); o.rotation.x = -Math.PI / 2; o.position.set(500, pad ? sink : sink, 0); }

  const roadM = groundMaterial('asphalt', mood.road, 3.2, { macro: 0.16, normal: 0.55, side: THREE.DoubleSide });

  if (pad) {
    // ---- 试验广场 ----
    let x0 = -260, x1 = 620, y0 = -230, y1 = 230;
    if (rib && desc.path!.closed) { const xs = rib.p.x, ys = rib.p.y; x0 = Math.min(...xs) - 70; x1 = Math.max(...xs) + 70; y0 = Math.min(...ys) - 60; y1 = Math.max(...ys) + 60; }
    else if (rib) { x0 = -110; x1 = Math.min(420, Math.max(...(desc.cones ?? []).map((c) => c.x)) + 170); y0 = -42; y1 = 42; }
    const pm = groundMaterial('asphalt', mood.asphalt, 3.6, { macro: 0.18, normal: 0.5 });
    const p = mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), pm); p.rotation.x = -Math.PI / 2; p.position.set((x0 + x1) / 2, 0, -(y0 + y1) / 2);
    // 20 m 参考网格与边线
    const lp: number[] = [], li: number[] = [];
    const quad = (ax: number, ay: number, bx: number, by: number, h = 0.004) => { const o = lp.length / 3; lp.push(ax, h, -ay, bx, h, -ay, ax, h, -by, bx, h, -by); li.push(o, o + 1, o + 2, o + 2, o + 1, o + 3); };
    const t = 0.05;
    for (let x = Math.ceil(x0 / 20) * 20; x <= x1; x += 20) quad(x - t / 2, y0 + 3, x + t / 2, y1 - 3);
    for (let y = Math.ceil(y0 / 20) * 20; y <= y1; y += 20) quad(x0 + 3, y - t / 2, x1 - 3, y + t / 2);
    const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3)); gg.setIndex(li); gg.computeVertexNormals();
    const faint = lineM.clone(); faint.transparent = true; faint.opacity = 0.32; mesh(gg, faint);
    const eb: number[] = [], ei: number[] = [];
    const q2 = (ax: number, ay: number, bx: number, by: number) => { const o = eb.length / 3; eb.push(ax, 0.005, -ay, bx, 0.005, -ay, ax, 0.005, -by, bx, 0.005, -by); ei.push(o, o + 1, o + 2, o + 2, o + 1, o + 3); };
    q2(x0 + 1.5, y0 + 1.5, x1 - 1.5, y0 + 1.75); q2(x0 + 1.5, y1 - 1.75, x1 - 1.5, y1 - 1.5); q2(x0 + 1.5, y0 + 1.5, x0 + 1.75, y1 - 1.5); q2(x1 - 1.75, y0 + 1.5, x1 - 1.5, y1 - 1.5);
    const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.Float32BufferAttribute(eb, 3)); eg.setIndex(ei); eg.computeVertexNormals(); mesh(eg, lineM);
    props(g, mood, (rnd) => { // 广场四周的树与灯杆
      const side = Math.floor(rnd() * 4), off = 14 + rnd() ** 2 * 170;
      const u = rnd();
      return side < 2 ? [x0 - 60 + u * (x1 - x0 + 120), side ? y1 + off : y0 - off, sink] : [side === 2 ? x0 - off : x1 + off, y0 - 60 + u * (y1 - y0 + 120), sink];
    }, 520);
    const poles: V3[] = [];
    for (let x = x0 + 20; x < x1; x += 60) poles.push([x, y0 - 4, sink], [x, y1 + 4, sink]);
    lightPoles(g, poles, mood);
    if (rib && desc.path!.closed) for (const e of [W / 2, -W / 2]) mesh(sweep(rib, [[e - 0.08, 0.006], [e + 0.08, 0.006]]), lineM);
  } else if (rib) {
    // ---- 道路 ----
    const closed = desc.path!.closed;
    const hw = W / 2;
    const cap = closed ? undefined : (i: number) => skipUneven?.(i) ?? false;
    mesh(sweep(rib, [[-hw - 1.3, -0.045], [-hw - 0.9, 0.0], [0, 0.0], [hw + 0.9, 0.0], [hw + 1.3, -0.045]], cap), roadM);
    for (const e of [hw - 0.12, -hw + 0.12]) mesh(sweep(rib, [[e - 0.075, 0.005], [e + 0.075, 0.005]], cap), lineM);
    if (!closed) mesh(sweep(rib, [[-0.06, 0.005], [0.06, 0.005]], (i) => (skipUneven?.(i) ?? false) || Math.floor(rib.s[i] / 6) % 2 === 1), lineM);
    // 赛道路肩石：弯道两侧红白相间
    if (closed) {
      const red = new THREE.Color(0xc0261c), white = new THREE.Color(0xeeeeee);
      const km = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide });
      for (const sg of [1, -1]) mesh(sweep(rib, [[sg * (hw + 0.02), 0.004], [sg * (hw + 0.25), 0.045], [sg * (hw + 0.8), 0.06], [sg * (hw + 1.05), 0.0]], (i) => Math.abs(rib.kap[i]) < 0.008, (i) => (Math.floor(rib.s[i] / 2) % 2 ? red : white)), km);
      startGantry(g, rib, W, mood);
      const tm = new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.95 }); // 弯道外侧轮胎墙
      const tw: THREE.Matrix4[] = [];
      for (let i = 0; i < rib.n; i += 1) if (Math.abs(rib.kap[i]) > 0.017) { const e = -Math.sign(rib.kap[i]) * (hw + 8.5); for (let k = 0; k < 3; k++) { const v = rib.at(i, e, 0.13 + k * 0.24); if (clear(rib, v, hw + 5)) tw.push(new THREE.Matrix4().makeTranslation(v[0], v[2] - (is3d ? 0.35 : 0.1), -v[1])); } }
      if (tw.length) { const im = new THREE.InstancedMesh(new THREE.TorusGeometry(0.34, 0.14, 8, 16).rotateX(Math.PI / 2), tm, tw.length); tw.forEach((m, i) => im.setMatrixAt(i, m)); im.castShadow = im.receiveShadow = true; g.add(im); }
    } else {
      // 护栏与百米桩
      const railM = new THREE.MeshStandardMaterial({ color: 0xb4bac1, metalness: 0.75, roughness: 0.42, side: THREE.DoubleSide });
      const e0 = hw + 2.6;
      for (const sg of [1, -1]) mesh(sweep(rib, [[sg * e0, 0.42], [sg * (e0 - 0.05), 0.5], [sg * e0, 0.57], [sg * (e0 - 0.05), 0.64], [sg * e0, 0.72]]), railM).castShadow = true;
      const posts: V3[] = [];
      const xm = Math.min(rib.p.x[rib.n - 1], 2600);
      for (let x = rib.p.x[0]; x < xm; x += 4) for (const sg of [1, -1]) posts.push([x, sg * (e0 + 0.06), 0]);
      instanced(g, new THREE.BoxGeometry(0.07, 0.75, 0.1).translate(0, 0.3, 0), railM, posts);
      distanceBoards(g, xm, e0 + 1.6, mood);
      const poles: V3[] = [];
      for (let x = -40; x < xm; x += 60) poles.push([x, e0 + 2.2, sink], [x + 30, -e0 - 2.2, sink]);
      lightPoles(g, poles, mood);
    }
    const xEnd = Math.min(rib.p.x[rib.n - 1], 3200);
    props(g, mood, (rnd) => {
      if (!closed) return [rib.p.x[0] - 150 + rnd() * (xEnd - rib.p.x[0] + 400), (rnd() < 0.5 ? 1 : -1) * (hw + 14 + rnd() ** 2.2 * 190), sink];
      const i = Math.floor(rnd() * (rib.n - 1)), v = rib.at(i, (rnd() < 0.5 ? 1 : -1) * (hw + 13 + rnd() ** 1.8 * 130));
      if (!clear(rib, v, hw + 11)) return null;
      return [v[0], v[1], is3d ? terrainHeight(v[0], v[1]) : sink];
    }, closed ? 900 : 1100);
  }

  // ---- 参考路径 ----
  if (rib && (pad || desc.path!.closed)) {
    const pm = new THREE.MeshBasicMaterial({ color: mood.night ? 0x8fb7ff : 0x3d6fb5, transparent: true, opacity: 0.45, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, side: THREE.DoubleSide });
    mesh(sweep(rib, [[-0.045, 0.007], [0.045, 0.007]], (i) => Math.floor(rib.s[i] / 1.5) % 2 === 1), pm, false);
  }

  // ---- 附着系数分区 ----
  for (const p of d.muPatches ?? []) {
    const wP = Math.min(p.x1, p.x0 + 2600) - p.x0, y0 = Math.max(p.y0, pad ? -40 : -W / 2 + 0.2), y1 = Math.min(p.y1, pad ? 40 : W / 2 - 0.2);
    const m = new THREE.MeshPhysicalMaterial({ color: p.mu < 0.35 ? (mood.night ? 0x5d7f9e : 0xc7dfef) : 0x3c4147, roughness: p.mu < 0.35 ? 0.16 : 0.3, clearcoat: 1, clearcoatRoughness: 0.08, transparent: true, opacity: p.mu < 0.35 ? 0.86 : 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const o = mesh(new THREE.PlaneGeometry(wP, y1 - y0), m); o.rotation.x = -Math.PI / 2; o.position.set(p.x0 + wP / 2, 0.006, -(y0 + y1) / 2);
  }
  if (!d.muPatches && d.mu < 0.55) { // 全场低附着：覆冰 / 积雪
    const m = new THREE.MeshPhysicalMaterial({ color: mood.night ? 0x7d93a8 : 0xe3edf4, roughness: 0.32, clearcoat: 0.8, clearcoatRoughness: 0.25, transparent: true, opacity: d.mu < 0.25 ? 0.9 : 0.72, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    if (rib && !pad) mesh(sweep(rib, [[-W / 2, 0.003], [W / 2, 0.003]]), m); else { const o = mesh(new THREE.PlaneGeometry(860, 440), m); o.rotation.x = -Math.PI / 2; o.position.set(180, 0.002, 0); }
  }
  // ---- 侧风带：风机墙 ----
  if (d.wind && d.wind.x0 !== undefined) fans(g, d.wind.x0, d.wind.x1 ?? d.wind.x0 + 40, W / 2 + 5);

  if (desc.cones?.length) g.add(cones(desc.cones));
  if (ur) g.add(uneven(road, ur, W, mood, !!d.bump));
  return { group: root, range: ur };
}

// ---------------------------------------------------------------------------
function clear(r: Ribbon, v: V3, dist: number): boolean {
  const d2 = dist * dist;
  for (let i = 0; i < r.n; i += 3) if ((r.p.x[i] - v[0]) ** 2 + (r.p.y[i] - v[1]) ** 2 < d2) return false;
  return true;
}

let lastTerrain: { x0: number; y0: number; dx: number; n: number; m: number; z: Float32Array } | null = null;
function terrainHeight(x: number, y: number): number {
  const t = lastTerrain; if (!t) return 0;
  const fx = Math.max(0, Math.min(t.n - 1.001, (x - t.x0) / t.dx)), fy = Math.max(0, Math.min(t.m - 1.001, (y - t.y0) / t.dx));
  const i = Math.floor(fx), j = Math.floor(fy), a = fx - i, b = fy - j, z = t.z, n = t.n;
  return (z[j * n + i] * (1 - a) + z[j * n + i + 1] * a) * (1 - b) + (z[(j + 1) * n + i] * (1 - a) + z[(j + 1) * n + i + 1] * a) * b;
}

/** 贴合三维赛道的地形：路侧平顺过渡到起伏山地 */
function terrain(r: Ribbon, W: number, mat: THREE.Material): THREE.Mesh {
  const xs = r.p.x, ys = r.p.y, M = 420, dx = 7;
  const x0 = Math.min(...xs) - M, x1 = Math.max(...xs) + M, y0 = Math.min(...ys) - M, y1 = Math.max(...ys) + M;
  const n = Math.ceil((x1 - x0) / dx) + 1, m = Math.ceil((y1 - y0) / dx) + 1;
  const NS = 256, noise = tileNoise(NS, 60, 4, 91);
  const z = new Float32Array(n * m), pos = new Float32Array(3 * n * m);
  const step = Math.max(1, Math.round(6 / (r.s[r.n - 1] / r.n)));
  for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) {
    const x = x0 + i * dx, y = y0 + j * dx;
    // 反距离加权：多段赛道之间的地形平滑衔接
    let best = Infinity, ws = 0, zs = 0;
    for (let k = 0; k < r.n; k += step) {
      const d2 = (xs[k] - x) ** 2 + (ys[k] - y) ** 2;
      if (d2 < best) best = d2;
      const w = 1 / (d2 * d2 + 40); ws += w; zs += w * r.p.z![k];
    }
    const d = Math.sqrt(best), base = zs / ws;
    const t = Math.min(1, Math.max(0, (d - W / 2 - 4) / 90)), sm = t * t * (3 - 2 * t);
    const nz = noise[(((j * 3) % NS) + NS) % NS * NS + (((i * 3) % NS) + NS) % NS];
    z[j * n + i] = base - 0.32 - 0.5 * Math.min(1, Math.max(0, (d - W / 2) / 8)) + sm * (nz - 0.42) * 46;
  }
  const idx: number[] = [];
  for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i;
    pos[3 * k] = x0 + i * dx; pos[3 * k + 1] = z[k]; pos[3 * k + 2] = -(y0 + j * dx);
    if (i < n - 1 && j < m - 1) idx.push(k, k + 1, k + n, k + n, k + 1, k + n + 1);
  }
  lastTerrain = { x0, y0, dx, n, m, z };
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  const o = new THREE.Mesh(g, mat); o.receiveShadow = true;
  return o;
}

function instanced(g: THREE.Group, geo: THREE.BufferGeometry, m: THREE.Material, at: V3[], shadow = false) {
  const im = new THREE.InstancedMesh(geo, m, at.length), t = new THREE.Matrix4();
  at.forEach((v, i) => im.setMatrixAt(i, t.makeTranslation(v[0], v[2], -v[1])));
  im.castShadow = shadow;
  im.frustumCulled = false;
  g.add(im);
  return im;
}

/** 树木：两种树形，实例化，尺寸与色相随机 */
function props(g: THREE.Group, mood: Mood, place: (rnd: () => number) => V3 | null, count: number) {
  const rnd = seededRandom(2024);
  const leaf = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, flatShading: true, envMapIntensity: 0.55 }), bark = new THREE.MeshStandardMaterial({ color: mood.night ? 0x1c1a18 : 0x5d5146, roughness: 1 });
  // 阔叶：若干扰动球合并；针叶：三层锥
  const jitter = (geo: THREE.BufferGeometry, k: number) => { const a = geo.getAttribute('position') as THREE.BufferAttribute; const r2 = seededRandom(7); const mp = new Map<string, number>(); for (let i = 0; i < a.count; i++) { const key = `${a.getX(i).toFixed(3)},${a.getY(i).toFixed(3)},${a.getZ(i).toFixed(3)}`; if (!mp.has(key)) mp.set(key, 1 + (r2() - 0.5) * k); const s = mp.get(key)!; a.setXYZ(i, a.getX(i) * s, a.getY(i) * s, a.getZ(i) * s); } return geo; };
  const merge = (list: THREE.BufferGeometry[]) => { const p: number[] = []; for (const q of list) { const n = q.index ? q.toNonIndexed() : q; p.push(...(n.getAttribute('position').array as Float32Array)); } const o = new THREE.BufferGeometry(); o.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); o.computeVertexNormals(); return o; };
  const broad = merge([jitter(new THREE.IcosahedronGeometry(1.7, 1), 0.28).translate(0, 4.2, 0), jitter(new THREE.IcosahedronGeometry(1.25, 1), 0.3).translate(1.0, 3.3, 0.5), jitter(new THREE.IcosahedronGeometry(1.2, 1), 0.3).translate(-0.9, 3.5, -0.6), jitter(new THREE.IcosahedronGeometry(1.1, 1), 0.3).translate(-0.2, 5.3, 0.3)]);
  const pine = merge([jitter(new THREE.ConeGeometry(1.75, 3.2, 9, 2), 0.12).translate(0, 2.3, 0), jitter(new THREE.ConeGeometry(1.4, 2.7, 9, 2), 0.12).translate(0, 3.8, 0), jitter(new THREE.ConeGeometry(1.0, 2.4, 9, 2), 0.12).translate(0, 5.3, 0), new THREE.ConeGeometry(0.6, 1.8, 7).translate(0, 6.6, 0)]);
  const trunk = new THREE.CylinderGeometry(0.13, 0.2, 2.8, 6).translate(0, 1.3, 0);
  const at: { m: THREE.Matrix4; c: THREE.Color; pine: boolean }[] = [];
  for (let i = 0; i < count; i++) {
    const v = place(rnd); if (!v) continue;
    const s = 0.8 + rnd() * 0.9, isP = rnd() < 0.42;
    const m = new THREE.Matrix4().compose(new THREE.Vector3(v[0], v[2] - 0.1, -v[1]), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rnd() * 6.28), new THREE.Vector3(s, s * (0.9 + rnd() * 0.35), s));
    const c = new THREE.Color().setHSL((isP ? 0.32 : 0.24) + (rnd() - 0.5) * 0.05, isP ? 0.25 : 0.32, (isP ? 0.2 : 0.29) + rnd() * 0.07);
    if (mood.night) c.multiplyScalar(0.35);
    at.push({ m, c, pine: isP });
  }
  for (const isP of [true, false]) {
    const l = at.filter((a) => a.pine === isP); if (!l.length) continue;
    const im = new THREE.InstancedMesh(isP ? pine : broad, leaf, l.length);
    l.forEach((a, i) => { im.setMatrixAt(i, a.m); im.setColorAt(i, a.c); });
    im.frustumCulled = false; g.add(im);
  }
  const tr = new THREE.InstancedMesh(trunk, bark, at.length); at.forEach((a, i) => tr.setMatrixAt(i, a.m)); tr.frustumCulled = false; g.add(tr);
}

function lightPoles(g: THREE.Group, at: V3[], mood: Mood) {
  const m = new THREE.MeshStandardMaterial({ color: 0x8b9199, metalness: 0.6, roughness: 0.5 });
  instanced(g, new THREE.CylinderGeometry(0.06, 0.1, 9, 8).translate(0, 4.5, 0), m, at);
  const lamp = new THREE.MeshStandardMaterial({ color: 0xd9dde2, emissive: 0xfff0d2, emissiveIntensity: mood.night ? 6 : 0, roughness: 0.5 });
  instanced(g, new THREE.BoxGeometry(0.9, 0.1, 0.5).translate(0, 9, 0), lamp, at);
  if (mood.night) { // 地面光斑（贴花，代替大量实时光源）
    const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d')!; const gr = x.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, 'rgba(255,238,205,0.5)'); gr.addColorStop(0.45, 'rgba(255,232,196,0.17)'); gr.addColorStop(1, 'rgba(255,230,190,0)'); x.fillStyle = gr; x.fillRect(0, 0, 128, 128);
    const mt = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5 });
    instanced(g, new THREE.PlaneGeometry(30, 30).rotateX(-Math.PI / 2).translate(0, 0.09, 0), mt, at.map(([a, b, z]) => [a, b, Math.max(z, -0.07)]));
  }
}

function board(text: string, w: number, h: number, bg = '#0f4fb3', fg = '#ffffff'): THREE.Mesh {
  const c = document.createElement('canvas'); c.width = 256; c.height = Math.round((256 * h) / w);
  const x = c.getContext('2d')!; x.fillStyle = bg; x.fillRect(0, 0, c.width, c.height); x.strokeStyle = fg; x.lineWidth = 5; x.strokeRect(8, 8, c.width - 16, c.height - 16);
  x.fillStyle = fg; x.font = `600 ${c.height * 0.52}px "Segoe UI", Arial`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, c.width / 2, c.height / 2 + 3);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.18, roughness: 0.6, side: THREE.DoubleSide }));
}
function distanceBoards(g: THREE.Group, xm: number, e: number, _m: Mood) {
  const pm = new THREE.MeshStandardMaterial({ color: 0x9aa0a7, metalness: 0.5, roughness: 0.5 });
  const at: V3[] = [];
  for (let x = 50; x < Math.min(xm, 1000); x += x < 300 ? 50 : 100) {
    const b = board(`${x} m`, 1.5, 0.72); b.position.set(x, 1.75, e); b.rotation.y = -Math.PI / 2; g.add(b); at.push([x + 0.02, -e, 0]);
  }
  instanced(g, new THREE.CylinderGeometry(0.035, 0.035, 1.8, 6).translate(0, 0.7, 0), pm, at);
}
function startGantry(g: THREE.Group, r: Ribbon, W: number, _m: Mood) {
  const a = Math.atan2(r.ty[0], r.tx[0]), o = new THREE.Group();
  const v = r.at(0, 0); o.position.set(v[0], v[2], -v[1]); o.rotation.y = a;
  const m = new THREE.MeshStandardMaterial({ color: 0x23262b, roughness: 0.5, metalness: 0.5 });
  for (const s of [1, -1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.35, 5.6, 0.35), m); p.position.set(0, 2.6, s * (W / 2 + 1.7)); p.castShadow = true; o.add(p); }
  const t = new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.0, W + 3.8), m); t.position.y = 5.3; t.castShadow = true; o.add(t);
  const b = board('VDLab  START / FINISH', W * 0.8, 0.8, '#0071e3'); b.position.set(-0.22, 5.3, 0); b.rotation.y = -Math.PI / 2; const b2 = b.clone(); b2.position.x = 0.22; b2.rotation.y = Math.PI / 2; o.add(b, b2);
  // 棋盘格起跑线
  const n = Math.round(W / 0.5), pos: number[] = [], idx: number[] = [], col: number[] = [];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const c = (i + k) % 2 ? 0.92 : 0.05, q = pos.length / 3; const y0 = -W / 2 + i * 0.5, x0 = k * 0.5; pos.push(x0, 0.009, y0, x0 + 0.5, 0.009, y0, x0, 0.009, y0 + 0.5, x0 + 0.5, 0.009, y0 + 0.5); for (let j = 0; j < 4; j++) col.push(c, c, c); idx.push(q, q + 2, q + 1, q + 1, q + 2, q + 3); }
  const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); cg.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); cg.setIndex(idx); cg.computeVertexNormals();
  o.add(new THREE.Mesh(cg, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })));
  g.add(o);
}
function fans(g: THREE.Group, x0: number, x1: number, e: number) {
  const m = new THREE.MeshStandardMaterial({ color: 0x3a3f46, roughness: 0.6, metalness: 0.3 }), b = new THREE.MeshStandardMaterial({ color: 0x0071e3, roughness: 0.4 });
  for (let x = x0 + 2; x < x1; x += 4) {
    const h = new THREE.Mesh(new THREE.BoxGeometry(3.6, 3.6, 1.2), m); h.position.set(x, 1.85, e); h.castShadow = true;
    const r = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.1, 8, 28), b); r.position.set(x, 1.85, e - 0.62);
    g.add(h, r);
    for (let k = 0; k < 5; k++) { const bl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.3, 0.05), b); bl.position.set(x, 1.85, e - 0.63); bl.rotation.set(0.5, 0, (k / 5) * 6.283); bl.translateY(0.7); g.add(bl); }
  }
}

function cones(list: { x: number; y: number }[]): THREE.Group {
  const g = new THREE.Group();
  const om = new THREE.MeshStandardMaterial({ color: 0xff5a14, roughness: 0.55, emissive: 0xff4a08, emissiveIntensity: 0.12 }), wm = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, emissive: 0xffffff, emissiveIntensity: 0.15 }), dm = new THREE.MeshStandardMaterial({ color: 0x202124, roughness: 0.9 });
  const at = list.map((c) => [c.x, c.y, 0] as V3);
  const ring = (y0: number, y1: number) => { const r = (y: number) => 0.142 - 0.122 * (y / 0.5); return new THREE.CylinderGeometry(r(y1) + 0.002, r(y0) + 0.002, y1 - y0, 18, 1, true).translate(0, 0.03 + (y0 + y1) / 2, 0); };
  instanced(g, new THREE.CylinderGeometry(0.02, 0.142, 0.5, 18).translate(0, 0.28, 0), om, at, true);
  instanced(g, ring(0.15, 0.24), wm, at); instanced(g, ring(0.31, 0.38), wm, at);
  instanced(g, new THREE.BoxGeometry(0.37, 0.035, 0.37).translate(0, 0.0175, 0), dm, at, true);
  return g;
}

/** 起伏路段：按实际高程生成网格（凸块涂黄黑警示） */
function uneven(road: Road, [x0, x1]: [number, number], W: number, mood: Mood, bump: boolean): THREE.Mesh {
  const hw = W / 2 + 0.9, dy = 0.2, dx = bump ? 0.03 : 0.1;
  const nx = Math.min(16000, Math.ceil((x1 - x0) / dx) + 1), ny = Math.ceil((2 * hw) / dy) + 1;
  const pos = new Float32Array((nx) * (ny + 2) * 3), col = new Float32Array(pos.length), idx: number[] = [];
  const st = (x1 - x0) / (nx - 1), m = ny + 2;
  for (let i = 0; i < nx; i++) {
    const x = x0 + i * st;
    for (let j = 0; j < m; j++) {
      const skirt = j === 0 || j === m - 1;
      const y = Math.max(-hw, Math.min(hw, -hw + (j - 1) * dy));
      const h = road.height(x, y), k = 3 * (i * m + j);
      pos[k] = x; pos[k + 1] = skirt ? -0.5 : h; pos[k + 2] = -y;
      let c = 1; let b = 1;
      if (bump && Math.abs(h) > 0.004) { const s = Math.floor((x + y) / 0.22) % 2 === 0; c = s ? 2.9 : 0.25; b = s ? 0.08 : 0.25; }
      col[k] = c; col[k + 1] = c * (b < 1 && c > 1 ? 0.62 : 1); col[k + 2] = c * (c > 1 ? b : 1);
      if (i < nx - 1 && j < m - 1) { const a = i * m + j, e = a + m; idx.push(a, e, a + 1, a + 1, e, e + 1); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals();
  const mt = groundMaterial('asphalt', mood.road, 3.2, { macro: 0.16, normal: 0.55 }); mt.vertexColors = true; mt.side = THREE.DoubleSide;
  const o = new THREE.Mesh(g, mt); o.receiveShadow = true; o.castShadow = bump;
  return o;
}

export function disposeTree(o: THREE.Object3D) {
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    m.geometry?.dispose();
    const mt = m.material as THREE.Material | THREE.Material[] | undefined;
    for (const x of Array.isArray(mt) ? mt : mt ? [mt] : []) {
      const map = (x as THREE.MeshStandardMaterial).map;
      if (map instanceof THREE.CanvasTexture && map.wrapS !== THREE.RepeatWrapping) map.dispose(); // 共享的平铺贴图不释放
      x.dispose();
    }
    if (c instanceof THREE.InstancedMesh) c.dispose();
  });
}
