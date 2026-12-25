// 动态效果：胎痕、轮胎烟雾、轨迹带
import * as THREE from 'three';
import type { SimResult } from '../../core/types';
import { computeDerived, type VehicleParams } from '../../core/params';

const W = ['L1', 'R1', 'L2', 'R2'];

/** 由滑移率与侧偏角估计胎痕浓度 0..1 */
export function skidIntensity(kappa: number, alphaDeg: number, fz: number): number {
  if (fz < 200) return 0;
  const s = Math.hypot(Math.max(0, Math.abs(kappa) - 0.05) / 0.2, Math.max(0, Math.abs(alphaDeg) - 5) / 9);
  return Math.min(1, s) * Math.min(1, fz / 3500);
}

export function wheelGeometry(vp: VehicleParams) {
  const d = computeDerived(vp), B = vp.body;
  return { x: [d.a, d.a, -d.b, -d.b], y: [B.trackFront / 2, -B.trackFront / 2, B.trackRear / 2, -B.trackRear / 2], w: [vp.tireFront.width, vp.tireFront.width, vp.tireRear.width, vp.tireRear.width] };
}

/** 胎痕：四条按时间顺序写入的半透明带，用绘制范围实现回放 */
export class SkidMarks {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array; private col: Float32Array;
  private quads = 0;
  private total = 0;
  private readonly cap: number;
  private last: ({ l: THREE.Vector3; r: THREE.Vector3; a: number } | null)[] = [null, null, null, null];
  private byIndex: Uint32Array | null = null;

  constructor(cap = 24000) {
    this.cap = cap;
    this.pos = new Float32Array(cap * 12); this.col = new Float32Array(cap * 16);
    const idx = new Uint32Array(cap * 6);
    for (let i = 0; i < cap; i++) idx.set([4 * i, 4 * i + 1, 4 * i + 2, 4 * i + 2, 4 * i + 1, 4 * i + 3], 6 * i);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(this.col, 4)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 2;
  }
  clear() { this.quads = this.total = 0; this.last.fill(null); this.byIndex = null; this.mesh.geometry.setDrawRange(0, 0); }

  /** 为某车轮追加一个接地点（世界物理坐标，heading 为车轮行进方向） */
  add(i: number, x: number, y: number, z: number, heading: number, width: number, a: number) {
    const nx = -Math.sin(heading) * width * 0.42, ny = Math.cos(heading) * width * 0.42;
    const cur = { l: new THREE.Vector3(x + nx, z + 0.008, -(y + ny)), r: new THREE.Vector3(x - nx, z + 0.008, -(y - ny)), a };
    const p = this.last[i];
    this.last[i] = cur;
    if (!p || (p.a < 0.04 && a < 0.04) || p.l.distanceToSquared(cur.l) > 25) return;
    const q = this.quads % this.cap;
    this.quads++; this.total = Math.min(this.cap, this.total + 1);
    [p.l, p.r, cur.l, cur.r].forEach((v, k) => this.pos.set([v.x, v.y, v.z], q * 12 + k * 3));
    [p.a, p.a, a, a].forEach((v, k) => this.col.set([0.02, 0.02, 0.022, v * 0.62], q * 16 + k * 4));
    const g = this.mesh.geometry;
    if (!this.byIndex) { (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true; (g.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true; g.setDrawRange(0, this.total * 6); }
  }

  /** 由整段仿真结果预生成 */
  fromRun(r: SimResult) {
    this.clear();
    const wg = wheelGeometry(r.vehicle), c = r.ch;
    this.byIndex = new Uint32Array(r.n);
    const step = Math.max(1, Math.ceil((r.n * 4) / this.cap));
    for (let k = 0; k < r.n; k++) {
      if (k % step === 0) {
        const psi = (c.Yaw[k] * Math.PI) / 180, cs = Math.cos(psi), sn = Math.sin(psi);
        for (let i = 0; i < 4; i++) {
          const a = skidIntensity(c['Kappa_' + W[i]][k], c['Alpha_' + W[i]][k], c['Fz_' + W[i]][k]) * (c.Vx[k] > 2 ? 1 : 0);
          this.add(i, c.X[k] + cs * wg.x[i] - sn * wg.y[i], c.Y[k] + sn * wg.x[i] + cs * wg.y[i], c['Zroad_' + W[i]][k] / 1000, psi, wg.w[i], a);
        }
      }
      this.byIndex[k] = this.quads;
    }
    const g = this.mesh.geometry;
    (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true; (g.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    g.setDrawRange(0, 0);
  }
  setIndex(k: number) { if (this.byIndex) this.mesh.geometry.setDrawRange(0, 6 * this.byIndex[Math.min(this.byIndex.length - 1, Math.max(0, k))]); }
}

/** 轮胎烟雾：GPU 点精灵池 */
export class Smoke {
  readonly points: THREE.Points;
  private readonly N = 320;
  private p = new Float32Array(this.N * 3); private v = new Float32Array(this.N * 3);
  private life = new Float32Array(this.N); private data = new Float32Array(this.N * 2);
  private k = 0; private live = 0;
  private acc = [0, 0, 0, 0];
  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.p, 3)); g.setAttribute('aData', new THREE.BufferAttribute(this.data, 2));
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uH: { value: 800 }, uC: { value: new THREE.Color(0xdfe3e8) } },
      vertexShader: 'attribute vec2 aData; varying float vA; uniform float uH; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vA = aData.y; gl_PointSize = aData.x * uH / max(0.5,-mv.z); gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'varying float vA; uniform vec3 uC; void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d) * 2.0; float a = vA * smoothstep(1.0, 0.1, r); if (a < 0.004) discard; gl_FragColor = vec4(uC, a); }',
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false; this.points.renderOrder = 20;
  }
  clear() { this.life.fill(0); this.data.fill(0); this.live = 0; this.flush(); }
  setColor(c: number) { (this.points.material as THREE.ShaderMaterial).uniforms.uC.value.setHex(c); }
  setHeight(h: number) { (this.points.material as THREE.ShaderMaterial).uniforms.uH.value = h; }
  emit(i: number, x: number, y: number, z: number, a: number, dt: number) {
    if (a < 0.35) return;
    this.acc[i] += dt * 34 * a;
    while (this.acc[i] > 1) {
      this.acc[i]--;
      const k = this.k = (this.k + 1) % this.N;
      this.p.set([x + (Math.random() - 0.5) * 0.2, z + 0.08, -y + (Math.random() - 0.5) * 0.2], 3 * k);
      this.v.set([(Math.random() - 0.5) * 0.7, 0.35 + Math.random() * 0.5, (Math.random() - 0.5) * 0.7], 3 * k);
      this.life[k] = 1; this.data[2 * k + 1] = 0; this.live = this.N;
      (this as any)['a' + k] = a;
    }
  }
  update(dt: number) {
    if (!this.live) return;
    let alive = 0;
    for (let k = 0; k < this.N; k++) {
      if (this.life[k] <= 0) { this.data[2 * k + 1] = 0; continue; }
      alive++;
      this.life[k] -= dt / 1.5;
      const l = Math.max(0, this.life[k]);
      for (let j = 0; j < 3; j++) this.p[3 * k + j] += this.v[3 * k + j] * dt;
      this.data[2 * k] = 0.5 + (1 - l) * 2.4;
      this.data[2 * k + 1] = 0.26 * l * Math.min(1, (1 - l) * 8) * ((this as any)['a' + k] ?? 1);
    }
    this.live = alive;
    this.flush();
  }
  get active() { return this.live > 0; }
  private flush() { const g = this.points.geometry; (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true; (g.getAttribute('aData') as THREE.BufferAttribute).needsUpdate = true; }
}

