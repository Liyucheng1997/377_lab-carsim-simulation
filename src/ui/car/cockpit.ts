// 驾驶舱：仪表台、方向盘、仪表屏、A 柱与顶棚。仅在驾驶员视角显示
import * as THREE from 'three';
import type { VehicleParams } from '../../core/params';
import type { BodySurface } from './surface';

export interface DashData { speed: number; rpm: number; gear: string; redline: number }

export class Cockpit {
  readonly group = new THREE.Group();
  /** 驾驶员眼点（车身坐标，three 轴向） */
  readonly eye: THREE.Vector3;
  private wheel = new THREE.Group();
  private tex: THREE.CanvasTexture;
  private g2: CanvasRenderingContext2D;
  private last = '';

  constructor(vp: VehicleParams, b: BodySurface) {
    const ox = b.xF - vp.body.cgToFront, oy = vp.body.cgHeight, S = b.s;
    const xc = S.cowl * b.L, xe = xc - 1.32, ze = b.H * (vp.bodyStyle === 'suv' ? 0.8 : 0.775), ye = 0.36;
    const V = (x: number, y: number, z: number) => new THREE.Vector3(x - ox, z - oy, -y);
    this.eye = V(xe, ye, ze);
    const soft = new THREE.MeshStandardMaterial({ color: 0x33363b, roughness: 0.9 }), liner = new THREE.MeshStandardMaterial({ color: 0x8b8d90, roughness: 1, emissive: 0x3a3b3d }), trim = new THREE.MeshStandardMaterial({ color: 0x4a4e55, roughness: 0.6 }), metal = new THREE.MeshStandardMaterial({ color: 0x9fa4ab, roughness: 0.35, metalness: 0.9 });
    const add = (g: THREE.BufferGeometry, m: THREE.Material, p: THREE.Object3D = this.group) => { const o = new THREE.Mesh(g, m); p.add(o); return o; };
    const zd = b.zBelt(xc - 0.4) + 0.005, hw = b.W / 2 - 0.13;
    // 仪表台：侧视轮廓横向拉伸
    const s = new THREE.Shape();
    s.moveTo(0.05, zd - 0.03); s.lineTo(-0.5, zd + 0.012); s.quadraticCurveTo(-0.62, zd + 0.01, -0.64, zd - 0.06); s.lineTo(-0.6, zd - 0.16); s.lineTo(-0.7, zd - 0.2); s.lineTo(-0.68, zd - 0.42); s.lineTo(0.05, zd - 0.42);
    const dg = new THREE.ExtrudeGeometry(s, { depth: hw * 2, bevelEnabled: false, curveSegments: 10 }); dg.translate(xc - ox, -oy, -hw);
    add(dg, soft);
    const strip = add(new THREE.BoxGeometry(0.012, 0.012, hw * 1.96), metal); strip.position.copy(V(xc - 0.645, 0, zd - 0.1));
    // 仪表罩与屏幕
    const hood = add(new THREE.BoxGeometry(0.2, 0.02, 0.4), soft); hood.position.copy(V(xc - 0.56, ye, zd + 0.075)); hood.rotation.z = -0.08;
    const c = document.createElement('canvas'); c.width = 512; c.height = 176; this.g2 = c.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(c); this.tex.colorSpace = THREE.SRGBColorSpace;
    const scr = add(new THREE.PlaneGeometry(0.33, 0.113), new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false })); scr.rotation.y = -Math.PI / 2; scr.rotation.order = 'YXZ'; scr.rotation.x = -0.2; scr.position.copy(V(xc - 0.6, ye, zd + 0.012));
    // 中控屏
    const cs = add(new THREE.BoxGeometry(0.014, 0.17, 0.29), new THREE.MeshPhysicalMaterial({ color: 0x05070a, roughness: 0.1, clearcoat: 1, emissive: 0x0a2a4a, emissiveIntensity: 0.5 })); cs.position.copy(V(xc - 0.66, -0.02, zd + 0.0)); cs.rotation.z = 0.12;
    for (const y of [0.72, -0.72, 0.24, -0.24]) { const v = add(new THREE.BoxGeometry(0.02, 0.07, 0.15), trim); v.position.copy(V(xc - 0.645, y, zd - 0.055)); }
    // 方向盘
    const R = 0.182;
    add(new THREE.TorusGeometry(R, 0.0155, 14, 56), soft, this.wheel);
    const hub = add(new THREE.CylinderGeometry(0.058, 0.066, 0.04, 28), trim, this.wheel); hub.rotation.x = Math.PI / 2;
    for (const a of [0, Math.PI, -Math.PI / 2]) { const sp = add(new THREE.BoxGeometry(R - 0.05, 0.034, 0.014), trim, this.wheel); sp.position.set(Math.cos(a) * (R / 2 + 0.03), Math.sin(a) * (R / 2 + 0.03), 0); sp.rotation.z = a; }
    const mark = add(new THREE.BoxGeometry(0.03, 0.034, 0.034), new THREE.MeshStandardMaterial({ color: 0x0071e3, roughness: 0.5 }), this.wheel); mark.position.set(0, R, 0);
    const col = new THREE.Group(); col.add(this.wheel); col.position.copy(V(xe + 0.5, ye, ze - 0.335)); col.rotation.order = 'YXZ'; col.rotation.y = -Math.PI / 2; col.rotation.x = -0.42;
    this.group.add(col);
    // A 柱、车顶横梁、后视镜、门板上沿
    const xh = S.header * b.L, zh = b.zRail(xh) + 0.0;
    for (const sg of [1, -1]) {
      const base = V(xc - 0.18, sg * (b.W / 2 - 0.15), b.zBelt(xc - 0.18)), top = V(xh - 0.03, sg * (b.W / 2 - 0.17 - S.tumble * (zh - b.zBelt(xh))), zh);
      const d = top.clone().sub(base), p = add(new THREE.CylinderGeometry(0.03, 0.038, d.length(), 10), soft); p.position.copy(base).addScaledVector(d, 0.5); p.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()); p.scale.x = 1.35;
      const rail = add(new THREE.BoxGeometry(1.5, 0.05, 0.05), soft); rail.position.copy(top).add(new THREE.Vector3(-0.72, 0.035, 0));
      const dt = add(new THREE.BoxGeometry(1.4, 0.05, 0.09), soft); dt.position.copy(V(xe + 0.45, sg * (b.W / 2 - 0.12), b.zBelt(xe + 0.4) - 0.02));
    }
    const roof = add(new THREE.BoxGeometry(1.5, 0.03, 1.12), liner); roof.position.copy(V(xh - 0.8, 0, b.zTop(xh - 0.05) - 0.03));
    const mir = add(new THREE.BoxGeometry(0.025, 0.062, 0.25), trim); mir.position.copy(V(xh + 0.1, -0.02, b.zTop(xh + 0.1) - 0.09));
    this.group.visible = false;
    this.update(0, { speed: 0, rpm: 0, gear: 'P', redline: 6500 });
  }

  update(steerDeg: number, d: DashData) {
    this.wheel.rotation.z = (steerDeg * Math.PI) / 180;
    const key = `${Math.round(d.speed)}|${Math.round(d.rpm / 60)}|${d.gear}`;
    if (key === this.last) return;
    this.last = key;
    const g = this.g2; g.fillStyle = '#05070b'; g.fillRect(0, 0, 512, 176);
    const f = Math.min(1, d.rpm / d.redline);
    g.fillStyle = '#1b2230'; g.fillRect(28, 138, 456, 12);
    g.fillStyle = f > 0.9 ? '#ff453a' : '#0a84ff'; g.fillRect(28, 138, 456 * f, 12);
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = '600 92px "Segoe UI", Arial'; g.fillText(String(Math.round(Math.abs(d.speed))), 256, 98);
    g.font = '500 20px "Segoe UI", Arial'; g.fillStyle = '#8e97a5'; g.fillText('km/h', 256, 124);
    g.font = '600 52px "Segoe UI", Arial'; g.fillStyle = '#fff'; g.fillText(d.gear, 84, 88);
    g.font = '500 24px "Segoe UI", Arial'; g.fillStyle = '#c4ccd8'; g.fillText(`${Math.round(d.rpm / 50) * 50}`, 428, 80); g.font = '500 16px "Segoe UI", Arial'; g.fillStyle = '#8e97a5'; g.fillText('rpm', 428, 102);
    this.tex.needsUpdate = true;
  }

  dispose() { this.group.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material | undefined)?.dispose?.(); }); this.tex.dispose(); }
}
