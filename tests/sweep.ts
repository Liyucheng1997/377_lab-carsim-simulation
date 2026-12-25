// 车型 × 全部工况的稳定性扫描；每个车型一个测试文件，便于 vitest 并行
import { describe, it, expect } from 'vitest';
import { BUILTIN_VEHICLES } from '../src/core/params';
import { PROCEDURES, defaultParams } from '../src/core/procedures';
import { runSimulation } from '../src/core/simulator';

export function sweepVehicle(i: number) {
  const vp = BUILTIN_VEHICLES[i];
  describe(`${vp.name} 全工况稳定运行`, () => {
    for (const p of PROCEDURES) {
      it(p.name, () => {
        const r = runSimulation(vp, p, defaultParams(p));
        expect(r.warnings).toEqual([]);
        expect(r.n).toBeGreaterThan(50);
        for (const key of Object.keys(r.ch)) if (key !== 'VTarget') expect(r.ch[key].every((x) => Number.isFinite(x)), key).toBe(true);
        expect(r.kpis.length).toBeGreaterThan(3);
      }, 30000);
    }
  });
}
