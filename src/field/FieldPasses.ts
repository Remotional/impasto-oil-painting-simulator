/** 颜料场维护 pass 的 TS 封装 */

import { EngineCore } from '../core/EngineCore';
import { Program } from '../core/Program';
import { QUAD_VERT } from '../core/Quad';
import { RenderTarget } from '../core/RenderTarget';
import { CLEAR_FRAG, COPY_FRAG, DRY_FRAG } from '../shaders/field';
import { PaintField } from './PaintField';

export class ClearPass {
  private readonly prog: Program;
  constructor(private readonly core: EngineCore) {
    this.prog = new Program(core.gl, QUAD_VERT, CLEAR_FRAG, 'field.clear');
  }
  dispose(): void {
    this.prog.dispose();
  }
  run(field: PaintField, baseRough = 0.5): void {
    const pass = field.beginPass();
    this.prog.use().set('uBaseRough', baseRough);
    this.core.quad.draw();
    pass.finish();
  }
}

export class CopyPass {
  private readonly prog: Program;
  constructor(private readonly core: EngineCore) {
    this.prog = new Program(core.gl, QUAD_VERT, COPY_FRAG, 'field.copy');
  }
  dispose(): void {
    this.prog.dispose();
  }
  /** 写入任意双附件目标（例如撤销检查点） */
  runTo(dst: RenderTarget, srcAlbedo: WebGLTexture, srcSurf: WebGLTexture): void {
    const gl = this.core.gl;
    dst.bind();
    gl.disable(gl.SCISSOR_TEST);
    this.prog.use().tex('uAlbedo', 0, srcAlbedo).tex('uSurf', 1, srcSurf);
    this.core.quad.draw();
  }
  /** 写入颜料场（走 ping-pong） */
  run(field: PaintField, srcAlbedo: WebGLTexture, srcSurf: WebGLTexture): void {
    const pass = field.beginPass();
    this.prog.use().tex('uAlbedo', 0, srcAlbedo).tex('uSurf', 1, srcSurf);
    this.core.quad.draw();
    pass.finish();
  }
}

export class DryPass {
  private readonly prog: Program;
  constructor(private readonly core: EngineCore) {
    this.prog = new Program(core.gl, QUAD_VERT, DRY_FRAG, 'field.dry');
  }
  dispose(): void {
    this.prog.dispose();
  }
  run(field: PaintField, dt: number, rate: number): void {
    if (rate <= 0 || dt <= 0) return;
    const pass = field.beginPass();
    this.prog.use().tex('uAlbedo', 0, field.albedo).tex('uSurf', 1, field.surf).set('uDt', dt).set('uRate', rate);
    this.core.quad.draw();
    pass.finish();
  }
}

/** 三者合一，避免到处 new */
export class FieldPasses {
  readonly clear: ClearPass;
  readonly copy: CopyPass;
  readonly dry: DryPass;
  constructor(core: EngineCore) {
    this.clear = new ClearPass(core);
    this.copy = new CopyPass(core);
    this.dry = new DryPass(core);
  }

  dispose(): void {
    this.clear.dispose();
    this.copy.dispose();
    this.dry.dispose();
  }
}
