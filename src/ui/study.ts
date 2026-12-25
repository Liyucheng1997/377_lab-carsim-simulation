// 参数研究：单参数扫描、双参数热力图、灵敏度排序。用 Worker 池并行计算
import type { KPI } from '../core/types';
import { PROCEDURES, PROCEDURE_MAP, defaultParams } from '../core/procedures';
import { TUNABLES, TUNABLE_MAP, applyTune, rangeOf, type Tunable } from '../core/tunables';
import { h, clear, fmt, toast, secHead, download } from './dom';
import { icon } from './icons';
import { Plot } from './plot';
import { evaluate, pool } from './runner';
import type { VehicleStore } from './store';

type Mode = 'one' | 'two' | 'sens';
interface Pt { a: number; b?: number; kpis: KPI[] }
const num = (k?: KPI) => (k && typeof k.value === 'number' ? k.value : NaN);

export class StudyView {
  readonly el: HTMLDivElement;
  private mode: Mode = 'one';
  private proc = 'const-radius';
  private pa = 'suspFront.arbRate';
  private pb = 'suspRear.arbRate';
  private ra: [number, number] = [0, 1]; private rb: [number, number] = [0, 1];
  private na = 9; private nb = 7;
  private kpi = 0;
  private form = h('div', { class: 'study-form' });
  private out = h('div', { class: 'study-out' });
  private btn = h('button', { class: 'btn btn-primary run-btn', onclick: () => (this.running ? this.stop() : this.run()) });
  private bar = h('div', { class: 'busy-bar' });
  private running = 0;
  private token = 0;
  private plots: Plot[] = [];
  private pts: Pt[] = []; private base: KPI[] = []; private sens: { t: Tunable; lo: KPI[]; hi: KPI[]; a: number; b: number }[] = [];
  private ran: Mode | null = null;

  constructor(private store: VehicleStore) {
    this.el = h('div', { class: 'view study' }, h('aside', { class: 'panel left' }, h('div', { class: 'card grow' }, this.form), h('div', { class: 'card run-card' }, this.btn, h('div', { class: 'busy on study-bar' }, this.bar))), h('main', { class: 'study-main' }, this.out));
    this.resetRanges();
    store.onChange(() => { this.resetRanges(); this.renderForm(); });
    this.renderForm(); this.renderOut(); this.label();
  }

  private resetRanges() { const v = this.store.selected; this.ra = rangeOf(TUNABLE_MAP[this.pa], v); this.rb = rangeOf(TUNABLE_MAP[this.pb], v); }
  private params() { let p = {}; try { p = JSON.parse(localStorage.getItem('vdlab.procParams') ?? '{}')[this.proc] ?? {}; } catch { /* 忽略 */ } return { ...defaultParams(PROCEDURE_MAP[this.proc]), ...p }; }
  private label() { this.btn.replaceChildren(this.running ? '停止' : `开始计算（${this.count()} 次仿真）`); }
  private count() { return this.mode === 'one' ? this.na + 1 : this.mode === 'two' ? this.na * this.nb + 1 : TUNABLES.length * 2 + 1; }

