/**
 * Composer —— 把一句自然语言描述规划成一串笔触
 *
 * 这是一个**纯本地、确定性**的规划器（不联网）：
 *   1. 关键词 → 题材（recipe）+ 调色盘
 *   2. 用带种子的随机数生成"分层"的笔触序列：
 *      底子铺色 → 形体 → 细节 → 厚涂高光（严格遵循油画由薄到厚、由湿到干的顺序）
 *   3. 返回 StrokeSpec[]，交给 BrushEngine 执行
 * 如果你接了 LLM，只要让它输出同样的 StrokeSpec[] 即可，无需改动引擎。
 */

import type { StrokeSpec } from '../brush/BrushEngine';
import { mulberry32 } from '../core/Types';
import { PIGMENT_BY_ID } from '../pigment/palette';
import { PigmentMixer } from '../pigment/PigmentMixer';
import { paintSunlitWater } from './ComposeWater';

export interface ComposedArt {
  title: string;
  recipe: string;
  strokes: StrokeSpec[];
  notes: string[];
}

type Rnd = () => number;

interface Ctx {
  rnd: Rnd;
  out: StrokeSpec[];
  notes: string[];
  mixer: PigmentMixer;
  /** 本次构图的种子，供子生成器派生自己的确定性序列 */
  seedBase: number;
}

const C = (id: string): string => PIGMENT_BY_ID.get(id)?.hex ?? '#888888';

/** 在 [a,b] 间取随机数 */
const rr = (r: Rnd, a: number, b: number) => a + (b - a) * r();

/** 生成一道笔画 */
function push(
  c: Ctx,
  s: Partial<StrokeSpec> & { path?: StrokeSpec['path']; from?: StrokeSpec['from']; to?: StrokeSpec['to'] }
): void {
  c.out.push({ color: '#888888', unit: 'norm', ...s } as StrokeSpec);
}

/** 一段水平扫刷 */
function sweep(
  c: Ctx,
  x0: number,
  x1: number,
  y: number,
  opts: { color: string; width?: number; thickness?: number; viscosity?: number; brush?: StrokeSpec['brush']; jitter?: number; pressure?: number; angle?: number }
): void {
  const r = c.rnd;
  const jx = (opts.jitter ?? 0.01) * (r() - 0.5);
  push(c, {
    from: { x: x0, y: y + jx },
    to: { x: x1, y: y + jx * 1.4 },
    color: opts.color,
    brush: opts.brush ?? 'flat',
    width: opts.width ?? 0.08,
    thickness: opts.thickness ?? 0.35,
    viscosity: opts.viscosity ?? 0.45,
    pressure: opts.pressure ?? 0.8,
    angle: opts.angle ?? (r() - 0.5) * 8,
    taper: false,
  });
}

/** 铺一层由上下渐变组成的色带（天空、地面、水面都用它） */
function gradientBand(
  c: Ctx,
  opts: {
    y0: number;
    y1: number;
    rows: number;
    top: string;
    bottom: string;
    width?: number;
    thickness?: number;
    viscosity?: number;
    brush?: StrokeSpec['brush'];
    x0?: number;
    x1?: number;
    wobble?: number;
    curvature?: number;
  }
): void {
  const r = c.rnd;
  const rows = opts.rows;
  for (let i = 0; i < rows; i++) {
    const t = rows === 1 ? 0.5 : i / (rows - 1);
    const y = rr(r, 0, 1) * 0 + opts.y0 + (opts.y1 - opts.y0) * t + (r() - 0.5) * 0.006;
    const mix = c.mixer.mix(opts.top, opts.bottom, { t, mode: 'km' });
    const jitterColor = c.mixer.jitter(mix, 0.05, r);
    const bow = (opts.curvature ?? 0) * Math.sin(t * Math.PI);
    sweep(c, (opts.x0 ?? -0.05) + bow * 0.3, (opts.x1 ?? 1.05) - bow * 0.3, y, {
      color: jitterColor,
      width: opts.width ?? 0.075,
      thickness: opts.thickness ?? 0.3,
      viscosity: opts.viscosity ?? 0.4,
      brush: opts.brush,
      jitter: opts.wobble ?? 0.02,
    });
  }
}

