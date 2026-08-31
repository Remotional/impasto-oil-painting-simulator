/**
 * AIBridge —— 把引擎暴露给浏览器 JS 上下文（window.Painter）
 *
 * 外部 AI Agent 只要在页面里执行：
 *   Painter.stroke({from:[.2,.3], to:[.8,.6], color:'#c8201a', brush:'flat', width:60, thickness:.9})
 * 就能作画。
 *
 * 参数容错：
 *  · 坐标：[x,y] / {x,y}，0~1 视为比例（原点左上），>1 视为画布像素
 *  · 颜色：hex / [r,g,b](0~255 或 0~1) / 'rgb(r,g,b)' / 颜料 id（如 'ultramarine'）/ 中文名（如 '群青'）
 *  · 缺省参数自动取当前 UI 的设置
 */

import type { PainterApp } from '../app/PainterApp';
import type { PointInput, StrokeSpec } from '../brush/BrushEngine';
import { BRUSHES, BRUSH_ORDER } from '../brush/BrushTypes';
import { clamp } from '../core/Types';
import { PIGMENTS } from '../pigment/palette';
import { compose, composeDefault } from './Composer';

export interface PainterState {
  width: number;
  height: number;
  resolution: number;
  strokes: number;
  canUndo: boolean;
  canRedo: boolean;
  fps: number;
  primer: string;
  light: { azimuth: number; elevation: number; relief: number };
  brush: string;
  color: string;
  engine: string;
}

export interface PainterAPI {
  /** 画一笔 */
  stroke(spec: StrokeSpec): number;
  /** 批量作画（按数组顺序执行） */
  batch(strokes: StrokeSpec[], opts?: { chunk?: number; delay?: number }): Promise<number>;
  /** 混色（Kubelka–Munk 体积加权，与画布上笔触混色同一套公式） */
  mix(a: string | number[], b: string | number[], t?: number, mode?: 'km' | 'ryb' | 'rgb'): string;
  /** 多颜料按份量混色（体积加权 K/S）——与画布上"被笔揉出来"的结果一致 */
  mixVolume(colors: (string | number[])[], amounts?: number[]): string;
  /** 载入调色盘（hex 数组 / 颜料 id 数组） */
  loadPalette(colors: string[]): string[];
  /** 列出内置颜料 */
  pigments(): { id: string; name: string; hex: string }[];
  /** 列出笔刷 */
  brushes(): string[];
  /** 设置默认笔触参数（后续 stroke 的缺省值） */
  setBrush(p: Partial<StrokeSpec>): void;
  /** 设置光照 */
  setLight(p: { azimuth?: number; elevation?: number; relief?: number; gloss?: number; shadow?: number }): void;
  /** 清空画布 */
  clear(): void;
  undo(): boolean;
  redo(): boolean;
  /** 导出 PNG，返回 dataURL */
  exportPNG(opts?: number | { scale?: number; download?: boolean; filename?: string }): string;
  /** 查询状态 */
  getState(): PainterState;
  /** 文字描述 → 自动构图并作画 */
  compose(description: string, opts?: { seed?: number; clear?: boolean; speed?: number }): Promise<{
    title: string;
    recipe: string;
    count: number;
    notes: string[];
  }>;
  /** 等待若干毫秒（用于脚本节奏控制） */
  wait(ms: number): Promise<void>;
  /** 强制重绘一帧 */
  render(): void;
  /** 打印帮助 */
  help(): string;
  /** 版本 */
  readonly version: string;
}

