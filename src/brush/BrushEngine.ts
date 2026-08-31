/**
 * 笔刷引擎 BrushEngine
 *
 * 一道 stroke = 沿路径按弧长等距采样出 N 个 stamp，
 * 每个 stamp 用"多根平行子笔毛"组成的沉积核把颜料写入 PaintField。
 *
 * 关键细节：
 *  · 采样步长与笔宽、浓稠度相关（稀颜料步长略大，笔痕更连贯）
 *  · uAmountScale = 步长 / 笔刃长度：保证"单位面积沉积量"与采样密度无关，
 *    否则慢慢画会比快速拖厚上好几倍
 *  · 笔画两端做压力渐弱（taper），模拟起笔/收笔
 *  · 所有随机量来自 strokeSeed + stampIndex 的确定性哈希，便于撤销重放
 */

import { EngineCore } from '../core/EngineCore';
import { Program } from '../core/Program';
import { QUAD_VERT } from '../core/Quad';
import { clamp, smoothstep, type Rect, type RGB, type Vec2 } from '../core/Types';
import { PaintField } from '../field/PaintField';
import { PigmentMixer } from '../pigment/PigmentMixer';
import { DEPOSIT_FRAG } from '../shaders/deposit';
import { brushFrom, type BrushKind } from './BrushTypes';

export type PointInput = Vec2 | { x: number; y: number } | [number, number] | [number, number, number];
/**
 * 坐标单位：
 *  · norm  : 0~1 归一化，原点左上角、y 向下（对 AI / 脚本最友好，默认）
 *  · px    : 画布像素，原点左上角、y 向下
 *  · field : 内部坐标，原点左下角、y 向上（引擎自己用）
 */
export type CoordUnit = 'px' | 'norm' | 'field';

/** 外部描述一笔的宽容格式（AI / UI 都用这个） */
export interface StrokeSpec {
  /** 起点（缺省时可用 path） */
  from?: PointInput;
  to?: PointInput;
  /** 多点折线（手绘），优先于 from/to */
  path?: PointInput[];
  color: string | RGB;
  brush?: BrushKind | number | string;
  width?: number;
  /** 0~1 颜料厚度 */
  thickness?: number;
  /** 0~1 浓稠度：高=锐利堆厚，低=流动晕开 */
  viscosity?: number;
  /** 0~1 压力 */
  pressure?: number;
  /** 0~1 新颜料的湿度：越高越容易与下层湿画湿 */
  wetness?: number;
  /** 笔身角度（度） */
  angle?: number;
  /** 调色刀刮除模式 */
  scrape?: boolean;
  /**
   * 笔上含色量 0~1。
   * 1 = 饱蘸颜料（覆盖力强）；0 = 干净的笔，只把画布上的湿颜料揉合、不添色
   * —— 这就是画家用来把两块颜色接柔的"扫笔"，混色全靠它。
   */
  load?: number;
  /** 拖拽力 0~2：笔把画布上湿颜料推走、混合的能力 */
  drag?: number;
  /** 颜料颗粒强度 */
  grain?: number;
  /** 步长系数（>1 更稀疏） */
  spacing?: number;
  /** 起收笔渐弱 */
  taper?: boolean;
  /** 0~1 运笔速度：快 → 更枯、更薄 */
  speed?: number;
  seed?: number;
  /** 坐标单位，默认 norm（0~1，原点左上角，y 向下） */
  unit?: CoordUnit;
}

/** 归一化后的内部笔画描述（完全数值化、可确定性重放） */
export interface ResolvedStroke {
  brushType: number;
  path: Vec2[];
  /** 线性空间颜料色 */
  color: RGB;
  width: number;
  length: number;
  thickness: number;
  viscosity: number;
  pressure: number;
  wetness: number;
  angle: number;
  scrape: boolean;
  load: number;
  drag: number;
  grain: number;
  spacing: number;
  taper: boolean;
  speed: number;
  seed: number;
}

export interface BrushEngineOptions {
  /** thickness=1、pressure=1 时单次覆盖堆起的高度单位 */
  bumpScale?: number;
  /** 厚度上限（超过后颜料挂不住） */
  maxHeight?: number;
}

export class BrushEngine {
  readonly core: EngineCore;
  readonly field: PaintField;
  private readonly prog: Program;
  private readonly mixer: PigmentMixer;
  private readonly opts: Required<BrushEngineOptions>;
  private revealColor: RGB = [0.85, 0.82, 0.76];

  constructor(core: EngineCore, field: PaintField, mixer: PigmentMixer, opts: BrushEngineOptions = {}) {
    this.core = core;
    this.field = field;
    this.mixer = mixer;
    this.opts = { bumpScale: opts.bumpScale ?? 2.2, maxHeight: opts.maxHeight ?? 5.0 };
    this.prog = new Program(core.gl, QUAD_VERT, DEPOSIT_FRAG, 'brush.deposit');
  }

  dispose(): void {
    this.prog.dispose();
  }