/** 一团点簇（树叶、花丛、云） */
function cluster(
  c: Ctx,
  cx: number,
  cy: number,
  count: number,
  radius: number,
  palette: string[],
  opts: { brush?: StrokeSpec['brush']; width?: number; thickness?: number; viscosity?: number; angle?: number } = {}
): void {
  const r = c.rnd;
  for (let i = 0; i < count; i++) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * radius;
    const x = cx + Math.cos(a) * d;
    const y = cy + Math.sin(a) * d * 0.62;
    const col = c.mixer.jitter(palette[Math.floor(r() * palette.length)], 0.12, r);
    push(c, {
      from: { x, y },
      to: { x: x + (r() - 0.5) * radius * 0.5, y: y + (r() - 0.5) * radius * 0.35 },
      color: col,
      brush: opts.brush ?? 'fan',
      width: opts.width ?? rr(r, 0.03, 0.06),
      thickness: opts.thickness ?? rr(r, 0.35, 0.7),
      viscosity: opts.viscosity ?? rr(r, 0.45, 0.8),
      pressure: rr(r, 0.55, 0.95),
      angle: opts.angle ?? r() * 180,
      taper: false,
    });
  }
}

/**
 * 揉合（扫笔）：用一支**几乎不带颜料**的干净笔扫过画面，
 * 把相邻的湿色块在画布上揉到一起 —— 交界处自然出现过渡色。
 * 这一步是让"构图"看起来像油画而不是色块拼接的关键。
 */
function soften(
  c: Ctx,
  opts: { rows: number; y0: number; y1: number; width?: number; drag?: number; x0?: number; x1?: number }
): void {
  const r = c.rnd;
  for (let i = 0; i < opts.rows; i++) {
    const t = opts.rows === 1 ? 0.5 : i / (opts.rows - 1);
    const y = opts.y0 + (opts.y1 - opts.y0) * t + (r() - 0.5) * 0.012;
    push(c, {
      from: { x: opts.x0 ?? -0.02, y },
      to: { x: opts.x1 ?? 1.02, y: y + (r() - 0.5) * 0.012 },
      color: '#f7f4ea', // 含色量极低，这个颜色几乎不参与
      brush: 'filbert',
      width: opts.width ?? 0.06,
      thickness: 0.3,
      viscosity: 0.26,
      pressure: 0.7,
      wetness: 1.0,
      load: 0.05, // ← 关键：干净的笔，只揉合不添色
      drag: opts.drag ?? 1.8,
      taper: false,
    });
  }
}

/** 厚涂高光（调色刀 / 平头笔，最后一层） */
function impastoAccent(
  c: Ctx,
  cx: number,
  cy: number,
  count: number,
  spread: number,
  palette: string[],
  opts: { brush?: StrokeSpec['brush']; width?: number; angle?: number } = {}
): void {
  const r = c.rnd;
  for (let i = 0; i < count; i++) {
    const x = cx + (r() - 0.5) * spread;
    const y = cy + (r() - 0.5) * spread * 0.5;
    push(c, {
      from: { x, y },
      to: { x: x + (r() - 0.5) * 0.06, y: y + (r() - 0.5) * 0.02 },
      color: c.mixer.jitter(palette[Math.floor(r() * palette.length)], 0.08, r),
      brush: opts.brush ?? 'knife',
      width: opts.width ?? rr(r, 0.02, 0.045),
      thickness: rr(r, 0.85, 1.0),
      viscosity: rr(r, 0.85, 1.0),
      pressure: rr(r, 0.8, 1.0),
      angle: opts.angle ?? rr(r, -35, 35),
      taper: false,
    });
  }
}

/* ================================ 题材 ================================ */

type Recipe = (c: Ctx, words: string[]) => void;

