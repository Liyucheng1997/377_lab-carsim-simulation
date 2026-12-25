// 天空、太阳、环境反射与远山。浅色主题 = 晴天试验场；深色主题 = 夜间试验场（开大灯）
import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { seededRandom } from '../../core/math';

export interface Mood {
  night: boolean;
  sunDir: THREE.Vector3;
  sun: number; sunColor: number;
  hemi: [number, number, number];
  env: number;
  fog: number; fogNear: number; fogFar: number;
  exposure: number;
  asphalt: number; road: number; grass: number; line: number; hill: number;
}
export const DAY: Mood = {
  night: false, sunDir: new THREE.Vector3(0.52, 0.66, 0.54).normalize(), sun: 3.1, sunColor: 0xfff1dc,
  hemi: [0xcfe0f5, 0x7a7a6e, 0.55], env: 0.62, fog: 0xccdbe8, fogNear: 220, fogFar: 1900, exposure: 0.82,
  asphalt: 0x8d8f93, road: 0x63666b, grass: 0xb9c69a, line: 0xf4f5f6, hill: 0x8ea3a8,
};
export const NIGHT: Mood = {
  night: true, sunDir: new THREE.Vector3(-0.35, 0.72, 0.5).normalize(), sun: 1.5, sunColor: 0xb9ccff,
  hemi: [0x8aa3cf, 0x2a2e36, 1.1], env: 1.25, fog: 0x0a0d14, fogNear: 90, fogFar: 900, exposure: 1.15,
  asphalt: 0x6c7077, road: 0x4d5157, grass: 0x47543f, line: 0xd8dce2, hill: 0x0d121b,
};

