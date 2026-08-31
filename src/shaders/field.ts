/** 颜料场的通用维护 pass：清空 / 拷贝 / 干燥 */

/** 清空：覆盖度 0、厚度 0、画布已固化 */
export const CLEAR_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
layout(location = 0) out vec4 outAlbedo;
layout(location = 1) out vec4 outSurf;
uniform float uBaseRough;
void main() {
  outAlbedo = vec4(0.0, 0.0, 0.0, 0.0);
  outSurf   = vec4(0.0, 0.0, uBaseRough, 1.0);
}
`;

/** 拷贝：把任意两张同规格纹理写回颜料场（用于撤销检查点恢复） */
export const COPY_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
layout(location = 0) out vec4 outAlbedo;
layout(location = 1) out vec4 outSurf;
uniform sampler2D uAlbedo;
uniform sampler2D uSurf;
void main() {
  outAlbedo = texture(uAlbedo, vUV);
  outSurf   = texture(uSurf, vUV);
}
`;

/**
 * 干燥：
 *  - 湿度随时间衰减，且**厚颜料干得慢**（干燥速率 ∝ 1/(0.3 + 2.4h)）
 *  - 固化度缓慢上升 → 上屏阶段据此降低光泽、略微加深（油画"吸油"变暗）
 */
export const DRY_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUV;
layout(location = 0) out vec4 outAlbedo;
layout(location = 1) out vec4 outSurf;
uniform sampler2D uAlbedo;
uniform sampler2D uSurf;
uniform float uDt;
uniform float uRate;
void main() {
  vec4 a = texture(uAlbedo, vUV);
  vec4 s = texture(uSurf, vUV);
  float h = s.r;
  float wet  = max(0.0, s.g - uRate * uDt / (0.30 + h * 2.4));
  float cure = min(1.0, s.a + uRate * uDt * 0.22 / (0.50 + h * 1.5));
  float rgh  = mix(s.b, 0.46, clamp(uRate * uDt * 0.25, 0.0, 1.0));
  outAlbedo = a;
  outSurf   = vec4(h, wet, rgh, cure);
}
`;
