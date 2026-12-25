// 车身网格：把解析曲面离散成网格，按法向与分区拆到四个投影方向，附加轮拱、后视镜、把手等部件
import * as THREE from 'three';
import type { VehicleParams } from '../../core/params';
import { BodySurface, Q_SILL, Q_BELT, Q_RAIL } from './surface';
import { BodyPaint, type View } from './paint';

export interface BodyMesh {
  group: THREE.Group; // 原点为簧上质心（静止时）
  surface: BodySurface;
  /** 刹车灯强度 0..1 */
  setBrake(v: number): void;
  setHeadlights(on: boolean): void;
  /** 透视模式：车身变为半透明轮廓 */
  setXray(on: boolean): void;
  dispose(): void;
}

function qSamples(): number[] {
  const q: number[] = [];
  const seg = (a: number, b: number, n: number, f = (t: number) => t) => { for (let i = 0; i < n; i++) q.push(a + (b - a) * f(i / n)); };
  seg(0, Q_SILL, 4);
  seg(Q_SILL, Q_SILL + 0.04, 6, (t) => t * t);
  seg(Q_SILL + 0.04, Q_BELT, 36);
  seg(Q_BELT, Q_BELT + 0.12 * (Q_RAIL - Q_BELT), 4);
  seg(Q_BELT + 0.12 * (Q_RAIL - Q_BELT), Q_RAIL, 9);
  seg(Q_RAIL, 1, 20, (t) => t * (0.55 + 0.45 * t));
  q.push(1);
  return q;
}
function pSamples(): number[] {
  const p: number[] = [];
  for (let i = 30; i > 0; i--) p.push(-(1 - (1 - i / 30) ** 1.35));
  for (let i = 0; i <= 130; i++) p.push(i / 130);
  for (let i = 1; i <= 32; i++) p.push(1 + (1 - (1 - i / 32) ** 1.35));
  return p;
}

