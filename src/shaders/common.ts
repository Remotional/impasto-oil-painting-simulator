/**
 * 可复用 GLSL 片段（GLSL ES 3.00）
 * 注意：避免使用 GLSL 保留字（half / sample / filter / input / output …）
 */

/** 哈希与值噪声：笔毛抖动、颜料颗粒、画布齿纹都靠它保持确定性 */
export const GLSL_NOISE = /* glsl */ `
float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}
float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm2(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p *= 2.03;
    a *= 0.5;
  }
  return s;
}
`;

/**
 * Kubelka–Munk 单常数近似（Saunderson 简化）：
 *   K/S = (1-R)^2 / (2R)          —— 反射率 -> 吸收散射比
 *   混合时 (K/S) 线性插值，再反解回 R
 * 这套公式让"黄+蓝=绿"而不是"灰"，是艺术家级混色的物理基础。
 */
export const GLSL_KUBELKA_MUNK = /* glsl */ `
vec3 pigmentKS(vec3 reflectance) {
  vec3 k = clamp(reflectance, 0.004, 0.996);
  return (1.0 - k) * (1.0 - k) / (2.0 * k);
}
vec3 ksToReflectance(vec3 ks) {
  return 1.0 + ks - sqrt(ks * ks + 2.0 * ks);
}
/** 减色混色：t=0 完全返回 a，t=1 完全返回 b，中间是真实颜料的混合结果 */
vec3 mixPigment(vec3 a, vec3 b, float t) {
  return ksToReflectance(mix(pigmentKS(a), pigmentKS(b), clamp(t, 0.0, 1.0)));
}
`;

/** 色彩空间：调色板给的是 sRGB，光照必须在线性空间做 */
export const GLSL_COLOR = /* glsl */ `
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
vec3 linearToSrgb(vec3 c) {
  c = max(c, vec3(0.0));
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
`;
