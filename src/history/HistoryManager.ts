/**
 * 历史（撤销 / 重做）
 *
 * 采用"命令重放 + GPU 检查点"方案：
 *  · 每次落笔只记录笔画参数（几十字节），不做像素级快照（省内存）
 *  · 撤销 = 回到最近的一个检查点，再把之后的命令重放一遍
 *  · 检查点完全是 GPU 端的纹理拷贝，不需要 readPixels（不阻塞管线）
 *  · 重放时禁用干燥，保证确定性
 *
 * "分组"：手绘时鼠标每移动一小段就沉积一次（否则无法实时看到笔迹），
 *         这些分段命令会被打包成 **一个** 撤销步骤，撤销时整笔消失。
 */

import type { BrushEngine, ResolvedStroke } from '../brush/BrushEngine';
import type { EngineCore } from '../core/EngineCore';
import { floatAttachment, RenderTarget } from '../core/RenderTarget';
import { FieldPasses } from '../field/FieldPasses';
import type { PaintField } from '../field/PaintField';

export type HistoryCommand = { type: 'stroke'; stroke: ResolvedStroke } | { type: 'clear' };

/** 一个撤销步骤 = 若干条命令 */
type HistoryEntry = HistoryCommand[];

export class HistoryManager {
  private entries: HistoryEntry[] = [];
  private cursor = 0;
  private group: HistoryCommand[] | null = null;
  private checkpoint: { index: number; rt: RenderTarget } | null = null;
  private readonly checkpointInterval: number;
  private readonly maxEntries: number;

  constructor(
    private readonly core: EngineCore,
    private readonly field: PaintField,
    private readonly brush: BrushEngine,
    private readonly passes: FieldPasses,
    opts: { checkpointInterval?: number; maxEntries?: number } = {}
  ) {
    this.checkpointInterval = opts.checkpointInterval ?? 48;
    this.maxEntries = opts.maxEntries ?? 800;
  }

  get length(): number {
    return this.entries.length;
  }
  get position(): number {
    return this.cursor;
  }
  get canUndo(): boolean {
    return this.cursor > 0;
  }
  get canRedo(): boolean {
    return this.cursor < this.entries.length;
  }
  get isGrouping(): boolean {
    return this.group !== null;
  }

  /** 开始一个撤销步骤（手绘落笔时调用） */
  beginGroup(): void {
    this.group = [];
  }

  /** 结束当前撤销步骤 */
  endGroup(): void {
    if (!this.group) return;
    const g = this.group;
    this.group = null;
    if (g.length === 0) return;
    this.entries.push(g);
    this.cursor++;
    this.trim();
  }

  /** 记录并立即执行一条命令 */
  push(cmd: HistoryCommand): void {
    this.applyCommand(cmd);
    if (this.group) {
      this.group.push(cmd);
      return;
    }
    this.entries.push([cmd]);
    this.cursor++;
    this.trim();
  }

  undo(): boolean {
    if (!this.canUndo) return false;
    this.restoreTo(this.cursor - 1);
    return true;
  }

  redo(): boolean {
    if (!this.canRedo) return false;
    for (const cmd of this.entries[this.cursor]) this.applyCommand(cmd);
    this.cursor++;
    return true;
  }

  /** 导出全部分组（重建画布后重放用） */
  exportEntries(): HistoryCommand[][] {
    return this.entries.map((e) => e.slice());
  }

  /** 恢复并重放全部分组 */
  loadEntries(entries: HistoryCommand[][]): void {
    this.entries = entries.map((e) => e.slice());
    this.cursor = this.entries.length;
    this.invalidateCheckpoint();
    this.passes.clear.run(this.field);
    for (const e of this.entries) for (const cmd of e) this.applyCommand(cmd);
  }

  /** 清空历史（不清画布） */
  reset(): void {
    this.entries = [];
    this.cursor = 0;
    this.group = null;
    this.invalidateCheckpoint();
  }

  /** 画布尺寸变化后调用：旧检查点已失效 */
  invalidateCheckpoint(): void {
    if (this.checkpoint) {
      this.checkpoint.rt.dispose();
      this.checkpoint = null;
    }
  }

  /** 重放到指定步骤 */
  restoreTo(index: number): void {
    const target = Math.max(0, Math.min(index, this.entries.length));
    let start = 0;
    if (this.checkpoint && this.checkpoint.index <= target) {
      this.passes.copy.run(this.field, this.checkpoint.rt.textures[0], this.checkpoint.rt.textures[1]);
      start = this.checkpoint.index;
    } else {
      this.passes.clear.run(this.field);
      start = 0;
    }
    for (let i = start; i < target; i++) {
      for (const cmd of this.entries[i]) this.applyCommand(cmd);
    }
    this.cursor = target;
    // 重放代价太大时补一个检查点，加速下一次撤销
    if (target - start >= this.checkpointInterval) this.snapshot(target);
  }

  /** 在当前位置建立检查点 */
  snapshot(index = this.cursor): void {
    const gl = this.core.gl;
    if (!this.checkpoint) {
      const opts = [floatAttachment(gl, 'CP.ALBEDO'), floatAttachment(gl, 'CP.SURF')];
      this.checkpoint = {
        index,
        rt: new RenderTarget(gl, this.field.width, this.field.height, opts, 'history.checkpoint'),
      };
    }
    this.checkpoint.index = index;
    this.passes.copy.runTo(this.checkpoint.rt, this.field.albedo, this.field.surf);
  }

  private trim(): void {
    if (this.entries.length <= this.maxEntries) return;
    const drop = this.entries.length - this.maxEntries;
    this.entries.splice(0, drop);
    this.cursor -= drop;
    if (this.checkpoint) {
      this.checkpoint.index -= drop;
      if (this.checkpoint.index < 0) this.invalidateCheckpoint();
    }
  }

  private applyCommand(cmd: HistoryCommand): void {
    if (cmd.type === 'stroke') this.brush.apply(cmd.stroke);
    else this.passes.clear.run(this.field);
  }

  dispose(): void {
    this.invalidateCheckpoint();
  }
}