export function buildBody(vp: VehicleParams, opts: { ghost?: string; aniso?: number; quality?: number } = {}): BodyMesh {
  const b = new BodySurface(vp);
  const B = vp.body;
  // 车身坐标（簧上质心为原点）→ three：X 前、Y 上、Z 右
  const ox = b.xF - B.cgToFront, oy = B.cgHeight;
  const group = new THREE.Group();
  const mats: THREE.Material[] = [], geos: THREE.BufferGeometry[] = [], texs: THREE.Texture[] = [];
  const ghost = opts.ghost;

  const P = pSamples(), Q = qSamples();
  const np = P.length, nq = Q.length;
  const pos = new Float32Array(np * nq * 3);
  const raw = new Float32Array(np * nq * 3);
  for (let i = 0; i < np; i++) for (let j = 0; j < nq; j++) {
    const [x, y, z] = b.point(P[i], Q[j]);
    const k = 3 * (i * nq + j);
    raw[k] = x; raw[k + 1] = y; raw[k + 2] = z;
    pos[k] = x - ox; pos[k + 1] = z - oy; pos[k + 2] = -y;
  }
  // 法线：在完整半车网格上平均，保证各投影分区交界处光滑
  const full = new THREE.BufferGeometry();
  full.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const idx: number[] = [];
  for (let i = 0; i < np - 1; i++) for (let j = 0; j < nq - 1; j++) {
    const a = i * nq + j, c = a + nq;
    idx.push(a, a + 1, c, a + 1, c + 1, c);
  }
  full.setIndex(idx);
  full.computeVertexNormals();
  const nor = full.getAttribute('normal').array as Float32Array;
  for (let i = 0; i < np; i++) for (const j of [0, nq - 1]) { const k = 3 * (i * nq + j); nor[k + 2] = 0; const l = Math.hypot(nor[k], nor[k + 1]) || 1; nor[k] /= l; nor[k + 1] /= l; }
  for (let j = 0; j < nq; j++) { nor.set([-1, 0, 0], 3 * j); nor.set([1, 0, 0], 3 * ((np - 1) * nq + j)); }
  full.dispose();

  const paint = ghost ? null : new BodyPaint(b, vp.color, opts.quality ?? 1);
  type Part = View | 'under';
  const acc: Record<Part, { p: number[]; n: number[]; uv: number[]; ix: number[]; map: Map<number, number> }> = {} as any;
  for (const k of ['side', 'top', 'front', 'rear', 'under'] as Part[]) acc[k] = { p: [], n: [], uv: [], ix: [], map: new Map() };
  const st = vp.bodyStyle, steepTail = st === 'hatch' || st === 'suv';
  const pick = (i: number, j: number): Part => {
    const q = (Q[j] + Q[j + 1]) / 2;
    const ks = [i * nq + j, (i + 1) * nq + j, i * nq + j + 1, (i + 1) * nq + j + 1];
    const nx = ks.reduce((s, k) => s + nor[3 * k], 0) / 4;
    const x = ks.reduce((s, k) => s + raw[3 * k], 0) / 4;
    if (q < Q_SILL) return nx > 0.45 ? 'front' : nx < -0.45 ? 'rear' : 'under';
    const lim = q > Q_BELT ? 0.78 : 0.62;
    if (nx > lim) return 'front';
    if (nx < -lim) return 'rear';
    if (steepTail && q > Q_RAIL && x < b.s.backTop * b.L) return 'rear';
    return q < Q_RAIL ? 'side' : 'top';
  };
  for (const sgn of [1, -1]) {
    for (const k of Object.values(acc)) k.map = new Map();
    for (let i = 0; i < np - 1; i++) for (let j = 0; j < nq - 1; j++) {
      const part = pick(i, j), A = acc[part];
      const v = (k: number) => {
        let id = A.map.get(k);
        if (id === undefined) {
          id = A.p.length / 3;
          A.map.set(k, id);
          A.p.push(pos[3 * k], pos[3 * k + 1], sgn * pos[3 * k + 2]);
          A.n.push(nor[3 * k], nor[3 * k + 1], sgn * nor[3 * k + 2]);
          const uv = paint && part !== 'under' ? paint.uv(part, raw[3 * k], sgn * raw[3 * k + 1], raw[3 * k + 2]) : [0, 0];
          A.uv.push(uv[0], uv[1]);
        }
        return id;
      };
      const a = i * nq + j, c = a + nq;
      const q = [v(a), v(c), v(a + 1), v(c + 1)];
      if (sgn < 0) A.ix.push(q[0], q[1], q[2], q[2], q[1], q[3]);
      else A.ix.push(q[0], q[2], q[1], q[2], q[3], q[1]);
    }
  }

  // 轮拱开口：按像素裁掉轮拱圆内的片元
  const arch = [b.xF - ox, b.zF - oy, b.rF, b.xR - ox, b.zR - oy, b.rR];
  const cutArch = <T extends THREE.Material>(m: T): T => {
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uArchF = { value: new THREE.Vector3(arch[0], arch[1], arch[2]) };
      sh.uniforms.uArchR = { value: new THREE.Vector3(arch[3], arch[4], arch[5]) };
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vBody;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvBody = position;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vBody;\nuniform vec3 uArchF;\nuniform vec3 uArchR;')
        .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (abs(vBody.z) > 0.3 && (distance(vBody.xy, uArchF.xy) < uArchF.z || distance(vBody.xy, uArchR.xy) < uArchR.z)) discard;');
    };
    m.customProgramCacheKey = () => 'arch';
    return m;
  };
  const add = <T extends THREE.Material>(m: T): T => { mats.push(m); return m; };
  const ghostMat = ghost ? add(cutArch(new THREE.MeshPhysicalMaterial({ color: ghost, transparent: true, opacity: 0.32, roughness: 0.4, metalness: 0.1, depthWrite: false }))) : null;
  const matte = add(new THREE.MeshStandardMaterial({ color: 0x101113, roughness: 0.92 }));
  const well = add(new THREE.MeshStandardMaterial({ color: 0x060607, roughness: 1, side: THREE.DoubleSide }));
  const glowMats: { m: THREE.MeshPhysicalMaterial; kind: 'rear' | 'front' | 'side' }[] = [];
  const main: THREE.Mesh[] = [];
  for (const [name, A] of Object.entries(acc) as [Part, (typeof acc)[Part]][]) {
    if (!A.ix.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(A.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(A.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(A.uv, 2));
    g.setIndex(A.ix);
    geos.push(g);
    let m: THREE.Material;
    if (ghostMat) m = ghostMat;
    else if (name === 'under') m = cutArch(add(new THREE.MeshStandardMaterial({ color: 0x0c0d0e, roughness: 0.95 })));
    else {
      const t = paint!.maps(name, opts.aniso ?? 8);
      texs.push(t.map, t.orm, t.glow);
      const pm = add(cutArch(new THREE.MeshPhysicalMaterial({
        map: t.map, roughnessMap: t.orm, metalnessMap: t.orm, clearcoatMap: t.orm, roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.035,
        emissiveMap: t.glow, emissive: 0xffffff, emissiveIntensity: name === 'rear' ? 0.55 : 1, envMapIntensity: 1.15,
      })));
      glowMats.push({ m: pm, kind: name === 'rear' ? 'rear' : name === 'front' ? 'front' : 'side' });
      m = pm;
    }
    const mesh = new THREE.Mesh(g, m);
    mesh.castShadow = !ghost;
    mesh.receiveShadow = false;
    if (name !== 'under') main.push(mesh);
    group.add(mesh);
  }
  // 画布已上传为贴图后不再需要保留引用
  const extras = new THREE.Group();
  group.add(extras);
  const xrayMat = add(cutArch(new THREE.MeshPhysicalMaterial({ color: 0x9fb4c8, transparent: true, opacity: 0.13, roughness: 0.25, metalness: 0.2, depthWrite: false, side: THREE.DoubleSide })));

  const paintM = ghostMat ?? add(new THREE.MeshPhysicalMaterial({ color: vp.color, roughness: 0.36, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.15 }));
  const gloss = ghostMat ?? add(new THREE.MeshPhysicalMaterial({ color: 0x0a0b0c, roughness: 0.22, clearcoat: 1 }));
  const chrome = ghostMat ?? add(new THREE.MeshStandardMaterial({ color: 0xc9cdd3, roughness: 0.16, metalness: 1 }));
  const mk = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = extras) => { geos.push(g); const o = new THREE.Mesh(g, m); o.castShadow = !ghost; parent.add(o); return o; };

  // ---- 轮拱翻边与轮罩 ----
  const clad = st === 'suv';
  for (const [xc, zc, r] of [[b.xF, b.zF, b.rF], [b.xR, b.zR, b.rR]]) {
    for (const sg of [1, -1]) {
      const rows: [number, number, number][] = clad ? [[0.05, 0.0, 0], [0.045, 0.012, 0], [0.0, 0.014, 0], [-0.006, 0.006, 0], [-0.006, -0.06, 0]] : [[0.014, 0.0005, 0], [0.004, 0.004, 0], [-0.004, 0.002, 0], [-0.006, -0.05, 0]];
      const n = 56, a0 = Math.asin(Math.max(-1, Math.min(1, (b.zBot(xc) + 0.012 - zc) / r)));
      const p: number[] = [], ix: number[] = [];
      for (let i = 0; i <= n; i++) {
        const a = a0 + ((Math.PI - 2 * a0) * i) / n;
        rows.forEach(([dr, dy]) => {
          const x = xc + Math.cos(a) * (r + dr), z = zc + Math.sin(a) * (r + dr);
          const y = b.yAt(xc + Math.cos(a) * (r + 0.004), zc + Math.sin(a) * (r + 0.004)) + dy;
          p.push(x - ox, z - oy, -sg * y);
        });
      }
      const m = rows.length;
      for (let i = 0; i < n; i++) for (let j = 0; j < m - 1; j++) { const a = i * m + j, c = a + m; if (sg > 0) ix.push(a, a + 1, c, c, a + 1, c + 1); else ix.push(a, c, a + 1, c, c + 1, a + 1); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setIndex(ix); g.computeVertexNormals();
      const o = mk(g, clad && !ghostMat ? matte : paintM);
      (o.material as THREE.Material).side = THREE.DoubleSide;
      if (!ghost) { // 轮罩：沿翻边内缘向内延伸
        const lp: number[] = [], li: number[] = [];
        const yIn = b.yAt(xc, zc + r) - 0.44;
        for (let i = 0; i <= n; i++) {
          const a = a0 + ((Math.PI - 2 * a0) * i) / n, rr = r - 0.004;
          const x = xc + Math.cos(a) * rr, z = zc + Math.sin(a) * rr;
          const y = b.yAt(xc + Math.cos(a) * (r + 0.004), zc + Math.sin(a) * (r + 0.004)) - 0.03;
          lp.push(x - ox, z - oy, -sg * y, x - ox, z - oy, -sg * yIn);
          if (i < n) { const k = 2 * i; li.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
        }
        // 内侧封板（扇形）
        const c0 = lp.length / 3; lp.push(xc - ox, b.zBot(xc) + 0.012 - oy, -sg * yIn);
        for (let i = 0; i < n; i++) li.push(c0, 2 * i + 1, 2 * i + 3);
        const lg = new THREE.BufferGeometry();
        lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3)); lg.setIndex(li); lg.computeVertexNormals();
        mk(lg, well).castShadow = false;
      }
    }
  }

  // ---- 后视镜、把手、天线、尾翼等 ----
  const xm = b.s.cowl * b.L - 0.3, zm = b.zBelt(xm) + 0.085;
  for (const sg of [1, -1]) {
    const ym = b.yAt(xm, b.zBelt(xm)) + 0.13;
    const shell = new THREE.SphereGeometry(1, 28, 20);
    shell.scale(0.075, 0.068, 0.115);
    { // 镜壳后侧削平
      const a = shell.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) if (a.getX(i) < -0.022) a.setX(i, -0.022 + (a.getX(i) + 0.022) * 0.12);
      shell.computeVertexNormals();
    }
    const m = mk(shell, st === 'coupe' || st === 'suv' ? gloss : paintM);
    m.position.set(xm - ox, zm - oy, -sg * ym);
    if (!ghost) {
      const gl = mk(new THREE.CircleGeometry(1, 24), chrome); gl.scale.set(0.095, 0.055, 1); gl.rotation.y = -Math.PI / 2; gl.position.set(xm - ox - 0.0285, zm - oy, -sg * ym); gl.castShadow = false;
      const arm = mk(new THREE.CapsuleGeometry(0.016, 0.1, 4, 8), gloss); arm.rotation.set(sg * -1.15, 0, 0); arm.position.set(xm - ox + 0.02, zm - oy - 0.05, -sg * (ym - 0.1));
    }
    if (!ghost && st !== 'ev') {
      const doors = st === 'coupe' ? [b.s.bPillar * b.L + 0.17] : [b.s.bPillar * b.L + 0.14, b.xR + b.rR * 0.35 + 0.18];
      for (const xh of doors) {
        const zh = b.zBelt(xh) - 0.085;
        const h = mk(new THREE.CapsuleGeometry(0.012, 0.16, 4, 10), st === 'sedan' ? chrome : paintM);
        h.rotation.z = Math.PI / 2; h.scale.set(1.15, 1, 1.3);
        h.position.set(xh - ox, zh - oy, -sg * (b.yAt(xh, zh) + 0.012));
      }
    }
    if (!ghost && st !== 'ev') { // 排气尾管
      const n = st === 'coupe' ? 2 : 1;
      for (let i = 0; i < n; i++) {
        const t = mk(new THREE.CylinderGeometry(0.042, 0.042, 0.12, 20, 1, true), chrome); (t.material as THREE.Material).side = THREE.DoubleSide;
        t.rotation.z = Math.PI / 2; t.position.set(0.075 - ox, b.zBot(0) + 0.055 - oy, -sg * (0.5 + i * 0.1));
        const inr = mk(new THREE.CircleGeometry(0.04, 18), well); inr.rotation.y = -Math.PI / 2; inr.position.set(0.06 - ox, b.zBot(0) + 0.055 - oy, -sg * (0.5 + i * 0.1));
      }
    }
    if (st === 'suv') { // 行李架
      const x0 = b.L * 0.12, x1 = b.L * 0.56, n = 14;
      const c = new THREE.CatmullRomCurve3(Array.from({ length: n + 1 }, (_, i) => {
        const x = x0 + ((x1 - x0) * i) / n, q = b.point((x - b.s.tailD) / (b.L - b.s.noseD - b.s.tailD), 0.72);
        const lift = 0.045 * Math.min(1, i / 1.5, (n - i) / 1.5);
        return new THREE.Vector3(x - ox, q[2] + lift - oy, -sg * (q[1] + 0.005));
      }));
      mk(new THREE.TubeGeometry(c, 40, 0.014, 8), ghostMat ?? chrome);
    }
  }
  if (st !== 'coupe') { // 鲨鱼鳍天线
    const s = new THREE.Shape(); s.moveTo(0, 0); s.lineTo(0.17, 0); s.quadraticCurveTo(0.06, 0.035, 0.02, 0.06); s.quadraticCurveTo(0.0, 0.03, 0, 0);
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: true, bevelSize: 0.01, bevelThickness: 0.012, bevelSegments: 3 });
    g.translate(0, 0, -0.006);
    const x = (b.s.backTop + 0.045) * b.L; const f = mk(g, st === 'suv' || st === 'ev' ? gloss : paintM); f.position.set(x - ox, b.zTop(x) - oy - 0.006, 0);
  }
  if (st === 'coupe' || steepTail) { // 尾翼 / 顶扰流板
    const half = st === 'coupe' ? 0.7 : 0.56, n = 24;
    const x0 = st === 'coupe' ? 0.34 : b.s.backTop * b.L + 0.05;
    const z0 = st === 'coupe' ? b.zTop(0.34) + 0.12 : b.zTop(x0) - 0.012;
    const prof: [number, number][] = st === 'coupe' ? [[0.13, 0], [0.07, 0.022], [-0.05, 0.026], [-0.15, 0.036], [-0.15, 0.026], [-0.05, 0.006], [0.07, -0.006]] : [[0.1, 0.004], [0, 0.012], [-0.2, -0.014], [-0.205, -0.03], [-0.1, -0.034], [0.05, -0.03]];
    const p: number[] = [], ix: number[] = [];
    for (let i = 0; i <= n; i++) {
      const t = (i / n) * 2 - 1, k = 1 - Math.pow(Math.abs(t), 6) * 0.45;
      const drop = st === 'coupe' ? 0.02 * t * t : 0.05 * Math.abs(t) ** 2.6;
      for (const [px, pz] of prof) p.push(x0 + px * k - (st === 'coupe' ? -0.05 : -0.04) * t * t - ox, z0 + pz * k - drop - oy, t * half);
    }
    const m = prof.length;
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { const a = i * m + j, a2 = i * m + ((j + 1) % m); ix.push(a, a + m, a2, a2, a + m, a2 + m); }
    for (const e of [0, n]) for (let j = 1; j < m - 1; j++) ix.push(...(e ? [e * m, e * m + j, e * m + j + 1] : [0, j + 1, j]));
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setIndex(ix);
    const g2 = g.toNonIndexed(); g.dispose(); g2.computeVertexNormals();
    const w = mk(g2, st === 'coupe' ? paintM : gloss); (w.material as THREE.Material).side = THREE.DoubleSide;
    if (st === 'coupe') for (const sg of [1, -1]) { const post = mk(new THREE.BoxGeometry(0.1, 0.13, 0.014), gloss); post.position.set(0.36 - ox, b.zTop(0.36) + 0.055 - oy, sg * 0.42); }
  }

  // ---- 大灯光束 ----
  const beams: THREE.SpotLight[] = [];
  return {
    group, surface: b,
    setBrake(v) { for (const { m, kind } of glowMats) if (kind === 'rear') m.emissiveIntensity = 0.55 + 3.2 * v; },
    setHeadlights(on) {
      if (ghost) return;
      if (on && !beams.length) for (const sg of [1, -1]) {
        const l = new THREE.SpotLight(0xe8f0ff, 260, 70, 0.42, 0.6, 1.6);
        l.position.set(b.L - ox - 0.1, b.H * 0.47 - oy, sg * 0.62);
        l.target.position.set(b.L - ox + 24, -oy - 0.3, sg * 1.4);
        group.add(l, l.target); beams.push(l);
      }
      for (const l of beams) l.visible = on;
      for (const { m, kind } of glowMats) if (kind === 'front') m.emissiveIntensity = on ? 2.4 : 1;
    },
    setXray(on) {
      if (ghost) return;
      main.forEach((m, i) => { m.material = on ? xrayMat : glowMats[i].m; m.castShadow = !on; });
      extras.visible = !on;
      group.children.forEach((c) => { if (c instanceof THREE.Mesh && !main.includes(c)) c.visible = !on; });
    },
    dispose() { geos.forEach((g) => g.dispose()); mats.forEach((m) => m.dispose()); texs.forEach((t) => t.dispose()); beams.forEach((l) => l.dispose()); },
  };
}