  /** 刮除时露出的下层颜色（线性空间） */
  setRevealColor(hex: string): void {
    this.revealColor = this.mixer.toLinear(hex);
  }

  get bumpScale(): number {
    return this.opts.bumpScale;
  }

  /** 缺省颜料色：spec 没给 color 时使用（避免退化成黑色） */
  fallbackColor = '#c8201a';

  /** 把宽容的 StrokeSpec 解析成确定性、数值化的 ResolvedStroke */
  resolve(spec: StrokeSpec, defaults?: Partial<ResolvedStroke> & { colorHex?: string }): ResolvedStroke {
    const f = this.field;
    const unit = spec.unit ?? 'norm';
    const toField = (p: PointInput): Vec2 => {
      const [a, b] = Array.isArray(p) ? (p as number[]) : [(p as Vec2).x, (p as Vec2).y];
      if (unit === 'field') return { x: a, y: b };
      return unit === 'norm' ? { x: a * f.width, y: (1 - b) * f.height } : { x: a, y: f.height - b };
    };

    let path: Vec2[];
    if (spec.path && spec.path.length > 0) path = spec.path.map(toField);
    else if (spec.from && spec.to) path = [toField(spec.from), toField(spec.to)];
    else if (spec.from) path = [toField(spec.from)];
    else throw new Error('Painter.stroke 需要 from/to 或 path');

    const def = spec.brush !== undefined ? brushFrom(spec.brush) : brushFrom(defaults?.brushType);
    const width = Math.max(1, spec.width ?? defaults?.width ?? f.width * 0.03);

    return {
      brushType: def.glslType,
      path,
      color: this.mixer.toLinear(spec.color ?? defaults?.colorHex ?? this.fallbackColor),
      width,
      length: width * def.aspect,
      thickness: clamp(spec.thickness ?? defaults?.thickness ?? 0.75, 0, 1),
      viscosity: clamp(spec.viscosity ?? defaults?.viscosity ?? 0.7, 0, 1),
      pressure: clamp(spec.pressure ?? defaults?.pressure ?? 0.85, 0, 1),
      wetness: clamp(spec.wetness ?? defaults?.wetness ?? 0.9, 0, 1),
      angle: ((spec.angle ?? defaults?.angle ?? 0) * Math.PI) / 180,
      scrape: spec.scrape ?? defaults?.scrape ?? false,
      load: clamp(spec.load ?? defaults?.load ?? 1, 0, 1),
      drag: clamp(spec.drag ?? defaults?.drag ?? 1, 0, 2),
      grain: spec.grain ?? defaults?.grain ?? def.grain,
      spacing: Math.max(0.25, spec.spacing ?? defaults?.spacing ?? 1),
      taper: spec.taper ?? defaults?.taper ?? true,
      speed: clamp(spec.speed ?? defaults?.speed ?? 0, 0, 1),
      seed: spec.seed ?? defaults?.seed ?? Math.floor(Math.random() * 65535),
    };
  }

