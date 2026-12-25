// 仿真试验工作区：车辆 → 工况 → 运行 → 回放 / 曲线 / 指标；即时调校；多次结果对比
import type { SimResult, PlotSpec, Procedure } from '../core/types';
import { PROCEDURES, PROCEDURE_MAP, defaultParams } from '../core/procedures';
import { resultToCSV } from '../core/simulator';
import { CHANNELS, CHANNEL_MAP, channelLabel } from '../core/channels';
import { computeDerived } from '../core/params';
import { TUNABLES, applyTune, rangeOf } from '../core/tunables';
import { h, clear, fmt, download, toast, secHead } from './dom';
import { icon } from './icons';
import { Animator, CAMERA_MODES } from './animator';
import { Plot, PlotGroup, type Series, type Marker } from './plot';
import { Hud, gearText } from './hud';
import { frameAt, chAt, sampleIndex } from './frames';
import { restFrame, type CarFrame } from './carModel';
import { sliderInput, Timeline, modal, type Span } from './controls';
import { pool, simulate } from './runner';
import type { VehicleStore } from './store';

// 数据配色：主题蓝打头，其余为沉稳纯色（只用于区分曲线 / 结果，不做界面装饰）
export const RUN_COLORS = ['#0071e3', '#c93400', '#248a3d', '#8e44ad', '#0a9396', '#a2845e', '#d6336c', '#6e6e73'];
export const SERIES_COLORS = ['#0071e3', '#c93400', '#248a3d', '#8e44ad', '#0a9396', '#a2845e'];
const DASHES: (number[] | undefined)[] = [undefined, [6, 3], [2, 3], [8, 3, 2, 3]];
const LS = { params: 'vdlab.procParams', proc: 'vdlab.procedure', split: 'vdlab.split', cols: 'vdlab.cols', auto: 'vdlab.autoRun' };
const get = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const put = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 隐私模式 */ } };

export const CAT_ICON: Record<string, string> = { 动力性: 'bolt', 制动性: 'brake', 操纵稳定性: 'steering', 主动安全: 'shield', 平顺性: 'wave', 综合: 'flag' };

const W4 = ['L1', 'R1', 'L2', 'R2'];
const four = (p: string) => W4.map((w) => `${p}_${w}`);
const PRESETS: { id: string; label: string; plots: PlotSpec[] }[] = [
  { id: 'tire', label: '轮胎', plots: [{ title: '侧向力', y: four('Fy') }, { title: '纵向力', y: four('Fx') }, { title: '垂向力', y: four('Fz') }, { title: '侧偏角', y: four('Alpha') }, { title: '滑移率', y: four('Kappa') }, { title: '附着利用率', y: four('Util') }] },
  { id: 'susp', label: '悬架', plots: [{ title: '悬架压缩量', y: four('Comp') }, { title: '减振器力', y: four('Fd') }, { title: '对地外倾角', y: four('Camber') }, { title: '侧倾 / 俯仰', y: ['Roll', 'Pitch'] }, { title: '车身垂向加速度', y: ['Az'] }, { title: '车身垂向位移', y: ['Zs'] }] },
  { id: 'steer', label: '转向', plots: [{ title: '方向盘转角', y: ['Steer_SW'] }, { title: '方向盘力矩', y: ['SteerTorque'] }, { title: '力矩 - 转角', x: 'Steer_SW', y: ['SteerTorque'] }, { title: '前轮转角', y: ['Steer_L1', 'Steer_R1'] }, { title: '横摆角速度', y: ['AVz'] }, { title: '质心侧偏角', y: ['Beta'] }] },
  { id: 'power', label: '动力', plots: [{ title: '发动机转速', y: ['EngineRpm'] }, { title: '发动机扭矩', y: ['EngineTorque'] }, { title: '档位', y: ['Gear'] }, { title: '驱动扭矩', y: four('Tdrive') }, { title: '油门 / 制动', y: ['Throttle', 'BrakePedal'] }, { title: '制动盘温度', y: ['Tdisc_L1', 'Tdisc_L2'] }] },
];

export class Workspace {
  readonly el: HTMLDivElement;
  readonly animator: Animator;
  private hud: Hud;
  private timeline = new Timeline();
  private group = new PlotGroup();
  private plots: Plot[] = [];
  private plotSpecs: PlotSpec[] = [];
  private plotGrid: HTMLDivElement;
  private preset = 'proc';
  runs: SimResult[] = [];
  private activeId: string | null = null;
  private compare = new Set<string>();
  private t = 0;
  private playing = false;
  private speed = 1;
  private loop = false;
  private procId = 'dlc';
  private procParams: Record<string, Record<string, any>> = {};
  private colorIdx = 0;
  private seq = 0;
  private autoRun = get(LS.auto) !== '0';
  private reqId = 0;
  private lastFrame = 0;
  private visible = true;
  private grabbing = false;
  // 即时调校
  private tune: Record<string, number> = {};
  private tuneRun: SimResult | null = null;
  private tuneBase: string | null = null;
  private tuneTimer = 0;
  private tab: 'kpi' | 'tune' | 'runs' = 'kpi';
  // DOM
  private procCard!: HTMLDivElement;
  private paramBox!: HTMLDivElement;
  private vehSelect!: HTMLSelectElement;
  private vehMeta!: HTMLDivElement;
  private vehDot!: HTMLSpanElement;
  private runBtn!: HTMLButtonElement;
  private timeLbl!: HTMLSpanElement;
  private playBtn!: HTMLButtonElement;
  private inspector!: HTMLDivElement;
  private tabBtns: Record<string, HTMLButtonElement> = {};
  private camBtns: Record<string, HTMLButtonElement> = {};
  private toggles: Record<string, HTMLButtonElement> = {};
  private busy!: HTMLDivElement;
  private presetBar!: HTMLDivElement;
  private animBox!: HTMLDivElement;

