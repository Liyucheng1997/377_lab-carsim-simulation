// 车轮：带胎面沟槽的轮胎、按车型区分的多辐轮辋、通风盘与卡钳
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BodyStyle, TireParams } from '../../core/params';

export interface WheelMats {
  tire: THREE.Material; rim: THREE.Material; rimDark: THREE.Material; disc: THREE.MeshStandardMaterial; caliper: THREE.Material; dark: THREE.Material;
}

/** 从规格字符串取轮辋半径（m），取不到时按扁平比估计 */
function rimRadius(tp: TireParams): number {
  const m = tp.label.match(/R\s*(\d{2})/i);
  const r = m ? (parseInt(m[1]) * 0.0254) / 2 + 0.012 : tp.unloadedRadius * 0.68;
  return Math.min(tp.unloadedRadius * 0.82, Math.max(tp.unloadedRadius * 0.5, r));
}

/** 辐条：在 r-θ 平面给出轮廓，挤出后按半径下凹，形成立体碟形 */
function spoke(pts: [number, number][], ri: number, thick: number, concave: number, zFace: number): THREE.BufferGeometry {
  const s = new THREE.Shape(pts.map(([r, t]) => new THREE.Vector2(r, t)));
  const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 2, curveSegments: 4, steps: 1 });
  const a = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < a.count; i++) { const k = Math.hypot(a.getX(i), a.getY(i)) / ri; a.setZ(i, a.getZ(i) - thick + zFace - concave * (1 - k * k)); }
  g.computeVertexNormals();
  return g;
}

