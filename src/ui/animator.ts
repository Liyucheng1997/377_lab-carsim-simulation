// 三维视图：场景、车辆、动态效果与相机
import * as THREE from 'three';
import type { SceneDesc, SimResult } from '../core/types';
import type { VehicleParams } from '../core/params';
import { Road } from '../core/road';
import { CarRig, type CarFrame } from './carModel';
import { Cockpit, type DashData } from './car/cockpit';
import { DAY, Environment, NIGHT } from './world/environment';
import { buildScene, disposeTree } from './world/track';
import { SkidMarks, Smoke, Trail, skidIntensity, wheelGeometry } from './world/effects';

export type CameraMode = 'chase' | 'orbit' | 'wheel' | 'driver' | 'side' | 'front' | 'top' | 'tv';

export const CAMERA_MODES: { id: CameraMode; label: string; hint: string }[] = [
  { id: 'chase', label: '跟随', hint: '随车头方向跟随，可拖拽旋转、滚轮缩放' },
  { id: 'orbit', label: '自由', hint: '方位固定，不随车头转动' },
  { id: 'driver', label: '驾驶舱', hint: '驾驶员视角' },
  { id: 'wheel', label: '车轮', hint: '前轮特写，观察转角、轮跳与滑移' },
  { id: 'side', label: '侧视', hint: '观察俯仰与悬架' },
  { id: 'front', label: '前视', hint: '观察侧倾' },
  { id: 'top', label: '俯视', hint: '观察轨迹与侧偏' },
  { id: 'tv', label: '场边', hint: '赛道旁固定机位' },
];
/** 各模式的默认球坐标：方位角（相对车头或世界）、俯角、距离、视野 */
const PRESET: Record<string, { az: number; el: number; d: number; fov: number; h: number }> = {
  chase: { az: Math.PI, el: 0.2, d: 7.8, fov: 46, h: 0.42 },
  orbit: { az: Math.PI * 0.2, el: 0.2, d: 8.2, fov: 38, h: 0.45 },
  side: { az: -Math.PI / 2, el: 0.05, d: 10.5, fov: 30, h: 0.7 },
  front: { az: 0, el: 0.07, d: 9, fov: 30, h: 0.7 },
  top: { az: Math.PI, el: 1.5, d: 34, fov: 42, h: 0 },
};
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class Animator {
  readonly el: HTMLDivElement;
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(48, 1, 0.08, 9000);
  private env: Environment;
  private world: THREE.Group | null = null;
  private cars: { id: string; rig: CarRig; cockpit?: Cockpit }[] = [];
  private skid = new SkidMarks();
  private smoke = new Smoke();
  private trail = new Trail();
  private road: Road | null = null;
  private lastScene: SceneDesc | null = null;
  private mode: CameraMode = 'chase';
  private view = { ...PRESET.chase };
  private heading = 0;
  private snap = true; // 下一帧直接就位，不做平滑
  private target = new THREE.Vector3();
  private lastFrame: CarFrame | null = null;
  private tv = new THREE.Vector3(); private tvOk = false;
  private running = false;
  private hot = 60; // 剩余需渲染的帧数
  private lastT = 0;
  private slow = 0;
  private dpr = Math.min(2, window.devicePixelRatio);
  active = true;
  private forces = false;
  private xray_ = false;
  private trailOn = true;

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'animator';
    parent.appendChild(this.el);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.el.appendChild(this.renderer.domElement);
    this.env = new Environment(this.scene, this.renderer);
    this.applyMood();
    this.scene.add(this.skid.mesh, this.smoke.points, this.trail.mesh);
    window.addEventListener('vdlab-theme', () => { this.applyMood(); this.setScene(this.lastScene); });
    new ResizeObserver(() => this.resize()).observe(this.el);
    this.resize();
    this.bindPointer();
  }

  private get night() { return document.documentElement.dataset.theme === 'dark'; }
  private applyMood() {
    this.env.apply(this.night ? NIGHT : DAY);
    this.smoke.setColor(this.night ? 0x6d7480 : 0xe4e7eb);
    for (const c of this.cars) c.rig.body.setHeadlights(this.night);
    this.invalidate();
  }

  invalidate(n = 40) { this.hot = Math.max(this.hot, n); }

  start() {
    if (this.running) return;
    this.running = true;
    const loop = (ts: number) => {
      if (!this.running) return;
      requestAnimationFrame(loop);
      if (!this.active) { this.lastT = 0; return; }
      const dt = this.lastT ? Math.min(0.1, (ts - this.lastT) / 1000) : 0.016;
      this.lastT = ts;
      if (this.smoke.active) { this.smoke.update(dt); this.invalidate(2); }
      if (this.hot <= 0) return;
      this.hot--;
      this.placeCamera(dt);
      this.renderer.render(this.scene, this.camera);
      // 连续掉帧时逐级降低像素比
      if (dt > 0.034) this.slow++; else this.slow = Math.max(0, this.slow - 0.5);
      if (this.slow > 45 && this.dpr > 1) { this.dpr = Math.max(1, this.dpr - 0.5); this.renderer.setPixelRatio(this.dpr); this.resize(); this.slow = 0; }
    };
    requestAnimationFrame(loop);
  }

  /** 立即渲染一帧（截图、测试用） */
  renderNow() { this.placeCamera(0.016); this.renderer.render(this.scene, this.camera); }
  screenshot(): string { this.renderNow(); return this.renderer.domElement.toDataURL('image/png'); }

  resize() {
    const r = this.el.getBoundingClientRect();
    const w = Math.max(10, r.width), h = Math.max(10, r.height);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + 'px';
    this.renderer.domElement.style.height = h + 'px';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.smoke.setHeight(h * this.dpr * 0.9);
    this.invalidate();
  }

  // ---------------------------------------------------------------- 相机交互
  private bindPointer() {
    const c = this.renderer.domElement;
    c.style.touchAction = 'none';
    const pts = new Map<number, { x: number; y: number }>();
    let pinch = 0;
    c.addEventListener('pointerdown', (e) => { pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); c.setPointerCapture(e.pointerId); c.classList.add('grab'); });
    const up = (e: PointerEvent) => { pts.delete(e.pointerId); pinch = 0; if (!pts.size) c.classList.remove('grab'); };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId); if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
      if (this.mode === 'tv') return;
      if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (pinch) this.zoom(pinch / d); pinch = d; return; }
      if (e.shiftKey || e.buttons === 4 || e.buttons === 2) this.view.h = Math.max(-0.2, Math.min(6, this.view.h + dy * 0.0016 * this.view.d));
      else {
        this.view.az -= dx * 0.0062;
        this.view.el = Math.max(this.mode === 'driver' || this.mode === 'wheel' ? -0.5 : 0.015, Math.min(1.55, this.view.el + dy * 0.0052));
      }
      this.invalidate();
    });
    c.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.0011)); }, { passive: false });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('dblclick', () => this.setCameraMode(this.mode));
  }
  private zoom(k: number) {
    if (this.mode === 'driver' || this.mode === 'tv') this.view.fov = Math.max(18, Math.min(95, this.view.fov * k));
    else this.view.d = Math.max(2.6, Math.min(260, this.view.d * k));
    this.invalidate();
  }

  setCameraMode(m: CameraMode) {
    this.mode = m;
    this.view = m === 'driver' ? { az: 0, el: 0, d: 1, fov: 64, h: 0 } : m === 'wheel' ? { az: 0.95, el: 0.12, d: 1.9, fov: 46, h: 0 } : m === 'tv' ? { az: 0, el: 0, d: 1, fov: 1, h: 0.6 } : { ...PRESET[m] };
    if (m === 'tv') this.view.fov = 40;
    this.snap = true; this.tvOk = false;
    for (const c of this.cars) if (c.cockpit) c.cockpit.group.visible = m === 'driver';
    if (m === 'driver') this.ensureCockpit();
    this.invalidate();
    this.el.dispatchEvent(new CustomEvent('cameramode', { detail: m }));
  }
  get cameraMode() { return this.mode; }
  setView(v: Partial<{ az: number; el: number; d: number; fov: number; h: number }>) { Object.assign(this.view, v); this.invalidate(); }

  private ensureCockpit() {
    const c = this.cars[0];
    if (!c || c.cockpit) return;
    c.cockpit = new Cockpit(c.rig.vp, c.rig.body.surface);
    c.rig.bodyG.add(c.cockpit.group);
    c.cockpit.group.visible = this.mode === 'driver';
  }

  private placeCamera(dt: number) {
    const f = this.lastFrame; if (!f) { this.camera.position.set(-8, 3, 6); this.camera.lookAt(0, 0.5, 0); return; }
    const cam = this.camera, v = this.view;
    const rig = this.cars[0]?.rig;
    const hc = rig ? rig.vp.body.cgHeight : 0.5;
    const goal = new THREE.Vector3(f.X, f.Z - hc, -f.Y);
    const jump = this.snap || goal.distanceTo(this.target) > 25;
    this.target.copy(goal);
    const dy = wrap(f.yaw - this.heading);
    this.heading += jump ? dy : dy * (1 - Math.exp(-dt / 0.16));
    this.snap = false;
    let fov = v.fov;
    cam.up.set(0, 1, 0);
    if (this.mode === 'driver' && this.cars[0]?.cockpit && rig) {
      rig.root.updateMatrixWorld(true);
      const eye = this.cars[0].cockpit.eye.clone(), dir = new THREE.Vector3(Math.cos(v.el) * Math.cos(v.az), -Math.sin(v.el + 0.045), -Math.cos(v.el) * Math.sin(v.az));
      cam.position.copy(rig.bodyG.localToWorld(eye.clone()));
      const look = rig.bodyG.localToWorld(eye.add(dir.multiplyScalar(10)));
      cam.up.set(0, 1, 0).applyQuaternion(rig.bodyG.quaternion);
      cam.lookAt(look);
    } else if (this.mode === 'wheel' && rig) {
      rig.root.updateMatrixWorld(true);
      const w = rig.wheels[0].hub.getWorldPosition(new THREE.Vector3());
      const a = f.yaw + v.az;
      cam.position.set(w.x + Math.cos(a) * Math.cos(v.el) * v.d, w.y + Math.sin(v.el) * v.d, w.z - Math.sin(a) * Math.cos(v.el) * v.d);
      cam.position.y = Math.max(cam.position.y, f.zRoad[0] + 0.12);
      cam.lookAt(w);
    } else if (this.mode === 'tv') {
      const d = this.tv.distanceTo(goal);
      if (!this.tvOk || d > 75) this.pickTv(f);
      cam.position.copy(this.tv);
      cam.lookAt(goal.x, goal.y + 0.6, goal.z);
      fov = Math.max(7, Math.min(50, (2 * Math.atan(4.2 / Math.max(6, this.tv.distanceTo(goal))) * 180) / Math.PI)) * (v.fov / 40);
    } else {
      const base = this.mode === 'orbit' ? 0 : this.heading;
      const a = base + v.az, ce = Math.cos(v.el);
      const ahead = this.mode === 'chase' ? 1.2 : 0;
      const tx = goal.x + Math.cos(this.heading) * ahead, tz = goal.z - Math.sin(this.heading) * ahead, ty = goal.y + v.h;
      cam.position.set(tx + Math.cos(a) * ce * v.d, ty + Math.sin(v.el) * v.d, tz - Math.sin(a) * ce * v.d);
      if (this.road && !this.road.flat) cam.position.y = Math.max(cam.position.y, this.road.height(cam.position.x, -cam.position.z) + 0.3);
      cam.position.y = Math.max(cam.position.y, goal.y + 0.18);
      if (v.el > 1.35) cam.up.set(-Math.cos(a), 0, Math.sin(a));
      cam.lookAt(tx, ty, tz);
    }
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = fov; cam.updateProjectionMatrix(); }
    this.env.follow(goal, cam.position);
  }

  private pickTv(f: CarFrame) {
    // 沿行进方向前方约 45 m、道路外侧设机位
    const c = Math.cos(f.yaw), s = Math.sin(f.yaw), p = this.lastScene?.path;
    let x = f.X + c * 45, y = f.Y + s * 45, h = f.yaw;
    if (p && p.x.length > 3) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i < p.x.length; i++) { const d = (p.x[i] - x) ** 2 + (p.y[i] - y) ** 2; if (d < bd) { bd = d; bi = i; } }
      const j = Math.min(p.x.length - 1, bi + 1), k = Math.max(0, j - 1);
      x = p.x[bi]; y = p.y[bi]; h = Math.atan2(p.y[j] - p.y[k], p.x[j] - p.x[k]);
    }
    const off = (this.lastScene?.ribbonWidth ?? 8) / 2 + 5.5;
    x += Math.sin(h) * off; y -= Math.cos(h) * off;
    this.tv.set(x, (this.road ? this.road.height(x, y) : 0) + 1.9, -y);
    this.tvOk = true;
  }

  // ---------------------------------------------------------------- 场景与车辆
  setScene(desc: SceneDesc | null) {
    if (this.world) { this.scene.remove(this.world); disposeTree(this.world); this.world = null; }
    this.lastScene = desc;
    this.tvOk = false;
    if (!desc) { this.road = null; return; }
    this.road = new Road(desc.road);
    this.world = buildScene(desc, this.road, this.env.mood).group;
    this.scene.add(this.world);
    this.snap = true;
    this.invalidate();
  }

  /** 设置车辆（第一辆为主车，其余为半透明对比车） */
  setVehicles(list: { id: string; vp: VehicleParams; ghost?: boolean; color?: string }[]) {
    const old = this.cars;
    this.cars = list.map((c) => {
      const k = old.findIndex((o) => o.id === c.id);
      if (k >= 0) return old.splice(k, 1)[0];
      const rig = new CarRig(c.vp, { ghost: c.ghost, color: c.color, aniso: this.renderer.capabilities.getMaxAnisotropy() });
      rig.body.setHeadlights(this.night);
      this.scene.add(rig.root);
      return { id: c.id, rig };
    });
    for (const o of old) { this.scene.remove(o.rig.root); o.cockpit?.dispose(); o.rig.dispose(); }
    this.cars[0]?.rig.setXray(this.xray_);
    if (this.mode === 'driver') this.ensureCockpit();
    this.invalidate();
  }

  set showForces(v: boolean) { this.forces = v; this.invalidate(); }
  get showForces() { return this.forces; }
  set xray(v: boolean) { this.xray_ = v; this.cars[0]?.rig.setXray(v); if (this.lastFrame) this.setFrames([this.lastFrame]); this.invalidate(); }
  get xray() { return this.xray_; }
  set showTrail(v: boolean) { this.trailOn = v; this.trail.mesh.visible = v; this.invalidate(); }
  get showTrail() { return this.trailOn; }

  /** 载入整段结果：预生成轨迹与胎痕 */
  setRun(r: SimResult | null) {
    this.smoke.clear();
    if (!r) { this.trail.clear(); this.skid.clear(); this.invalidate(); return; }
    this.trail.fromRun(r); this.skid.fromRun(r);
    this.invalidate();
  }
  setRunIndex(k: number) { this.skid.setIndex(k); }
  clearTrail() { this.trail.clear(); this.skid.clear(); this.smoke.clear(); }

  /**
   * @param playDt 本帧推进的仿真时间；为 0 表示静止或拖动，不产生烟雾
   * @param live   实时驾驶：胎痕与轨迹随帧追加
   */
  setFrames(frames: CarFrame[], opts: { playDt?: number; live?: boolean; dash?: DashData & { steer: number }; accel?: number } = {}) {
    frames.forEach((f, i) => {
      const c = this.cars[i]; if (!c) return;
      c.rig.showForces = this.forces && i === 0;
      c.rig.setFrame(f);
    });
    const f = frames[0];
    if (f && this.cars[0]) {
      this.lastFrame = f;
      if (opts.dash) this.cars[0].cockpit?.update(opts.dash.steer, opts.dash);
      if (opts.playDt || opts.live) {
        const wg = wheelGeometry(this.cars[0].rig.vp), c = Math.cos(f.yaw), s = Math.sin(f.yaw);
        for (let i = 0; i < 4; i++) {
          const x = f.X + c * wg.x[i] - s * wg.y[i], y = f.Y + s * wg.x[i] + c * wg.y[i], a = f.slip[i];
          if (opts.live) this.skid.add(i, x, y, f.zRoad[i], f.yaw, wg.w[i], a);
          this.smoke.emit(i, x, y, f.zRoad[i], a, opts.playDt ?? 0.016);
        }
        if (opts.live) this.trail.push(f.X, f.Y, (f.zRoad[2] + f.zRoad[3]) / 2, f.yaw, opts.accel ?? 0);
      }
    }
    this.invalidate();
  }

  dispose() { this.running = false; this.renderer.dispose(); }
}
export { skidIntensity };
