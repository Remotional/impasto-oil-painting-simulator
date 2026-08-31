/**
 * 颜料场 PaintField —— 画布的"唯一真相"
 *
 * 通道布局（全部 RGBA16F，尺寸 = 画布分辨率）：
 *   [0] ALBEDO : rgb = 颜料反射率（线性）    a = 覆盖度 coverage(0~1)
 *   [1] SURF   : r = 颜料厚度 height（impasto）
 *                g = 湿度 wetness（0 干 → 1 湿，决定能否继续混色）
 *                b = 表面粗糙度 roughness（湿润油彩更光滑=更高光）
 *                a = 固化度 cure（0 新鲜 → 1 完全干燥，决定失光与加深）
 *
 * ── ping-pong 的"无拷贝"调度（本引擎的关键优化）────────────────────────
 * 沉积 pass 需要"读旧状态 → 写新状态"，因此读写必须分属两张 FBO（A/B 交替）。
 * 但若每个 stamp 都把整张画布 blit 一遍，一次落笔上百个 stamp 会被带宽打死。
 *
 * 不变式：令 R_k 为第 k 个 pass **真正修改**的矩形区域。
 *   若第 k 个 pass 绘制在 R_k ∪ R_{k-1} 上（区域外原样透传 src），
 *   则交换后 dst 一定等于"执行完 k 之后的完整场地状态"。
 * 证明：
 *   · R_k 内：着色器算出 C_k                              ✔
 *   · R_{k-1} \ R_k 内：透传 src = C_{k-1} = C_k（k 没改这里）✔
 *   · 其余：dst 保留 C_{k-2}；而 C_k = C_{k-2}（k-1、k 都没改） ✔
 * 于是每个 stamp 只画自己那一小块，零拷贝、零 blit。
 * 全屏 pass（干燥/清空/复制）之后把 lastRect 置空（dst 已是全局最新），
 * 下一个局部 pass 就不必再并上历史区域。
 */

import { EngineCore } from '../core/EngineCore';
import { floatAttachment, RenderTarget } from '../core/RenderTarget';
import type { Rect } from '../core/Types';

export interface FieldPass {
  /** 绘制目标（写） */
  dst: RenderTarget;
  /** 源纹理（读） */
  srcAlbedo: WebGLTexture;
  srcSurf: WebGLTexture;
  /** 实际绘制区域（= active ∪ 上一个 pass 的 active） */
  region: Rect;
  /** 本 pass 真正修改的区域，null 表示全画布 */
  active: Rect | null;
  /** 结束并交换读写缓冲 */
  finish(): void;
}

export const CH_ALBEDO = 0;
export const CH_SURF = 1;

export class PaintField {
  readonly core: EngineCore;
  width: number;
  height: number;

  private targets: RenderTarget[] = [];
  private readIdx = 0;
  private lastRect: Rect | null = null;

  constructor(core: EngineCore, width: number, height: number) {
    this.core = core;
    this.width = width;
    this.height = height;
    this.allocate(width, height);
  }

  private allocate(w: number, h: number): void {
    const gl = this.core.gl;
    for (const t of this.targets) t.dispose();
    const opts = [floatAttachment(gl, 'ALBEDO'), floatAttachment(gl, 'SURF')];
    this.targets = [new RenderTarget(gl, w, h, opts, 'field.A'), new RenderTarget(gl, w, h, opts, 'field.B')];
    this.width = w;
    this.height = h;
    this.readIdx = 0;
    this.lastRect = null;
  }

  /** 当前（最新）ALBEDO 纹理 */
  get albedo(): WebGLTexture {
    return this.targets[this.readIdx].textures[CH_ALBEDO];
  }

  /** 当前（最新）SURF 纹理 */
  get surf(): WebGLTexture {
    return this.targets[this.readIdx].textures[CH_SURF];
  }

  /**
   * 开启一个写 pass。
   * @param active 本 pass 真正会修改的矩形（省略 = 全画布）
   */
  beginPass(active?: Rect): FieldPass {
    const gl = this.core.gl;
    const dst = this.targets[1 - this.readIdx];
    const src = this.targets[this.readIdx];

    let region: Rect;
    if (!active) {
      region = { x: 0, y: 0, w: this.width, h: this.height };
    } else {
      region = this.lastRect ? union(active, this.lastRect) : { ...active };
      region = clampToCanvas(region, this.width, this.height);
    }

    dst.bind();
    if (region.w >= this.width && region.h >= this.height) {
      gl.disable(gl.SCISSOR_TEST);
    } else {
      const r = toScissor(region);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(r.x, r.y, r.w, r.h);
    }

    return {
      dst,
      srcAlbedo: src.textures[CH_ALBEDO],
      srcSurf: src.textures[CH_SURF],
      region,
      active: active ?? null,
      finish: () => {
        this.readIdx = 1 - this.readIdx;
        this.lastRect = active ? { ...active } : null;
      },
    };
  }

  /** 重建画布（分辨率切换 / 适配窗口）。调用方需自行重放历史。 */
  resize(w: number, h: number): void {
    this.allocate(Math.max(16, Math.round(w)), Math.max(16, Math.round(h)));
  }

  dispose(): void {
    for (const t of this.targets) t.dispose();
    this.targets = [];
  }
}

function union(a: Rect, b: Rect): Rect {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function clampToCanvas(r: Rect, w: number, h: number): Rect {
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(w, Math.ceil(r.x + r.w));
  const y1 = Math.min(h, Math.ceil(r.y + r.h));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

function toScissor(r: Rect): { x: number; y: number; w: number; h: number } {
  return {
    x: Math.max(0, Math.floor(r.x)),
    y: Math.max(0, Math.floor(r.y)),
    w: Math.max(1, Math.ceil(r.w) + 1),
    h: Math.max(1, Math.ceil(r.h) + 1),
  };
}
