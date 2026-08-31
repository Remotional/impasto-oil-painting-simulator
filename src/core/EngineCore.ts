/** 渲染核心：WebGL2 上下文、浮点扩展、后备缓冲管理与帧统计 */

import { Quad } from './Quad';

export interface EngineExtensions {
  /** RGBA16F / RGBA32F 可作为渲染目标 */
  colorBufferFloat: boolean;
  colorBufferHalfFloat: boolean;
  /** 32F 纹理线性过滤 */
  floatLinear: boolean;
  maxDrawBuffers: number;
  maxTextureSize: number;
  renderer: string;
  vendor: string;
}

export class EngineCore {
  readonly gl: WebGL2RenderingContext;
  readonly canvas: HTMLCanvasElement;
  readonly quad: Quad;
  readonly ext: EngineExtensions;

  /** 后备缓冲像素尺寸 */
  width = 1;
  height = 1;
  dpr = 1;

  /** 帧统计 */
  fps = 0;
  frameCount = 0;
  private fpsAcc = 0;
  private fpsFrames = 0;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
      desynchronized: false,
    });
    if (!gl) {
      throw new Error(
        '当前浏览器/设备不支持 WebGL2。IMPASTO 需要 WebGL2 + EXT_color_buffer_float 才能运行颜料场。'
      );
    }
    this.gl = gl;
    this.canvas = canvas;
    this.quad = new Quad(gl);

    const cbf = !!gl.getExtension('EXT_color_buffer_float');
    const cbhf = !!gl.getExtension('EXT_color_buffer_half_float');
    gl.getExtension('OES_texture_float_linear');
    if (!cbf && !cbhf) {
      throw new Error(
        '缺少 EXT_color_buffer_float 扩展：无法把浮点纹理作为渲染目标，颜料场（高度/湿度）无法工作。'
      );
    }

    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    this.ext = {
      colorBufferFloat: cbf,
      colorBufferHalfFloat: cbhf,
      floatLinear: !!gl.getExtension('OES_texture_float_linear'),
      maxDrawBuffers: gl.getParameter(gl.MAX_DRAW_BUFFERS) as number,
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
      renderer: dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'unknown',
      vendor: dbg ? String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)) : 'unknown',
    };

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  }

  /** 依据 CSS 尺寸设置后备缓冲（含 DPR 上限） */
  resizeBackbuffer(cssWidth: number, cssHeight: number, maxDpr = 2): boolean {
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const w = Math.max(1, Math.round(cssWidth * dpr));
    const h = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width === w && this.canvas.height === h) return false;
    this.canvas.width = w;
    this.canvas.height = h;
    this.width = w;
    this.height = h;
    this.dpr = dpr;
    return true;
  }

  beginFrame(dt: number): void {
    this.frameCount++;
    this.fpsAcc += dt;
    this.fpsFrames++;
    if (this.fpsAcc >= 0.35) {
      this.fps = this.fpsFrames / this.fpsAcc;
      this.fpsAcc = 0;
      this.fpsFrames = 0;
    }
  }

  dispose(): void {
    this.quad.dispose();
  }
}