const RECIPES: { keys: string[]; name: string; fn: Recipe }[] = [
  {
    // 专属构图：完整的《波光粼粼的水面》
    keys: [
      '波光粼粼', '波光', '粼粼', '水面', '湖面', '水波', '反光的水',
      'sunlight on water', 'glitter', 'sparkling water', 'sun glitter', 'water reflection',
    ],
    name: '波光粼粼的水面',
    fn: (c, _w) => {
      c.notes.push('油画顺序：薄铺天空 → 水面底色 → 暗波 → 亮波 → 厚涂波光 → 镜面高光');
      c.notes.push('波光刻意用"湿画干"（湿度 0.08~0.15、浓稠度 0.95+），亮色才不会被揉进湿底色变脏');
      c.out.push(...paintSunlitWater({ seed: c.seedBase }));
    },
  },
  {
    keys: ['日落', '夕阳', '黄昏', 'sunset', 'dusk', 'sunrise', '日出'],
    name: '日落',
    fn: (c, _w) => {
      const r = c.rnd;
      c.notes.push('先薄后厚：大面积湿画湿铺天空，再用调色刀压出高光');
      // 天空：由顶部群青紫渐变到地平线的暖橙
      gradientBand(c, {
        y0: 0.03,
        y1: 0.54,
        rows: 16,
        top: c.mixer.mix(C('dioxazine'), C('ultramarine'), 0.45),
        bottom: c.mixer.mix(C('cadmiumOrange'), C('naples'), 0.35),
        width: 0.085,
        thickness: 0.28,
        viscosity: 0.32,
        brush: 'flat',
        wobble: 0.03,
      });
      // 太阳
      const sx = rr(r, 0.3, 0.7);
      const sy = rr(r, 0.42, 0.52);
      push(c, {
        from: { x: sx, y: sy },
        to: { x: sx + 0.01, y: sy },
        color: c.mixer.tint(C('cadmiumYellow'), 0.25),
        brush: 'round',
        width: rr(r, 0.05, 0.075),
        thickness: 0.9,
        viscosity: 0.9,
        pressure: 0.95,
        taper: false,
      });
      impastoAccent(c, sx, sy, 6, 0.06, [C('titanium'), C('cadmiumYellow')], { brush: 'knife', width: 0.02 });
      // 云带
      for (let i = 0; i < 7; i++) {
        const y = rr(r, 0.12, 0.45);
        const x = rr(r, 0.1, 0.9);
        sweep(c, x - rr(r, 0.08, 0.2), x + rr(r, 0.08, 0.2), y, {
          color: c.mixer.jitter(c.mixer.mix(C('alizarin'), C('naples'), rr(r, 0.2, 0.6)), 0.1, r),
          brush: 'filbert',
          width: rr(r, 0.03, 0.055),
          thickness: rr(r, 0.5, 0.8),
          viscosity: rr(r, 0.6, 0.85),
        });
      }
      // 远山
      const horizon = 0.56;
      for (let i = 0; i < 5; i++) {
        const x = rr(r, -0.05, 1.05);
        const hgt = rr(r, 0.04, 0.12);
        push(c, {
          path: [
            { x: x - rr(r, 0.12, 0.25), y: horizon },
            { x, y: horizon - hgt },
            { x: x + rr(r, 0.12, 0.25), y: horizon },
          ],
          color: c.mixer.mix(C('ultramarine'), C('burntSienna'), rr(r, 0.35, 0.65)),
          brush: 'knife',
          width: rr(r, 0.05, 0.09),
          thickness: rr(r, 0.6, 0.9),
          viscosity: 0.85,
          pressure: 0.9,
        });
      }
      // 地面 / 水面
      gradientBand(c, {
        y0: horizon,
        y1: 0.99,
        rows: 12,
        top: c.mixer.mix(C('burntUmber'), C('alizarin'), 0.4),
        bottom: c.mixer.mix(C('ivoryBlack'), C('rawUmber'), 0.35),
        width: 0.09,
        thickness: 0.45,
        viscosity: 0.55,
        brush: 'flat',
      });
      // 趁湿揉合：天空与地面交界、云的边缘化开
      soften(c, { rows: 7, y0: 0.46, y1: 0.66, width: 0.07, drag: 1.9 });
      soften(c, { rows: 5, y0: 0.1, y1: 0.4, width: 0.075, drag: 1.3 });
      // 水面反光
      for (let i = 0; i < 16; i++) {
        const y = rr(r, horizon + 0.01, 0.95);
        sweep(c, sx - rr(r, 0.02, 0.14), sx + rr(r, 0.02, 0.14), y, {
          color: c.mixer.jitter(c.mixer.mix(C('cadmiumOrange'), C('cadmiumYellow'), rr(r, 0.2, 0.8)), 0.12, r),
          brush: 'flat',
          width: rr(r, 0.012, 0.03),
          thickness: rr(r, 0.6, 0.95),
          viscosity: rr(r, 0.7, 0.95),
        });
      }
      impastoAccent(c, 0.5, 0.85, 14, 0.9, [C('titanium'), C('cadmiumOrange'), C('naples')], {
        brush: 'knife',
        width: 0.022,
      });
    },
  },
  {
    keys: ['海', '海景', '浪', 'ocean', 'sea', 'beach', '海浪', '湖'],
    name: '海景',
    fn: (c) => {
      const r = c.rnd;
      c.notes.push('海面用断断续续的横向笔触，留白即浪花');
      gradientBand(c, {
        y0: 0.02,
        y1: 0.42,
        rows: 12,
        top: C('cerulean'),
        bottom: c.mixer.mix(C('naples'), C('cerulean'), 0.25),
        width: 0.085,
        thickness: 0.3,
        viscosity: 0.35,
      });
      cluster(c, rr(r, 0.2, 0.8), rr(r, 0.12, 0.3), 18, 0.16, [C('titanium'), C('payne'), C('naples')], {
        brush: 'filbert',
        width: 0.05,
        thickness: 0.55,
      });
      const horizon = 0.44;
      gradientBand(c, {
        y0: horizon,
        y1: 0.98,
        rows: 22,
        top: C('ultramarine'),
        bottom: c.mixer.mix(C('viridian'), C('phthalo'), 0.5),
        width: 0.07,
        thickness: 0.42,
        viscosity: 0.5,
      });
      // 趁湿揉合：海天交界
      soften(c, { rows: 6, y0: 0.4, y1: 0.52, width: 0.08, drag: 1.9 });
      soften(c, { rows: 5, y0: 0.55, y1: 0.9, width: 0.06, drag: 1.4 });
      // 浪花：横向断笔 + 刀刮白
      for (let i = 0; i < 26; i++) {
        const y = rr(r, horizon + 0.02, 0.96);
        const t = (y - horizon) / 0.56;
        const w = rr(r, 0.03, 0.14) * (0.4 + t);
        const x = rr(r, -0.05, 1.0);
        push(c, {
          from: { x, y },
          to: { x: x + w, y: y + (r() - 0.5) * 0.006 },
          color: c.mixer.jitter(c.mixer.mix(C('titanium'), C('cerulean'), rr(r, 0.05, 0.45)), 0.08, r),
          brush: 'flat',
          width: rr(r, 0.012, 0.03),
          thickness: rr(r, 0.6, 1.0),
          viscosity: rr(r, 0.65, 0.95),
          pressure: rr(r, 0.6, 1.0),
          taper: false,
        });
      }
      impastoAccent(c, 0.5, 0.75, 16, 0.95, [C('titanium'), C('cerulean'), C('viridian')], {
        brush: 'knife',
        width: 0.02,
      });
    },
  },
  {
    keys: ['森林', '树', '树林', 'forest', 'tree', 'wood', '山', 'mountain', '风景', 'landscape', '草原', '田野'],
    name: '风景',
    fn: (c) => {
      const r = c.rnd;
      c.notes.push('远景薄而灰、近景厚而纯，用空气透视拉开空间');
      gradientBand(c, {
        y0: 0.02,
        y1: 0.38,
        rows: 12,
        top: c.mixer.mix(C('cerulean'), C('cobalt'), 0.4),
        bottom: c.mixer.mix(C('naples'), C('cerulean'), 0.3),
        width: 0.085,
        thickness: 0.28,
        viscosity: 0.35,
      });
      cluster(c, rr(r, 0.15, 0.85), rr(r, 0.1, 0.25), 14, 0.18, [C('titanium'), C('payne')], {
        brush: 'filbert',
        width: 0.055,
        thickness: 0.5,
      });
      // 远山
      const horizon = 0.42;
      for (let i = 0; i < 4; i++) {
        const x = rr(r, -0.1, 1.1);
        push(c, {
          path: [
            { x: x - rr(r, 0.2, 0.4), y: horizon },
            { x, y: horizon - rr(r, 0.06, 0.15) },
            { x: x + rr(r, 0.2, 0.4), y: horizon },
          ],
          color: c.mixer.mix(C('payne'), C('ultramarine'), rr(r, 0.2, 0.6)),
          brush: 'knife',
          width: rr(r, 0.06, 0.1),
          thickness: rr(r, 0.5, 0.8),
          viscosity: 0.8,
        });
      }
      // 中景树丛
      for (let i = 0; i < 6; i++) {
        cluster(c, rr(r, 0.05, 0.95), rr(r, 0.4, 0.52), 22, rr(r, 0.08, 0.16), [
          C('sapGreen'),
          C('viridian'),
          C('terreVerte'),
          C('rawUmber'),
        ], { brush: 'fan', width: rr(r, 0.028, 0.05), thickness: rr(r, 0.4, 0.7) });
      }
      // 地面
      gradientBand(c, {
        y0: 0.5,
        y1: 0.99,
        rows: 14,
        top: c.mixer.mix(C('yellowOchre'), C('terreVerte'), 0.35),
        bottom: c.mixer.mix(C('rawUmber'), C('sapGreen'), 0.4),
        width: 0.08,
        thickness: 0.45,
        viscosity: 0.5,
        brush: 'flat',
      });
      // 趁湿揉合：远山与地面、树丛边缘全部化开
      soften(c, { rows: 6, y0: 0.38, y1: 0.56, width: 0.075, drag: 1.8 });
      soften(c, { rows: 4, y0: 0.62, y1: 0.9, width: 0.06, drag: 1.2 });

      // 前景草丛：扇形枯笔
      for (let i = 0; i < 40; i++) {
        const x = rr(r, -0.02, 1.02);
        const y = rr(r, 0.6, 1.0);
        push(c, {
          from: { x, y },
          to: { x: x + (r() - 0.5) * 0.03, y: y - rr(r, 0.02, 0.07) },
          color: c.mixer.jitter(pick(r, [C('sapGreen'), C('rawSienna'), C('yellowOchre'), C('terreVerte')]), 0.15, r),
          brush: 'fan',
          width: rr(r, 0.015, 0.035),
          thickness: rr(r, 0.5, 0.9),
          viscosity: rr(r, 0.6, 0.9),
          pressure: rr(r, 0.5, 1.0),
          taper: false,
        });
      }
      impastoAccent(c, 0.5, 0.82, 12, 0.85, [C('naples'), C('titanium'), C('cadmiumYellow')], { width: 0.02 });
    },
  },
  {
    keys: ['花', 'flower', '花束', 'bloom', '花园'],
    name: '花卉',
    fn: (c) => {
      const r = c.rnd;
      c.notes.push('背景趁湿铺完，花朵用圆头笔一次成型，最后点高光');
      gradientBand(c, {
        y0: 0.0,
        y1: 1.0,
        rows: 16,
        top: c.mixer.mix(C('terreVerte'), C('payne'), 0.4),
        bottom: c.mixer.mix(C('rawUmber'), C('viridian'), 0.4),
        width: 0.1,
        thickness: 0.35,
        viscosity: 0.4,
      });
      // 茎叶
      for (let i = 0; i < 10; i++) {
        const x0 = rr(r, 0.2, 0.8);
        push(c, {
          path: [
            { x: x0, y: 1.0 },
            { x: x0 + (r() - 0.5) * 0.1, y: 0.7 },
            { x: x0 + (r() - 0.5) * 0.2, y: rr(r, 0.4, 0.6) },
          ],
          color: c.mixer.jitter(C('sapGreen'), 0.15, r),
          brush: 'round',
          width: rr(r, 0.008, 0.016),
          thickness: rr(r, 0.6, 0.9),
          viscosity: rr(r, 0.7, 0.95),
        });
      }
      // 趁湿揉合：把背景揉虚，让花冠跳出来
      soften(c, { rows: 8, y0: 0.02, y1: 0.98, width: 0.09, drag: 1.5 });

      // 花冠
      const palette = [C('cadmiumRed'), C('alizarin'), C('naples'), C('dioxazine'), C('cadmiumOrange')];
      for (let i = 0; i < 12; i++) {
        const cx = rr(r, 0.15, 0.85);
        const cy = rr(r, 0.2, 0.62);
        cluster(c, cx, cy, 8, rr(r, 0.03, 0.07), palette, {
          brush: 'round',
          width: rr(r, 0.02, 0.045),
          thickness: rr(r, 0.6, 1.0),
          viscosity: rr(r, 0.7, 1.0),
        });
        impastoAccent(c, cx, cy, 3, 0.03, [C('titanium'), C('cadmiumYellow')], { brush: 'round', width: 0.012 });
      }
    },
  },
  {
    keys: ['抽象', 'abstract', '表现', 'expressive', '色块'],
    name: '抽象',
    fn: (c) => {
      const r = c.rnd;
      c.notes.push('完全由笔触本身构成：厚薄、干湿、刮擦的对比就是内容');
      const palette = ['cadmiumRed', 'cadmiumYellow', 'ultramarine', 'viridian', 'titanium', 'ivoryBlack', 'dioxazine', 'cadmiumOrange'];
      gradientBand(c, {
        y0: 0,
        y1: 1,
        rows: 10,
        top: c.mixer.mix(C('payne'), C('rawUmber'), 0.5),
        bottom: c.mixer.mix(C('ivoryBlack'), C('ultramarine'), 0.4),
        width: 0.12,
        thickness: 0.4,
        viscosity: 0.4,
      });
      for (let i = 0; i < 46; i++) {
        const x = rr(r, -0.05, 1.05);
        const y = rr(r, -0.05, 1.05);
        const kind = r();
        push(c, {
          from: { x, y },
          to: { x: x + (r() - 0.5) * rr(r, 0.1, 0.5), y: y + (r() - 0.5) * rr(r, 0.05, 0.35) },
          color: c.mixer.jitter(C(palette[Math.floor(r() * palette.length)]), 0.1, r),
          brush: kind < 0.3 ? 'knife' : kind < 0.6 ? 'flat' : kind < 0.85 ? 'filbert' : 'fan',
          width: rr(r, 0.02, 0.12),
          thickness: rr(r, 0.35, 1.0),
          viscosity: rr(r, 0.2, 1.0),
          pressure: rr(r, 0.5, 1.0),
          angle: r() * 180,
          taper: r() > 0.5,
        });
      }
      // 趁湿揉合：让色块之间互相渗透
      soften(c, { rows: 9, y0: 0.02, y1: 0.98, width: 0.1, drag: 1.6 });
      for (let i = 0; i < 8; i++) {
        push(c, {
          from: { x: rr(r, 0, 1), y: rr(r, 0, 1) },
          to: { x: rr(r, 0, 1), y: rr(r, 0, 1) },
          color: C('titanium'),
          brush: 'knife',
          width: rr(r, 0.03, 0.09),
          thickness: 1.0,
          viscosity: 1.0,
          scrape: r() > 0.5,
        });
      }
    },
  },
  {
    keys: ['夜', 'night', '月', 'moon', '星空', 'starry'],
    name: '夜色',
    fn: (c) => {
      const r = c.rnd;
      gradientBand(c, {
        y0: 0,
        y1: 0.62,
        rows: 18,
        top: c.mixer.mix(C('ivoryBlack'), C('phthalo'), 0.45),
        bottom: c.mixer.mix(C('ultramarine'), C('dioxazine'), 0.4),
        width: 0.09,
        thickness: 0.32,
        viscosity: 0.35,
      });
      for (let i = 0; i < 40; i++) {
        const x = rr(r, 0, 1);
        const y = rr(r, 0, 0.6);
        push(c, {
          from: { x, y },
          to: { x: x + 0.004, y: y },
          color: c.mixer.tint(C('naples'), rr(r, 0.4, 0.9)),
          brush: 'round',
          width: rr(r, 0.003, 0.009),
          thickness: 1.0,
          viscosity: 0.95,
          pressure: 0.9,
        });
      }
      const mx = rr(r, 0.2, 0.8);
      const my = rr(r, 0.12, 0.3);
      push(c, {
        from: { x: mx, y: my },
        to: { x: mx + 0.005, y: my },
        color: c.mixer.tint(C('cadmiumYellow'), 0.5),
        brush: 'round',
        width: rr(r, 0.05, 0.08),
        thickness: 1.0,
        viscosity: 1.0,
        pressure: 1.0,
      });
      gradientBand(c, {
        y0: 0.6,
        y1: 1.0,
        rows: 10,
        top: c.mixer.mix(C('phthalo'), C('ivoryBlack'), 0.5),
        bottom: C('ivoryBlack'),
        width: 0.09,
        thickness: 0.5,
        viscosity: 0.6,
      });
      // 趁湿揉合：地平线化开
      soften(c, { rows: 5, y0: 0.55, y1: 0.7, width: 0.07, drag: 1.6 });
      for (let i = 0; i < 10; i++) {
        sweep(c, rr(r, 0, 0.9), rr(r, 0.3, 1.05), rr(r, 0.62, 0.98), {
          color: c.mixer.jitter(c.mixer.mix(C('ultramarine'), C('naples'), rr(r, 0.1, 0.35)), 0.1, r),
          brush: 'flat',
          width: rr(r, 0.012, 0.03),
          thickness: rr(r, 0.6, 1.0),
          viscosity: rr(r, 0.7, 0.95),
        });
      }
    },
  },
];

