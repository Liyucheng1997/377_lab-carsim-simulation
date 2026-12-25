// 程序化地面贴图：沥青、草地、冰雪。全部由噪声生成，无外部资源
import * as THREE from 'three';
import { seededRandom } from '../../core/math';

/** 可平铺的多倍频值噪声，返回 [0,1] */
export function tileNoise(size: number, cell: number, octaves: number, seed: number, gain = 0.5): Float32Array {
  const out = new Float32Array(size * size);
  let amp = 1, tot = 0;
  for (let o = 0; o < octaves; o++) {
    const n = Math.max(2, Math.round((size / cell) * 2 ** o));
    if (n > size) break;
    const rnd = seededRandom(seed + o * 101);
    const g = Float32Array.from({ length: n * n }, () => rnd());
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * n, y0 = Math.floor(fy) % n, y1 = (y0 + 1) % n, ty = fy - Math.floor(fy), sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * n, x0 = Math.floor(fx) % n, x1 = (x0 + 1) % n, tx = fx - Math.floor(fx), sx = tx * tx * (3 - 2 * tx);
        const a = g[y0 * n + x0] + (g[y0 * n + x1] - g[y0 * n + x0]) * sx, b = g[y1 * n + x0] + (g[y1 * n + x1] - g[y1 * n + x0]) * sx;
        out[y * size + x] += amp * (a + (b - a) * sy);
      }
    }
    tot += amp; amp *= gain;
  }
  for (let i = 0; i < out.length; i++) out[i] /= tot;
  return out;
}

function toTexture(size: number, f: (i: number, d: Uint8ClampedArray, k: number) => void, srgb = true): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d')!, img = g.createImageData(size, size);
  for (let i = 0; i < size * size; i++) { f(i, img.data, 4 * i); img.data[4 * i + 3] = 255; }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 12;
  return t;
}
function normalFrom(h: Float32Array, size: number, k: number): THREE.CanvasTexture {
  return toTexture(size, (i, d, o) => {
    const x = i % size, y = (i / size) | 0;
    const dx = (h[y * size + ((x + 1) % size)] - h[y * size + ((x + size - 1) % size)]) * k;
    const dy = (h[((y + 1) % size) * size + x] - h[((y + size - 1) % size) * size + x]) * k;
    const l = 1 / Math.hypot(dx, dy, 1);
    d[o] = (-dx * l * 0.5 + 0.5) * 255; d[o + 1] = (dy * l * 0.5 + 0.5) * 255; d[o + 2] = (l * 0.5 + 0.5) * 255;
  }, false);
}

export interface GroundTex { map: THREE.Texture; normal: THREE.Texture }
let cache: { asphalt: GroundTex; grass: GroundTex; macro: THREE.Texture } | null = null;

export function groundTextures() {
  if (cache) return cache;
  const S = 512;
  const fine = tileNoise(S, 3, 1, 5), mid = tileNoise(S, 40, 4, 9), agg = tileNoise(S, 5, 2, 21);
  const rnd = seededRandom(3);
  const speck = Float32Array.from({ length: S * S }, () => rnd());
  const asphalt = toTexture(S, (i, d, o) => {
    const v = 150 + (fine[i] - 0.5) * 62 + (mid[i] - 0.5) * 34 + (speck[i] > 0.985 ? 46 : speck[i] < 0.03 ? -34 : 0);
    d[o] = v; d[o + 1] = v * 1.003; d[o + 2] = v * 1.015;
  });
  const asphaltN = normalFrom(Float32Array.from(agg, (v, i) => v * 0.7 + fine[i] * 0.5), S, 2.2);
  const blades = tileNoise(S, 6, 3, 33), patch = tileNoise(S, 128, 4, 55);
  const grass = toTexture(S, (i, d, o) => {
    const a = (blades[i] - 0.5) * 0.7 + (patch[i] - 0.5) * 0.8 + (speck[i] - 0.5) * 0.18;
    d[o] = 122 + a * 95; d[o + 1] = 138 + a * 92; d[o + 2] = 84 + a * 62;
  });
  const grassN = normalFrom(blades, S, 5);
  const big = tileNoise(256, 64, 5, 77, 0.55);
  const macro = toTexture(256, (i, d, o) => { const v = 128 + (big[i] - 0.5) * 230; d[o] = d[o + 1] = d[o + 2] = v; }, false);
  cache = { asphalt: { map: asphalt, normal: asphaltN }, grass: { map: grass, normal: grassN }, macro };
  return cache;
}

/**
 * 以世界坐标铺贴的地面材质：任意网格都不需要 UV，叠加大尺度明暗消除重复感
 * @param tile 一个贴图周期的边长（米）
 */
export function groundMaterial(kind: 'asphalt' | 'grass', color: THREE.ColorRepresentation, tile: number, opts: { rough?: number; macro?: number; normal?: number; side?: THREE.Side } = {}): THREE.MeshStandardMaterial {
  const t = groundTextures();
  const src = t[kind];
  const m = new THREE.MeshStandardMaterial({ color, map: src.map, normalMap: src.normal, roughness: opts.rough ?? 0.93, metalness: 0, side: opts.side ?? THREE.FrontSide });
  m.normalScale.setScalar(opts.normal ?? 0.5);
  const macroK = opts.macro ?? 0.3;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTile = { value: 1 / tile };
    sh.uniforms.uMacro = { value: t.macro };
    sh.uniforms.uMacroK = { value: macroK };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTile;\nvarying vec2 vWorldXZ;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vec2 wxz = (modelMatrix * vec4(position, 1.0)).xz;
        vWorldXZ = wxz;
        vMapUv = wxz * uTile;
        vNormalMapUv = wxz * uTile;`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D uMacro;\nuniform float uMacroK;\nvarying vec2 vWorldXZ;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float mac = texture2D(uMacro, vWorldXZ * 0.0061).r + texture2D(uMacro, vWorldXZ * 0.031).r - 1.0;
        diffuseColor.rgb *= 1.0 + mac * uMacroK;`);
  };
  m.customProgramCacheKey = () => 'ground';
  return m;
}
