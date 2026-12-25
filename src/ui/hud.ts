// 视口左下角的紧凑仪表条：车速、档位、踏板、方向盘、G-G 圆、主动安全指示
import { h, cssVar } from './dom';

export interface HudData {
  t?: number;
  speed: number; // km/h
  gear: number;
  rpm: number;
  sw: number; // deg
  torque?: number; // 方向盘力矩 N·m
  ax: number; // g
  ay: number; // g
  r: number; // deg/s
  beta: number; // deg
  roll: number; // deg
  throttle: number; // 0..1
  brake: number; // 0..1
  abs: boolean;
  esc: boolean;
  tcs: boolean;
}

const WHEEL_SVG = `<svg viewBox="-50 -50 100 100">
<circle r="43" fill="none" stroke="currentColor" stroke-width="7"/>
<circle r="11" fill="currentColor"/>
<path d="M-41 4 L-10 7 L-10 -5 L-41 -6 Z M41 4 L10 7 L10 -5 L41 -6 Z M-6 10 L6 10 L5 41 L-5 41 Z" fill="currentColor"/>
<rect x="-4.5" y="-49" width="9" height="11" rx="2" style="fill:var(--primary)"/></svg>`;

export const gearText = (g: number, speed = 1) => (g < 0 ? 'R' : g === 0 ? 'N' : Math.abs(speed) < 0 ? 'P' : String(g));

export class Hud {
  readonly el: HTMLDivElement;
  private q: Record<string, HTMLElement> = {};
  private wheel: HTMLDivElement;
  private gg: HTMLCanvasElement;
  private trail: [number, number][] = [];
  private lastT = -1;

  constructor(parent: HTMLElement) {
    const el = (key: string, cls: string, tag: 'div' | 'span' | 'b' = 'div') => (this.q[key] = h(tag, { class: cls }));
    this.wheel = h('div', { class: 'hud-wheel' });
    this.wheel.innerHTML = WHEEL_SVG;
    this.gg = h('canvas', { class: 'hud-gg', width: 144, height: 144 });
    const cell = (key: string, label: string, unit: string) => h('div', { class: 'hud-cell' }, h('span', null, label), h('div', null, (this.q[key] = h('b', null, '0')), h('i', null, unit)));
    const lamp = (key: string, text: string) => (this.q[key] = h('span', { class: 'lamp' }, text));
    this.el = h('div', { class: 'hud' },
      h('div', { class: 'hud-main' }, el('speed', 'hud-speed'), h('div', { class: 'hud-unit' }, 'km/h'), h('div', { class: 'hud-sub' }, el('gear', 'hud-gear', 'b'), el('rpm', 'hud-rpm', 'span'))),
      h('div', { class: 'hud-bars' }, h('div', { class: 'bar' }, el('thr', 'bar-fill thr')), h('div', { class: 'bar' }, el('brk', 'bar-fill brk')), h('span', null, '油'), h('span', null, '刹')),
      h('div', { class: 'hud-wheel-box' }, this.wheel, el('sw', 'hud-sw')),
      this.gg,
      h('div', { class: 'hud-grid' }, cell('r', '横摆', '°/s'), cell('beta', '侧偏', '°'), cell('roll', '侧倾', '°')),
      h('div', { class: 'hud-lamps' }, lamp('abs', 'ABS'), lamp('esc', 'ESC'), lamp('tcs', 'TCS')),
    );
    parent.appendChild(this.el);
  }

  update(d: HudData) {
    const q = this.q;
    q.speed.textContent = Math.abs(d.speed).toFixed(0);
    q.gear.textContent = gearText(d.gear);
    q.rpm.textContent = `${(Math.round(d.rpm / 50) * 50).toFixed(0)} rpm`;
    q.sw.textContent = `${d.sw.toFixed(0)}°`;
    (this.wheel.firstElementChild as SVGElement).style.transform = `rotate(${-d.sw}deg)`;
    q.r.textContent = d.r.toFixed(1);
    q.beta.textContent = d.beta.toFixed(1);
    q.roll.textContent = d.roll.toFixed(1);
    q.thr.style.height = `${Math.min(100, d.throttle * 100)}%`;
    q.brk.style.height = `${Math.min(100, d.brake * 100)}%`;
    q.abs.classList.toggle('on', d.abs);
    q.esc.classList.toggle('on', d.esc);
    q.tcs.classList.toggle('on', d.tcs);
    if (d.t !== undefined && d.t < this.lastT) this.trail = [];
    this.lastT = d.t ?? 0;
    this.drawGG(d.ay, d.ax);
  }

  private drawGG(ay: number, ax: number) {
    const c = this.gg, g = c.getContext('2d')!, S = c.width, m = S / 2, k = (S / 2 - 8) / 1.2;
    g.clearRect(0, 0, S, S);
    g.strokeStyle = cssVar('--line-strong'); g.lineWidth = 1.5;
    for (const r of [0.4, 0.8, 1.2]) { g.globalAlpha = r === 1.2 ? 1 : 0.5; g.beginPath(); g.arc(m, m, r * k, 0, 7); g.stroke(); }
    g.globalAlpha = 0.5; g.beginPath(); g.moveTo(8, m); g.lineTo(S - 8, m); g.moveTo(m, 8); g.lineTo(m, S - 8); g.stroke();
    this.trail.push([ay, ax]); if (this.trail.length > 70) this.trail.shift();
    const col = cssVar('--primary');
    g.fillStyle = col; this.trail.forEach(([a, b], i) => { g.globalAlpha = (i / this.trail.length) * 0.35; g.beginPath(); g.arc(m - a * k, m - b * k, 3, 0, 7); g.fill(); });
    g.globalAlpha = 1; g.beginPath(); g.arc(m - ay * k, m - ax * k, 7, 0, 7); g.fill();
    g.fillStyle = cssVar('--text-2'); g.font = '600 20px -apple-system, "Segoe UI", sans-serif'; g.textAlign = 'right'; g.fillText(Math.hypot(ax, ay).toFixed(2), S - 2, S - 4);
  }
}
