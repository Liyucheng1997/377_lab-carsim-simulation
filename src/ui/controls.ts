// 复用控件：滑块 + 数字输入、时间轴、弹层
import { h, cssVar } from './dom';

export interface NumOpts { value: number; min: number; max: number; step?: number; decimals?: number; base?: number; onInput?: (v: number) => void; onChange?: (v: number) => void }

/** 滑块与数字框联动。拖动触发 onInput，松手或回车触发 onChange；base 给出基准刻度，双击滑块回到基准 */
export function sliderInput(o: NumOpts): { el: HTMLDivElement; set: (v: number) => void } {
  const step = o.step ?? (o.max - o.min) / 200;
  const fmt = (v: number) => (o.decimals !== undefined ? v.toFixed(o.decimals) : String(+v.toPrecision(6)));
  const range = h('input', { type: 'range', min: o.min, max: o.max, step }) as HTMLInputElement;
  const num = h('input', { type: 'number', step: o.step ?? 'any' }) as HTMLInputElement;
  const paint = () => {
    const f = (v: number) => Math.min(100, Math.max(0, ((v - o.min) / (o.max - o.min || 1)) * 100));
    range.style.setProperty('--p', f(parseFloat(range.value)) + '%');
    if (o.base !== undefined) { range.style.setProperty('--b', f(o.base) + '%'); range.classList.add('has-base'); }
  };
  const set = (v: number) => { range.value = String(v); num.value = fmt(v); paint(); };
  set(o.value);
  range.addEventListener('input', () => { const v = parseFloat(range.value); num.value = fmt(v); paint(); o.onInput?.(v); });
  range.addEventListener('change', () => o.onChange?.(parseFloat(range.value)));
  range.addEventListener('dblclick', () => { if (o.base === undefined) return; set(o.base); o.onInput?.(o.base); o.onChange?.(o.base); });
  num.addEventListener('change', () => {
    let v = parseFloat(num.value);
    if (!Number.isFinite(v)) { num.value = fmt(parseFloat(range.value)); return; }
    v = Math.min(o.max, Math.max(o.min, v));
    set(v); o.onInput?.(v); o.onChange?.(v);
  });
  return { el: h('div', { class: 'slider-input' }, range, num), set };
}

export interface Span { t0: number; t1: number; kind: 'abs' | 'esc' | 'tcs' }

/** 回放时间轴：可拖拽，标出 ABS / ESC / TCS 工作区间 */
export class Timeline {
  readonly el: HTMLDivElement;
  private cv = h('canvas');
  private knob = h('div', { class: 'tl-knob' });
  private fill = h('div', { class: 'tl-fill' });
  private tip = h('div', { class: 'tl-tip' });
  private spans: Span[] = [];
  private dur = 1;
  onSeek: (t: number) => void = () => {};
  onGrab: (down: boolean) => void = () => {};

  constructor() {
    this.el = h('div', { class: 'timeline', tabIndex: 0, role: 'slider', 'aria-label': '回放时间' }, this.cv, h('div', { class: 'tl-rail' }, this.fill), this.knob, this.tip);
    let down = false;
    const at = (e: PointerEvent) => { const r = this.el.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left - 8) / (r.width - 16))) * this.dur; };
    this.el.addEventListener('pointerdown', (e) => { down = true; this.el.setPointerCapture(e.pointerId); this.onGrab(true); this.onSeek(at(e)); });
    this.el.addEventListener('pointermove', (e) => {
      const t = at(e); this.tip.textContent = t.toFixed(2) + ' s'; this.tip.style.left = `calc(8px + ${(t / this.dur) * 100}% - ${(t / this.dur) * 16}px)`;
      if (down) this.onSeek(t);
    });
    const up = () => { if (down) { down = false; this.onGrab(false); } };
    this.el.addEventListener('pointerup', up); this.el.addEventListener('pointercancel', up);
    new ResizeObserver(() => this.draw()).observe(this.el);
    window.addEventListener('vdlab-theme', () => this.draw());
  }
  setData(dur: number, spans: Span[]) { this.dur = Math.max(dur, 1e-3); this.spans = spans; this.draw(); }
  set(t: number) { const p = (t / this.dur) * 100; const x = `calc(8px + ${p}% - ${(p / 100) * 16}px)`; this.knob.style.left = x; this.fill.style.width = p + '%'; }
  private draw() {
    const r = this.el.getBoundingClientRect(), d = devicePixelRatio || 1;
    this.cv.width = r.width * d; this.cv.height = r.height * d;
    const g = this.cv.getContext('2d')!; g.scale(d, d);
    const col = { abs: cssVar('--danger'), esc: cssVar('--warning'), tcs: cssVar('--success') };
    const row = { abs: 0, esc: 1, tcs: 2 };
    for (const s of this.spans) {
      const x0 = 8 + (s.t0 / this.dur) * (r.width - 16), x1 = 8 + (s.t1 / this.dur) * (r.width - 16);
      g.fillStyle = col[s.kind]; g.globalAlpha = 0.85; g.beginPath(); g.roundRect(x0, r.height - 9 + row[s.kind] * 3, Math.max(2, x1 - x0), 2, 1); g.fill();
    }
  }
}

/** 模态弹层；返回关闭函数 */
export function modal(content: HTMLElement, cls = ''): () => void {
  const box = h('div', { class: 'modal-box ' + cls }, content);
  const mask = h('div', { class: 'modal-mask', onclick: (e: Event) => { if (e.target === mask) close(); } }, box);
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const close = () => { mask.classList.add('out'); document.removeEventListener('keydown', key, true); setTimeout(() => mask.remove(), 160); };
  document.addEventListener('keydown', key, true);
  document.body.appendChild(mask);
  return close;
}
