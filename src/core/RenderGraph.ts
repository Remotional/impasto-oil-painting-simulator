/**
 * 轻量 RenderGraph：
 *  - 资源注册表（命名纹理 / FBO），pass 之间按名字取用，便于扩展与调试
 *  - 有序 pass 列表，支持开关、耗时统计
 * 说明：笔刷沉积是"事件驱动"的（一次落笔可能上百个 stamp），
 *      不进入逐帧图，而是由 BrushEngine 直接驱动 PaintField 的 ping-pong pass。
 */

export interface GraphResources {
  get(name: string): unknown;
  set(name: string, value: unknown): void;
  has(name: string): boolean;
}

export interface RenderPass {
  name: string;
  enabled: boolean;
  /** 该 pass 的耗时（毫秒，滑动平均） */
  readonly ms: number;
  execute(res: GraphResources): void;
}

class ResourceRegistry implements GraphResources {
  private map = new Map<string, unknown>();
  get(name: string): unknown {
    return this.map.get(name);
  }
  set(name: string, value: unknown): void {
    this.map.set(name, value);
  }
  has(name: string): boolean {
    return this.map.has(name);
  }
}

export class RenderGraph {
  readonly resources: GraphResources = new ResourceRegistry();
  readonly passes: RenderPass[] = [];
  /** 上一帧总耗时 */
  lastFrameMs = 0;

  add(name: string, execute: (res: GraphResources) => void, enabled = true): RenderPass {
    const pass: RenderPass = {
      name,
      enabled,
      ms: 0,
      execute,
    };
    this.passes.push(pass);
    return pass;
  }

  find(name: string): RenderPass | undefined {
    return this.passes.find((p) => p.name === name);
  }

  execute(): void {
    const t0 = performance.now();
    for (const p of this.passes) {
      if (!p.enabled) continue;
      const a = performance.now();
      p.execute(this.resources);
      const cost = performance.now() - a;
      (p as { ms: number }).ms = p.ms * 0.85 + cost * 0.15;
    }
    this.lastFrameMs = performance.now() - t0;
  }
}
