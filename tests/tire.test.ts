import { describe, it, expect } from 'vitest';
import { TireModel, newTireOutput, parseTir } from '../src/core/tire';
import { BUILTIN_VEHICLES } from '../src/core/params';

const tp = BUILTIN_VEHICLES[0].tireFront;
const tm = new TireModel(tp);
const out = newTireOutput();
const fz = tp.nominalLoad;

describe('轮胎魔术公式', () => {
  it('零滑移时无纵向/侧向力', () => {
    tm.compute(0, 0, 0, fz, 1, out);
    expect(Math.abs(out.fx)).toBeLessThan(1e-9);
    expect(Math.abs(out.fy)).toBeLessThan(1e-9);
  });

  it('力关于滑移量奇对称', () => {
    tm.compute(0.05, 0.03, 0, fz, 1, out);
    const a = { ...out };
    tm.compute(-0.05, -0.03, 0, fz, 1, out);
    expect(out.fx).toBeCloseTo(-a.fx, 6);
    expect(out.fy).toBeCloseTo(-a.fy, 6);
  });

  it('小侧偏角时斜率等于侧偏刚度', () => {
    const a = 1e-4;
    tm.compute(0, a, 0, fz, 1, out);
    expect(-out.fy / a / tm.corneringStiffness(fz)).toBeCloseTo(1, 3); // ISO：正侧偏角产生负侧向力
    expect(tm.corneringStiffness(fz) / fz).toBeCloseTo(tp.kyCoeff, 6);
  });

  it('峰值侧向力约等于 μy·Fz，且随路面附着系数缩放', () => {
    let peak = 0;
    for (let d = 0; d < 30; d += 0.1) {
      tm.compute(0, Math.tan((d * Math.PI) / 180), 0, fz, 1, out);
      peak = Math.max(peak, -out.fy);
    }
    expect(peak / fz).toBeGreaterThan(tp.muY * 0.97);
    expect(peak / fz).toBeLessThan(tp.muY * 1.01);
    tm.compute(0, Math.tan((8 * Math.PI) / 180), 0, fz, 0.3, out);
    expect(Math.abs(out.fy) / fz).toBeLessThanOrEqual(0.3 * tp.muY + 1e-6);
  });

  it('联合滑移不超出摩擦椭圆', () => {
    for (const k of [-0.5, -0.1, 0.05, 0.2]) {
      for (const d of [2, 6, 12]) {
        tm.compute(k, Math.tan((d * Math.PI) / 180), 0, fz, 1, out);
        const e = (out.fx / (tp.muX * fz)) ** 2 + (out.fy / (tp.muY * fz)) ** 2;
        expect(e).toBeLessThanOrEqual(1.05); // MF 的联合滑移由权函数近似摩擦椭圆，允许少量超出
      }
    }
  });

  it('离地车轮不产生力', () => {
    tm.compute(0.1, 0.1, 0, 0, 1, out);
    expect(out.fx).toBe(0);
    expect(out.fy).toBe(0);
  });

  it('回正力矩使车轮趋向减小侧偏角，大侧偏角时衰减', () => {
    tm.compute(0, 0.03, 0, fz, 1, out);
    const small = out.mz, trail = Math.abs(out.mz / out.fy);
    expect(Math.sign(out.mz)).toBe(-Math.sign(out.fy));
    expect(trail).toBeGreaterThan(tp.pneumaticTrail * 0.6);
    expect(trail).toBeLessThan(tp.pneumaticTrail * 1.1);
    tm.compute(0, 0.3, 0, fz, 1, out);
    expect(Math.abs(out.mz)).toBeLessThan(Math.abs(small) * 0.6);
  });

  it('外倾推力方向：顶部右倾（ISO 正侧倾角）产生向右的力', () => {
    tm.compute(0, 0, Math.sin(0.05), fz, 1, out);
    expect(out.fy).toBeLessThan(0);
    expect(-out.fy / 0.05 / tm.camberStiffness(fz)).toBeCloseTo(1, 1);
  });

  it('.tir 文件：解析键值、注释与科学计数，并用于计算', () => {
    const c = tm.c;
    const text = ['[MDI_HEADER]', "FILE_TYPE = 'tir'", '$ comment', '[VERTICAL]', `FNOMIN = ${c.FNOMIN} $nominal`, ...Object.entries(c).filter(([k]) => k !== 'FNOMIN').map(([k, v]) => `${k.padEnd(12)} = ${v.toExponential(10)}   $x`)].join('\n');
    const t2 = new TireModel({ ...tp, tir: parseTir(text) });
    const o2 = newTireOutput();
    for (const [k, a] of [[0, 0.05], [-0.1, 0.02], [0.05, -0.1]]) {
      tm.compute(k, a, 0.03, 5000, 0.8, out);
      t2.compute(k, a, 0.03, 5000, 0.8, o2);
      expect(o2.fx).toBeCloseTo(out.fx, 3);
      expect(o2.fy).toBeCloseTo(out.fy, 3);
      expect(o2.mz).toBeCloseTo(out.mz, 3);
    }
    expect(() => parseTir('[X]\nPCX1 = 1.6')).toThrow();
  });
});