export class Environment {
  readonly sun = new THREE.DirectionalLight(0xffffff, 3);
  private hemi = new THREE.HemisphereLight(0xffffff, 0x888888, 0.5);
  private sky = new Sky();
  private stars: THREE.Points;
  private hills: THREE.Mesh;
  private hillM = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false });
  private dome: THREE.Mesh;
  private domeM: THREE.ShaderMaterial;
  private backdrop = new THREE.Group();
  mood: Mood = DAY;

  constructor(private scene: THREE.Scene, private renderer: THREE.WebGLRenderer) {
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const c = this.sun.shadow.camera; c.left = c.bottom = -14; c.right = c.top = 14; c.near = 1; c.far = 90;
    this.sun.shadow.bias = -0.0004; this.sun.shadow.normalBias = 0.025; this.sun.shadow.radius = 3;
    scene.add(this.sun, this.sun.target, this.hemi, this.backdrop);
    this.sky.scale.setScalar(4000);
    // 夜空渐变
    this.domeM = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color(0x05070d) }, mid: { value: new THREE.Color(0x121a2a) }, glow: { value: new THREE.Color(0x2a3345) } },
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'varying vec3 vP; uniform vec3 top; uniform vec3 mid; uniform vec3 glow; void main(){ float h = max(vP.y, 0.0); vec3 c = mix(glow, mid, smoothstep(0.0,0.12,h)); c = mix(c, top, smoothstep(0.08,0.6,h)); gl_FragColor = vec4(c,1.0); }',
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(3500, 32, 16), this.domeM);
    const rnd = seededRandom(42), sp: number[] = [];
    for (let i = 0; i < 900; i++) { const a = rnd() * 6.283, e = Math.asin(0.06 + 0.94 * rnd()); sp.push(3300 * Math.cos(e) * Math.cos(a), 3300 * Math.sin(e), 3300 * Math.cos(e) * Math.sin(a)); }
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xcfdcff, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.8 }));
    // 远山：两层剪影
    const hp: number[] = [], hc: number[] = [], hi: number[] = [];
    const N = 256;
    for (const [R, amp, base, tone, sd] of [[2700, 260, 30, 0.86, 1], [2100, 130, 8, 0.62, 2]]) {
      const r2 = seededRandom(sd * 17), ph = Array.from({ length: 9 }, () => r2() * 6.283);
      const o = hp.length / 3;
      for (let i = 0; i <= N; i++) {
        const a = (i / N) * Math.PI * 2;
        let h = 0; for (let k = 1; k < 9; k++) h += Math.sin(a * (k * 3 + (k % 3)) + ph[k]) / k ** 0.9;
        h = base + amp * Math.max(0.03, 0.32 + 0.2 * h);
        hp.push(R * Math.cos(a), -60, R * Math.sin(a), R * Math.cos(a), h, R * Math.sin(a));
        hc.push(1, 1, 1, tone, tone, tone);
        if (i < N) { const b = o + 2 * i; hi.push(b, b + 1, b + 2, b + 2, b + 1, b + 3); }
      }
    }
    const hg = new THREE.BufferGeometry(); hg.setAttribute('position', new THREE.Float32BufferAttribute(hp, 3)); hg.setAttribute('color', new THREE.Float32BufferAttribute(hc, 3)); hg.setIndex(hi);
    this.hillM.vertexColors = true; this.hillM.side = THREE.DoubleSide;
    this.hills = new THREE.Mesh(hg, this.hillM);
    for (const o of [this.sky, this.dome, this.stars, this.hills]) { o.frustumCulled = false; this.backdrop.add(o); }
    this.sky.renderOrder = this.dome.renderOrder = -10; this.stars.renderOrder = -9; this.hills.renderOrder = -8;
  }

  apply(m: Mood) {
    this.mood = m;
    const u = this.sky.material.uniforms;
    u.turbidity.value = 2.6; u.rayleigh.value = 0.9; u.mieCoefficient.value = 0.0035; u.mieDirectionalG.value = 0.82;
    u.sunPosition.value.copy(m.sunDir);
    this.sky.visible = !m.night; this.dome.visible = this.stars.visible = m.night;
    this.sun.color.setHex(m.sunColor); this.sun.intensity = m.sun;
    this.hemi.color.setHex(m.hemi[0]); this.hemi.groundColor.setHex(m.hemi[1]); this.hemi.intensity = m.hemi[2];
    this.scene.fog = new THREE.Fog(m.fog, m.fogNear, m.fogFar);
    this.hillM.color.setHex(m.hill);
    this.renderer.toneMappingExposure = m.exposure;
    // 环境反射贴图：天空 + 地面（夜间加试验场高杆灯）
    const es = new THREE.Scene();
    const tmp: { dispose(): void }[] = [];
    if (m.night) {
      const d = new THREE.Mesh(this.dome.geometry, this.domeM); es.add(d);
      for (let i = 0; i < 8; i++) { const a = (i / 8) * 6.283 + 0.3; const g = new THREE.SphereGeometry(26, 12, 8), mt = new THREE.MeshBasicMaterial({ color: new THREE.Color(16, 17, 20) }); tmp.push(g, mt); const l = new THREE.Mesh(g, mt); l.position.set(700 * Math.cos(a), 330, 700 * Math.sin(a)); es.add(l); }
    } else {
      const s = new Sky(); s.scale.setScalar(2000);
      for (const k of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG']) s.material.uniforms[k].value = u[k].value;
      s.material.uniforms.sunPosition.value.copy(m.sunDir); es.add(s); tmp.push(s.geometry, s.material);
    }
    const gg = new THREE.CircleGeometry(1900, 40), gm = new THREE.MeshBasicMaterial({ color: m.night ? 0x14171b : 0x6d7073 }); tmp.push(gg, gm);
    const g = new THREE.Mesh(gg, gm); g.rotation.x = -Math.PI / 2; g.position.y = -1.5; es.add(g);
    const pm = new THREE.PMREMGenerator(this.renderer);
    const rt = pm.fromScene(es, 0, 1, 4000);
    (this.scene.environment as THREE.Texture | null)?.dispose();
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = m.env;
    pm.dispose(); tmp.forEach((x) => x.dispose());
  }

  /** 背景与阴影相机跟随目标 */
  follow(target: THREE.Vector3, cam: THREE.Vector3) {
    this.backdrop.position.set(cam.x, Math.min(cam.y, 60) * 0.6, cam.z);
    this.sun.target.position.copy(target);
    this.sun.position.copy(target).addScaledVector(this.mood.sunDir, 45);
  }
}
