/** 多附件浮点 FBO（MRT）。颜料场、导出缓冲、检查点都基于它。 */

export interface AttachmentOptions {
  /** 便于调试的通道名，如 'ALBEDO' / 'SURF' */
  name: string;
  internalFormat: number;
  format: number;
  type: number;
  filter?: number;
  wrap?: number;
}

export class RenderTarget {
  readonly gl: WebGL2RenderingContext;
  readonly fbo: WebGLFramebuffer;
  readonly textures: WebGLTexture[] = [];
  readonly width: number;
  readonly height: number;
  readonly options: AttachmentOptions[];
  private readonly drawBuffers: number[];
  private disposed = false;

  constructor(gl: WebGL2RenderingContext, width: number, height: number, options: AttachmentOptions[], label = 'rt') {
    this.gl = gl;
    this.width = width;
    this.height = height;
    this.options = options;

    const fbo = gl.createFramebuffer();
    if (!fbo) throw new Error('createFramebuffer 失败');
    this.fbo = fbo;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);

    this.drawBuffers = [];
    for (let i = 0; i < options.length; i++) {
      const o = options[i];
      const tex = gl.createTexture();
      if (!tex) throw new Error('createTexture 失败');
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, o.internalFormat, width, height, 0, o.format, o.type, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, o.filter ?? gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, o.filter ?? gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, o.wrap ?? gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, o.wrap ?? gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tex, 0);
      this.textures.push(tex);
      this.drawBuffers.push(gl.COLOR_ATTACHMENT0 + i);
    }

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`帧缓冲不完整 [${label}] status=0x${status.toString(16)}（${width}x${height}）`);
    }
  }

  /** 绑定为绘制目标，并设置 viewport + drawBuffers */
  bind(): this {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.drawBuffers(this.drawBuffers);
    gl.viewport(0, 0, this.width, this.height);
    return this;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    for (const t of this.textures) gl.deleteTexture(t);
    gl.deleteFramebuffer(this.fbo);
  }
}

/** 创建一张 RGBA16F 可渲染、可线性过滤的颜色附件描述 */
export function floatAttachment(gl: WebGL2RenderingContext, name: string): AttachmentOptions {
  return {
    name,
    internalFormat: gl.RGBA16F,
    format: gl.RGBA,
    type: gl.HALF_FLOAT,
    filter: gl.LINEAR,
    wrap: gl.CLAMP_TO_EDGE,
  };
}

/** 创建一张 RGBA8 颜色附件（导出用） */
export function byteAttachment(gl: WebGL2RenderingContext, name: string): AttachmentOptions {
  return {
    name,
    internalFormat: gl.RGBA8,
    format: gl.RGBA,
    type: gl.UNSIGNED_BYTE,
    filter: gl.LINEAR,
    wrap: gl.CLAMP_TO_EDGE,
  };
}