/** 外侧朝 +Z。返回随车轮旋转的组与固定在转向节上的组 */
export function buildWheel(tp: TireParams, style: BodyStyle, M: WheelMats, ghost: THREE.Material | null, big: boolean): { spin: THREE.Group; hub: THREE.Group } {
  const R = tp.unloadedRadius, w = tp.width, hw = w / 2, ri = rimRadius(tp);
  const spin = new THREE.Group(), hub = new THREE.Group();
  const add = (g: THREE.BufferGeometry, m: THREE.Material, parent = spin) => { const o = new THREE.Mesh(g, ghost ?? m); o.castShadow = !ghost; parent.add(o); return o; };

  // ---- 轮胎：胎侧鼓起、胎肩圆角、四条主沟 ----
  const pts: THREE.Vector2[] = [];
  const V = (r: number, z: number) => pts.push(new THREE.Vector2(r, z));
  const h = R - ri;
  const side = (s: number) => {
    const o: [number, number][] = [[ri - 0.004, hw * 0.8], [ri + 0.004, hw * 0.88], [ri + h * 0.12, hw * 0.96], [ri + h * 0.3, hw * 1.02], [ri + h * 0.5, hw * 1.03], [ri + h * 0.7, hw * 0.995], [ri + h * 0.84, hw * 0.94], [R - 0.012, hw * 0.87], [R - 0.004, hw * 0.8]];
    return o.map(([r, z]) => [r, z * s] as [number, number]);
  };
  side(-1).forEach(([r, z]) => V(r, z));
  const grooves = ghost ? [] : [-0.52, -0.18, 0.18, 0.52];
  for (const g of grooves) { const z = g * hw, gw = 0.005, d = 0.007; V(R - 0.0015, z - gw); V(R - d, z - gw * 0.7); V(R - d, z + gw * 0.7); V(R - 0.0015, z + gw); }
  side(1).reverse().forEach(([r, z]) => V(r, z));
  const tg = new THREE.LatheGeometry(pts, ghost ? 32 : 72); tg.rotateX(Math.PI / 2);
  add(tg, M.tire);

  // ---- 轮辋：桶身 + 外唇 ----
  const lip = ri - 0.012, zF = hw * 0.8;
  const rim = new THREE.LatheGeometry([[ri + 0.002, -zF], [lip, -zF + 0.004], [lip - 0.02, -zF + 0.03], [lip - 0.028, 0], [lip - 0.02, zF - 0.04], [lip - 0.004, zF - 0.012], [lip, zF], [ri + 0.003, zF + 0.004], [ri + 0.004, zF - 0.01]].map(([r, z]) => new THREE.Vector2(r, z)), ghost ? 32 : 64);
  rim.rotateX(Math.PI / 2);
  add(rim, M.rim);
  if (!ghost) (M.rim as THREE.Material).side = THREE.DoubleSide;

  const zS = zF - 0.006, rh = 0.062, re = lip - 0.004;
  const list: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [];
  const rep = (g: THREE.BufferGeometry, n: number, off = 0, into = list) => { for (let k = 0; k < n; k++) { const c = g.clone(); c.rotateZ(off + (k / n) * Math.PI * 2); into.push(c); } g.dispose(); };
  if (style === 'sedan') { // 五组双辐
    for (const s of [1, -1]) rep(spoke([[0.03, s * 0.004], [0.03, s * 0.034], [re * 0.55, s * 0.056], [re, s * 0.088], [re, s * 0.056], [re * 0.55, s * 0.03]].map(([r, t]) => [r, t] as [number, number]).slice(0) as [number, number][], re, 0.026, 0.03, zS), 5);
  } else if (style === 'hatch') { // 五幅宽辐，暗色镂空
    rep(spoke([[0.03, -0.036], [re * 0.6, -0.05], [re, -0.082], [re, -0.03], [re * 0.72, -0.006], [re * 0.72, 0.006], [re, 0.03], [re, 0.082], [re * 0.6, 0.05], [0.03, 0.036]], re, 0.024, 0.022, zS), 5);
  } else if (style === 'suv') { // 六辐
    rep(spoke([[0.03, -0.032], [re * 0.7, -0.036], [re, -0.06], [re, 0.06], [re * 0.7, 0.036], [0.03, 0.032]], re, 0.03, 0.026, zS), 6);
    rep(spoke([[0.05, -0.007], [re, -0.01], [re, 0.01], [0.05, 0.007]], re, 0.018, 0.034, zS - 0.008), 6, Math.PI / 6, dark);
  } else if (style === 'coupe') { // 十组 Y 形细辐
    for (const s of [1, -1]) rep(spoke([[0.03, -0.009], [re * 0.55, s > 0 ? -0.004 : -0.01], [re, s * 0.042 - 0.008], [re, s * 0.042 + 0.008], [re * 0.55, s > 0 ? 0.01 : 0.004], [0.03, 0.009]], re, 0.022, 0.042, zS), 10);
  } else { // 电动车低风阻涡轮辐
    rep(spoke([[0.04, -0.03], [re * 0.55, -0.028], [re, -0.012], [re, 0.082], [re * 0.7, 0.07], [0.04, 0.03]], re, 0.02, 0.014, zS), 7);
  }
  const hubG = new THREE.CylinderGeometry(rh, rh + 0.006, 0.05, 28); hubG.rotateX(Math.PI / 2);
  const conc = { sedan: 0.03, hatch: 0.022, suv: 0.026, coupe: 0.042, ev: 0.014 }[style];
  hubG.translate(0, 0, zS - 0.024 - conc);
  list.push(hubG.toNonIndexed()); hubG.dispose();
  add(mergeGeometries(list.map(strip))!, style === 'coupe' ? M.rimDark : M.rim);
  if (dark.length) add(mergeGeometries(dark.map(strip))!, M.rimDark);
  const cap = new THREE.CylinderGeometry(0.03, 0.03, 0.008, 24); cap.rotateX(Math.PI / 2); cap.translate(0, 0, zS + 0.003 - conc);
  add(cap, M.rimDark);
  if (!ghost) { // 螺栓
    const bolts: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 5; k++) { const c = new THREE.CylinderGeometry(0.007, 0.007, 0.012, 6); c.rotateX(Math.PI / 2); c.translate(Math.cos((k / 5) * 6.283 + 0.6) * 0.047, Math.sin((k / 5) * 6.283 + 0.6) * 0.047, zS + 0.002 - conc); bolts.push(c); }
    add(mergeGeometries(bolts)!, M.dark);
    // ---- 制动盘（旋转）与卡钳（固定）----
    const rd = Math.min(lip - 0.035, big ? 0.19 : 0.172);
    const dg = new THREE.LatheGeometry([[0.07, -0.014], [rd, -0.014], [rd, 0.014], [0.07, 0.014], [0.07, 0.034], [0.05, 0.034]].map(([r, z]) => new THREE.Vector2(r, z)), 56); dg.rotateX(Math.PI / 2); dg.translate(0, 0, 0.004);
    add(dg, M.disc);
    const cs = new THREE.Shape(); const a = 0.52;
    cs.absarc(0, 0, rd + 0.02, -a, a, false); cs.absarc(0, 0, rd - 0.062, a, -a, true);
    const cg = new THREE.ExtrudeGeometry(cs, { depth: 0.07, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 3, curveSegments: 12 });
    cg.translate(0, 0, -0.031); cg.rotateZ(2.7);
    add(cg, M.caliper, hub);
  }
  return { spin, hub };
}

/** 统一属性集，便于合并 */
function strip(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k);
  return n;
}
