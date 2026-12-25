// 仿真 Worker：在后台线程运行工况、参数扫描与验证，界面不卡顿
import { runSimulation } from '../core/simulator';
import { PROCEDURE_MAP } from '../core/procedures';
import { VERIFY_CASES } from '../core/verify';
import type { VehicleParams } from '../core/params';

export type Job =
  | { id: number; kind: 'run'; vp: VehicleParams; proc: string; params: Record<string, any>; name?: string; color?: string }
  | { id: number; kind: 'kpi'; vp: VehicleParams; proc: string; params: Record<string, any> }
  | { id: number; kind: 'verify'; caseId: string };

self.onmessage = (e: MessageEvent<Job>) => {
  const j = e.data;
  try {
    if (j.kind === 'verify') {
      const t0 = performance.now();
      const res = [VERIFY_CASES.find((c) => c.id === j.caseId)!.run()].flat();
      self.postMessage({ id: j.id, ok: true, data: { res, ms: performance.now() - t0 } });
      return;
    }
    const r = runSimulation(j.vp, PROCEDURE_MAP[j.proc], j.params, j.kind === 'run' ? { name: j.name, color: j.color, onProgress: (f) => self.postMessage({ id: j.id, progress: f }) } : { outputRate: 50 });
    if (j.kind === 'kpi') { self.postMessage({ id: j.id, ok: true, data: { kpis: r.kpis, warnings: r.warnings } }); return; }
    // 压紧缓冲区后零拷贝转移
    const tr: ArrayBuffer[] = [];
    r.t = r.t.slice(); tr.push(r.t.buffer as ArrayBuffer);
    for (const k of Object.keys(r.ch)) { r.ch[k] = r.ch[k].slice(); tr.push(r.ch[k].buffer as ArrayBuffer); }
    (self as unknown as Worker).postMessage({ id: j.id, ok: true, data: r }, tr);
  } catch (err) {
    self.postMessage({ id: j.id, ok: false, error: (err as Error).message });
  }
};