/** 轨迹带：按合成加速度着色（蓝 → 橙 → 红） */
export class Trail {
  readonly mesh: THREE.Mesh;
  private n = 0;
  private pos: Float32Array; private col: Float32Array;
  constructor(private cap = 20000) {
    this.pos = new Float32Array(cap * 6); this.col = new Float32Array(cap * 8);
    const idx = new Uint32Array((cap - 1) * 6);
    for (let i = 0; i < cap - 1; i++) idx.set([2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 2, 2 * i + 1, 2 * i + 3], 6 * i);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(this.col, 4)); g.setIndex(new THREE.BufferAttribute(idx, 1)); g.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5, toneMapped: false }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 3;
  }
  private put(k: number, x: number, y: number, z: number, h: number, a: number) {
    const nx = -Math.sin(h) * 0.055, ny = Math.cos(h) * 0.055;
    this.pos.set([x + nx, z + 0.012, -(y + ny), x - nx, z + 0.012, -(y - ny)], 6 * k);
    const t = Math.min(1, a / 1.0), c = t < 0.55 ? lerp3([0.02, 0.42, 0.95], [0.98, 0.55, 0.04], t / 0.55) : lerp3([0.98, 0.55, 0.04], [0.93, 0.1, 0.08], (t - 0.55) / 0.45);
    this.col.set([...c, 0.85, ...c, 0.85], 8 * k);
  }
  fromRun(r: SimResult) {
    const c = r.ch, step = Math.max(1, Math.ceil(r.n / this.cap));
    let k = 0;
    for (let i = 0; i < r.n && k < this.cap; i += step, k++) this.put(k, c.X[i], c.Y[i], (c.Zroad_L2[i] + c.Zroad_R2[i]) / 2000, ((c.Yaw[i] + c.Beta[i]) * Math.PI) / 180, Math.hypot(c.Ax[i], c.Ay[i]));
    this.n = k; this.flush();
  }
  push(x: number, y: number, z: number, h: number, a: number) {
    if (this.n >= this.cap) { this.pos.copyWithin(0, 6 * 4000); this.col.copyWithin(0, 8 * 4000); this.n -= 4000; }
    this.put(this.n++, x, y, z, h, a); this.flush();
  }
  clear() { this.n = 0; this.mesh.geometry.setDrawRange(0, 0); }
  private flush() { const g = this.mesh.geometry; (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true; (g.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true; g.setDrawRange(0, Math.max(0, this.n - 1) * 6); }
}
const lerp3 = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);
