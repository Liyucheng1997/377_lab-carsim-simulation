// Worker 池：排队、进度、取消
import type { KPI, SimResult } from '../core/types';
import type { VehicleParams } from '../core/params';
import type { VerifyResult } from '../core/verify';
import type { Job } from './sim.worker';

type Req = Job extends infer J ? (J extends Job ? Omit<J, 'id'> : never) : never;
interface Pending { req: Req; res: (d: any) => void; rej: (e: Error) => void; progress?: (f: number) => void; tag?: string }

class Pool {
  private idle: Worker[] = [];
  private all = 0;
  private readonly max = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
  private queue: Pending[] = [];
  private seq = 0;
  get size() { return this.max; }

  submit<T>(req: Req, opts: { progress?: (f: number) => void; tag?: string; front?: boolean } = {}): Promise<T> {
    return new Promise((res, rej) => {
      const p: Pending = { req, res, rej, progress: opts.progress, tag: opts.tag };
      if (opts.front) this.queue.unshift(p); else this.queue.push(p);
      this.pump();
    });
  }
  /** 丢弃仍在排队的同类任务 */
  cancel(tag: string) {
    this.queue = this.queue.filter((p) => { if (p.tag !== tag) return true; p.rej(new Error('cancelled')); return false; });
  }
  private pump() {
    while (this.queue.length) {
      let w = this.idle.pop();
      if (!w) {
        if (this.all >= this.max) return;
        w = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
        this.all++;
      }
      const p = this.queue.shift()!, id = ++this.seq, wk = w;
      const done = () => { wk.onmessage = wk.onerror = null; this.idle.push(wk); this.pump(); };
      wk.onmessage = (e) => {
        const m = e.data;
        if (m.id !== id) return;
        if (m.progress !== undefined) { p.progress?.(m.progress); return; }
        done();
        if (m.ok) p.res(m.data); else p.rej(new Error(m.error));
      };
      wk.onerror = (e) => { wk.terminate(); this.all--; p.rej(new Error(e.message || 'Worker 启动失败')); this.pump(); };
      wk.postMessage({ ...p.req, id });
    }
  }
}
export const pool = new Pool();

export const simulate = (vp: VehicleParams, proc: string, params: Record<string, any>, o: { name?: string; color?: string; progress?: (f: number) => void; tag?: string } = {}) =>
  pool.submit<SimResult>({ kind: 'run', vp, proc, params, name: o.name, color: o.color }, { progress: o.progress, tag: o.tag, front: true });
export const evaluate = (vp: VehicleParams, proc: string, params: Record<string, any>, tag: string) =>
  pool.submit<{ kpis: KPI[]; warnings: string[] }>({ kind: 'kpi', vp, proc, params }, { tag });
export const verifyCase = (caseId: string) => pool.submit<{ res: VerifyResult[]; ms: number }>({ kind: 'verify', caseId });
