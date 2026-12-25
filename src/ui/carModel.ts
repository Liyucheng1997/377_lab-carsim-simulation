// 车辆三维装配：车身 + 车轮 + 底盘透视 + 受力矢量，按仿真帧驱动
// 坐标映射：物理 (x 前, y 左, z 上) → three (x, z, −y)
import * as THREE from 'three';
import type { VehicleParams } from '../core/params';
import { computeDerived } from '../core/params';
import { buildBody, type BodyMesh } from './car/body';
import { buildWheel, type WheelMats } from './car/wheel';
import { ChassisRig } from './car/chassis';

export interface CarFrame {
  X: number; Y: number; Z: number; // 整车质心平面位置、簧上质心高度（世界坐标 m）
  yaw: number; roll: number; pitch: number; // rad
  comp: number[]; // 轮跳 m
  steer: number[]; // 车轮转角 rad
  camber: number[]; // 相对车身的 ISO 侧倾角 rad
  spin: number[];
  fx: number[]; fy: number[]; fz: number[];
  util: number[]; // 附着利用率
  slip: number[]; // 滑移速度比，用于烟雾与胎痕
  zRoad: number[]; // 四轮下方路面高度 m
  brake: number; // 0..1
  discT: number[]; // °C
}

export function restFrame(vp: VehicleParams, X = 0, Y = 0, yaw = 0, z = 0): CarFrame {
  const o = () => [0, 0, 0, 0];
  return { X, Y, Z: vp.body.cgHeight + z, yaw, roll: 0, pitch: 0, comp: o(), steer: o(), camber: [0, 0, 0, 0], spin: o(), fx: o(), fy: o(), fz: [4000, 4000, 4000, 4000], util: o(), slip: o(), zRoad: [z, z, z, z], brake: 0, discT: [20, 20, 20, 20] };
}

let shadowTex: THREE.Texture | null = null;
/** 接地环境遮蔽：车底柔和暗影，避免车辆"飘"在地面上 */
function contactShadow(): THREE.Texture {
  if (shadowTex) return shadowTex;
  const c = document.createElement('canvas'); c.width = 256; c.height = 128;
  const g = c.getContext('2d')!;
  g.filter = 'blur(11px)';
  g.fillStyle = 'rgba(0,0,0,0.9)';
  g.beginPath(); g.roundRect(30, 26, 196, 76, 24); g.fill();
  shadowTex = new THREE.CanvasTexture(c);
  return shadowTex;
}

export class CarRig {
  readonly root = new THREE.Group();
  readonly bodyG = new THREE.Group(); // 簧上质心，随姿态转动
  readonly body: BodyMesh;
  readonly wheels: { hub: THREE.Group; spin: THREE.Group }[] = [];
  private chassis: ChassisRig | null = null;
  private arrowsH: THREE.ArrowHelper[] = [];
  private arrowsV: THREE.ArrowHelper[] = [];
  private blob: THREE.Mesh | null = null;
  private mats: THREE.Material[] = [];
  private discM: THREE.MeshStandardMaterial[] = [];
  private hubY: number[] = [];
  private cgX: number;
  private xs: number[];
  private yw: number[];
  readonly ghost: boolean;
  showForces = false;
  private xray = false;