  /** 执行一道笔画，返回受影响的区域（并集，画布像素） */
  apply(s: ResolvedStroke): Rect | null {
    const pts = s.path;
    if (pts.length === 0) return null;

    // 单次点击：只落一个 stamp（原地顿笔，没有位移 → 不产生涂抹，圆头笔会留下圆点）
    // ⚠ 注意参数顺序：stamp(s, cx, cy, tx, ty, travel, pressure, amountScale, mx, my)
    if (pts.length === 1) {
      return this.stamp(s, pts[0].x, pts[0].y, 1, 0, 0, s.pressure, 1, 0, 0);
    }

    const cum: number[] = [0];
    for (let i = 0; i < pts.length - 1; i++) {
      const dx = pts[i + 1].x - pts[i].x;
      const dy = pts[i + 1].y - pts[i].y;
      cum.push(cum[i] + Math.hypot(dx, dy));
    }
    const total = cum[cum.length - 1];
    // 路径长度为 0（起笔点/原地顿笔）：退化为单个 stamp，同样不能把 pressure 传成 0
    if (total < 1e-5) return this.stamp(s, pts[0].x, pts[0].y, 1, 0, 0, s.pressure, 1, 0, 0);

    const def = brushFrom(s.brushType);
    const step = Math.max(0.75, s.width * def.spacing * s.spacing * (1.45 - s.viscosity * 0.55));
    // 采样密度归一：步长 / 沿运动方向的笔刃有效长度
    const alongExtent = Math.max(s.length, s.width * 0.55);
    const amountScale = clamp(step / Math.max(alongExtent, 1), 0.03, 1);

    // 涂抹的"逆流取样距离"= 一个 stamp 的位移。
    // 这样笔每前进一步，就把上游一整段笔触长度内的湿颜料往前揉一次，
    // 反复来回扫就能把两种颜色真正揉到一起（而不是各自盖住对方）。
    const smearDist = Math.max(step * 1.5, alongExtent * 1.2);

    let bbox: Rect | null = null;
    let seg = 0;
    let d = 0;
    let prevX = pts[0].x;
    let prevY = pts[0].y;
    // 起笔处一定落一个 stamp
    let guard = 0;
    while (d <= total + 1e-6 && guard++ < 20000) {
      while (seg < pts.length - 2 && cum[seg + 1] < d) seg++;
      const segLen = cum[seg + 1] - cum[seg] || 1;
      const lt = clamp((d - cum[seg]) / segLen, 0, 1);
      const a = pts[seg];
      const b = pts[seg + 1];
      const x = a.x + (b.x - a.x) * lt;
      const y = a.y + (b.y - a.y) * lt;
      const tdx = b.x - a.x;
      const tdy = b.y - a.y;
      const tl = Math.hypot(tdx, tdy) || 1;
      const tNorm = d / total;
      // 笔毛漂移用"绝对行程 / 笔宽"，这样分段绘制（手绘时一段段喂进来）
      // 也能保持连续，不会在每段接缝处抖一下
      const travel = d / Math.max(s.width, 1);

      let p = s.pressure;
      if (s.taper) {
        // 起笔与收笔渐弱
        const head = smoothstep(0, 0.06, tNorm);
        const tail = 1 - smoothstep(0.9, 1.0, tNorm);
        p *= (0.4 + 0.6 * head) * (0.55 + 0.45 * tail);
      }
      p *= 1 - 0.22 * s.speed;

      // 本 stamp 的实际位移（首帧没有上一帧，就用切线方向 + smearDist）
      let mx = x - prevX;
      let my = y - prevY;
      const ml = Math.hypot(mx, my);
      if (ml < 1e-4) {
        mx = (tdx / tl) * smearDist;
        my = (tdy / tl) * smearDist;
      } else {
        const sc = Math.min(ml, smearDist) / ml;
        mx *= sc;
        my *= sc;
      }

      const r = this.stamp(s, x, y, tdx / tl, tdy / tl, travel, p, amountScale, mx, my);
      bbox = bbox ? mergeRect(bbox, r) : r;
      prevX = x;
      prevY = y;
      d += step;
    }
    // 收笔端点补一个 stamp，保证末端完整
    const last = pts[pts.length - 1];
    const prev = pts[pts.length - 2];
    const ldx = last.x - prev.x;
    const ldy = last.y - prev.y;
    const ll = Math.hypot(ldx, ldy) || 1;
    const rEnd = this.stamp(
      s,
      last.x,
      last.y,
      ldx / ll,
      ldy / ll,
      total / Math.max(s.width, 1),
      s.pressure * 0.5,
      amountScale,
      (ldx / ll) * smearDist,
      (ldy / ll) * smearDist
    );
    bbox = bbox ? mergeRect(bbox, rEnd) : rEnd;
    return bbox;
  }

  /** 一次性 stamp：一次 ping-pong pass，只画自己那一小块 */
  private stamp(
    s: ResolvedStroke,
    cx: number,
    cy: number,
    tx: number,
    ty: number,
    travel: number,
    pressure: number,
    amountScale = 1,
    mx = 0,
    my = 0
  ): Rect {
    const f = this.field;
    // 笔身角度：旋转整个局部坐标系，等价于旋转 stamp（调色刀刀刃也跟着转）
    const ca = Math.cos(s.angle);
    const sa = Math.sin(s.angle);
    const rtx = tx * ca - ty * sa;
    const rty = tx * sa + ty * ca;

    const half = Math.max(s.width, s.length) * 0.8 + 8;
    const rect: Rect = { x: cx - half, y: cy - half, w: half * 2, h: half * 2 };
    const pass = f.beginPass(rect);

    const bristleCount =
      s.brushType === 4 ? 1 : clamp(Math.round(s.width * brushFrom(s.brushType).bristleDensity), 6, 48);

    this.prog
      .use()
      .tex('uAlbedo', 0, pass.srcAlbedo)
      .tex('uSurf', 1, pass.srcSurf)
      .set('uResolution', [f.width, f.height])
      .set('uCenter', [cx, cy])
      .set('uTangent', [rtx, rty])
      .set('uWidth', s.width)
      .set('uLength', s.length)
      .set('uAngle', s.angle)
      .setInt('uBrushType', s.brushType)
      .set('uColor', s.color)
      .set('uReveal', this.revealColor)
      .set('uThickness', s.thickness * (1 - 0.3 * s.speed))
      .set('uViscosity', s.viscosity)
      .set('uPressure', pressure)
      .set('uWetness', s.wetness)
      .set('uBristles', bristleCount)
      .set('uSeed', s.seed * 0.001)
      .set('uStampT', travel)
      .set('uScrape', s.scrape ? 1 : 0)
      .set('uMotion', [mx, my])
      .set('uDrag', s.drag)
      .set('uLoad', s.load)
      .set('uAmountScale', amountScale)
      .set('uBumpScale', this.opts.bumpScale)
      .set('uMaxHeight', this.opts.maxHeight)
      .set('uGrain', s.grain);

    this.core.quad.draw();
    pass.finish();
    return rect;
  }
}

function mergeRect(a: Rect, b: Rect): Rect {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
