// 实时驾驶（驾驶员在环）：键盘 / 手柄 / 方向盘，圈速计时，数据记录
import type { SimResult, SceneDesc } from '../core/types';
import type { RoadDef } from '../core/road';
import { Road } from '../core/road';
import { Vehicle, SIM_DT, type DriverInput } from '../core/vehicle';
import { cloneVehicle, type VehicleParams } from '../core/params';
import { CHANNELS, type DriverContext } from '../core/channels';
import { TRACKS, trackPath, surfaceOf } from '../core/tracks';
import { Path, type PathPoint } from '../core/path';
import { clamp, lerp, GRAVITY, RAD } from '../core/math';
import { maxIn, maxAbsIn } from '../core/analysis';
import { h, clear, toast, secHead } from './dom';
import { Animator, CAMERA_MODES } from './animator';
import { Hud, gearText } from './hud';
import { Plot } from './plot';
import { icon } from './icons';
import { frameFromVehicle } from './frames';
import { EngineSound } from './sound';
import type { VehicleStore } from './store';

interface RtScene {
  id: string; name: string; desc: string;
  road: RoadDef; path?: Path; ribbon?: number;
  cones?: { x: number; y: number }[];
  start: { x: number; y: number; yaw: number };
}

function circlePath(R: number, cx: number, cy: number): Path {
  const pts: PathPoint[] = [];
  for (let i = 0; i < 360; i++) { const a = -Math.PI / 2 + (i / 360) * 2 * Math.PI; pts.push({ x: cx + R * Math.cos(a), y: cy + R + R * Math.sin(a) }); }
  return new Path(pts, true);
}

