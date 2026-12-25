// 底盘透视模型：控制臂、弹簧减振器、稳定杆、转向拉杆、半轴、动力总成 / 电池。随轮跳与转角实时变形
import * as THREE from 'three';
import type { VehicleParams } from '../../core/params';

const UP = new THREE.Vector3(0, 1, 0);

/** 在两点之间拉伸的部件（几何体沿 +Y 单位长度） */
class Link {
  constructor(readonly m: THREE.Mesh) {}
  set(a: THREE.Vector3, b: THREE.Vector3) {
    const d = b.clone().sub(a), l = d.length() || 1e-6;
    this.m.position.copy(a);
    this.m.quaternion.setFromUnitVectors(UP, d.divideScalar(l));
    this.m.scale.set(1, l, 1);
  }
}

export class ChassisRig {
  readonly group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];
  private corner: { hub0: THREE.Vector3; side: number; front: boolean; up: number; links: { l: Link; a: THREE.Vector3; b: (h: THREE.Vector3, d: number) => THREE.Vector3 }[]; spring: THREE.Mesh; sA: THREE.Vector3; shaft?: Link }[] = [];
  private arb: { l: THREE.Mesh; r: THREE.Mesh; y: number }[] = [];

  constructor(private vp: VehicleParams) {
    const B = vp.body, hs = B.cgHeight, L = B.wheelbase, P = vp.powertrain;
    const mat = (c: number, metal: number, rough: number) => { const m = new THREE.MeshStandardMaterial({ color: c, metalness: metal, roughness: rough }); this.mats.push(m); return m; };
    const alu = mat(0xb9bec6, 0.85, 0.35), steel = mat(0x4a4f57, 0.6, 0.5), spr = mat(0x0071e3, 0.3, 0.35), rod = mat(0xd8dce2, 1, 0.18), body = mat(0x2b2f36, 0.35, 0.65), orange = mat(0xe8590c, 0.2, 0.5), arbM = mat(0x248a3d, 0.3, 0.4);
    const cyl = (r: number, seg = 14, r2 = r) => { const g = new THREE.CylinderGeometry(r2, r, 1, seg); g.translate(0, 0.5, 0); this.geos.push(g); return g; };
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D = this.group) => { if (!this.geos.includes(g)) this.geos.push(g); const o = new THREE.Mesh(g, m); o.castShadow = true; parent.add(o); return o; };
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, m: THREE.Material, r = 0.03) => {
      const s = new THREE.Shape(), a = sx / 2 - r, b = sz / 2 - r;
      s.absarc(a, b, r, 0, Math.PI / 2, false); s.absarc(-a, b, r, Math.PI / 2, Math.PI, false); s.absarc(-a, -b, r, Math.PI, Math.PI * 1.5, false); s.absarc(a, -b, r, Math.PI * 1.5, Math.PI * 2, false);
      const g = new THREE.ExtrudeGeometry(s, { depth: sy - 0.02, bevelEnabled: true, bevelSize: 0.01, bevelThickness: 0.01, bevelSegments: 2 });
      g.rotateX(-Math.PI / 2); g.translate(x, y - sy / 2 + 0.01, z);
      return mesh(g, m);
    };
    // 圆簧（单位高度）
    const helix = new THREE.CatmullRomCurve3(Array.from({ length: 121 }, (_, i) => { const t = i / 120, a = t * Math.PI * 2 * 6.5; return new THREE.Vector3(Math.cos(a) * 0.058, t, Math.sin(a) * 0.058); }));
    const xf = B.cgToFront, xr = xf - L;
    const sf = P.driveType !== 'RWD', srr = P.driveType !== 'FWD';
    const tires = [vp.tireFront, vp.tireFront, vp.tireRear, vp.tireRear];
    for (let i = 0; i < 4; i++) {
      const front = i < 2, side = i % 2 ? -1 : 1, x = front ? xf : xr;
      const t2 = (front ? B.trackFront : B.trackRear) / 2, r = tires[i].unloadedRadius;
      const hub0 = new THREE.Vector3(x, -hs + r - 0.012, -side * t2);
      const y0 = -hs;
      const V = (dx: number, y: number, lat: number) => new THREE.Vector3(x + dx, y0 + y, -side * lat);
      const links: (typeof this.corner)[0]['links'] = [];
      const arm = (dx: number, y: number, lat: number, out: (h: THREE.Vector3, d: number) => THREE.Vector3, rad: number, m = alu) => links.push({ l: new Link(mesh(cyl(rad), m)), a: V(dx, y, lat), b: out });
      // 转向节上的铰点随转角绕立轴转动
      const on = (dx: number, dy: number, inb: number) => (h: THREE.Vector3, d: number) => {
        const c = Math.cos(d), s = Math.sin(d), px = dx, pz = side * inb;
        return new THREE.Vector3(h.x + px * c + pz * s, h.y + dy, h.z - px * s + pz * c);
      };
      const lo = on(0, -0.13, 0.12), hi = on(0, 0.19, 0.13);
      arm(0.2, 0.2, 0.36, lo, 0.017); arm(-0.17, 0.2, 0.36, lo, 0.017);
      arm(0.14, 0.52, 0.5, hi, 0.012); arm(-0.14, 0.52, 0.5, hi, 0.012);
      arm(front ? 0.16 : -0.2, 0.25, front ? 0.4 : 0.36, on(front ? 0.14 : -0.16, -0.04, 0.11), 0.01, steel);
      links.push({ l: new Link(mesh(cyl(0.024, 12, 0.02), steel)), a: new THREE.Vector3(), b: hi }); // 转向节立柱（a 由 update 设置）
      const sg = new THREE.TubeGeometry(helix, 150, 0.0075, 7);
      const spring = mesh(sg, spr);
      const sA = V(-0.02, 0.76, t2 - 0.27);
      const damper = new Link(mesh(cyl(0.019), rod)), tube = new Link(mesh(cyl(0.03), body));
      const c = { hub0, side, front, up: 0, links, spring, sA } as (typeof this.corner)[0];
      (c as any).damper = damper; (c as any).tube = tube;
      if (front ? sf : srr) c.shaft = new Link(mesh(cyl(0.016), steel));
      (c as any).shaftIn = new THREE.Vector3(x, y0 + r, -side * 0.16);
      this.corner.push(c);
    }
    // 副车架、稳定杆、转向机
    for (const [x, fr] of [[xf, true], [xr, false]] as [number, boolean][]) {
      box(x, -hs + 0.2, 0, 0.46, 0.05, 0.74, steel);
      const t = (fr ? B.trackFront : B.trackRear) / 2 - 0.3, xb = x + (fr ? -0.24 : 0.24);
      const c = mesh(cyl(0.012), arbM); c.rotation.x = Math.PI / 2; c.scale.y = 2 * t; c.position.set(xb, -hs + 0.3, -t);
      const ends = [1, -1].map(() => mesh(cyl(0.011), arbM));
      this.arb.push({ l: ends[0], r: ends[1], y: t });
      (ends[0] as any).xb = xb; (ends[0] as any).x = x;
      if (fr) { const rk = mesh(cyl(0.022), alu); rk.rotation.x = Math.PI / 2; rk.scale.y = 0.8; rk.position.set(xf + 0.16, -hs + 0.25, -0.4); }
    }
    // 动力总成
    if (P.transmission === 'EV') {
      box((xf + xr) / 2, -hs + 0.19, 0, L - 0.86, 0.13, 1.3, body, 0.05);
      for (let k = 0; k < 7; k++) for (const s of [1, -1]) box(xr + 0.58 + k * ((L - 1.16) / 6), -hs + 0.262, s * 0.31, (L - 1.2) / 7.6, 0.02, 0.56, steel, 0.01);
      for (const [x, on] of [[xf, sf], [xr, srr]] as [number, boolean][]) if (on) { const m = mesh(cyl(0.13, 28), alu); m.rotation.x = Math.PI / 2; m.scale.y = 0.36; m.position.set(x, -hs + 0.34, -0.18); box(x + 0.02, -hs + 0.5, 0, 0.32, 0.09, 0.36, orange, 0.03); }
    } else {
      const trans = P.driveType === 'FWD', rearEng = vp.bodyStyle === 'coupe' && B.cgToFront / L > 0.52;
      const xe = rearEng ? xr + 0.5 : xf - (trans ? -0.05 : 0.18);
      const cylN = trans ? 4 : vp.bodyStyle === 'coupe' ? 6 : 4;
      const len = trans ? 0.34 : 0.13 * cylN + 0.02;
      box(xe, -hs + 0.47, trans ? 0.16 : 0, len, 0.36, trans ? 0.52 : 0.34, alu, 0.04);
      box(xe, -hs + 0.69, trans ? 0.16 : 0, len * 0.92, 0.08, trans ? 0.46 : 0.26, body, 0.03);
      if (trans) box(xe - 0.02, -hs + 0.4, -0.3, 0.32, 0.3, 0.36, steel, 0.06);
      else {
        const x0 = rearEng ? xe - 0.45 : xe - len / 2, g = mesh(cyl(0.17, 24, 0.1), steel); g.rotation.z = Math.PI / 2; g.scale.y = 0.62; g.position.set(rearEng ? xe + 0.95 : x0, -hs + 0.38, 0);
        if (!rearEng) { const ps = mesh(cyl(0.034), rod); ps.rotation.z = Math.PI / 2; ps.scale.y = x0 - 0.62 - xr - 0.12; ps.position.set(x0 - 0.62, -hs + 0.36, 0); }
      }
      for (const [x, on] of [[xf, sf && !trans], [xr, srr]] as [number, boolean][]) if (on) { const s = new THREE.SphereGeometry(0.13, 20, 14); s.scale(1.15, 0.85, 1); const m = mesh(s, alu); m.position.set(x, -hs + 0.34, 0); }
      // 排气
      const c = new THREE.CatmullRomCurve3([[xe - len / 2, 0.3, 0.25], [xe - len / 2 - 0.4, 0.17, 0.22], [xr + 0.7, 0.17, 0.22], [xr + 0.1, 0.26, 0.42], [xr - 0.45, 0.24, 0.45]].map(([x, y, z]) => new THREE.Vector3(x, y - hs, z)));
      if (!rearEng) { mesh(new THREE.TubeGeometry(c, 60, 0.03, 10), rod); box(xr - 0.42, -hs + 0.27, 0.36, 0.28, 0.14, 0.5, steel, 0.06); }
    }
    this.update([0, 0, 0, 0], [0, 0, 0, 0]);
  }

  update(comp: ArrayLike<number>, steer: ArrayLike<number>) {
    this.corner.forEach((c, i) => {
      const h = c.hub0.clone(); h.y += comp[i];
      const d = steer[i] ?? 0;
      const n = c.links.length;
      c.links.forEach((k, j) => k.l.set(j === n - 1 ? c.links[0].b(h, d) : k.a, k.b(h, d)));
      // 弹簧减振器下支点在下控制臂上（杠杆比约 0.75）
      const lb = c.links[0].b(h, d), la = c.links[0].a.clone().add(c.links[1].a).multiplyScalar(0.5);
      const bot = la.lerp(lb, 0.74); bot.y += 0.03;
      const x = c as any, dir = c.sA.clone().sub(bot);
      x.damper.set(bot, c.sA); x.tube.set(bot, bot.clone().addScaledVector(dir, 0.48));
      const s0 = bot.clone().addScaledVector(dir, 0.24), len = dir.length() * 0.7;
      c.spring.position.copy(s0); c.spring.quaternion.setFromUnitVectors(UP, dir.normalize()); c.spring.scale.set(1, len, 1);
      c.shaft?.set(x.shaftIn, h);
    });
    this.arb.forEach((a, k) => {
      [a.l, a.r].forEach((m, j) => {
        const side = j ? -1 : 1, i = 2 * k + j;
        const p = new THREE.Vector3((a.l as any).xb, -this.vp.body.cgHeight + 0.3, -side * a.y);
        const q = new THREE.Vector3((a.l as any).x, -this.vp.body.cgHeight + 0.25 + comp[i] * 0.75, -side * (a.y + 0.05));
        new Link(m).set(p, q);
      });
    });
  }

  dispose() { this.geos.forEach((g) => g.dispose()); this.mats.forEach((m) => m.dispose()); }
}
