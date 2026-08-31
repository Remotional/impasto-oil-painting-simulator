/**
 * 上屏材质着色器 PaintMaterialShader —— "像油画"的核心
 *
 * 输入只有两张颜料场纹理，其余全部实时推导：
 *   1. 由 HEIGHT 用 Sobel 求法线（浮雕感的来源）
 *   2. 叠加画布布纹法线（薄颜料处透出经纬）
 *   3. 沿光线方向在高度场里步进 → 厚颜料的软自阴影
 *   4. 环形采样高度差 → 环境遮蔽（笔痕沟壑变暗）
 *   5. 漫反射 + 油彩高光（受粗糙度/湿度影响，湿=镜面，干=哑光）
 *   6. 干燥后略微加深、失光（油画"吸油"现象）
 */

import { GLSL_NOISE } from './common';

export const COMPOSITE_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;

in vec2 vUV;
out vec4 fragColor;

uniform sampler2D uAlbedo;
uniform sampler2D uSurf;

uniform vec2  uResolution;      // 颜料场尺寸
uniform vec3  uLightDir;        // 指向光源的单位向量（z 为画布法线方向）
uniform vec3  uLightColor;
uniform vec3  uAmbientColor;
uniform vec3  uPrimer;          // 画布底料颜色（线性）
uniform float uRelief;          // 法线强度（已含 1/分辨率 与厚度→uv 的换算）
uniform float uThicknessUV;     // 1 个厚度单位 = 多少 uv
uniform float uShadowDist;
uniform float uShadowSoft;
uniform float uShadowStrength;
uniform float uAORadius;
uniform float uAOStrength;
uniform float uGloss;
uniform float uWeaveScale;      // 每根线的像素跨度
uniform float uWeaveStrength;
uniform float uExposure;
uniform float uGamma;
uniform float uDryDown;

${GLSL_NOISE}

float heightAt(vec2 uv) {
  return texture(uSurf, clamp(uv, vec2(0.0), vec2(1.0))).r;
}

/**
 * 平纹画布（plain weave）：经纬交替压线
 * 返回高度与在 wp 空间的梯度
 */
void weaveAt(vec2 wp, out float wh, out vec2 grad) {
  vec2 cell = floor(wp * 0.5);
  float alt = mod(cell.x + cell.y, 2.0);            // 0：经线在上；1：纬线在上
  vec2 f = fract(wp * 0.5) * 3.14159265;
  float top = mix(sin(f.x), sin(f.y), alt);         // 上层线的圆弧截面
  float bot = mix(sin(f.y), sin(f.x), alt) * 0.32;  // 下层被压住，只露一点
  wh = (top + bot) * 0.5;
  vec2 g = mix(vec2(cos(f.x), 0.0), vec2(0.0, cos(f.y)), alt) * (3.14159265 * 0.5);
  grad = g * 0.5;
}

/** 沿光线方向步进高度场，得到软自阴影 */
float softShadow(vec2 uv, float h0, vec3 L) {
  if (uShadowStrength <= 0.001 || L.z <= 0.02) return 1.0;
  vec2 dir = L.xy;
  float len = max(length(dir), 1e-4);
  dir /= len;
  // uv 距离 → 高度单位：射线沿光方向每走 1 uv，抬升 L.z / uThicknessUV
  float climb = max(L.z, 0.02) / max(uThicknessUV, 1e-6);
  float res = 1.0;
  for (int i = 1; i <= 20; i++) {
    float t = float(i) / 20.0;
    float s = t * uShadowDist;
    float hs = heightAt(uv + dir * s);
    float ray = h0 + climb * s;
    float d = hs - ray;                              // >0 表示被挡住
    float w = 1.0 - t * 0.62;                        // 越近的遮挡物贡献越大
    res = min(res, 1.0 - clamp(d * uShadowSoft, 0.0, 1.0) * w);
  }
  return mix(1.0, res, uShadowStrength);
}

/** 环形采样高度差 → 环境遮蔽 */
float ambientOcclusion(vec2 uv, float h0) {
  if (uAOStrength <= 0.001) return 1.0;
  float occ = 0.0;
  for (int i = 0; i < 10; i++) {
    float a = (float(i) + 0.5) * 0.62831853;
    float r = uAORadius * (0.45 + 0.55 * fract(float(i) * 0.37 + 0.2));
    vec2 o = vec2(cos(a), sin(a)) * r;
    float hs = heightAt(uv + o);
    float dist = r / max(uThicknessUV, 1e-6);        // 距离换算成高度单位
    occ += clamp((hs - h0 - dist * 0.10) / 0.55, 0.0, 1.0);
  }
  return 1.0 - clamp(occ / 10.0, 0.0, 1.0) * uAOStrength;
}