  constructor(private store: VehicleStore) {
    try { this.procParams = JSON.parse(get(LS.params) ?? '{}'); } catch { /* 忽略损坏数据 */ }
    const pid = get(LS.proc); if (pid && PROCEDURE_MAP[pid]) this.procId = pid;

    // ---------------- 左侧：车辆与工况 ----------------
    this.vehSelect = h('select', { class: 'veh-select', 'aria-label': '选择车辆', onchange: (e: Event) => { store.select((e.target as HTMLSelectElement).value); this.resetTune(false); this.run(); } });
    this.vehDot = h('span', { class: 'swatch' });
    this.vehMeta = h('div', { class: 'veh-meta' });
    this.procCard = h('div');
    this.paramBox = h('div', { class: 'param-box' });
    this.runBtn = h('button', { class: 'btn btn-primary run-btn', onclick: () => this.run() });
    this.setRunLabel(false);
    const autoChk = h('label', { class: 'chk', title: '修改工况参数后立即用新参数重算当前结果' }, h('input', { type: 'checkbox', checked: this.autoRun, onchange: (e: Event) => { this.autoRun = (e.target as HTMLInputElement).checked; put(LS.auto, this.autoRun ? '1' : '0'); } }), '改参数后自动重算');
    const left = h('aside', { class: 'panel left' },
      h('div', { class: 'card' }, secHead('Vehicle', '车辆', this.vehDot), this.vehSelect, this.vehMeta),
      h('div', { class: 'card' }, secHead('Procedure', '试验工况'), this.procCard),
      h('div', { class: 'card grow' }, secHead('Setup', '工况参数', h('button', { class: 'link', onclick: () => { delete this.procParams[this.procId]; this.saveParams(); this.renderParams(); this.paramChanged(); } }, '恢复默认')), this.paramBox),
      h('div', { class: 'card run-card' }, this.runBtn, h('div', { class: 'run-foot' }, autoChk, h('span', { class: 'hint-inline' }, 'Ctrl + Enter'))),
    );

    // ---------------- 中部：三维视图 + 曲线 ----------------
    const animBox = (this.animBox = h('div', { class: 'anim-box' }));
    this.animator = new Animator(animBox);
    this.hud = new Hud(animBox);
    this.busy = h('div', { class: 'busy' }, h('div', { class: 'busy-bar' }));
    animBox.appendChild(this.busy);
    const camBar = h('div', { class: 'cam-bar seg' });
    CAMERA_MODES.forEach((m, i) => { const b = h('button', { title: `${m.hint}（数字键 ${i + 1}）`, onclick: () => this.animator.setCameraMode(m.id) }, m.label); this.camBtns[m.id] = b; camBar.appendChild(b); });
    this.camBtns.chase.classList.add('active');
    this.animator.el.addEventListener('cameramode', (e) => { for (const [k, b] of Object.entries(this.camBtns)) b.classList.toggle('active', k === (e as CustomEvent).detail); });
    const tool = (key: string, ic: string, title: string, on: () => void) => (this.toggles[key] = h('button', { class: 'tool-btn', title, 'aria-label': title, onclick: on }, icon(ic, 17)));
    const toolBar = h('div', { class: 'tool-bar' },
      tool('xray', 'layers', '透视底盘（X）', () => this.toggleView('xray')),
      tool('forces', 'force', '轮胎力矢量（V）：颜色表示附着利用率', () => this.toggleView('forces')),
      tool('trail', 'route', '行驶轨迹（T）：颜色表示合成加速度', () => this.toggleView('trail')),
      tool('shot', 'camera', '保存画面截图', () => { const a = h('a', { href: this.animator.screenshot(), download: `vdlab-${Date.now()}.png` }); a.click(); }),
      tool('full', 'expand', '全屏（F）', () => this.toggleFull()));
    this.toggles.trail.classList.add('active');
    animBox.append(camBar, toolBar);

    this.playBtn = h('button', { class: 'icon-btn play', title: '播放 / 暂停（空格）', onclick: () => this.togglePlay() }, icon('play', 15));
    this.timeline.onSeek = (t) => { this.t = t; this.renderFrame(); };
    this.timeline.onGrab = (d) => (this.grabbing = d);
    this.timeLbl = h('span', { class: 'time-lbl' }, '0.00 / 0.00 s');
    const speedSel = h('select', { class: 'speed-sel', title: '回放速度', onchange: (e: Event) => (this.speed = parseFloat((e.target as HTMLSelectElement).value)) }, [0.1, 0.25, 0.5, 1, 2, 4].map((s) => h('option', { value: s, selected: s === 1 }, `${s}×`)));
    const loopBtn = h('button', { class: 'icon-btn', title: '循环播放', onclick: () => { this.loop = !this.loop; loopBtn.classList.toggle('active', this.loop); } }, icon('repeat', 15));
    const playbar = h('div', { class: 'playbar' },
      h('button', { class: 'icon-btn', title: '回到开始（Home）', onclick: () => this.seek(0) }, icon('skip-back', 15)), this.playBtn,
      this.timeline.el, this.timeLbl, speedSel, loopBtn);

    this.presetBar = h('div', { class: 'seg' });
    this.plotGrid = h('div', { class: 'plot-grid' });
    const colsBtn = h('div', { class: 'seg' }, [2, 3, 4].map((n) => h('button', { dataset: { n }, title: `每行 ${n} 图`, onclick: () => setCols(n) }, `${n} 列`)));
    const setCols = (n: number) => { this.plotGrid.style.setProperty('--cols', String(n)); put(LS.cols, String(n)); colsBtn.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.n === String(n))); };
    setCols(parseInt(get(LS.cols) ?? '3') || 3);
    const chartBar = h('div', { class: 'chart-bar' }, this.presetBar, h('span', { class: 'hint-inline grow' }, '拖选放大 · 双击复位 · 单击跳转'), colsBtn, h('button', { class: 'btn btn-sm', onclick: () => this.addPlot() }, icon('plus', 13), '曲线'));
    const splitter = h('div', { class: 'splitter', title: '拖动调整比例，双击复位' });
    const center = h('main', { class: 'center' }, animBox, playbar, splitter, chartBar, this.plotGrid);
    const setSplit = (f: number) => { center.style.setProperty('--split', String(Math.min(0.85, Math.max(0.2, f)))); };
    setSplit(parseFloat(get(LS.split) ?? '0.56'));
    splitter.addEventListener('pointerdown', (e) => {
      splitter.setPointerCapture(e.pointerId);
      const r = center.getBoundingClientRect();
      const mv = (ev: PointerEvent) => { const f = (ev.clientY - r.top - 30) / (r.height - 110); setSplit(f); put(LS.split, f.toFixed(3)); };
      const up = () => { splitter.removeEventListener('pointermove', mv); splitter.removeEventListener('pointerup', up); };
      splitter.addEventListener('pointermove', mv); splitter.addEventListener('pointerup', up);
    });
    splitter.addEventListener('dblclick', () => { setSplit(0.56); put(LS.split, '0.56'); });

    // ---------------- 右侧：检查器 ----------------
    this.inspector = h('div', { class: 'inspector' });
    const tabs = h('div', { class: 'seg tabs' }, ([['kpi', '指标'], ['tune', '即时调校'], ['runs', '结果']] as const).map(([id, l]) => (this.tabBtns[id] = h('button', { onclick: () => this.setTab(id) }, l))));
    const right = h('aside', { class: 'panel right' }, h('div', { class: 'card insp-card' }, tabs, this.inspector));

    this.el = h('div', { class: 'view workspace' }, left, center, right);

    store.onChange(() => { this.renderVehSelect(); });
    this.renderVehSelect();
    this.renderProc();
    this.renderParams();
    this.setTab('kpi');
    this.buildPlots(this.proc.setup(this.params(), store.selected).plots);
    this.previewScene();
    this.animator.start();
    this.run({ autoplay: true });

    window.addEventListener('keydown', (e) => this.onKey(e));
    requestAnimationFrame((ts) => this.tick(ts));
  }

  // ---------------------------------------------------------------- 通用
  private get active(): SimResult | null { return this.tuneRun && this.activeId === this.tuneRun.id ? this.tuneRun : this.runs.find((r) => r.id === this.activeId) ?? null; }
  private get tEnd(): number { const r = this.active; return r && r.n ? r.t[r.n - 1] : 0; }
  private get proc(): Procedure { return PROCEDURE_MAP[this.procId]; }
  private params(): Record<string, any> { return { ...defaultParams(this.proc), ...(this.procParams[this.procId] ?? {}) }; }
  private saveParams() { put(LS.params, JSON.stringify(this.procParams)); }

  setVisible(v: boolean) {
    this.visible = v; this.animator.active = v;
    if (!v) return;
    this.animator.resize();
    // 在"车辆参数"页改过当前车型：回来时用新参数重算
    const r = this.active, cur = this.store.selected;
    if (!r || this.tuneRun || r.procedureId !== this.procId) return;
    if (r.vehicle.id !== cur.id) this.run();
    else if (this.autoRun && JSON.stringify({ ...r.vehicle, controls: 0 }) !== JSON.stringify({ ...cur, controls: 0 })) { this.run(); toast('车辆参数已修改，已用新参数重算'); }
  }

  private onKey(e: KeyboardEvent) {
    if (!this.visible || document.querySelector('.modal-mask')) return;
    const tg = e.target as HTMLElement, tag = tg.tagName;
    if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); this.run(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || tag === 'SELECT' || tag === 'TEXTAREA' || (tag === 'INPUT' && (tg as HTMLInputElement).type !== 'range' && (tg as HTMLInputElement).type !== 'checkbox')) return;
    const k = e.key.toLowerCase();
    if (k === ' ') { if (tag === 'BUTTON') tg.blur(); e.preventDefault(); this.togglePlay(); }
    else if ((k === 'arrowleft' || k === 'arrowright') && tag !== 'INPUT') { e.preventDefault(); this.seek(this.t + (k === 'arrowright' ? 1 : -1) * (e.shiftKey ? 0.5 : 0.05)); }
    else if (k === 'home') this.seek(0);
    else if (k === 'end') this.seek(this.tEnd);
    else if (k === 'x') this.toggleView('xray');
    else if (k === 'v') this.toggleView('forces');
    else if (k === 't') this.toggleView('trail');
    else if (k === 'f') this.toggleFull();
    else if (/^[1-8]$/.test(k)) this.animator.setCameraMode(CAMERA_MODES[+k - 1].id);
  }
  private toggleView(k: 'xray' | 'forces' | 'trail') {
    const a = this.animator;
    const on = k === 'xray' ? (a.xray = !a.xray) : k === 'forces' ? (a.showForces = !a.showForces) : (a.showTrail = !a.showTrail);
    this.toggles[k].classList.toggle('active', on);
    this.renderFrame();
  }
  private toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen(); else this.animBox.requestFullscreen?.().catch(() => toast('浏览器不允许全屏', 'error'));
  }

  // ---------------------------------------------------------------- 左栏
  private renderVehSelect() {
    clear(this.vehSelect);
    for (const v of this.store.list) this.vehSelect.appendChild(h('option', { value: v.id, selected: v.id === this.store.selectedId }, v.name + (v.builtin ? '' : '（自定义）')));
    const v = this.store.selected;
    this.vehDot.style.background = v.color;
    clear(this.vehMeta);
    try {
      const d = computeDerived(v);
      const pill = (val: string, title: string) => h('span', { class: 'pill', title }, val);
      this.vehMeta.append(
        pill(v.powertrain.driveType + (v.powertrain.transmission === 'EV' ? ' · 电驱' : ''), '驱动形式'), pill(`${d.totalMass.toFixed(0)} kg`, '整备质量'), pill(`${d.peakPowerKw.toFixed(0)} kW`, '峰值功率'),
        pill(`${d.frontWeightPct.toFixed(0)}:${(100 - d.frontWeightPct).toFixed(0)}`, '前后轴荷比'), pill(`US ${d.understeerGradient.toFixed(1)}°/g`, '不足转向度'));
    } catch { /* 参数不完整时忽略 */ }
  }

  private renderProc() {
    const p = this.proc;
    clear(this.procCard);
    this.procCard.append(
      h('button', { class: 'proc-btn', onclick: () => this.openGallery() },
        h('span', { class: 'proc-ico' }, icon(CAT_ICON[p.category] ?? 'flag', 19)),
        h('span', { class: 'proc-txt' }, h('b', null, p.name), h('small', null, p.standard)),
        icon('chevron', 16)),
      h('p', { class: 'proc-info' }, p.description));
  }

  private openGallery() {
    const list = h('div', { class: 'gal-list' });
    const input = h('input', { type: 'text', placeholder: '搜索工况或标准号', class: 'gal-search' }) as HTMLInputElement;
    const body = h('div', { class: 'gallery' }, h('div', { class: 'gal-head' }, h('div', { class: 'sec-title' }, '选择试验工况'), input), list);
    const close = modal(body, 'wide');
    const render = () => {
      clear(list);
      const q = input.value.trim().toLowerCase();
      const hit = PROCEDURES.filter((p) => !q || (p.name + p.standard + p.category + p.description).toLowerCase().includes(q));
      for (const c of [...new Set(hit.map((p) => p.category))]) {
        list.append(h('div', { class: 'gal-cat' }, icon(CAT_ICON[c] ?? 'flag', 15), c),
          h('div', { class: 'gal-grid' }, hit.filter((p) => p.category === c).map((p) => h('button', { class: 'gal-item' + (p.id === this.procId ? ' active' : ''), onclick: () => { close(); this.selectProc(p.id); } }, h('b', null, p.name), h('small', null, p.standard), h('span', null, p.description)))));
      }
      if (!hit.length) list.append(h('div', { class: 'empty' }, '没有匹配的工况'));
    };
    input.addEventListener('input', render);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') (list.querySelector('.gal-item') as HTMLElement | null)?.click(); });
    render(); input.focus();
  }

  selectProc(id: string) {
    this.procId = id;
    put(LS.proc, id);
    this.resetTune(false);
    this.renderProc(); this.renderParams();
    this.preset = 'proc';
    this.buildPlots(this.proc.setup(this.params(), this.store.selected).plots);
    this.run();
  }

  private renderParams() {
    const p = this.proc, vals = this.params();
    clear(this.paramBox);
    for (const d of p.params) {
      const set = (v: any) => { this.procParams[p.id] = { ...(this.procParams[p.id] ?? {}), [d.key]: v }; this.saveParams(); };
      const label = h('div', { class: 'p-label' }, h('label', null, d.label), d.unit ? h('span', { class: 'unit' }, d.unit) : null);
      let ctrl: HTMLElement;
      if (d.type === 'select') {
        ctrl = h('select', { onchange: (e: Event) => { set((e.target as HTMLSelectElement).value); this.paramChanged(); } }, (d.options ?? []).map((o) => h('option', { value: o.value, selected: o.value === vals[d.key] }, o.label)));
      } else ctrl = sliderInput({ value: vals[d.key], min: d.min ?? 0, max: d.max ?? 100, step: d.step, base: d.default as number, onChange: (v) => { set(v); this.paramChanged(); } }).el;
      this.paramBox.appendChild(h('div', { class: 'p-row' }, label, ctrl, d.help ? h('div', { class: 'p-help' }, d.help) : null));
    }
  }
  private paramChanged() {
    const r = this.runs.find((x) => x.id === (this.tuneBase ?? this.activeId));
    if (this.autoRun && r && r.procedureId === this.procId) { if (this.tuneRun) this.scheduleTune(); else this.run({ replace: r }); }
    else if (!this.active) this.previewScene();
  }

  /** 未运行时预览工况场景与车辆初始位置 */
  private previewScene() {
    if (this.active) return;
    try {
      const vp = this.store.selected, s = this.proc.setup(this.params(), vp);
      const p = s.path;
      this.animator.setScene({ road: s.road, path: p ? { x: Array.from(p.xs), y: Array.from(p.ys), z: p.zs ? Array.from(p.zs) : undefined, bank: p.banks ? Array.from(p.banks) : undefined, closed: p.closed } : undefined, ribbonWidth: s.ribbonWidth, cones: s.cones });
      this.animator.setVehicles([{ id: 'preview', vp }]);
      this.animator.setRun(null);
      this.animator.setFrames([restFrame(vp, s.init.x, s.init.y, s.init.yaw)]);
    } catch (e) { console.error(e); }
  }

  // ---------------------------------------------------------------- 运行
  private setRunLabel(busy: boolean) { clear(this.runBtn); if (!busy) this.runBtn.append(icon('play', 14)); this.runBtn.append(busy ? '计算中…' : '运行仿真'); }
  private setBusy(on: boolean, f = 0) { this.busy.classList.toggle('on', on); (this.busy.firstChild as HTMLElement).style.width = `${Math.max(4, f * 100)}%`; this.setRunLabel(on); }

  async run(o: { replace?: SimResult; autoplay?: boolean } = {}): Promise<void> {
    const id = ++this.reqId, vp = this.store.selected, p = this.proc;
    pool.cancel('main');
    const color = o.replace?.color ?? RUN_COLORS[this.colorIdx % RUN_COLORS.length];
    const name = o.replace?.name.split(' ')[0] ?? `#${this.seq + 1}`;
    const slow = setTimeout(() => { if (id === this.reqId) this.setBusy(true); }, 120);
    try {
      const r = await simulate(vp, p.id, this.params(), { name: `${name} ${p.name}`, color, tag: 'main', progress: (f) => { if (id === this.reqId && this.busy.classList.contains('on')) this.setBusy(true, f); } });
      if (id !== this.reqId) return;
      if (o.replace) { r.id = o.replace.id; this.runs = this.runs.map((x) => (x.id === r.id ? r : x)); this.setActive(r.id, true); }
      else {
        this.seq++; this.colorIdx++;
        this.runs.unshift(r);
        if (this.runs.length > 30) { const drop = this.runs.filter((x) => !this.compare.has(x.id)).pop(); if (drop) this.runs = this.runs.filter((x) => x !== drop); }
        this.t = 0;
        this.setActive(r.id);
        this.setPlaying(true);
      }
      for (const w of r.warnings) toast(w, 'error');
    } catch (e) {
      if ((e as Error).message !== 'cancelled') { console.error(e); toast('仿真失败：' + (e as Error).message, 'error'); }
    } finally { clearTimeout(slow); if (id === this.reqId) this.setBusy(false); }
  }

  /** 外部（实时驾驶）保存的结果 */
  addRun(r: SimResult) {
    r.color = RUN_COLORS[this.colorIdx++ % RUN_COLORS.length];
    r.name = r.name.replace(/^#\S*/, `#${++this.seq}`);
    this.runs.unshift(r);
    this.t = 0; this.preset = 'proc';
    this.resetTune(false);
    this.setActive(r.id);
  }

  private setActive(id: string, soft = false) {
    const prev = this.active;
    this.activeId = id;
    const r = this.active!;
    this.compare.delete(id);
    if (!soft || !prev || JSON.stringify(prev.scene) !== JSON.stringify(r.scene)) this.animator.setScene(r.scene);
    if (this.preset === 'proc' && (!prev || prev.procedureId !== r.procedureId || !this.plots.length)) this.buildPlots(r.plots);
    this.t = Math.min(this.t, this.tEnd);
    this.timeline.setData(this.tEnd, spans(r));
    this.updateVehicles();
    this.animator.setRun(r);
    this.renderInspector();
    this.updatePlots();
    this.renderFrame();
  }

  private comparedRuns(): SimResult[] { return this.runs.filter((r) => this.compare.has(r.id) && r.id !== this.activeId); }
  private sameProc(): SimResult[] { const r = this.active; return r ? this.comparedRuns().filter((c) => c.procedureId === r.procedureId) : []; }

  private updateVehicles() {
    const r = this.active; if (!r) return;
    const key = (x: SimResult) => 'v' + hash(JSON.stringify(x.vehicle));
    this.animator.setVehicles([{ id: key(r), vp: r.vehicle }, ...this.sameProc().map((g) => ({ id: 'g' + g.color + key(g), vp: g.vehicle, ghost: true, color: g.color }))]);
  }

  // ---------------------------------------------------------------- 右栏
  private setTab(id: 'kpi' | 'tune' | 'runs') {
    this.tab = id;
    for (const [k, b] of Object.entries(this.tabBtns)) b.classList.toggle('active', k === id);
    this.renderInspector(true);
  }
  private renderInspector(full = false) {
    this.tabBtns.runs.textContent = this.runs.length ? `结果 ${this.runs.length}` : '结果';
    if (this.tab === 'tune' && !full && this.inspector.querySelector('.tune')) { this.renderTuneKpis(); return; }
    clear(this.inspector);
    if (this.tab === 'kpi') this.inspector.append(this.kpiTable());
    else if (this.tab === 'runs') this.inspector.append(this.runList());
    else this.inspector.append(this.tunePanel());
  }

  private kpiTable(compact = false): HTMLElement {
    const r = this.active;
    if (!r) return h('div', { class: 'empty' }, '运行后在这里显示评价指标');
    const cols = [r, ...this.sameProc()];
    const two = cols.length === 2;
    const short = (c: SimResult) => c.name.split(' ')[0];
    const head = h('tr', null, h('th', null, '指标'), cols.map((c) => h('th', { title: c.vehicle.name }, h('span', { class: 'swatch sm', style: { background: c.color } }), short(c))), two ? h('th', null, '差值') : null);
    const body = r.kpis.map((k, i) => h('tr', { title: k.note ?? '' },
      h('td', null, k.label, k.unit ? h('span', { class: 'unit' }, ` ${k.unit}`) : null, !compact && k.note && cols.length === 1 ? h('div', { class: 'k-note' }, k.note) : null),
      cols.map((c) => { const kk = c.kpis[i]; return kk ? h('td', { class: 'num' }, kk.pass === true ? h('span', { class: 'verdict pass', title: '通过' }) : kk.pass === false ? h('span', { class: 'verdict fail', title: '未通过' }) : null, fmt(kk.value, kk.decimals ?? 2)) : h('td', null, '—'); }),
      two ? h('td', { class: 'num diff' }, delta(k.value, cols[1].kpis[i]?.value)) : null));
    return h('div', null,
      compact ? null : h('h3', { class: 'kpi-title' }, r.procedureName, h('small', null, r.vehicle.name)),
      h('table', { class: 'kpi' }, h('thead', null, head), h('tbody', null, body)),
      r.warnings.length ? h('div', { class: 'warn' }, r.warnings.join(' ')) : null,
      compact ? null : h('div', { class: 'meta-line' }, `仿真 ${this.tEnd.toFixed(1)} s，计算 ${r.wallMs.toFixed(0)} ms${r.wallMs > 0 ? `（${(this.tEnd * 1000 / r.wallMs).toFixed(0)} 倍实时）` : ''} · 步长 0.5 ms`),
      compact ? null : h('div', { class: 'btn-row', style: { marginTop: '12px' } },
        h('button', { class: 'btn btn-sm', onclick: () => download(`${r.name}.csv`, '\ufeff' + resultToCSV(r), 'text/csv') }, icon('download', 13), '导出 CSV'),
        h('button', { class: 'btn btn-sm', onclick: () => { const rows = r.kpis.map((k) => `${k.label}\t${fmt(k.value, k.decimals ?? 2)}\t${k.unit ?? ''}`).join('\n'); navigator.clipboard?.writeText(rows).then(() => toast('指标已复制，可直接粘贴到表格'), () => toast('复制失败', 'error')); } }, '复制指标')));
  }

  private runList(): HTMLElement {
    if (!this.runs.length) return h('div', { class: 'empty' }, '还没有仿真结果');
    return h('div', null, h('div', { class: 'run-list' }, this.runs.map((r) => {
      const isA = r.id === this.activeId, on = this.compare.has(r.id);
      return h('div', { class: 'run-item' + (isA ? ' active' : ''), onclick: () => { this.resetTune(false); this.setActive(r.id); } },
        h('span', { class: 'swatch', style: { background: r.color } }),
        h('div', { class: 'run-meta' }, h('div', { class: 'run-name' }, r.name), h('div', { class: 'run-sub' }, `${r.vehicle.name} · ${paramDigest(r)}`)),
        h('div', { class: 'run-actions' },
          isA ? h('span', { class: 'badge' }, '当前') : h('button', { class: 'chip' + (on ? ' on' : ''), title: '叠加曲线、并列指标，并显示半透明对比车', onclick: (e: Event) => { e.stopPropagation(); if (on) this.compare.delete(r.id); else this.compare.add(r.id); this.refreshCompare(); } }, on ? '对比中' : '对比'),
          h('button', { class: 'icon-btn sm', title: '删除', onclick: (e: Event) => { e.stopPropagation(); this.removeRun(r.id); } }, icon('x', 13))));
    })),
    h('div', { class: 'btn-row', style: { marginTop: '10px' } }, h('button', { class: 'btn btn-sm', onclick: () => { this.runs = this.runs.filter((r) => r.id === this.activeId); this.compare.clear(); this.refreshCompare(); } }, '只保留当前')));
  }
  private refreshCompare() { this.updateVehicles(); this.updatePlots(); this.renderInspector(true); this.renderFrame(); }
  private removeRun(id: string) {
    this.runs = this.runs.filter((r) => r.id !== id); this.compare.delete(id);
    if (this.activeId === id) {
      if (this.runs.length) this.setActive(this.runs[0].id);
      else { this.activeId = null; this.setPlaying(false); this.previewScene(); }
    }
    this.refreshCompare();
  }

  // ---------------------------------------------------------------- 即时调校
  private tunePanel(): HTMLElement {
    const base = this.store.selected;
    const box = h('div', { class: 'tune' });
    box.append(h('p', { class: 'hint-top' }, '拖动滑块，整个工况会在后台重算并与原车叠加对比。双击滑块恢复原值。'), h('div', { class: 'tune-kpi' }));
    for (const g of [...new Set(TUNABLES.map((t) => t.group))]) {
      const items = TUNABLES.filter((t) => t.group === g);
      const changed = items.filter((t) => t.id in this.tune).length;
      const det = h('details', { class: 'tune-group', open: g === '悬架' || changed > 0 }, h('summary', null, g, h('span', { class: 'cnt' }, changed ? `${changed} 项已改` : ''), icon('chevron', 14)));
      for (const t of items) {
        const b = t.get(base), [lo, hi] = rangeOf(t, base);
        const pct = h('span', { class: 'tune-pct' });
        const show = (v: number) => { pct.textContent = Math.abs(v - b) < 1e-9 ? '' : t.abs || !b ? `${v > b ? '+' : ''}${(v - b).toFixed(t.decimals)}` : `${v > b ? '+' : ''}${((v / b - 1) * 100).toFixed(0)}%`; };
        const s = sliderInput({ value: this.tune[t.id] ?? b, min: Math.min(lo, b), max: Math.max(hi, b), base: b, decimals: t.decimals, onInput: (v) => { if (Math.abs(v - b) <= 0.5 * 10 ** -t.decimals) delete this.tune[t.id]; else this.tune[t.id] = v; show(v); this.scheduleTune(); } });
        show(this.tune[t.id] ?? b);
        det.append(h('div', { class: 'p-row' }, h('div', { class: 'p-label' }, h('label', null, t.label), pct, h('span', { class: 'unit' }, t.unit)), s.el));
      }
      box.append(det);
    }
    box.append(h('div', { class: 'btn-row tune-foot' },
      h('button', { class: 'btn btn-sm', onclick: () => this.resetTune(true) }, icon('undo', 13), '全部还原'),
      h('button', { class: 'btn btn-sm', onclick: () => this.saveTune() }, icon('plus', 13), '存为新车型')));
    queueMicrotask(() => this.renderTuneKpis());
    return box;
  }
  private renderTuneKpis() {
    const el = this.inspector.querySelector('.tune-kpi') as HTMLElement | null; if (!el) return;
    clear(el);
    if (!this.tuneRun) el.append(h('div', { class: 'empty sm' }, '还没有改动')); else el.append(this.kpiTable(true));
  }
  private scheduleTune() { clearTimeout(this.tuneTimer); this.tuneTimer = window.setTimeout(() => this.runTune(), 45); }
  private async runTune() {
    if (!Object.keys(this.tune).length) { this.resetTune(false, true); return; }
    // 基准：当前车辆 + 当前工况参数的结果
    let base = this.runs.find((r) => r.id === (this.tuneBase ?? this.activeId));
    const sig = JSON.stringify(this.params());
    if (!base || base.procedureId !== this.procId || base.vehicle.id !== this.store.selectedId || JSON.stringify(base.params) !== sig) {
      const prev = base && this.tuneBase ? base : undefined;
      this.tuneRun = null; this.tuneBase = null;
      if (prev) this.activeId = prev.id;
      await this.run(prev ? { replace: prev } : {});
      base = this.active ?? undefined;
      if (!base) return;
    }
    const vp = applyTune(this.store.selected, this.tune);
    vp.name = this.store.selected.name + '（调校）';
    const id = ++this.reqId;
    pool.cancel('tune');
    try {
      const r = await simulate(vp, this.procId, this.params(), { name: `调校 ${this.proc.name}`, color: '#c93400', tag: 'tune' });
      if (id !== this.reqId) return;
      r.id = 'tune';
      this.tuneBase = base.id;
      this.tuneRun = r;
      this.compare = new Set([base.id]);
      this.setActive('tune', true);
    } catch (e) { if ((e as Error).message !== 'cancelled') toast('调校计算失败：' + (e as Error).message, 'error'); }
  }
  private resetTune(render: boolean, keepPanel = false) {
    clearTimeout(this.tuneTimer);
    this.tune = {};
    if (this.tuneRun) {
      const b = this.tuneBase; this.tuneRun = null; this.tuneBase = null; this.compare.clear(); this.reqId++;
      if (b && this.runs.some((r) => r.id === b)) this.setActive(b, true);
    }
    if (render || (this.tab === 'tune' && !keepPanel)) this.renderInspector(true);
  }
  private saveTune() {
    if (!Object.keys(this.tune).length) { toast('还没有改动'); return; }
    const tuned = applyTune(this.store.selected, this.tune), r = this.tuneRun;
    const v = this.store.addVehicle(tuned, this.store.selected.name + ' 调校版');
    this.tune = {}; this.tuneRun = null; const b = this.tuneBase; this.tuneBase = null;
    if (r) { r.id = 'run-' + Date.now().toString(36); r.vehicle = { ...v }; r.name = `#${++this.seq} ${this.proc.name}`; this.runs.unshift(r); if (b) this.compare = new Set([b]); this.setActive(r.id); }
    this.renderInspector(true);
    toast(`已保存为「${v.name}」`);
  }

  // ---------------------------------------------------------------- 曲线
  private renderPresets() {
    clear(this.presetBar);
    for (const p of [{ id: 'proc', label: '工况推荐' }, ...PRESETS]) this.presetBar.append(h('button', { class: p.id === this.preset ? 'active' : '', onclick: () => { this.preset = p.id; this.buildPlots(p.id === 'proc' ? this.active?.plots ?? this.proc.setup(this.params(), this.store.selected).plots : PRESETS.find((x) => x.id === p.id)!.plots); } }, p.label));
  }
  private buildPlots(specs: PlotSpec[]) {
    this.renderPresets();
    this.plotSpecs = specs.map((s) => ({ ...s, y: [...s.y] }));
    this.plots.forEach((p) => p.destroy());
    this.plots = [];
    clear(this.plotGrid);
    this.plotGrid.classList.remove('focus');
    this.plotSpecs.forEach((s) => this.mountPlot(s));
    this.updatePlots();
  }
  private mountPlot(spec: PlotSpec) {
    const title = h('span', { class: 'plot-title', title: spec.title }, spec.title);
    const editBox = h('div', { class: 'plot-edit' });
    const big = h('button', { class: 'icon-btn sm', title: '放大 / 还原', onclick: () => { const on = !card.classList.contains('focused'); this.plotGrid.querySelectorAll('.focused').forEach((x) => x.classList.remove('focused')); card.classList.toggle('focused', on); this.plotGrid.classList.toggle('focus', on); big.replaceChildren(icon(on ? 'shrink' : 'expand', 13)); } }, icon('expand', 13));
    const card = h('div', { class: 'plot-card' }, h('div', { class: 'plot-head' }, title, h('div', { class: 'plot-tools' },
      h('button', { class: 'icon-btn sm', title: '选择通道', onclick: () => { const o = editBox.classList.toggle('open'); if (o) this.plotEditor(editBox, spec, title); } }, icon('sliders', 13)), big,
      h('button', { class: 'icon-btn sm', title: '移除', onclick: () => { const i = this.plotSpecs.indexOf(spec); this.plots[i].destroy(); this.plots.splice(i, 1); this.plotSpecs.splice(i, 1); card.remove(); this.plotGrid.classList.remove('focus'); } }, icon('x', 13)))), editBox);
    this.plotGrid.appendChild(card);
    const p = new Plot(card, this.group);
    p.onSeek = (x) => this.seek(x);
    this.plots.push(p);
  }
  private addPlot() {
    const s: PlotSpec = { title: '新曲线', y: ['Vx'] };
    this.plotSpecs.push(s); this.mountPlot(s); this.updatePlots();
    const card = this.plotGrid.lastElementChild as HTMLElement;
    card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    (card.querySelector('.plot-tools button') as HTMLElement).click();
  }

  private plotEditor(box: HTMLDivElement, spec: PlotSpec, title: HTMLElement) {
    clear(box);
    const q = h('input', { type: 'text', placeholder: '搜索通道，如 横摆、Fz、滑移' }) as HTMLInputElement;
    const list = h('div', { class: 'ch-list' });
    const apply = () => {
      spec.extra = undefined;
      spec.title = spec.y.length > 2 ? `${CHANNEL_MAP[spec.y[0]].label.split(' ')[0]} 等 ${spec.y.length} 项` : spec.y.map((k) => CHANNEL_MAP[k]?.label ?? k).join(' / ');
      if (spec.x) spec.title += ` - ${CHANNEL_MAP[spec.x]?.label ?? spec.x}`;
      title.textContent = spec.title;
      spec.showCones = spec.showPath = spec.equalAxes = spec.x === 'X' && spec.y.includes('Y');
      this.updatePlots();
    };
    const render = () => {
      clear(list);
      const s = q.value.trim().toLowerCase();
      for (const g of [...new Set(CHANNELS.map((c) => c.group))]) {
        const cs = CHANNELS.filter((c) => c.group === g && !c.hidden && (!s || (c.label + c.key + g).toLowerCase().includes(s)));
        if (!cs.length) continue;
        list.append(h('div', { class: 'ch-group' }, g), ...cs.map((c) => h('label', { class: 'ch-item' }, h('input', { type: 'checkbox', checked: spec.y.includes(c.key), onchange: (e: Event) => { if ((e.target as HTMLInputElement).checked) spec.y.push(c.key); else spec.y = spec.y.filter((k) => k !== c.key); apply(); } }), c.label, h('span', { class: 'unit' }, c.unit))));
      }
    };
    q.addEventListener('input', render);
    const xsel = h('select', { onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; spec.x = v === 't' ? undefined : v; apply(); } }, h('option', { value: 't', selected: !spec.x }, '时间'), CHANNELS.filter((c) => !c.hidden).map((c) => h('option', { value: c.key, selected: c.key === spec.x }, `${c.label} (${c.unit})`)));
    box.append(h('div', { class: 'pe-line' }, h('label', null, 'X 轴'), xsel), q, list, h('div', { style: { textAlign: 'right', marginTop: '8px' } }, h('button', { class: 'btn btn-sm', onclick: () => box.classList.remove('open') }, '完成')));
    render(); q.focus();
  }

  private updatePlots() {
    const r = this.active, runs = r ? [r, ...this.comparedRuns()] : [], multi = runs.length > 1;
    this.plotSpecs.forEach((spec, idx) => {
      const p = this.plots[idx], series: Series[] = [];
      if (spec.extra) {
        const sets = runs.map((x) => ({ x, e: x.extras?.[spec.extra!] })).filter((q) => q.e);
        sets.forEach(({ x, e }) => e!.curves.forEach((c, k) => series.push({ x: c.x, y: c.y, color: multi ? x.color : SERIES_COLORS[k % SERIES_COLORS.length], dash: c.dash ? [5, 3] : undefined, label: multi ? `${x.name.split(' ')[0]} ${c.label}` : c.label })));
        const e = sets[0]?.e;
        p.setData({ series, xLabel: e?.xLabel ?? '', yLabel: '', logX: e?.logX, logY: e?.logY, empty: '运行后显示' }, true);
        return;
      }
      runs.forEach((run) => spec.y.forEach((key, k) => {
        const y = run.ch[key], x = spec.x ? run.ch[spec.x] : run.t;
        if (!y || !x) return;
        const c = CHANNEL_MAP[key], lbl = spec.y.length === 4 && /_[LR][12]$/.test(key) ? c.label.split(' ').pop()! : c?.label ?? key;
        series.push({ x, y, n: run.n, color: multi ? run.color : SERIES_COLORS[k % SERIES_COLORS.length], label: multi ? `${run.name.split(' ')[0]}${spec.y.length > 1 ? ' ' + lbl : ''}` : lbl, dash: multi ? DASHES[k % DASHES.length] : undefined });
      }));
      const cones = spec.showCones && r?.scene.cones ? r.scene.cones.map((c) => ({ x: c.x, y: c.y, color: '#c93400' })) : [];
      const ref = spec.showPath && r?.scene.path ? [{ x: r.scene.path.x, y: r.scene.path.y, color: '#aeaeb2', dash: [4, 4] }] : [];
      const units = [...new Set(spec.y.map((k) => CHANNEL_MAP[k]?.unit ?? ''))].filter((u) => u && u !== '-').join('、');
      const el = this.plotGrid.children[idx].querySelector('.plot-title') as HTMLElement;
      el.replaceChildren(spec.title, units ? h('span', { class: 'unit' }, ` ${units}`) : '');
      p.setData({ series, markers: cones, refLines: ref, xLabel: spec.x ? channelLabel(spec.x) : '时间 (s)', yLabel: units, equal: spec.equalAxes, xIsTime: !spec.x, empty: '运行后显示' }, true);
    });
  }

  // ---------------------------------------------------------------- 回放
  private seek(t: number) { this.t = Math.max(0, Math.min(this.tEnd, t)); this.renderFrame(); }
  private setPlaying(v: boolean) { this.playing = v; this.playBtn.replaceChildren(icon(v ? 'pause' : 'play', 15)); }
  private togglePlay() {
    if (!this.active) return;
    if (!this.playing && this.t >= this.tEnd - 1e-6) this.t = 0;
    this.setPlaying(!this.playing);
  }
  private tick(ts: number) {
    requestAnimationFrame((t) => this.tick(t));
    const dt = this.lastFrame ? Math.min(0.1, (ts - this.lastFrame) / 1000) : 0;
    this.lastFrame = ts;
    if (!this.visible || !this.active || !this.playing || this.grabbing) return;
    this.t += dt * this.speed;
    if (this.t >= this.tEnd) { if (this.loop) this.t = 0; else { this.t = this.tEnd; this.setPlaying(false); } }
    this.renderFrame(dt * this.speed);
  }

  private renderFrame(playDt = 0) {
    const r = this.active; if (!r) return;
    const t = this.t, c = (k: string) => chAt(r, k, t);
    const frames: CarFrame[] = [frameAt(r, t), ...this.sameProc().map((g) => frameAt(g, Math.min(t, g.t[g.n - 1])))];
    this.animator.setRunIndex(sampleIndex(r, t).i);
    const gear = Math.round(c('Gear'));
    this.animator.setFrames(frames, { playDt, dash: { speed: c('Vx'), rpm: c('EngineRpm'), gear: gearText(gear), redline: r.vehicle.powertrain.redlineRpm, steer: c('Steer_SW') } });
    this.hud.update({ t, speed: c('Vx'), gear, rpm: c('EngineRpm'), sw: c('Steer_SW'), ax: c('Ax'), ay: c('Ay'), r: c('AVz'), beta: c('Beta'), roll: c('Roll'), throttle: c('Throttle') / 100, brake: c('BrakePedal') / 100, abs: c('ABS') > 0.5, esc: c('ESC') > 0.5, tcs: c('TCS') > 0.5 });
    this.timeline.set(t);
    this.timeLbl.textContent = `${t.toFixed(2)} / ${this.tEnd.toFixed(2)} s`;
    const runs = [r, ...this.comparedRuns()];
    this.plotSpecs.forEach((spec, idx) => {
      const live: Marker[] = [];
      if (spec.x) for (const run of runs) {
        const tt = Math.min(t, run.t[run.n - 1]), x = chAt(run, spec.x, tt);
        for (const yk of spec.y) { const tr = spec.x === 'X' && yk === 'Y'; live.push({ x, y: chAt(run, yk, tt), color: run.color, shape: tr ? 'car' : 'dot', heading: tr ? (chAt(run, 'Yaw', tt) * Math.PI) / 180 : 0 }); }
      }
      this.plots[idx].setCursor(spec.x || spec.extra ? null : t, live);
    });
  }
}

