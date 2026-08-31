/**
 * 上屏 / 导出 pass：把颜料场解算成"看得见的油画"
 */

import { EngineCore } from '../core/EngineCore';
import { Program } from '../core/Program';
import { QUAD_VERT } from '../core/Quad';
import { byteAttachment, RenderTarget } from '../core/RenderTarget';
import type { RGB } from '../core/Types';
import { PaintField } from '../field/PaintField';
import { rgbToLinear, resolveRgb } from '../pigment/PigmentMixer';
import { COMPOSITE_FRAG } from '../shaders/composite';

export interface LightParams {
  /** 方位角（度）：0 = 画布右侧，90 = 上方，135 = 左上（画家常用） */
  azimuth: number;
  /** 高度角（度）：越小阴影越长，浮雕感越强 */
  elevation: number;
  /** 浮雕强度 0~3 */
  relief: number;
  /** 油彩光泽 */
  gloss: number;
  /** 自阴影强度 */
  shadow: number;
  /** 环境遮蔽强度 */
  ao: number;
  /** 布纹可见度 */
  weave: number;
  /** 曝光 */
  exposure: number;
  /** 干燥加深程度 */
  dryDown: number;
  /** 画布底料（hex） */
  primer: string;
  /** 环境光颜色（线性） */
  ambient: RGB;
  /** 主光颜色（线性） */
  lightColor: RGB;
}

export const DEFAULT_LIGHT: LightParams = {
  azimuth: 138,
  elevation: 34,
  relief: 1.0,
  gloss: 1.0,
  shadow: 0.95,
  ao: 0.8,
  weave: 1.0,
  exposure: 1.0,
  dryDown: 1.0,
  primer: '#e8e0cf',
  ambient: [0.3, 0.31, 0.36],
  lightColor: [1.06, 1.02, 0.94],
};

/** 1 个厚度单位对应的 uv 距离（≈ 0.5mm 厚涂 / 40cm 画布） */
export const THICKNESS_UV = 0.0013;

export class CompositePass {
  private readonly prog: Program;
  private readonly core: EngineCore;
  private exportRT: { w: number; h: number; rt: RenderTarget } | null = null;

  constructor(core: EngineCore) {
    this.core = core;
    this.prog = new Program(core.gl, QUAD_VERT, COMPOSITE_FRAG, 'composite');
  }

  /** 方向光向量（指向光源），画布平面为 xy、法线为 +z */
  static lightDir(azimuthDeg: number, elevationDeg: number): [number, number, number] {
    const az = (azimuthDeg * Math.PI) / 180;
    const el = (elevationDeg * Math.PI) / 180;
    const ce = Math.cos(el);
    return [ce * Math.cos(az), ce * Math.sin(az), Math.sin(el)];
  }

  /**
   * 渲染到指定目标
   * @param target null = 默认后备缓冲（上屏）
   */
  render(field: PaintField, target: RenderTarget | null, p: LightParams): void {
    const gl = this.core.gl;
    const w = target ? target.width : this.core.canvas.width;
    const h = target ? target.height : this.core.canvas.height;
    if (target) target.bind();
    else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
    }
    gl.disable(gl.SCISSOR_TEST);

    // 法线强度：把"每 texel 的高度差"换算成真实坡度（与画布分辨率无关）
    const relief = p.relief * THICKNESS_UV * field.width;

    this.prog
      .use()
      .tex('uAlbedo', 0, field.albedo)
      .tex('uSurf', 1, field.surf)
      .set('uResolution', [field.width, field.height])
      .set('uLightDir', CompositePass.lightDir(p.azimuth, p.elevation))
      .set('uLightColor', p.lightColor)
      .set('uAmbientColor', p.ambient)
      .set('uPrimer', rgbToLinear(resolveRgb(p.primer)))
      .set('uRelief', relief)
      .set('uThicknessUV', THICKNESS_UV)
      .set('uShadowDist', 0.0055 * (0.5 + p.shadow * 0.8))
      .set('uShadowSoft', 1.1)
      .set('uShadowStrength', p.shadow)
      .set('uAORadius', 0.004)
      .set('uAOStrength', p.ao)
      .set('uGloss', p.gloss)
      .set('uWeaveScale', 2.4 / Math.max(0.05, p.weave) * (field.width / 2048))
      .set('uWeaveStrength', p.weave)
      .set('uExposure', p.exposure)
      .set('uGamma', 2.2)
      .set('uDryDown', p.dryDown);

    this.core.quad.draw();
  }

  /** 把画布渲染成 RGBA8 像素（用于导出 PNG），返回已翻转成自上而下的行序 */
  readPixels(field: PaintField, p: LightParams, scale = 1): { data: Uint8Array; width: number; height: number } {
    const gl = this.core.gl;
    const w = Math.max(16, Math.round(field.width * scale));
    const h = Math.max(16, Math.round(field.height * scale));
    if (!this.exportRT || this.exportRT.w !== w || this.exportRT.h !== h) {
      if (this.exportRT) this.exportRT.rt.dispose();
      this.exportRT = { w, h, rt: new RenderTarget(gl, w, h, [byteAttachment(gl, 'EXPORT')], 'export') };
    }
    const rt = this.exportRT.rt;
    this.render(field, rt, p);

    const data = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // GL 原点在左下，图片原点在左上 → 翻转行序
    const flipped = new Uint8Array(w * h * 4);
    const stride = w * 4;
    for (let y = 0; y < h; y++) {
      flipped.set(data.subarray(y * stride, y * stride + stride), (h - 1 - y) * stride);
    }
    return { data: flipped, width: w, height: h };
  }
}
