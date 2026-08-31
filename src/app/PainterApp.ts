/**
 * PainterApp —— 把各子系统装配成一台可运行的"引擎"
 *
 * 每帧：
 *   RenderGraph: [ field.dry（可选） → composite（上屏） ]
 *   笔刷沉积不进逐帧图，而是事件驱动地直接写颜料场
 */

import { BrushEngine, type PointInput, type StrokeSpec } from '../brush/BrushEngine';
import { EngineCore } from '../core/EngineCore';
import { RenderGraph } from '../core/RenderGraph';
import type { Vec2 } from '../core/Types';
import { clamp } from '../core/Types';
import { FieldPasses } from '../field/FieldPasses';
import { PaintField } from '../field/PaintField';
import { HistoryManager } from '../history/HistoryManager';
import { PigmentMixer } from '../pigment/PigmentMixer';
import { CompositePass, DEFAULT_LIGHT, type LightParams } from '../render/CompositePass';

export interface PainterAppOptions {
  /** 画布长边分辨率（像素） */
  resolution?: number;
  /** 画布宽高比（w/h） */
  aspect?: number;
  primer?: string;
}

export class PainterApp {
  readonly core: EngineCore;
  readonly mixer = new PigmentMixer();
  readonly composite: CompositePass;
  readonly graph = new RenderGraph();

  field!: PaintField;
  passes!: FieldPasses;
  brush!: BrushEngine;
  history!: HistoryManager;

  light: LightParams = { ...DEFAULT_LIGHT };
  /** 干燥速度滑块 0~1 → 实际速率（每秒湿度衰减） */
  dryingSlider = 0.18;
  resolution: number;
  aspect: number;

  /** 需要重绘 */
  private needsRender = true;
  private lastTime = 0;
  private lastPaintAt = -1e9;
  private rafId = 0;
  private active: { spec: StrokeSpec; last: Vec2; seed: number; startTime: number } | null = null;
  /** 撤销重放期间暂停干燥，保证画面与首次绘制一致 */
  replaying = false;

  onFrame?: (fps: number) => void;

  constructor(canvas: HTMLCanvasElement, opts: PainterAppOptions = {}) {
    this.core = new EngineCore(canvas);
    this.composite = new CompositePass(this.core);
    this.resolution = opts.resolution ?? 2048;
    this.aspect = opts.aspect ?? 4 / 3;
    if (opts.primer) this.light.primer = opts.primer;
    this.buildField(this.resolution, this.aspect);
    this.registerGraph();
  }

  /* ------------------------------ 生命周期 ------------------------------ */

  private buildField(longEdge: number, aspect: number): void {
    const a = clamp(aspect, 0.3, 4);
    const w = a >= 1 ? longEdge : Math.round(longEdge * a);
    const h = a >= 1 ? Math.round(longEdge / a) : longEdge;
    // 重建前释放旧场地的 GPU 资源（FBO / 纹理 / 着色器程序 / 撤销检查点），
    // 否则反复切换分辨率会持续泄漏 VRAM
    if (this.field) this.field.dispose();
    if (this.history) this.history.dispose();
    if (this.passes) this.passes.dispose();
    if (this.brush) this.brush.dispose();
    this.field = new PaintField(this.core, w, h);
    this.passes = new FieldPasses(this.core);
    this.brush = new BrushEngine(this.core, this.field, this.mixer);
    this.brush.setRevealColor(this.light.primer);
    this.history = new HistoryManager(this.core, this.field, this.brush, this.passes);
    this.passes.clear.run(this.field);
    this.needsRender = true;
  }

  private registerGraph(): void {
    this.graph.passes.length = 0;
    this.graph.resources.set('field', this.field);
    this.graph.resources.set('app', this);
    this.graph.add('field.dry', (res) => {
      const app = res.get('app') as PainterApp;
      const dt = app.lastDt;
      if (app.replaying) return;
      const rate = app.dryingSlider * 0.45;
      if (rate <= 0 || dt <= 0) return;
      // 长时间没落笔就认为颜料已经干了，停止无谓的全屏 pass
      if (performance.now() - app.lastPaintAt > 60000) return;
      app.passes.dry.run(app.field, dt, rate);
      app.needsRender = true;
    });
    this.graph.add('composite', (res) => {
      const app = res.get('app') as PainterApp;
      if (!app.needsRender) return;
      app.composite.render(app.field, null, app.light);
      app.needsRender = false;
    });
  }

  lastDt = 0;

  start(): void {
    const loop = (now: number) => {
      this.rafId = requestAnimationFrame(loop);
      const dt = this.lastTime ? Math.min((now - this.lastTime) / 1000, 0.05) : 0;
      this.lastTime = now;
      this.lastDt = dt;
      this.core.beginFrame(dt);
      this.graph.execute();
      this.onFrame?.(this.core.fps);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.rafId);
  }

  markDirty(): void {
    this.needsRender = true;
  }

  /* ------------------------------ 画布管理 ------------------------------ */

  get fieldWidth(): number {
    return this.field.width;
  }
  get fieldHeight(): number {
    return this.field.height;
  }

  /** 切换分辨率 / 改变画布比例：重建颜料场并重放历史 */
  setResolution(longEdge: number, aspect = this.aspect, replay = true): void {
    const old = replay && this.history ? this.history.exportEntries() : [];
    this.resolution = longEdge;
    this.aspect = aspect;
    this.buildField(longEdge, aspect);
    this.graph.resources.set('field', this.field);
    if (replay && old.length) {
      this.replaying = true;
      this.history.loadEntries(old);
      this.replaying = false;
    }
    this.needsRender = true;
  }