export function installPainter(app: PainterApp): PainterAPI {
  const api: PainterAPI = {
    version: '1.0.0',

    stroke(spec) {
      const s = normalizeSpec(spec);
      app.stroke(s);
      return app.history.position;
    },

    async batch(strokes, opts = {}) {
      const chunk = opts.chunk ?? 8;
      const delay = opts.delay ?? 0;
      for (let i = 0; i < strokes.length; i++) {
        app.stroke(normalizeSpec(strokes[i]));
        if (delay > 0 && i % chunk === chunk - 1) await sleep(delay);
        else if (i % chunk === chunk - 1) await nextFrame();
      }
      app.markDirty();
      return strokes.length;
    },

    mix(a, b, t = 0.5, mode = 'km') {
      return app.mixer.mix(a as string, b as string, { t: clamp(t, 0, 1), mode });
    },

    mixVolume(colors, amounts) {
      return app.mixer.mixVolume(colors as string[], amounts);
    },

    loadPalette(colors) {
      // 载入自定义调色盘（会显示在界面右侧），返回规范化后的 hex 列表
      const hexes = colors.map((c) => app.mixer.mix(c, '#000000', { t: 0, mode: 'rgb' }));
      app.customPalette = hexes;
      app.onCustomPalette?.();
      return hexes;
    },

    pigments() {
      return PIGMENTS.map((p) => ({ id: p.id, name: p.name, hex: p.hex }));
    },

    brushes() {
      return BRUSH_ORDER.slice();
    },

    setBrush(p) {
      Object.assign(app.uiDefaults, p);
      app.markDirty();
    },

    setLight(p) {
      if (p.azimuth !== undefined) app.light.azimuth = p.azimuth;
      if (p.elevation !== undefined) app.light.elevation = p.elevation;
      if (p.relief !== undefined) app.light.relief = p.relief;
      if (p.gloss !== undefined) app.light.gloss = p.gloss;
      if (p.shadow !== undefined) app.light.shadow = p.shadow;
      app.markDirty();
    },

    clear() {
      app.clear();
    },

    undo() {
      return app.undo();
    },

    redo() {
      return app.redo();
    },

    exportPNG(opts) {
      const o = typeof opts === 'number' ? { scale: opts } : opts ?? {};
      return app.exportPNG(o.scale ?? 1, o.download ?? false, o.filename ?? 'impasto.png');
    },

    getState(): PainterState {
      return {
        width: app.fieldWidth,
        height: app.fieldHeight,
        resolution: app.resolution,
        strokes: app.history.position,
        canUndo: app.history.canUndo,
        canRedo: app.history.canRedo,
        fps: Math.round(app.core.fps),
        primer: app.light.primer,
        light: { azimuth: app.light.azimuth, elevation: app.light.elevation, relief: app.light.relief },
        brush: String(app.uiDefaults.brush ?? 'filbert'),
        color: String(app.uiDefaults.color ?? '#000000'),
        engine: app.core.ext.renderer,
      };
    },

    async compose(description, opts = {}) {
      const art = description && description.trim() ? compose(description, { seed: opts.seed }) : composeDefault(opts.seed);
      if (opts.clear !== false) app.clear();
      const chunk = Math.max(1, Math.round((opts.speed ?? 6) * 3));
      for (let i = 0; i < art.strokes.length; i++) {
        app.stroke(normalizeSpec(art.strokes[i]));
        if (i % chunk === chunk - 1) await nextFrame();
      }
      app.markDirty();
      return { title: art.title, recipe: art.recipe, count: art.strokes.length, notes: art.notes };
    },

    wait(ms) {
      return sleep(ms);
    },

    render() {
      app.markDirty();
    },

    help() {
      const lines = [
        'IMPASTO · window.Painter 使用说明',
        '------------------------------------------',
        'Painter.stroke({from,to,color,brush,width,thickness,viscosity,pressure,wetness,angle,load,drag})',
        '  坐标: 0~1 为比例(原点左上) 或画布像素; 也支持 path:[{x,y},...] 多点折线',
        '  颜色: "#c8201a" | [200,32,26] | [1,0.1,0.1] | "ultramarine" | "群青"',
        '  笔刷: flat | round | filbert | fan | knife （knife + scrape:true 可刮除）',
        '  load 含色量 0~1: 0 = 干净的笔，只把画布上的湿颜料揉合、不添色 ← 混色就靠它',
        '  drag 拖拽力 0~2: 笔把湿颜料推走、搅在一起的能力',
        'Painter.mix(a,b,t)                → 减色混色结果 hex',
        'Painter.mixVolume([a,b,c],[2,1,1]) → 多颜料按份量混色（与画布揉合同一套公式）',
        'Painter.batch([...strokes])       → 批量作画',
        'Painter.compose("日落下的海面")    → 文字构图并自动作画',
        'Painter.setBrush({...}) / setLight({azimuth,elevation,relief,gloss,shadow})',
        'Painter.clear() / undo() / redo() / exportPNG({scale,download})',
        'Painter.getState() / pigments() / brushes() / wait(ms)',
        '------------------------------------------',
        '在画布上揉色（重点）：',
        '  Painter.clear()',
        '  // 1) 铺两条湿颜料带',
        '  Painter.stroke({from:[0.05,0.3],to:[0.95,0.3],color:"cadmiumYellow",brush:"flat",width:200,thickness:.6,viscosity:.35})',
        '  Painter.stroke({from:[0.05,0.55],to:[0.95,0.55],color:"ultramarine",brush:"flat",width:200,thickness:.6,viscosity:.35})',
        '  // 2) 换一支干净的笔扫过去 → 交界处自己揉出绿色（不是预先算好的颜色）',
        '  for (let y=0.32; y<0.56; y+=0.03)',
        '    Painter.stroke({from:[0.05,y],to:[0.95,y+0.01],color:"#fff",brush:"filbert",width:120,',
        '                    thickness:.4,viscosity:.26,load:0.05,drag:1.9})',
        '  // 调色台用同一套公式算：Painter.mixVolume(["cadmiumYellow","ultramarine"],[1,1])',
        '  Painter.compose("星空下的村庄")',
      ];
      // eslint-disable-next-line no-console
      console.log(lines.join('\n'));
      return lines.join('\n');
    },
  };

  (window as unknown as { Painter: PainterAPI }).Painter = api;
  // 便于调试
  (window as unknown as { __IMPASTO__: PainterApp }).__IMPASTO__ = app;
  return api;
}

/* --------------------------- 参数容错处理 --------------------------- */

function normalizeSpec(spec: StrokeSpec): StrokeSpec {
  const s: StrokeSpec = { ...spec };
  if (s.unit === undefined) {
    const nums: number[] = [];
    collectNums(s.from, nums);
    collectNums(s.to, nums);
    if (s.path) for (const p of s.path) collectNums(p, nums);
    // 只要有一个坐标绝对值 > 1.5 就认为传的是像素，否则当作 0~1 比例
    s.unit = nums.some((v) => Math.abs(v) > 1.5) ? 'px' : 'norm';
  }
  return s;
}

function collectNums(p: PointInput | undefined, out: number[]): void {
  if (!p) return;
  if (Array.isArray(p)) out.push(...(p as number[]).slice(0, 2));
  else out.push((p as { x: number }).x, (p as { y: number }).y);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