  private renderForm() {
    const f = this.form, v = this.store.selected;
    clear(f);
    const seg = h('div', { class: 'seg tabs' }, ([['one', '单参数'], ['two', '双参数'], ['sens', '灵敏度']] as const).map(([id, l]) => h('button', { class: this.mode === id ? 'active' : '', onclick: () => { this.mode = id; this.renderForm(); this.label(); } }, l)));
    const intro = { one: '让一个参数在范围内变化，看全部评价指标如何随之改变。', two: '两个参数组成网格，用热力图找最优区域。', sens: '把每个参数各改动 ±10%，排出对指标影响最大的几个。' }[this.mode];
    const field = (label: string, ctrl: HTMLElement) => h('div', { class: 'p-row' }, h('div', { class: 'p-label' }, h('label', null, label)), ctrl);
    const vs = h('select', { onchange: (e: Event) => this.store.select((e.target as HTMLSelectElement).value) }, this.store.list.map((x) => h('option', { value: x.id, selected: x.id === v.id }, x.name)));
    const cats = [...new Set(PROCEDURES.map((p) => p.category))];
    const ps = h('select', { onchange: (e: Event) => { this.proc = (e.target as HTMLSelectElement).value; this.label(); } }, cats.map((c) => h('optgroup', { label: c }, PROCEDURES.filter((p) => p.category === c).map((p) => h('option', { value: p.id, selected: p.id === this.proc }, p.name)))));
    f.append(secHead('Study', '参数研究'), seg, h('p', { class: 'hint-top' }, intro), field('车辆', vs), field('工况', ps), h('div', { class: 'p-help' }, '工况参数沿用「试验仿真」页的设置。'));
    if (this.mode === 'sens') return;
    const axis = (name: string, id: string, r: [number, number], n: number, set: (id: string) => void, setN: (n: number) => void) => {
      const t = TUNABLE_MAP[id], b = t.get(v);
      const sel = h('select', { onchange: (e: Event) => { set((e.target as HTMLSelectElement).value); this.resetRanges(); this.renderForm(); } }, [...new Set(TUNABLES.map((x) => x.group))].map((g) => h('optgroup', { label: g }, TUNABLES.filter((x) => x.group === g).map((x) => h('option', { value: x.id, selected: x.id === id }, x.label)))));
      const inp = (i: 0 | 1) => h('input', { type: 'number', step: 'any', value: r[i].toFixed(t.decimals), onchange: (e: Event) => { const x = parseFloat((e.target as HTMLInputElement).value); if (Number.isFinite(x)) r[i] = x; } });
      const cnt = h('input', { type: 'number', min: 3, max: 41, step: 1, value: n, onchange: (e: Event) => { setN(Math.max(3, Math.min(41, Math.round(parseFloat((e.target as HTMLInputElement).value)) || n))); this.label(); } });
      f.append(h('div', { class: 'study-axis' }, h('div', { class: 'sec-title sm' }, name), sel, h('div', { class: 'p-help' }, `当前值 ${b.toFixed(t.decimals)} ${t.unit}`), h('div', { class: 'tri' }, h('label', null, '从', inp(0)), h('label', null, '到', inp(1)), h('label', null, '点数', cnt))));
    };
    axis(this.mode === 'one' ? '扫描参数' : '横轴参数', this.pa, this.ra, this.na, (x) => (this.pa = x), (n) => (this.na = n));
    if (this.mode === 'two') axis('纵轴参数', this.pb, this.rb, this.nb, (x) => (this.pb = x), (n) => (this.nb = n));
  }

  private stop() { this.token++; pool.cancel('study'); this.running = 0; this.bar.style.width = '0'; this.label(); }

  private async run() {
    const tk = ++this.token, v = this.store.selected, proc = this.proc, prm = this.params(), mode = this.mode;
    if (mode === 'two' && this.pa === this.pb) { toast('请选择两个不同的参数', 'error'); return; }
    this.running = 1; this.label();
    const total = this.count(); let done = 0;
    const ev = async (tune: Record<string, number>) => { const r = await evaluate(applyTune(v, tune), proc, prm, 'study'); if (tk === this.token) this.bar.style.width = `${(++done / total) * 100}%`; return r.kpis; };
    const lin = (r: [number, number], n: number) => Array.from({ length: n }, (_, i) => r[0] + ((r[1] - r[0]) * i) / (n - 1));
    try {
      const base = ev({});
      let pts: Pt[] = [], sens: typeof this.sens = [];
      if (mode === 'one') pts = await Promise.all(lin(this.ra, this.na).map(async (a) => ({ a, kpis: await ev({ [this.pa]: a }) })));
      else if (mode === 'two') pts = await Promise.all(lin(this.rb, this.nb).flatMap((b) => lin(this.ra, this.na).map(async (a) => ({ a, b, kpis: await ev({ [this.pa]: a, [this.pb]: b }) }))));
      else sens = await Promise.all(TUNABLES.map(async (t) => { const x = t.get(v), d = t.abs ? (t.abs[1] - t.abs[0]) * 0.1 : Math.abs(x) * 0.1 || 0.1; const [lo, hi] = await Promise.all([ev({ [t.id]: x - d }), ev({ [t.id]: x + d })]); return { t, lo, hi, a: x - d, b: x + d }; }));
      const b0 = await base;
      if (tk !== this.token) return;
      this.base = b0; this.pts = pts; this.sens = sens; this.ran = mode;
      this.kpi = Math.min(this.kpi, b0.length - 1);
      this.renderOut();
    } catch (e) { if ((e as Error).message !== 'cancelled') toast('计算失败：' + (e as Error).message, 'error'); }
    finally { if (tk === this.token) { this.running = 0; this.bar.style.width = '0'; this.label(); } }
  }

