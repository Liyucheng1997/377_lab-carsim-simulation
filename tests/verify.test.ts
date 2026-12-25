import { describe, it, expect } from 'vitest';
import { VERIFY_CASES, errorOf, passed } from '../src/core/verify';

describe('整车模型 vs 解析解 / 守恒律', () => {
  for (const c of VERIFY_CASES) {
    it.concurrent(`${c.group} · ${c.name}`, () => {
      const rs = [c.run()].flat();
      for (const r of rs) {
        const msg = `理论 ${r.theory.toPrecision(5)} / 仿真 ${r.sim.toPrecision(5)} ${r.unit}，误差 ${r.absTol ? errorOf(r).toPrecision(3) + r.unit : (errorOf(r) * 100).toFixed(2) + '%'}`;
        console.log(`[${passed(r) ? 'ok' : 'FAIL'}] ${c.id}: ${msg}`);
        expect(passed(r), msg).toBe(true);
      }
    }, 60000);
  }
});