  constructor(readonly vp: VehicleParams, opts: { ghost?: boolean; color?: string; aniso?: number } = {}) {
    const B = vp.body, d = computeDerived(vp);
    this.cgX = d.cgX;
    this.ghost = !!opts.ghost;
    this.bodyG.rotation.order = 'YZX';
    this.root.add(this.bodyG);
    this.body = buildBody(vp, { ghost: this.ghost ? opts.color ?? '#8e8e93' : undefined, aniso: opts.aniso });
    this.bodyG.add(this.body.group);

    const mat = <T extends THREE.Material>(m: T): T => { this.mats.push(m); return m; };
    const gm = this.ghost ? mat(new THREE.MeshStandardMaterial({ color: opts.color ?? '#8e8e93', transparent: true, opacity: 0.4, depthWrite: false })) : null;
    const st = vp.bodyStyle;
    const M: Omit<WheelMats, 'disc'> = {
      tire: mat(new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.88 })),
      rim: mat(new THREE.MeshPhysicalMaterial({ color: st === 'hatch' || st === 'ev' ? 0x9a9fa6 : 0xc3c7cd, metalness: 0.9, roughness: 0.28, clearcoat: 0.6 })),
      rimDark: mat(new THREE.MeshPhysicalMaterial({ color: st === 'coupe' ? 0x3a3d42 : 0x1c1e21, metalness: 0.75, roughness: 0.35, clearcoat: 0.5 })),
      caliper: mat(new THREE.MeshPhysicalMaterial({ color: st === 'coupe' ? 0xd4a017 : st === 'sedan' ? 0x0a5bb5 : st === 'ev' ? 0xb3261e : 0x7d828a, roughness: 0.35, metalness: 0.2, clearcoat: 0.8 })),
      dark: mat(new THREE.MeshStandardMaterial({ color: 0x222428, roughness: 0.5, metalness: 0.6 })),
    };
    const aS = B.cgToFront, xr = aS - B.wheelbase;
    this.xs = [aS, aS, xr, xr];
    this.yw = [B.trackFront / 2, -B.trackFront / 2, B.trackRear / 2, -B.trackRear / 2];
    for (let i = 0; i < 4; i++) {
      const tp = i < 2 ? vp.tireFront : vp.tireRear;
      const fz0 = ((i < 2 ? d.b : d.a) / B.wheelbase) * d.totalMass * 9.80665 / 2;
      this.hubY.push(-B.cgHeight + tp.unloadedRadius - fz0 / tp.verticalStiffness);
      const disc = mat(new THREE.MeshStandardMaterial({ color: 0x8b9097, metalness: 0.85, roughness: 0.38, emissive: 0xff3a08, emissiveIntensity: 0 }));
      this.discM.push(disc);
      const w = buildWheel(tp, st, { ...M, disc }, gm, vp.brakes.frontGain > 200);
      const hub = new THREE.Group(); hub.rotation.order = 'YXZ';
      const flip = new THREE.Group(); if (i % 2 === 0) flip.rotation.y = Math.PI; // 左侧轮辋朝外（−Z 方向）
      const spin = new THREE.Group();
      spin.add(flip.clone().add(w.spin)); hub.add(spin, flip); flip.add(w.hub);
      this.bodyG.add(hub);
      this.wheels.push({ hub, spin });
      const ah = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 1, 0x0a84ff, 0.2, 0.13);
      const av = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(), 1, 0x30d158, 0.18, 0.12);
      for (const a of [ah, av]) { a.visible = false; (a.line.material as THREE.LineBasicMaterial).depthTest = false; (a.cone.material as THREE.MeshBasicMaterial).depthTest = false; a.renderOrder = 10; this.root.add(a); }
      this.arrowsH.push(ah); this.arrowsV.push(av);
    }
    if (!this.ghost) {
      const bm = mat(new THREE.MeshBasicMaterial({ map: contactShadow(), transparent: true, opacity: 0.62, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }));
      this.blob = new THREE.Mesh(new THREE.PlaneGeometry(B.length * 1.22, B.width * 1.5), bm);
      this.blob.rotation.order = 'YZX';
      this.blob.renderOrder = 1;
      this.root.add(this.blob);
    }
  }

  get xrayOn() { return this.xray; }
  setXray(on: boolean) {
    if (this.ghost || on === this.xray) return;
    this.xray = on;
    this.body.setXray(on);
    if (on && !this.chassis) { this.chassis = new ChassisRig(this.vp); this.bodyG.add(this.chassis.group); }
    if (this.chassis) this.chassis.group.visible = on;
  }

  setFrame(f: CarFrame) {
    const c = Math.cos(f.yaw), s = Math.sin(f.yaw);
    const X = f.X - this.cgX * c, Y = f.Y - this.cgX * s;
    this.bodyG.position.set(X, f.Z, -Y);
    this.bodyG.rotation.set(f.roll, f.yaw, -f.pitch);
    for (let i = 0; i < 4; i++) {
      const { hub, spin } = this.wheels[i];
      hub.position.set(this.xs[i], this.hubY[i] + f.comp[i], -this.yw[i]);
      hub.rotation.set(f.camber[i], f.steer[i], 0);
      spin.rotation.z = -f.spin[i];
      const T = f.discT[i];
      this.discM[i].emissiveIntensity = T > 380 ? Math.min(2.2, ((T - 380) / 260) ** 1.5) : 0;
    }
    this.body.setBrake(Math.min(1, f.brake * 4));
    if (this.xray) this.chassis!.update(f.comp, f.steer);
    if (this.blob) {
      const z = f.zRoad, B = this.vp.body;
      const zm = (z[0] + z[1] + z[2] + z[3]) / 4;
      const xo = B.length / 2 - B.frontOverhang - B.wheelbase / 2;
      this.blob.position.set(X + c * (this.xs[0] - B.wheelbase / 2 - xo * -1 * 0), zm + 0.012, -(Y + s * (this.xs[0] - B.wheelbase / 2)));
      const rl = ((z[0] - z[1]) / B.trackFront + (z[2] - z[3]) / B.trackRear) / 2, pt = (z[0] + z[1] - z[2] - z[3]) / 2 / B.wheelbase;
      this.blob.rotation.set(rl - Math.PI / 2, f.yaw, pt);
      (this.blob.material as THREE.MeshBasicMaterial).opacity = 0.62 * Math.max(0, 1 - Math.max(0, f.Z - zm - B.cgHeight) * 1.5) * Math.max(0, Math.cos(f.roll));
    }
    for (let i = 0; i < 4; i++) {
      const ah = this.arrowsH[i], av = this.arrowsV[i];
      ah.visible = av.visible = this.showForces;
      if (!this.showForces) continue;
      const cd = Math.cos(f.yaw + f.steer[i]), sd = Math.sin(f.yaw + f.steer[i]);
      const Fx = f.fx[i] * cd - f.fy[i] * sd, Fy = f.fx[i] * sd + f.fy[i] * cd;
      const mag = Math.hypot(Fx, Fy);
      const px = X + c * this.xs[i] - s * this.yw[i], py = Y + s * this.xs[i] + c * this.yw[i];
      ah.position.set(px, f.zRoad[i] + 0.04, -py); av.position.copy(ah.position);
      if (mag > 40) {
        ah.setDirection(new THREE.Vector3(Fx / mag, 0, -Fy / mag));
        ah.setLength(Math.min(4, mag / 2500), 0.2, 0.13);
        // 接近附着极限时变橙 → 红
        ah.setColor(f.util[i] > 0.97 ? 0xff453a : f.util[i] > 0.85 ? 0xff9f0a : 0x0a84ff);
      } else ah.visible = false;
      if (f.fz[i] > 30) av.setLength(Math.max(0.05, f.fz[i] / 4000), 0.16, 0.11); else av.visible = false;
    }
  }

  dispose() {
    this.body.dispose();
    this.chassis?.dispose();
    this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); });
    for (const m of this.mats) m.dispose();
  }
}