void main() {
  vec2 uv = vUV;
  vec4 A = texture(uAlbedo, uv);
  vec4 S = texture(uSurf, uv);
  float h = S.r;
  float wet = S.g;
  float rgh = S.b;
  float cure = S.a;
  float cov = A.a;

  vec2 tx = 1.0 / uResolution;

  // ── 1. 由厚度求法线（Sobel） ────────────────────────────────
  float h00 = heightAt(uv + vec2(-tx.x, -tx.y));
  float h10 = heightAt(uv + vec2(0.0, -tx.y));
  float h20 = heightAt(uv + vec2(tx.x, -tx.y));
  float h01 = heightAt(uv + vec2(-tx.x, 0.0));
  float h21 = heightAt(uv + vec2(tx.x, 0.0));
  float h02 = heightAt(uv + vec2(-tx.x, tx.y));
  float h12 = heightAt(uv + vec2(0.0, tx.y));
  float h22 = heightAt(uv + vec2(tx.x, tx.y));
  float gx = (h20 + 2.0 * h21 + h22) - (h00 + 2.0 * h01 + h02);
  float gy = (h02 + 2.0 * h12 + h22) - (h00 + 2.0 * h10 + h20);
  vec3 n = normalize(vec3(-gx * uRelief * 0.125, -gy * uRelief * 0.125, 1.0));

  // ── 2. 画布布纹：薄颜料处透出经纬 ───────────────────────────
  vec2 wp = uv * uResolution / max(uWeaveScale, 0.5);
  float wh;
  vec2 wgrad;
  weaveAt(wp, wh, wgrad);
  float thin = (1.0 - smoothstep(0.04, 0.85, h)) * uWeaveStrength;
  n = normalize(n + vec3(wgrad * thin * 0.55, 0.0));

  // ── 3. 底色：底料 + 布纹明暗 + 细微脏点 ─────────────────────
  float mottle = vnoise(uv * uResolution * 0.06) * 0.5 + fbm2(uv * uResolution * 0.008) * 0.5;
  vec3 base = uPrimer * (0.90 + 0.16 * (wh * 0.5 + 0.5));
  base *= 0.96 + 0.08 * mottle;

  // ── 4. 颜料覆盖：覆盖度 + 厚度共同决定不透明度 ───────────────
  float opac = clamp(1.0 - exp(-(cov * 3.0 + h * 1.5)), 0.0, 1.0);
  vec3 albedo = mix(base, A.rgb, opac);
  // 干燥后"吸油"变暗；湿润时略微加深且更饱和
  albedo *= mix(1.0, 1.0 - 0.10 * uDryDown, cure);
  albedo *= mix(1.0, 0.965, wet);

  // ── 5. 光照 ────────────────────────────────────────────────
  vec3 L = normalize(uLightDir);
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 Hv = normalize(L + V);
  float ndl = dot(n, L);
  float ndh = max(dot(n, Hv), 0.0);
  float ndv = max(dot(n, V), 0.0);

  float sh = softShadow(uv, h, L);
  float ao = ambientOcclusion(uv, h);

  // 漫反射：混入一点 wrap lighting，模拟颜料层的次表面散射
  float lambert = clamp(ndl, 0.0, 1.0);
  float wrapped = clamp((ndl + 0.4) / 1.4, 0.0, 1.0);
  float diffuse = mix(lambert, wrapped, 0.35);

  // 油彩高光：湿颜料像镜面，干颜料偏缎面
  float rghEff = clamp(mix(rgh, 0.10, wet * 0.55), 0.045, 1.0);
  float shin = exp2(10.0 * (1.0 - rghEff) + 1.0);
  float fres = 0.038 + 0.962 * pow(1.0 - ndv, 5.0);
  float spec = pow(ndh, shin) * (1.0 - rghEff) * uGloss * mix(0.35, 1.0, 1.0 - cure * 0.7);
  spec *= 0.5 + 2.2 * fres;

  vec3 amb = uAmbientColor * mix(1.0, ao, 1.0) * (0.55 + 0.45 * n.z);

  vec3 col = albedo * (amb + uLightColor * diffuse * sh) + uLightColor * spec * sh;
  // 笔触边缘的微微透光（厚颜料边缘的散射亮边）
  col += uLightColor * 0.045 * pow(1.0 - ndv, 4.0) * smoothstep(0.2, 1.6, h);

  col *= uExposure;
  col = col / (1.0 + col * 0.22);                   // 柔和的高光滚降
  fragColor = vec4(pow(max(col, 0.0), vec3(1.0 / uGamma)), 1.0);
}
`;