  /** 更换画布底料（同时决定刮除时露出的下层颜色） */
  setPrimer(hex: string): void {
    this.light.primer = hex;
    this.brush.setRevealColor(hex);
    this.markDirty();
  }

  clear(): void {
    this.passes.clear.run(this.field);
    this.history.push({ type: 'clear' });
    this.lastPaintAt = performance.now();
    this.needsRender = true;
  }

  /* -------------------------------- 绘画 -------------------------------- */

  /** 一次性完成一整笔（脚本 / AI / 直线） */
  stroke(spec: StrokeSpec): void {
    const resolved = this.brush.resolve(spec, this.defaults());
    this.history.push({ type: 'stroke', stroke: resolved });
    this.lastPaintAt = performance.now();
    this.needsRender = true;
  }

  /** 交互式落笔：开始 */
  beginStroke(spec: StrokeSpec, at: PointInput): void {
    const seed = spec.seed ?? Math.floor(Math.random() * 65535);
    const merged: StrokeSpec = { ...this.uiDefaults, ...spec, seed };
    const start = this.brush.resolve({ ...merged, path: [at] }).path[0];
    this.active = { spec: merged, last: start, seed, startTime: performance.now() };
    this.history.beginGroup();
    // 起笔点先落一个 stamp，避免只点一下没有痕迹
    this.history.push({
      type: 'stroke',
      stroke: this.brush.resolve({ ...merged, path: [at, at], unit: merged.unit ?? 'norm', taper: false }),
    });
    this.lastPaintAt = performance.now();
    this.needsRender = true;
  }

  /** 交互式落笔：延伸（单位与 beginStroke 保持一致） */
  extendStroke(at: PointInput, pressure?: number): void {
    if (!this.active) return;
    const unit = this.active.spec.unit ?? 'norm';
    const to = this.brush.resolve({ ...this.active.spec, path: [at], unit }).path[0];
    const dx = to.x - this.active.last.x;
    const dy = to.y - this.active.last.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.6) return;
    const speed = clamp(dist / 26, 0, 1);
    this.history.push({
      type: 'stroke',
      stroke: this.brush.resolve({
        ...this.active.spec,
        path: [
          { x: this.active.last.x, y: this.active.last.y },
          { x: to.x, y: to.y },
        ],
        unit: 'field',
        taper: false,
        speed,
        pressure: pressure ?? this.active.spec.pressure,
      }),
    });
    this.active.last = to;
    this.lastPaintAt = performance.now();
    this.needsRender = true;
  }

  /** 交互式落笔：结束（整笔成为一步撤销） */
  endStroke(): void {
    if (!this.active) return;
    this.history.endGroup();
    this.active = null;
    this.needsRender = true;
  }

  /** AI 通过 Painter.loadPalette() 载入的自定义颜料 */
  customPalette: string[] = [];
  onCustomPalette?: () => void;

  /** UI 当前的笔触参数（交互式绘制的默认值） */
  uiDefaults: StrokeSpec = {
    color: '#c8201a',
    brush: 'filbert',
    width: 46,
    thickness: 0.78,
    viscosity: 0.72,
    pressure: 0.86,
    wetness: 0.9,
    angle: 0,
    scrape: false,
    load: 1.0,
    drag: 1.0,
  };

  private defaults(): Partial<import('../brush/BrushEngine').ResolvedStroke> & { colorHex?: string } {
    return {
      thickness: this.uiDefaults.thickness,
      viscosity: this.uiDefaults.viscosity,
      pressure: this.uiDefaults.pressure,
      wetness: this.uiDefaults.wetness,
      load: this.uiDefaults.load,
      drag: this.uiDefaults.drag,
      colorHex: typeof this.uiDefaults.color === 'string' ? this.uiDefaults.color : undefined,
    };
  }

  undo(): boolean {
    this.replaying = true;
    const ok = this.history.undo();
    this.replaying = false;
    this.needsRender = true;
    return ok;
  }

  redo(): boolean {
    this.replaying = true;
    const ok = this.history.redo();
    this.replaying = false;
    this.needsRender = true;
    return ok;
  }

  /* -------------------------------- 导出 -------------------------------- */

  /** 导出 PNG（dataURL） */
  exportPNG(scale = 1, download = false, filename = 'impasto.png'): string {
    const { data, width, height } = this.composite.readPixels(this.field, this.light, scale);
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('无法创建 2D 上下文用于导出');
    const img = ctx.createImageData(width, height);
    img.data.set(data);
    ctx.putImageData(img, 0, 0);
    const url = c.toDataURL('image/png');
    if (download) {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
    }
    return url;
  }

  /** 屏幕坐标（clientX/Y）→ 归一化画布坐标（左上原点，0~1） */
  clientToNorm(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.core.canvas.getBoundingClientRect();
    return { x: (clientX - r.left) / Math.max(r.width, 1), y: (clientY - r.top) / Math.max(r.height, 1) };
  }

  /** 依据容器尺寸同步后备缓冲 */
  syncBackbuffer(): void {
    const r = this.core.canvas.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return;
    if (this.core.resizeBackbuffer(r.width, r.height)) this.needsRender = true;
  }
}