function pick(r: Rnd, arr: string[]): string {
  return arr[Math.floor(r() * arr.length)];
}

const DEFAULT_RECIPE: Recipe = (c) => {
  const r = c.rnd;
  c.notes.push('未识别到明确题材，按"抒情风景"生成');
  RECIPES[2].fn(c, ['风景']);
  void r;
};

/** 主入口：文字 → 笔触序列 */
export function compose(description: string, opts: { seed?: number } = {}): ComposedArt {
  const text = (description || '').toLowerCase();
  const seedBase = opts.seed ?? (description ? hashStr(description) : Date.now() % 100000);
  const rnd = mulberry32(seedBase >>> 0);
  const ctx: Ctx = { rnd, out: [], notes: [], mixer: new PigmentMixer(), seedBase };

  let recipe = RECIPES.find((rc) => rc.keys.some((k) => text.includes(k.toLowerCase())));
  if (!recipe) {
    // 没匹配到就用种子挑一个，保证"每次描述不同画面"
    recipe = RECIPES[Math.floor(rnd() * RECIPES.length)];
    ctx.notes.push(`未匹配关键词，随机选择了题材：${recipe.name}`);
  }
  recipe.fn(ctx, text.split(/\s+/));

  return {
    title: description || recipe.name,
    recipe: recipe.name,
    strokes: ctx.out,
    notes: ctx.notes,
  };
}

/** 兜底：完全没描述时用默认题材 */
export function composeDefault(seed?: number): ComposedArt {
  const rnd = mulberry32(seed ?? 12345);
  const ctx: Ctx = { rnd, out: [], notes: [], mixer: new PigmentMixer(), seedBase: seed ?? 12345 };
  DEFAULT_RECIPE(ctx, []);
  return { title: '风景（默认）', recipe: '风景', strokes: ctx.out, notes: ctx.notes };
}

function hashStr(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
