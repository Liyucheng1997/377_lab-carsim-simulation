// 可调参数目录：供"即时调校"与"参数研究"共用
import type { VehicleParams } from './params';

export interface Tunable {
  id: string;
  group: string;
  label: string;
  unit: string;
  get: (v: VehicleParams) => number;
  set: (v: VehicleParams, x: number) => void;
  /** 相对基准值的默认上下限比例；abs 为绝对范围 */
  rel?: [number, number];
  abs?: [number, number];
  decimals: number;
}

type Num = Record<string, number>;
const path = (p: string) => p.split('.');
function field(id: string, group: string, label: string, unit: string, decimals: number, range: { rel?: [number, number]; abs?: [number, number] } = {}): Tunable {
  const [a, b] = path(id);
  return {
    id, group, label, unit, decimals, rel: range.abs ? undefined : range.rel ?? [0.5, 1.8], abs: range.abs,
    get: (v) => ((v as any)[a] as Num)[b],
    set: (v, x) => { ((v as any)[a] as Num)[b] = x; },
  };
}
/** 成组缩放：以第一个字段为显示值，其余按比例跟随 */
function linked(id: string, group: string, label: string, unit: string, decimals: number, obj: string, keys: string[], rel: [number, number]): Tunable {
  return {
    id, group, label, unit, decimals, rel,
    get: (v) => ((v as any)[obj] as Num)[keys[0]],
    set: (v, x) => { const o = (v as any)[obj] as Num, k = x / o[keys[0]]; for (const q of keys) o[q] *= k; },
  };
}

export const TUNABLES: Tunable[] = [
  field('suspFront.springRate', '悬架', '前弹簧刚度', 'N/m', 0),
  field('suspRear.springRate', '悬架', '后弹簧刚度', 'N/m', 0),
  field('suspFront.arbRate', '悬架', '前稳定杆刚度', 'N/m', 0, { rel: [0, 2.5] }),
  field('suspRear.arbRate', '悬架', '后稳定杆刚度', 'N/m', 0, { rel: [0, 4] }),
  linked('suspFront.damping', '悬架', '前减振器阻尼（复原）', 'N·s/m', 0, 'suspFront', ['damperRebound', 'damperBump'], [0.3, 2.2]),
  linked('suspRear.damping', '悬架', '后减振器阻尼（复原）', 'N·s/m', 0, 'suspRear', ['damperRebound', 'damperBump'], [0.3, 2.2]),
  field('suspFront.rollCenterHeight', '悬架', '前侧倾中心高度', 'm', 3, { abs: [-0.05, 0.25] }),
  field('suspRear.rollCenterHeight', '悬架', '后侧倾中心高度', 'm', 3, { abs: [-0.05, 0.3] }),
  field('suspFront.toeStatic', '定位', '前轮前束', 'deg', 2, { abs: [-0.5, 0.5] }),
  field('suspRear.toeStatic', '定位', '后轮前束', 'deg', 2, { abs: [-0.5, 0.6] }),
  field('suspFront.camberStatic', '定位', '前轮外倾', 'deg', 1, { abs: [-4, 1] }),
  field('suspRear.camberStatic', '定位', '后轮外倾', 'deg', 1, { abs: [-4, 1] }),
  field('suspFront.complianceSteer', '定位', '前侧向力柔度转向', 'deg/kN', 2, { abs: [-0.2, 0.5] }),
  field('suspRear.complianceSteer', '定位', '后侧向力柔度转向', 'deg/kN', 2, { abs: [-0.2, 0.3] }),
  field('body.sprungMass', '车身', '簧上质量', 'kg', 0, { rel: [0.7, 1.4] }),
  field('body.cgHeight', '车身', '簧上质心高度', 'm', 3, { rel: [0.6, 1.6] }),
  field('body.cgToFront', '车身', '质心至前轴距离', 'm', 3, { rel: [0.75, 1.25] }),
  field('body.izz', '车身', '横摆转动惯量', 'kg·m²', 0, { rel: [0.6, 1.6] }),
  linked('tireFront.mu', '轮胎', '前轮附着系数', '-', 2, 'tireFront', ['muY', 'muX'], [0.6, 1.4]),
  linked('tireRear.mu', '轮胎', '后轮附着系数', '-', 2, 'tireRear', ['muY', 'muX'], [0.6, 1.4]),
  field('tireFront.kyCoeff', '轮胎', '前轮侧偏刚度系数', '1/rad', 1, { rel: [0.6, 1.5] }),
  field('tireRear.kyCoeff', '轮胎', '后轮侧偏刚度系数', '1/rad', 1, { rel: [0.6, 1.5] }),
  field('tireFront.relaxY', '轮胎', '前轮侧向松弛长度', 'm', 2, { rel: [0.3, 2.5] }),
  {
    id: 'brakes.bias', group: '制动', label: '前轴制动力分配', unit: '%', decimals: 1, abs: [45, 85],
    get: (v) => (100 * v.brakes.frontGain) / (v.brakes.frontGain + v.brakes.rearGain),
    set: (v, x) => { const s = v.brakes.frontGain + v.brakes.rearGain; v.brakes.frontGain = (s * x) / 100; v.brakes.rearGain = s - v.brakes.frontGain; },
  },
  field('steering.ratio', '转向', '转向传动比', '-', 1, { rel: [0.6, 1.5] }),
  field('steering.compliance', '转向', '转向系柔度', 'deg/100N·m', 3, { rel: [0, 3] }),
  field('powertrain.lsdBias', '动力', '限滑差速器锁止系数', '-', 2, { abs: [0, 0.8] }),
  field('powertrain.finalDrive', '动力', '主减速比', '-', 2, { rel: [0.7, 1.4] }),
  field('aero.clFront', '空气动力', '前轴升力系数', '-', 2, { abs: [-0.8, 0.3] }),
  field('aero.clRear', '空气动力', '后轴升力系数', '-', 2, { abs: [-1.2, 0.3] }),
];
export const TUNABLE_MAP = Object.fromEntries(TUNABLES.map((t) => [t.id, t]));

export function rangeOf(t: Tunable, base: VehicleParams): [number, number] {
  if (t.abs) return t.abs;
  const b = t.get(base);
  const [a, c] = [b * t.rel![0], b * t.rel![1]];
  return b === 0 ? [0, 1] : a < c ? [a, c] : [c, a];
}
export function applyTune(base: VehicleParams, tune: Record<string, number>): VehicleParams {
  const v = JSON.parse(JSON.stringify(base)) as VehicleParams;
  for (const [id, x] of Object.entries(tune)) TUNABLE_MAP[id]?.set(v, x);
  return v;
}
