import { describe, it, expect } from 'vitest';
import { BUILTIN_VEHICLES, cloneVehicle, computeDerived } from '../src/core/params';
import { PROCEDURE_MAP, defaultParams } from '../src/core/procedures';
import { runSimulation } from '../src/core/simulator';
import type { SimResult } from '../src/core/types';

const kpi = (r: SimResult, label: string) => {
  const k = r.kpis.find((x) => x.label.startsWith(label));
  if (!k) throw new Error('缺少指标 ' + label);
  return k.value as number;
};
const run = (vi: number, id: string, over: Record<string, any> = {}) => {
  const p = PROCEDURE_MAP[id];
  return runSimulation(BUILTIN_VEHICLES[vi], p, { ...defaultParams(p), ...over });
};

describe('工况结果处于工程合理范围', () => {
  it('0–100 km/h 加速时间', () => {
    const t = kpi(run(0, 'accel'), '0–100');
    expect(t).toBeGreaterThan(6.5);
    expect(t).toBeLessThan(11);
    expect(kpi(run(3, 'accel'), '0–100')).toBeLessThan(5);
  });

  it('100–0 km/h 制动距离（干沥青 + ABS）', () => {
    for (const vi of [0, 1, 2, 3]) {
      const d = kpi(run(vi, 'brake'), '制动距离');
      expect(d).toBeGreaterThan(33);
      expect(d).toBeLessThan(48);
    }
  });

  it('低附着路面制动距离按 μ 增加', () => {
    const dry = kpi(run(0, 'brake'), '制动距离');
    const wet = kpi(run(0, 'brake', { mu: 0.5 }), '制动距离');
    expect(wet / dry).toBeGreaterThan(1.7);
    expect(wet / dry).toBeLessThan(2.4);
  });

  it('稳态回转：不足转向且侧倾梯度合理', () => {
    const r = run(0, 'const-radius');
    expect(kpi(r, '不足转向度')).toBeGreaterThan(0.8);
    expect(kpi(r, '不足转向度')).toBeLessThan(5);
    expect(kpi(r, '侧倾梯度')).toBeGreaterThan(2);
    expect(kpi(r, '侧倾梯度')).toBeLessThan(7);
    expect(kpi(r, '最大稳态侧向加速度')).toBeGreaterThan(0.75);
  });

  it('SUV 侧倾梯度大于跑车', () => {
    expect(kpi(run(2, 'const-radius'), '侧倾梯度')).toBeGreaterThan(kpi(run(3, 'const-radius'), '侧倾梯度'));
  });

  it('角阶跃：横摆角速度响应时间 0.08–0.4 s', () => {
    const t = kpi(run(1, 'step-steer'), '横摆角速度响应时间');
    expect(t).toBeGreaterThan(0.08);
    expect(t).toBeLessThan(0.4);
  });

  it('双移线与对开路面制动在默认参数下通过', () => {
    for (const vi of [0, 1, 2, 3]) {
      expect(kpi(run(vi, 'dlc'), '越出通道路段数')).toBe(0);
      expect(Math.abs(kpi(run(vi, 'split-mu'), '最大横摆角'))).toBeLessThan(10);
    }
  });

  it('ESC 改善正弦停滞工况的横摆收敛', () => {
    const off = run(1, 'sine-dwell', { esc: 'off', ampMode: 'deg', amp: 270 });
    const on = run(1, 'sine-dwell', { esc: 'on', ampMode: 'deg', amp: 270 });
    const yOn = Math.abs(kpi(on, '横摆角速度比 @COS+1.0s'));
    const yOff = Math.abs(kpi(off, '横摆角速度比 @COS+1.0s'));
    expect(yOn).toBeLessThan(35);
    expect(yOn).toBeLessThanOrEqual(yOff + 1e-6);
  });

  it('赛道圈速：跑车快于 SUV', () => {
    expect(kpi(run(3, 'lap'), '圈速')).toBeLessThan(kpi(run(2, 'lap'), '圈速'));
  });

  it('频响：低频横摆增益与线性模型一致，共振频率 0.7–2 Hz', () => {
    const r = run(1, 'freq');
    const vp = BUILTIN_VEHICLES[1], d = computeDerived(vp), u = 100 / 3.6;
    const g = u / (vp.body.wheelbase + d.kus * u * u) / vp.steering.ratio;
    expect(kpi(r, '低频横摆角速度增益') / g).toBeGreaterThan(0.93);
    expect(kpi(r, '低频横摆角速度增益') / g).toBeLessThan(1.1);
    expect(kpi(r, '横摆共振频率')).toBeGreaterThan(0.7);
    expect(kpi(r, '横摆共振频率')).toBeLessThan(2);
  });

  it('坡道驻车不溜车；热衰退工况盘温随制动次数累积', () => {
    expect(kpi(run(0, 'hill'), '驻车保持位移')).toBeLessThan(2);
    expect(kpi(run(2, 'fade'), '前盘最高温度')).toBeGreaterThan(250);
  });

  it('三维山地赛道可跑完一圈且不冲出路面', () => {
    const r = run(1, 'lap', { track: 'hill' });
    expect(kpi(r, '圈速')).toBeGreaterThan(50);
    expect(kpi(r, '最大路径偏差')).toBeLessThan(3);
    const z = r.ch.Z;
    expect(Math.max(...z) - Math.min(...z)).toBeGreaterThan(15);
  });

  it('高重心车辆在高附着路面急转会侧翻，标准车不会', () => {
    const p = PROCEDURE_MAP.fishhook;
    const tall = cloneVehicle(BUILTIN_VEHICLES[2]);
    tall.body.cgHeight = 1.15;
    const over = { ...defaultParams(p), mu: 1.2, esc: 'off', speed: 90 };
    expect(runSimulation(tall, p, over).warnings.join()).toContain('侧翻');
    expect(runSimulation(BUILTIN_VEHICLES[2], p, over).warnings.join()).not.toContain('侧翻');
  });
});

describe('紧急避障', () => {
  it.each(BUILTIN_VEHICLES.map((v, i) => [v.name, i] as const))('%s 在 62 km/h 通过，车速足够高时失败', (_n, i) => {
    expect(kpi(run(i, 'moose'), '越出通道路段数')).toBe(0);
    expect(kpi(run(i, 'moose', { speed: 95 }), '越出通道路段数')).toBeGreaterThan(0);
  });
});