function buildScenes(): RtScene[] {
  const cones: { x: number; y: number }[] = [];
  for (let i = 0; i < 10; i++) cones.push({ x: 80 + i * 18, y: 0 });
  for (let i = 0; i < 6; i++) cones.push({ x: 80 + i * 6, y: 40 }, { x: 80 + i * 6, y: 43 });
  for (let i = 0; i < 24; i++) { const a = (i / 24) * 6.283; cones.push({ x: 160 + 18 * Math.cos(a), y: -60 + 18 * Math.sin(a) }); }
  const tracks = TRACKS.map((t): RtScene => {
    const p = trackPath(t.id), q = p.pointAt(p.length - 25);
    return { id: 'track-' + t.id, name: t.name, desc: t.id === 'hill' ? '起伏约 26 m 的山路，弯道带超高；坡道、压缩与腾空都由三维路面驱动。' : '闭合平面赛道，适合练走线与刹车点。', road: { mu: 1, surface: surfaceOf(p, t.width / 2 + 1) }, path: p, ribbon: t.width, start: { x: q.x, y: q.y, yaw: q.heading } };
  });
  return [
    ...tracks.reverse(),
    { id: 'pad', name: '动态广场（干沥青）', desc: '开阔场地，前方蛇行桩，左侧窄门，右侧定圆。', road: { mu: 1 }, cones, start: { x: 0, y: 0, yaw: 0 } },
    { id: 'snow', name: '冰雪圆环（μ = 0.3）', desc: '半径 30 m 定圆，体验低附着与漂移；可关掉 ESC 对比。', road: { mu: 0.3 }, path: circlePath(30, 40, 0), ribbon: 8, start: { x: 0, y: 0, yaw: 0 } },
    { id: 'split', name: '对开路面', desc: '50 m 后左侧 μ = 0.2、右侧 μ = 1.0，体验 ABS 与制动跑偏。', road: { mu: 1, muPatches: [{ x0: 50, x1: 1500, y0: 0, y1: 50, mu: 0.2 }] }, path: Path.fromFunction(-50, 1500, () => 0, 2), ribbon: 8, start: { x: 0, y: -0.2, yaw: 0 } },
    { id: 'rough', name: '颠簸路（ISO 8608 D 级）', desc: '1 km 随机不平路面，配合底盘透视观察悬架工作。', road: { mu: 1, random: { cls: 'D', x0: 30, x1: 1030, seed: 7 } }, path: Path.fromFunction(-50, 1100, () => 0, 2), ribbon: 8, start: { x: 0, y: 0, yaw: 0 } },
  ];
}
const fmtLap = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`;

export class Realtime {
  readonly el: HTMLDivElement;
  readonly animator: Animator;
  private hud: Hud;
  private scenes = buildScenes();
  private scene: RtScene;
  veh!: Vehicle;
  private vp!: VehicleParams;
  private keys = new Set<string>();
  private steer = 0; private throttle = 0; private brake = 0; private handbrake = 0;
  private reverse = false;
  private acc = 0; private last = 0;
  private visible = false; private paused = false;
  private recording = false;
  private rec: { t: number[]; ch: number[][] } | null = null;
  private recT0 = 0;
  private strip: { plot: Plot; key: string; label: string; data: number[] }[] = [];
  private stripT: number[] = [];
  private stripTimer = 0; private trailTimer = 0;
  private sound = new EngineSound();
  private pathIdx = -1; private lapT0 = NaN; private lastS = 0; private best = Infinity; private lastLap = NaN; private offTrack = false;
  private sens = 1;
  private vehSel!: HTMLSelectElement; private recBtn!: HTMLButtonElement; private ctrlBox!: HTMLDivElement; private padInfo!: HTMLDivElement; private lapBox!: HTMLDivElement; private pauseMsg!: HTMLDivElement; private sceneDescEl!: HTMLDivElement;
  onSaveRun: ((r: SimResult) => void) | null = null;

  constructor(private store: VehicleStore) {
    this.scene = this.scenes[0];
    const box = h('div', { class: 'anim-box rt' });
    this.animator = new Animator(box);
    this.animator.active = false;
    this.hud = new Hud(box);
    const camBar = h('div', { class: 'cam-bar seg' }), btn: Record<string, HTMLButtonElement> = {};
    for (const m of CAMERA_MODES) { const b = h('button', { class: m.id === 'chase' ? 'active' : '', title: m.hint, onclick: () => { this.animator.setCameraMode(m.id); b.blur(); } }, m.label); btn[m.id] = b; camBar.appendChild(b); }
    this.animator.el.addEventListener('cameramode', (e) => { for (const [k, b] of Object.entries(btn)) b.classList.toggle('active', k === (e as CustomEvent).detail); });
    const tool = (ic: string, title: string, f: () => boolean, on = false) => { const b = h('button', { class: 'tool-btn' + (on ? ' active' : ''), title, onclick: () => { b.classList.toggle('active', f()); b.blur(); } }, icon(ic, 17)); return b; };
    const snd = tool('sound', '音效（M）', () => { this.sound.on = !this.sound.on; if (this.sound.on) this.startSound(); else this.sound.stop(); snd.replaceChildren(icon(this.sound.on ? 'sound' : 'mute', 17)); return this.sound.on; }, true);
    snd.id = 'rt-sound';
    box.append(camBar, h('div', { class: 'tool-bar' },
      tool('layers', '透视底盘', () => (this.animator.xray = !this.animator.xray)), tool('force', '轮胎力矢量', () => (this.animator.showForces = !this.animator.showForces)),
      tool('route', '行驶轨迹', () => (this.animator.showTrail = !this.animator.showTrail), true), snd,
      tool('expand', '全屏', () => { if (document.fullscreenElement) document.exitFullscreen(); else box.requestFullscreen?.(); return false; })));
    this.lapBox = h('div', { class: 'lap-box' });
    this.pauseMsg = h('div', { class: 'pause-msg' }, '已暂停，按 P 继续');
    box.append(this.lapBox, this.pauseMsg);

    this.vehSel = h('select', { class: 'veh-select', onchange: (e: Event) => { this.store.select((e.target as HTMLSelectElement).value); (e.target as HTMLElement).blur(); } });
    const sceneSel = h('select', { onchange: (e: Event) => { this.scene = this.scenes.find((s) => s.id === (e.target as HTMLSelectElement).value)!; this.best = Infinity; this.lastLap = NaN; this.resetVehicle(true); (e.target as HTMLElement).blur(); } }, this.scenes.map((s) => h('option', { value: s.id }, s.name)));
    this.sceneDescEl = h('div', { class: 'hint' });
    this.ctrlBox = h('div', { class: 'ctrl-box' });
    this.recBtn = h('button', { class: 'btn btn-primary', onclick: () => { this.toggleRecord(); this.recBtn.blur(); } }, '开始记录');
    this.padInfo = h('div', { class: 'hint', style: { marginTop: '0' } }, '未检测到手柄 / 方向盘，连接后按任意键激活');
    const stripBox = h('div', { class: 'rt-strip' });
    const sens = h('input', { type: 'range', min: 0.5, max: 1.6, step: 0.05, value: 1, oninput: (e: Event) => { this.sens = parseFloat((e.target as HTMLInputElement).value); }, onchange: (e: Event) => (e.target as HTMLElement).blur() });
    const K = (...k: string[]) => k.map((x) => h('kbd', null, x));
    const right = h('aside', { class: 'panel right rt-panel' },
      h('div', { class: 'card' }, secHead('Vehicle', '车辆'), this.vehSel),
      h('div', { class: 'card' }, secHead('Scene', '场景'), sceneSel, this.sceneDescEl),
      h('div', { class: 'card' }, secHead('Controls', '主动安全系统'), this.ctrlBox),
      h('div', { class: 'card' }, secHead('Input', '操作'), h('div', { class: 'keys' },
        h('div', null, K('W', 'S'), '油门 / 制动'), h('div', null, K('A', 'D'), '转向'), h('div', null, K('空格'), '手刹'), h('div', null, K('Q'), '前进 / 倒档'),
        h('div', null, K('R'), '回到路面'), h('div', null, K('C'), '切换视角'), h('div', null, K('P'), '暂停'), h('div', null, K('M'), '音效')),
        h('div', { class: 'p-row', style: { margin: '10px 0' } }, h('div', { class: 'p-label' }, h('label', null, '键盘转向灵敏度')), sens), this.padInfo),
      h('div', { class: 'card' }, secHead('Record', '数据记录'), h('div', { class: 'btn-row' }, this.recBtn, h('button', { class: 'btn', onclick: (e: Event) => { this.resetVehicle(false); (e.target as HTMLElement).blur(); } }, '回到起点')), h('div', { class: 'hint' }, '记录会存成一条仿真结果，可在「试验仿真」回放、绘图、导出。')),
      h('div', { class: 'card grow' }, secHead('Live', '最近 15 秒'), stripBox));
    for (const [key, label] of [['Vx', '车速 km/h'], ['Ay', '侧向加速度 g'], ['SteerTorque', '方向盘力矩 N·m'], ['Beta', '质心侧偏角 °']] as const) { const b = h('div', { class: 'strip-item' }); stripBox.appendChild(b); this.strip.push({ plot: new Plot(b), key, label, data: [] }); }
    this.el = h('div', { class: 'view realtime' }, h('main', { class: 'center' }, box), right);

    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => this.keys.clear());
    window.addEventListener('gamepadconnected', (e) => { this.padInfo.textContent = `已连接：${(e as GamepadEvent).gamepad.id}。左摇杆 / 方向盘转向，RT 油门，LT 制动，A 手刹，Y 倒档`; });
    store.onChange(() => { this.renderVehSel(); if (this.store.selected !== this.vp && this.visible) this.resetVehicle(false); });
    this.renderVehSel();
    this.resetVehicle(true);
    this.animator.start();
    requestAnimationFrame((t) => this.loop(t));
  }

  setVisible(v: boolean) {
    this.visible = v;
    this.animator.active = v;
    if (v) { this.animator.resize(); if (this.store.selected !== this.vp) this.resetVehicle(false); this.last = 0; this.startSound(); }
    else { this.keys.clear(); this.sound.stop(); }
  }
  private startSound() { const p = this.veh.p.powertrain; this.sound.start(p.transmission === 'EV', this.veh.p.bodyStyle === 'coupe' ? 6 : 4); }
  private renderVehSel() { clear(this.vehSel); for (const v of this.store.list) this.vehSel.appendChild(h('option', { value: v.id, selected: v.id === this.store.selectedId }, v.name)); }

  private renderControls() {
    clear(this.ctrlBox);
    const c = this.veh.p.controls;
    for (const [k, label] of [['abs', 'ABS 防抱死'], ['esc', 'ESC 车身稳定'], ['tcs', 'TCS 牵引力控制']] as const)
      this.ctrlBox.appendChild(h('label', { class: 'switch-row' }, label, h('span', { class: 'switch' }, h('input', { type: 'checkbox', checked: c[k], onchange: (e: Event) => { c[k] = (e.target as HTMLInputElement).checked; (e.target as HTMLElement).blur(); } }), h('span', { class: 'slider' }))));
  }

  private sceneDesc(): SceneDesc {
    const s = this.scene, p = s.path;
    return { road: s.road, path: p ? { x: Array.from(p.xs), y: Array.from(p.ys), z: p.zs ? Array.from(p.zs) : undefined, bank: p.banks ? Array.from(p.banks) : undefined, closed: p.closed } : undefined, ribbonWidth: s.ribbon, cones: s.cones };
  }

  private resetVehicle(rebuild: boolean, at?: { x: number; y: number; yaw: number }) {
    const keep = this.veh && this.vp === this.store.selected ? this.veh.p.controls : null;
    this.vp = this.store.selected;
    const vp = cloneVehicle(this.vp);
    if (keep) vp.controls = { ...keep };
    this.veh = new Vehicle(vp, new Road(this.scene.road));
    const st = at ?? this.scene.start;
    this.veh.reset(0, st.x, st.y, st.yaw);
    this.steer = this.throttle = this.brake = 0; this.reverse = false;
    this.pathIdx = -1; this.lapT0 = NaN; this.offTrack = false;
    if (rebuild) { this.animator.setScene(this.sceneDesc()); this.sceneDescEl.textContent = this.scene.desc; }
    this.animator.setVehicles([{ id: 'rt-' + vp.id + JSON.stringify(this.vp).length, vp }]);
    if (!at) this.animator.clearTrail();
    this.animator.setFrames([frameFromVehicle(this.veh)]);
    this.renderControls(); this.renderLap(0);
    if (this.recording) this.stopRecord(false);
    for (const s of this.strip) s.data = [];
    this.stripT = [];
    if (this.visible) this.startSound();
  }
  /** 回到最近的路面位置 */
  private recover() {
    const p = this.scene.path;
    if (!p) { this.resetVehicle(false); return; }
    const q = p.project(this.veh.X, this.veh.Y), a = p.pointAt(q.s);
    this.resetVehicle(false, { x: a.x, y: a.y, yaw: a.heading });
  }

  private onKey(e: KeyboardEvent, down: boolean) {
    if (!this.visible || document.querySelector('.modal-mask')) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'SELECT' || tag === 'TEXTAREA' || (tag === 'INPUT' && (e.target as HTMLInputElement).type === 'text')) return;
    const k = e.key.toLowerCase();
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
    if (down && !e.repeat && !e.ctrlKey) {
      if (k === 'r') this.recover();
      if (k === 'c') { const ids = CAMERA_MODES.map((m) => m.id); this.animator.setCameraMode(ids[(ids.indexOf(this.animator.cameraMode) + 1) % ids.length]); }
      if (k === 'p') { this.paused = !this.paused; this.pauseMsg.classList.toggle('on', this.paused); if (this.paused) this.sound.stop(); else this.startSound(); }
      if (k === 'q') this.toggleReverse();
      if (k === 'm') (document.getElementById('rt-sound') as HTMLButtonElement).click();
    }
    if (down) this.keys.add(k); else this.keys.delete(k);
  }
  private toggleReverse() { if (Math.abs(this.veh.u) < 1) this.reverse = !this.reverse; else toast('车速降到 3 km/h 以下才能换向'); }

  private padY = false;
  private readInput(dt: number): DriverInput {
    const k = this.keys, v = this.veh, S = v.p.steering, u = Math.abs(v.u);
    // 键盘转向：按当前车速下达到约 1.1 倍附着极限所需的转角限幅，避免一按就推头
    const mu = v.muRoad[0] || 1;
    const lim = ((v.p.body.wheelbase + Math.max(v.derived.kus, 0) * u * u) * 1.15 * mu * GRAVITY) / Math.max(u * u, 9) + 0.045;
    const range = Math.min(S.maxWheelAngle * 0.95, lim * S.ratio * RAD) * this.sens;
    let target = 0;
    if (k.has('a') || k.has('arrowleft')) target += range;
    if (k.has('d') || k.has('arrowright')) target -= range;
    // 松手时回正快；按下时先快后慢，便于小修正
    const rate = target === 0 || target * this.steer < 0 ? 900 : lerp(620, 260, clamp(u / 40, 0, 1)) * this.sens;
    this.steer += clamp(target - this.steer, -rate * dt, rate * dt);
    const thr = k.has('w') || k.has('arrowup'), brk = k.has('s') || k.has('arrowdown');
    this.throttle = clamp(this.throttle + (thr ? 2.2 : -5) * dt, 0, 1);
    this.brake = clamp(this.brake + (brk ? 2.6 : -7) * dt, 0, 1);
    this.handbrake = k.has(' ') ? 1 : 0;
    for (const gp of navigator.getGamepads?.() ?? []) {
      if (!gp || !gp.connected) continue;
      const ax = gp.axes[0] ?? 0, rt = gp.buttons[7]?.value ?? 0, lt = gp.buttons[6]?.value ?? 0;
      if (Math.abs(ax) > 0.05) { const z = (Math.abs(ax) - 0.05) / 0.95; this.steer = -Math.sign(ax) * z ** 1.35 * range * 1.15; }
      if (rt > 0.02) this.throttle = rt;
      if (lt > 0.02) this.brake = lt;
      if (gp.buttons[0]?.pressed) this.handbrake = 1;
      const y = !!gp.buttons[3]?.pressed; if (y && !this.padY) this.toggleReverse(); this.padY = y;
      if (v.absActive.some((a) => a)) (gp as any).vibrationActuator?.playEffect?.('dual-rumble', { duration: 60, weakMagnitude: 0.5, strongMagnitude: 0.2 }).catch?.(() => {});
      break;
    }
    return { steer: this.steer, throttle: this.throttle, brake: this.brake, handbrake: this.handbrake, reverse: this.reverse };
  }

  private loop(ts: number) {
    requestAnimationFrame((t) => this.loop(t));
    if (!this.visible) return;
    const dt = this.last ? Math.min(0.05, (ts - this.last) / 1000) : 0;
    this.last = ts;
    if (this.paused || dt === 0) return;
    this.advance(dt);
  }

  /** 推进一帧（测试时可直接调用） */
  advance(dt: number) {
    const inp = this.readInput(dt), v = this.veh;
    this.acc += dt;
    const ctx: DriverContext = { station: this.lastS, pathError: 0, targetSpeed: NaN };
    for (let n = 0; this.acc >= SIM_DT && n < 120; n++) {
      v.step(SIM_DT, inp);
      this.acc -= SIM_DT;
      if (this.recording && this.rec && Math.round((v.t - this.recT0) / SIM_DT) % 20 === 0) { this.rec.t.push(v.t - this.recT0); CHANNELS.forEach((c, i) => this.rec!.ch[i].push(c.get(v, ctx))); }
    }
    if (!Number.isFinite(v.u)) { toast('数值发散，已回到路面', 'error'); this.resetVehicle(false); return; }
    this.trailTimer += dt;
    const live = this.trailTimer > 0.03; if (live) this.trailTimer = 0;
    const g = Math.hypot(v.ax, v.ay) / GRAVITY, gear = v.pt.reverse ? -1 : v.pt.gear;
    const f = frameFromVehicle(v);
    this.animator.setFrames([f], { playDt: dt, live, accel: g, dash: { speed: v.u * 3.6, rpm: v.pt.engineRpm, gear: v.pt.isEV && gear > 0 ? 'D' : gearText(gear), redline: v.p.powertrain.redlineRpm, steer: v.steerSW } });
    this.hud.update({ t: v.t, speed: v.u * 3.6, gear, rpm: v.pt.engineRpm, sw: v.steerSW, ax: v.ax / GRAVITY, ay: v.ay / GRAVITY, r: v.r * RAD, beta: v.beta * RAD, roll: v.phiRoad * RAD, throttle: v.throttle, brake: Math.max(v.brake, this.handbrake), abs: v.absActive.some((a) => a), esc: v.escActive, tcs: v.tcsActive });
    this.sound.update(v.pt.engineRpm, v.throttle, Math.max(...f.slip) * 1.1, Math.abs(v.u));
    this.lap();
    this.stripTimer += dt;
    if (this.stripTimer > 0.05) {
      this.stripTimer = 0;
      this.stripT.push(v.t);
      const vals: Record<string, number> = { Vx: v.u * 3.6, Ay: v.ay / GRAVITY, SteerTorque: v.steerTorque, Beta: v.beta * RAD };
      for (const s of this.strip) s.data.push(vals[s.key]);
      while (this.stripT.length && this.stripT[0] < v.t - 15) { this.stripT.shift(); for (const s of this.strip) s.data.shift(); }
      for (const s of this.strip) s.plot.setData({ series: [{ x: this.stripT, y: s.data, color: '#0071e3', label: s.label }], xLabel: '', yLabel: '', xIsTime: true });
    }
  }

  private lap() {
    const p = this.scene.path; if (!p || !this.scene.id.startsWith('track-')) return;
    const v = this.veh, q = p.project(v.X, v.Y, this.pathIdx);
    if (Math.abs(q.e) > 40) this.pathIdx = -1; else this.pathIdx = q.idx;
    this.offTrack = Math.abs(q.e) > this.scene.ribbon! / 2 + 0.6;
    if (q.s < 60 && this.lastS > p.length - 60) {
      if (Number.isFinite(this.lapT0)) { const T = v.t - this.lapT0; if (T > 20) { this.lastLap = T; if (T < this.best) { this.best = T; toast(`新的最快圈 ${fmtLap(T)}`); } } }
      this.lapT0 = v.t;
    }
    this.lastS = q.s;
    this.renderLap(q.s / p.length);
  }
  private renderLap(f: number) {
    const on = this.scene.id.startsWith('track-');
    this.lapBox.style.display = on ? '' : 'none';
    if (!on) return;
    this.lapBox.innerHTML = `<b>${Number.isFinite(this.lapT0) ? fmtLap(this.veh.t - this.lapT0) : '待过线'}</b><span>上一圈 ${Number.isFinite(this.lastLap) ? fmtLap(this.lastLap) : '-'}</span><span>最快 ${Number.isFinite(this.best) ? fmtLap(this.best) : '-'}</span><span class="${this.offTrack ? 'off' : ''}">${this.offTrack ? '驶出路面' : `赛道 ${(f * 100).toFixed(0)}%`}</span>`;
  }

  private toggleRecord() {
    if (this.recording) { this.stopRecord(true); return; }
    this.recording = true; this.recT0 = this.veh.t; this.rec = { t: [], ch: CHANNELS.map(() => []) };
    this.recBtn.textContent = '停止并保存'; this.recBtn.classList.replace('btn-primary', 'rec-on');
  }

  private stopRecord(save: boolean) {
    this.recording = false;
    this.recBtn.textContent = '开始记录'; this.recBtn.classList.replace('rec-on', 'btn-primary');
    const rec = this.rec; this.rec = null;
    if (!save || !rec) return;
    if (rec.t.length < 10) { toast('记录时间太短，未保存', 'error'); return; }
    const n = rec.t.length, ch: Record<string, Float32Array> = {};
    CHANNELS.forEach((c, i) => (ch[c.key] = Float32Array.from(rec.ch[i])));
    const t = Float32Array.from(rec.t);
    let dist = 0; for (let i = 1; i < n; i++) dist += Math.hypot(ch.X[i] - ch.X[i - 1], ch.Y[i] - ch.Y[i - 1]);
    const result: SimResult = {
      id: `rt-${Date.now().toString(36)}`, name: `#驾驶 ${this.scene.name}`, color: '#0071e3', vehicle: cloneVehicle(this.veh.p),
      procedureId: 'realtime-' + this.scene.id, procedureName: '实时驾驶 · ' + this.scene.name, params: {}, t, ch, n, dtOut: SIM_DT * 20,
      kpis: [
        { label: '记录时长', value: t[n - 1], unit: 's', decimals: 2 }, { label: '行驶距离', value: dist, unit: 'm', decimals: 1 },
        { label: '最高车速', value: maxIn(t, ch.Vx).value, unit: 'km/h', decimals: 1 }, { label: '最大侧向加速度', value: Math.abs(maxAbsIn(t, ch.Ay).value), unit: 'g', decimals: 3 },
        { label: '最大减速度', value: Math.max(0, ...Array.from(ch.Ax, (x) => -x)), unit: 'g', decimals: 3 }, { label: '最大质心侧偏角', value: Math.abs(maxAbsIn(t, ch.Beta).value), unit: 'deg', decimals: 2 },
      ],
      plots: [
        { title: '行驶轨迹', x: 'X', y: ['Y'], showPath: true, showCones: true, equalAxes: true }, { title: '车速', y: ['Vx'] }, { title: '方向盘转角', y: ['Steer_SW'] },
        { title: 'g-g 图', x: 'Ay', y: ['Ax'], equalAxes: true }, { title: '横摆角速度', y: ['AVz'] }, { title: '油门 / 制动', y: ['Throttle', 'BrakePedal'] },
      ],
      scene: this.sceneDesc(), wallMs: 0, createdAt: Date.now(), warnings: [],
    };
    this.onSaveRun?.(result);
    toast('已保存，可在「试验仿真」查看');
  }
}