// ---------------------------------------------------------------------------
function delta(a: number | string, b?: number | string): string {
  if (typeof a !== 'number' || typeof b !== 'number' || !Number.isFinite(a) || !Number.isFinite(b)) return '';
  const d = a - b;
  if (Math.abs(d) < 1e-9) return '0';
  return Math.abs(b) > 1e-6 && Math.abs(d / b) < 10 ? `${d > 0 ? '+' : '−'}${Math.abs((d / b) * 100).toFixed(1)}%` : `${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(2)}`;
}
/** 列出与默认值不同的工况参数，便于辨认结果 */
function paramDigest(r: SimResult): string {
  const p = PROCEDURE_MAP[r.procedureId]; if (!p) return new Date(r.createdAt).toLocaleTimeString();
  const df = p.params.filter((d) => r.params[d.key] !== undefined && r.params[d.key] !== d.default).map((d) => `${d.label} ${d.type === 'select' ? d.options?.find((o) => o.value === r.params[d.key])?.label ?? r.params[d.key] : r.params[d.key]}${d.unit ?? ''}`);
  return df.length ? df.join('，') : '默认参数';
}
function spans(r: SimResult): Span[] {
  const out: Span[] = [];
  for (const [ch, kind] of [['ABS', 'abs'], ['ESC', 'esc'], ['TCS', 'tcs']] as const) {
    let s = -1; const a = r.ch[ch];
    for (let i = 0; i <= r.n; i++) { const on = i < r.n && a[i] > 0.5; if (on && s < 0) s = i; else if (!on && s >= 0) { out.push({ t0: r.t[s], t1: r.t[Math.min(i, r.n - 1)], kind }); s = -1; } }
  }
  return out;
}
function hash(s: string): string { let x = 5381; for (let i = 0; i < s.length; i++) x = ((x * 33) ^ s.charCodeAt(i)) >>> 0; return x.toString(36); }
