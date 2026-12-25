// 实时驾驶音效：发动机阶次 / 电机啸叫、轮胎摩擦、风噪，全部由 WebAudio 合成
export class EngineSound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private osc: { o: OscillatorNode; g: GainNode; k: number }[] = [];
  private sq!: GainNode; private sqF!: BiquadFilterNode; private wind!: GainNode; private lp!: BiquadFilterNode;
  on = true;

  start(ev: boolean, cylinders = 4) {
    this.stop();
    if (!this.on) return;
    try { this.ctx = new AudioContext(); } catch { return; }
    const c = this.ctx;
    this.master = c.createGain(); this.master.gain.value = 0; this.master.connect(c.destination);
    this.lp = c.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 900; this.lp.connect(this.master);
    // 发动机主阶次 = 转频 × 缸数/2
    const main = cylinders / 2;
    const orders: [number, number, OscillatorType][] = ev ? [[8, 0.05, 'sine'], [24, 0.025, 'sine'], [1, 0.02, 'triangle']] : [[main, 0.3, 'sawtooth'], [main / 2, 0.16, 'triangle'], [main * 2, 0.09, 'sawtooth'], [main * 1.5, 0.05, 'triangle']];
    this.osc = orders.map(([k, a, type]) => { const o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.value = 30; g.gain.value = a; o.connect(g).connect(this.lp); o.start(); return { o, g, k }; });
    const n = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), d = n.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = () => { const s = c.createBufferSource(); s.buffer = n; s.loop = true; s.start(); return s; };
    this.sq = c.createGain(); this.sq.gain.value = 0; this.sqF = c.createBiquadFilter(); this.sqF.type = 'bandpass'; this.sqF.frequency.value = 950; this.sqF.Q.value = 7; src().connect(this.sqF).connect(this.sq).connect(this.master);
    this.wind = c.createGain(); this.wind.gain.value = 0; const wf = c.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 520; src().connect(wf).connect(this.wind).connect(this.master);
    this.master.gain.setTargetAtTime(0.22, c.currentTime, 0.2);
  }
  update(rpm: number, load: number, slide: number, speed: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, f = Math.abs(rpm) / 60;
    for (const q of this.osc) q.o.frequency.setTargetAtTime(Math.max(8, f * q.k), t, 0.02);
    this.lp.frequency.setTargetAtTime(350 + load * 1900 + f * 9, t, 0.05);
    this.sq.gain.setTargetAtTime(Math.min(1, slide) * 0.9, t, 0.04);
    this.sqF.frequency.setTargetAtTime(780 + 380 * Math.min(1, slide) + speed * 3, t, 0.05);
    this.wind.gain.setTargetAtTime(Math.min(0.55, (speed / 60) ** 2), t, 0.1);
  }
  stop() { this.ctx?.close().catch(() => {}); this.ctx = null; this.osc = []; }
}
