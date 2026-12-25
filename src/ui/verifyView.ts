// 模型验证页：在浏览器里现场运行全部验证算例，逐项给出理论值、仿真值与误差
import { VERIFY_CASES, errorOf, passed, type VerifyResult } from '../core/verify';
import { h, clear, secHead } from './dom';
import { icon } from './icons';
import { verifyCase } from './runner';

export class VerifyView {
  readonly el: HTMLDivElement;
  private body = h('div', { class: 'vf-groups' });
  private sum = h('div', { class: 'vf-sum' });
  private btn: HTMLButtonElement;
  private started = false;

  constructor() {
    this.btn = h('button', { class: 'btn btn-primary', onclick: () => this.runAll() }, icon('play', 13), '全部重新运行');
    this.el = h('div', { class: 'view help-wrap' }, h('div', { class: 'vf' },
      h('div', { class: 'card vf-head' },
        h('div', null, h('div', { class: 'eyebrow' }, 'Verification'), h('h1', null, '每个公式都能当场核对'),
          h('p', null, '下面每一项都在你的浏览器里现场计算：左边是教科书解析解、守恒律或标准给定值，右边是整车模型仿真出来的数。改动物理代码后重跑一遍，就知道有没有改坏。')),
        h('div', { class: 'vf-side' }, this.sum, this.btn)),
      this.body,
      h('p', { class: 'pe-tip' }, '这里验证的是“方程解得对不对”。模型与某台真实车辆的吻合程度取决于输入参数，工程使用时应再用该车的实测数据标定。')));
  }
  show() { if (!this.started) { this.started = true; this.runAll(); } }

  private async runAll() {
    this.btn.disabled = true;
    clear(this.body);
    let ok = 0, bad = 0, done = 0;
    const upd = () => { this.sum.replaceChildren(h('b', { class: bad ? 'fail' : '' }, `${ok}`), h('span', null, ` / ${ok + bad} 项通过${done < VERIFY_CASES.length ? '，计算中…' : ''}`)); };
    upd();
    const groups = new Map<string, HTMLElement>();
    const jobs = VERIFY_CASES.map(async (c) => {
      let g = groups.get(c.group);
      if (!g) { g = h('div', { class: 'vf-list' }); groups.set(c.group, g); this.body.append(h('div', { class: 'card' }, secHead('', c.group), g)); }
      const st = h('span', { class: 'vf-state' }, '计算中'), tb = h('tbody');
      g.append(h('div', { class: 'vf-item' }, h('div', { class: 'vf-title' }, h('b', null, c.name), st), h('div', { class: 'vf-basis' }, c.basis), h('table', { class: 'kpi vf-table' }, h('thead', null, h('tr', null, h('th', null, ''), h('th', null, '理论'), h('th', null, '仿真'), h('th', null, '误差'))), tb)));
      try {
        const { res } = await verifyCase(c.id);
        const n = res.filter(passed).length; ok += n; bad += res.length - n;
        const f = (r: VerifyResult, v: number) => v.toFixed(r.decimals ?? 2);
        res.forEach((r, i) => { const e = errorOf(r), p = passed(r); tb.append(h('tr', null, h('td', null, r.label ?? (res.length > 1 ? `${i + 1}` : '')), h('td', { class: 'num' }, f(r, r.theory), h('span', { class: 'unit' }, ' ' + r.unit)), h('td', { class: 'num' }, f(r, r.sim)), h('td', { class: 'num ' + (p ? 'ok' : 'fail') }, r.absTol ? `${e.toPrecision(2)} ${r.unit}` : `${(e * 100).toFixed(2)}%`))); });
        st.replaceChildren(h('span', { class: 'verdict ' + (n === res.length ? 'pass' : 'fail') }, n === res.length ? '通过' : '未通过'));
      } catch (e) { bad++; st.textContent = '出错：' + (e as Error).message; }
      done++; upd();
    });
    await Promise.all(jobs);
    this.btn.disabled = false;
  }
}