  private kpiSelect() { return h('select', { class: 'study-kpi', onchange: (e: Event) => { this.kpi = +(e.target as HTMLSelectElement).value; this.renderOut(); } }, this.base.map((k, i) => h('option', { value: i, selected: i === this.kpi, disabled: typeof k.value !== 'number' }, `${k.label}${k.unit ? ` (${k.unit})` : ''}`))); }

  private renderOut() {
    this.plots.forEach((p) => p.destroy()); this.plots = [];
    clear(this.out);
    if (!this.ran) { this.out.append(h('div', { class: 'card study-empty' }, h('div', { class: 'sec-title' }, '选好参数，点「开始计算」'), h('p', null, `会用 ${pool.size} 个线程并行跑完所有组合，不影响其他页面操作。`))); return; }
    const p = PROCEDURE_MAP[this.proc], v = this.store.selected;
    if (this.ran === 'one') {
      const t = TUNABLE_MAP[this.pa], b = t.get(v);
      const csv = () => download(`${p.name}-${t.label}.csv`, '\ufeff' + [[`${t.label}(${t.unit})`, ...this.base.map((k) => `${k.label}(${k.unit ?? ''})`)], ...this.pts.map((q) => [q.a, ...q.kpis.map((k) => k.value)])].map((r) => r.join(',')).join('\n'), 'text/csv');
      this.out.append(h('div', { class: 'study-head' }, h('div', null, h('div', { class: 'sec-title' }, `${t.label} 对各指标的影响`), h('small', null, `${p.name}，${v.name}。橙点为当前值，点曲线可把该值存为新车型`)), h('button', { class: 'btn btn-sm', onclick: csv }, icon('download', 13), '导出 CSV')));
      const grid = h('div', { class: 'study-grid' }); this.out.append(grid);
      this.base.forEach((k, i) => {
        if (typeof k.value !== 'number') return;
        const ys = this.pts.map((q) => num(q.kpis[i]));
        if (!ys.some(Number.isFinite)) return;
        const card = h('div', { class: 'plot-card' }, h('div', { class: 'plot-head' }, h('span', { class: 'plot-title' }, k.label, h('span', { class: 'unit' }, ` ${k.unit ?? ''}`))));
        grid.append(card);
        const pl = new Plot(card); this.plots.push(pl);
        const xs = this.pts.map((q) => q.a);
        pl.setData({ series: [{ x: xs, y: ys, color: '#0071e3', label: '', width: 2 }], xLabel: `${t.label} (${t.unit})`, yLabel: '', xIsTime: true });
        pl.setCursor(null, [...xs.map((x, j) => ({ x, y: ys[j], color: '#0071e3' })), { x: b, y: k.value as number, color: '#c93400' }]);
        pl.onSeek = (x) => { const q = xs.reduce((m, c) => (Math.abs(c - x) < Math.abs(m - x) ? c : m)); this.adopt({ [t.id]: q }, `${t.label} ${q.toFixed(t.decimals)}`); };
      });
      return;
    }
    if (this.ran === 'two') {
      const ta = TUNABLE_MAP[this.pa], tb = TUNABLE_MAP[this.pb];
      const as = [...new Set(this.pts.map((q) => q.a))], bs = [...new Set(this.pts.map((q) => q.b!))].reverse();
      const vals = this.pts.map((q) => num(q.kpis[this.kpi])).filter(Number.isFinite), lo = Math.min(...vals), hi = Math.max(...vals);
      const k = this.base[this.kpi];
      const read = h('div', { class: 'heat-read' }, '移到格子上查看数值，点击可存为新车型');
      const cell = (a: number, b: number) => {
        const q = this.pts.find((x) => x.a === a && x.b === b)!, y = num(q.kpis[this.kpi]), f = hi > lo ? (y - lo) / (hi - lo) : 0.5;
        return h('button', { class: 'heat-cell', style: { background: Number.isFinite(y) ? ramp(f) : 'var(--fill)', color: f > 0.45 ? '#fff' : '#1d1d1f' }, onmouseenter: () => { read.replaceChildren(h('b', null, `${fmt(y, k.decimals ?? 2)} ${k.unit ?? ''}`), `　${ta.label} ${a.toFixed(ta.decimals)}，${tb.label} ${b.toFixed(tb.decimals)}`); }, onclick: () => this.adopt({ [ta.id]: a, [tb.id]: b }, `${ta.label} ${a.toFixed(ta.decimals)} / ${tb.label} ${b.toFixed(tb.decimals)}`) }, y === lo || y === hi ? fmt(y, k.decimals ?? 2) : this.na <= 11 ? fmt(y, k.decimals ?? 2) : '');
      };
      this.out.append(h('div', { class: 'study-head' }, h('div', null, h('div', { class: 'sec-title' }, `${ta.label} × ${tb.label}`), h('small', null, `${p.name}，${v.name}。原车 ${fmt(k.value, k.decimals ?? 2)} ${k.unit ?? ''}`)), this.kpiSelect()),
        h('div', { class: 'card heat' }, read,
          h('div', { class: 'heat-grid', style: { gridTemplateColumns: `auto repeat(${as.length}, minmax(0, 1fr))` } },
            bs.flatMap((b) => [h('span', { class: 'heat-y' }, b.toFixed(tb.decimals)), ...as.map((a) => cell(a, b))]), h('span'), as.map((a) => h('span', { class: 'heat-x' }, a.toFixed(ta.decimals)))),
          h('div', { class: 'heat-axes' }, h('span', null, `横轴：${ta.label} (${ta.unit})`), h('span', null, `纵轴：${tb.label} (${tb.unit})`), h('span', { class: 'heat-scale' }, fmt(lo, k.decimals ?? 2), ...Array.from({ length: 12 }, (_, i) => h('i', { style: { background: ramp(i / 11) } })), fmt(hi, k.decimals ?? 2)))));
      return;
    }
    const k = this.base[this.kpi], b = num(k);
    const rows = this.sens.map((s) => ({ ...s, dl: num(s.lo[this.kpi]) - b, dh: num(s.hi[this.kpi]) - b })).filter((s) => Number.isFinite(s.dl) && Number.isFinite(s.dh)).sort((x, y) => Math.max(Math.abs(y.dl), Math.abs(y.dh)) - Math.max(Math.abs(x.dl), Math.abs(x.dh))).slice(0, 16);
    const m = Math.max(1e-12, ...rows.map((r) => Math.max(Math.abs(r.dl), Math.abs(r.dh))));
    const dc = Math.max(k.decimals ?? 2, 2);
    this.out.append(h('div', { class: 'study-head' }, h('div', null, h('div', { class: 'sec-title' }, `哪些参数最影响「${k.label}」`), h('small', null, `${p.name}，${v.name}。原车 ${fmt(k.value, k.decimals ?? 2)} ${k.unit ?? ''}`)), this.kpiSelect()),
      h('div', { class: 'card tor' }, h('div', { class: 'tor-legend' }, h('span', { class: 'swatch', style: { background: '#0071e3' } }), '参数增大', h('span', { class: 'swatch', style: { background: '#aeaeb2' } }), '参数减小', h('span', { class: 'grow' }), '改动量：参数值的 10%；定位角、升力系数等为可调范围的 10%'),
        rows.map((r) => h('div', { class: 'tor-row', title: `${r.t.label}：${r.a.toFixed(r.t.decimals)} → ${r.b.toFixed(r.t.decimals)} ${r.t.unit}` }, h('span', null, r.t.label),
          h('div', { class: 'tor-bar' }, barEl(r.dl / m, '#aeaeb2'), barEl(r.dh / m, '#0071e3')), h('span', { class: 'num' }, `${r.dh >= 0 ? '+' : '−'}${Math.abs(r.dh).toFixed(dc)}`)))));
  }
  private adopt(tune: Record<string, number>, what: string) {
    if (!confirm(`把「${what}」存为新车型？`)) return;
    const v = this.store.addVehicle(applyTune(this.store.selected, tune), `${this.store.selected.name} · ${what}`);
    toast(`已保存为「${v.name}」`);
  }
}
const barEl = (f: number, c: string) => h('i', { style: { background: c, left: f < 0 ? `${50 + f * 50}%` : '50%', width: `${Math.abs(f) * 50}%` } });
/** 单色顺序色带：浅蓝 → 主题蓝 → 深蓝 */
function ramp(f: number): string {
  const s = [[226, 239, 253], [0, 113, 227], [0, 44, 92]], t = Math.min(1, Math.max(0, f)) * 2, i = Math.min(1, Math.floor(t)), k = t - i;
  return `rgb(${s[i].map((v, j) => Math.round(v + (s[i + 1][j] - v) * k)).join(',')})`;
}
