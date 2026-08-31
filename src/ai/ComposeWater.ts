/**
 * 《波光粼粼的水面》—— 一幅完整构图的生成器
 *
 * 绘画逻辑严格遵循油画"由薄到厚、由湿到干、由暗到亮"的顺序：
 *
 *   ① 天空 & 太阳     薄铺、湿、软边（湿画湿）
 *   ② 水面底色        按空气透视分层：远处映天光偏暖亮，近处转深
 *   ③ 暗波（波谷）    制造水的起伏结构，先压暗才能衬出光
 *   ④ 亮波（波峰）    波峰朝向天空的一侧，把光"托"起来
 *   ⑤ 粼粼波光（主）  太阳光路：厚、干、稠 —— 关键是与底色**不互溶**，
 *                     所以这里刻意用 wetness≈0.12 + viscosity≈0.95，
 *                     让亮色"坐"在湿底色上而不是被揉进去（湿画干）
 *   ⑥ 镜面高光点      最亮的几十个点，纯钛白 + 最大厚度 + 调色刀，
 *                     靠 Impasto 浮雕真正反射出高光（这是"粼粼"的灵魂）
 *
 * 光路的透视：靠近地平线处光斑小而密，越靠近观者越大越疏（glitter path）。
 */

import type { StrokeSpec } from '../brush/BrushEngine';
import { clamp, mulberry32 } from '../core/Types';
import { PIGMENT_BY_ID } from '../pigment/palette';
import { PigmentMixer } from '../pigment/PigmentMixer';

const C = (id: string): string => PIGMENT_BY_ID.get(id)?.hex ?? '#888888';

export interface WaterOptions {
  seed?: number;
  /** 太阳横向位置 0~1 */
  sunX?: number;
  /** 地平线高度 0~1 */
  horizon?: number;
  /** 0 = 正午冷调，1 = 金色夕阳 */
  warmth?: number;
}

export function paintSunlitWater(opts: WaterOptions = {}): StrokeSpec[] {
  const rnd = mulberry32((opts.seed ?? 20260828) >>> 0);
  const mixer = new PigmentMixer();
  const out: StrokeSpec[] = [];

  const sunX = opts.sunX ?? 0.47;
  const horizon = opts.horizon ?? 0.3;
  const warm = clamp(opts.warmth ?? 0.72, 0, 1);

  const rr = (a: number, b: number): number => a + (b - a) * rnd();
  const push = (s: Partial<StrokeSpec> & { from: StrokeSpec['from']; to: StrokeSpec['to'] }): void => {
    out.push({ unit: 'norm', ...(s as StrokeSpec) });
  };
  /** 多段渐变取色 */
  const ramp = (stops: string[], t: number): string => {
    const x = clamp(t, 0, 1) * (stops.length - 1);
    const i = Math.min(Math.floor(x), stops.length - 2);
    return mixer.mix(stops[i], stops[i + 1], x - i);
  };

  /* ══════════════ 调色（全部走 KM 减色混色） ══════════════ */
  // 天空色阶必须"绕开绿"：蓝+黄在减色混合里必然变绿，
  // 真实日落天空走的是 **深蓝紫 → 紫红 → 橙红 → 金** 这条线（中间靠红/紫过渡，不含蓝+黄）
  const skyTop = mixer.mix(C('ultramarine'), C('dioxazine'), 0.5);
  const skyMid = mixer.mix(C('dioxazine'), C('alizarin'), 0.45);
  const skyLow = mixer.mix(C('alizarin'), C('cadmiumOrange'), 0.5);
  const skyGlow = mixer.mix(C('naples'), mixer.mix(C('cadmiumOrange'), C('cadmiumYellow'), 0.35), 0.35 + warm * 0.35);
  const sunCore = mixer.mix(C('titanium'), C('cadmiumYellow'), 0.22);

  // 水面按深度的色阶：**分段函数**，绝不在暖→冷之间走线性插值
  // （KM 减色在暖黄→冷蓝之间必经青绿，必须用硬切换才能绕开）
  // 注意：cerulean 本身偏青，混到暖色里就变绿；改用更纯净的钴蓝当下层
  const warmSky = mixer.mix(skyGlow, C('cadmiumOrange'), 0.35);
  const cleanBlue = mixer.mix(C('cerulean'), C('cobalt'), 0.55);  // 钴蓝为主，少量 cerulean 给点天空感
  // ⚠ 底色**全程是蓝的**：暖天光倒影不放进底色渐变里。
  //   相邻两行笔触会垂直重叠，暖行 + 蓝行湿画湿一混就是绿 —— 暖反射改到最后单独薄画一线。
  const waterColor = (u: number): string => {
    if (u < 0.22) return cleanBlue;
    if (u < 0.45) return mixer.mix(cleanBlue, C('cobalt'), (u - 0.22) / 0.23);
    if (u < 0.72) return mixer.mix(C('cobalt'), C('ultramarine'), (u - 0.45) / 0.27);
    return mixer.mix(C('ultramarine'), C('phthalo'), clamp((u - 0.72) / 0.28, 0, 1));
  };
  // 深处压得更暗 —— 暗，才衬得出粼粼（画家画波光时，水面主体是"吸光"的深水）
  const deepColor = (u: number): string => {
    if (u < 0.22) return mixer.mix(C('ultramarine'), C('phthalo'), 0.45);
    if (u < 0.5) return mixer.mix(C('phthalo'), C('payne'), (u - 0.22) / 0.28);
    return mixer.mix(C('phthalo'), C('ivoryBlack'), clamp((u - 0.5) / 0.3, 0, 1) * 0.9);
  };

  /* ══════════════ ① 天空 ══════════════ */
  const skyRows = 11;
  for (let i = 0; i < skyRows; i++) {
    const t = i / (skyRows - 1);
    const y = -0.03 + t * (horizon + 0.015 + 0.03);
    const col = ramp([skyTop, skyTop, skyMid, skyLow, skyGlow], t);
    push({
      from: { x: -0.04, y },
      to: { x: 1.04, y: y + rr(-0.004, 0.004) },
      color: mixer.jitter(col, 0.05, rnd),
      brush: 'flat',
      width: rr(150, 210),
      thickness: 0.3,
      viscosity: 0.38,
      pressure: 0.8,
      wetness: 0.85,
      taper: false,
    });
  }

  // 太阳的大气光晕 —— **收紧在太阳周围**，只比太阳大一点点，绝不能把整个天空染绿
  // 用"湿画干"：高粘度 + 较干，halo 颜色不会被揉进天空里
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    const rad = 0.020 + t * 0.035;
    const a = rnd() * Math.PI * 2;
    const gx = sunX + Math.cos(a) * rad * 0.55;
    const gy = horizon - 0.034 + Math.sin(a) * rad * 0.40;
    push({
      from: { x: gx - 0.03, y: gy },
      to: { x: gx + 0.03, y: gy + rr(-0.003, 0.003) },
      color: mixer.mix(skyGlow, C('naples'), 0.45 + t * 0.4),
      brush: 'filbert',
      width: rr(38, 68),
      thickness: 0.35,
      viscosity: 0.92,
      pressure: 0.55,
      wetness: 0.4,
      taper: false,
    });
  }

  // 太阳本体 —— 三层：外圈暖橙 + 中层暖白 + 内核纯白
  // 整体做大、压厚，让浮雕光照下边缘有真正的暗影
  push({
    from: { x: sunX - 0.018, y: horizon - 0.052 },
    to: { x: sunX + 0.018, y: horizon - 0.018 },
    color: mixer.mix(C('naples'), C('cadmiumOrange'), 0.25),
    brush: 'round',
    width: 150,
    thickness: 0.55,
    viscosity: 0.9,
    pressure: 0.65,
    wetness: 0.4,
    taper: false,
  });
  push({
    from: { x: sunX - 0.010, y: horizon - 0.042 },
    to: { x: sunX + 0.010, y: horizon - 0.022 },
    color: sunCore,
    brush: 'round',
    width: 100,
    thickness: 0.92,
    viscosity: 0.95,
    pressure: 0.95,
    wetness: 0.25,
    taper: false,
  });
  push({
    from: { x: sunX - 0.0042, y: horizon - 0.034 },
    to: { x: sunX + 0.0045, y: horizon - 0.027 },
    color: C('titanium'),
    brush: 'round',
    width: 52,
    thickness: 1.0,
    viscosity: 0.97,
    pressure: 1.0,
    wetness: 0.18,
    taper: false,
  });

  /* ══════════════ ② 水面底色（空气透视分层） ══════════════ */
  const bottom = 1.06;
  const baseRows = 24;
  for (let i = 0; i < baseRows; i++) {
    const u = i / (baseRows - 1);
    const y = horizon + (bottom - horizon) * Math.pow(u, 1.85);
    const h = (bottom - horizon) * (Math.pow((i + 1) / (baseRows - 1), 1.85) - Math.pow(u, 1.85));
    const bandH = Math.max(h, 0.008);
    const col = waterColor(u);
    push({
      from: { x: -0.04, y },
      to: { x: 1.04, y: y + rr(-0.003, 0.003) },
      color: mixer.jitter(col, 0.04, rnd),
      brush: 'flat',
      width: Math.max(28, bandH * 1755 * 1.15),   // 略微重叠保证盖满，但不过量
      thickness: 0.42,
      viscosity: 0.6,
      pressure: 0.85,
      wetness: 0.5,
      taper: false,
    });
    // 偶尔压一道更深的水色制造层次
    if (i % 4 === 2) {
      push({
        from: { x: -0.04, y: y + bandH * 0.45 },
        to: { x: 1.04, y: y + bandH * 0.45 + rr(-0.002, 0.002) },
        color: mixer.jitter(mixer.mix(col, deepColor(u), 0.5), 0.07, rnd),
        brush: 'flat',
        width: Math.max(22, bandH * 1755 * 0.85),
        thickness: 0.38,
        viscosity: 0.4,
        pressure: 0.65,
        wetness: 0.6,
        taper: false,
      });
    }
  }

  /* ══════════════ ③ 暗波（波谷）—— 先压暗，光才跳得出来 ══════════════ */
  const waveRows = 20;
  for (let ri = 0; ri < waveRows; ri++) {
    const u = (ri + rr(0, 0.9)) / waveRows;
    const y = horizon + (bottom - horizon) * Math.pow(u, 1.85);
    const dashH = 2.6 + 26 * Math.pow(u, 1.7);
    const count = Math.round(rr(4, 8) * (1.15 - u * 0.5));
    for (let i = 0; i < count; i++) {
      const len = dashH * rr(1.8, 4.6);
      const x = rr(-0.05, 1.02);
      push({
        from: { x, y: y + rr(-0.002, 0.002) },
        to: { x: x + len / 1900, y: y + rr(-0.0025, 0.0025) },
        color: mixer.jitter(deepColor(u), 0.1, rnd),
        brush: 'flat',
        width: dashH * rr(0.8, 1.35),
        thickness: 0.42,
        viscosity: 0.55,
        pressure: rr(0.5, 0.85),
        wetness: 0.4,
        angle: rr(-4, 4),
        taper: false,
      });
    }
  }

  /* ══════════════ ④ 亮波（波峰）—— 波峰朝天的一侧接住天光 ══════════════ */
  // 关键：要用"湿画干"，否则暖波峰会和底色互溶成青绿
  for (let ri = 0; ri < 12; ri++) {
    const u = (ri + rr(0, 0.9)) / 12;
    const y = horizon + (bottom - horizon) * Math.pow(u, 1.85);
    const dashH = 2.2 + 20 * Math.pow(u, 1.75);
    const count = Math.round(rr(2, 5) * (1.1 - u * 0.5));
    for (let i = 0; i < count; i++) {
      const bias = rnd();
      const x = bias < 0.65 ? sunX + rr(-1, 1) * (0.030 + 0.30 * Math.pow(u, 1.2)) : rr(-0.05, 1.02);
      const near = clamp(1 - Math.abs(x - sunX) / (0.06 + 0.36 * Math.pow(u, 1.15)), 0, 1);
      // ⚠ 波峰要"提亮"，不是"混暖"：mix(蓝, 暖金) 在减色模型里必然是绿的。
      //   用 tint（向钛白提亮）得到更亮的蓝；真正的暖光由后面的粼粼负责。
      const lit = mixer.tint(waterColor(u), 0.30 + near * 0.55);
      const len = dashH * rr(1.8, 4.0);
      push({
        from: { x, y: y + rr(-0.002, 0.002) },
        to: { x: x + len / 1900, y: y + rr(-0.002, 0.002) },
        color: mixer.jitter(mixer.tint(lit, near * 0.4), 0.08, rnd),
        brush: 'flat',
        width: dashH * rr(0.7, 1.15),
        thickness: 0.55,
        viscosity: 0.92,                                     // ← 关键：不让它飘走
        pressure: rr(0.5, 0.9),
        wetness: 0.10,                                       // ← 关键：比底色干
        angle: rr(-3, 3),
        taper: false,
      });
    }
  }

  /* ══════════════ ④b 光路下方的"暗柱" —— 真正让粼粼跳出来的对比 ══════════════
     画家画的太阳光路，下方都是被水"吸走"了大部分光线的深色水，
     越靠近光路、越深、越饱和（水的逆反射把光送回太阳方向，看进去就暗）*/
  for (let ri = 0; ri < 30; ri++) {
    const u = (ri + rr(0, 1)) / 30;
    const y = horizon + (bottom - horizon) * Math.pow(u, 1.8);
    const hw = 0.018 + 0.26 * Math.pow(u, 1.2);
    const dashH = 2.6 + 22 * Math.pow(u, 1.6);
    for (let i = 0; i < 5; i++) {
      const s = rnd() * 2 - 1;
      const x = sunX + Math.sign(s) * Math.pow(Math.abs(s), 1.6) * hw + rr(-0.008, 0.008);
      push({
        from: { x, y: y + rr(-0.0015, 0.0015) },
        to: { x: x + (dashH * rr(1.0, 2.0)) / 1900, y: y + rr(-0.0015, 0.0015) },
        color: mixer.jitter(mixer.mix(C('phthalo'), C('ivoryBlack'), 0.30), 0.1, rnd),
        brush: 'flat',
        width: dashH * rr(0.6, 1.05),
        thickness: 0.55,
        viscosity: 0.85,
        pressure: 0.7,
        wetness: 0.3,
        angle: rr(-2, 2),
        taper: false,
      });
    }
  }

  /* ══════════════ ④c 太阳的垂直水面反光（光路里最亮、最连贯的一条） ══════════════
     真实水面：太阳的反射形成一条从地平线直通观者的亮带，
     它不是一条均匀的亮线，而是被水波切割成很多碎片。*/
  for (let i = 0; i < 36; i++) {
    const u = i / 35;
    const y = horizon + 0.001 + (bottom - horizon) * Math.pow(u, 1.85);
    const x = sunX + rr(-0.008, 0.008) * (0.4 + u * 1.8);
    const dashH = 4.5 + 20 * Math.pow(u, 1.4);
    const isHot = rnd() > 0.55;
    push({
      from: { x, y: y + rr(-0.001, 0.001) },
      to: { x: x + rr(-0.001, 0.001), y: y + (dashH * rr(0.9, 1.6)) / 1755 },
      color: isHot ? C('titanium') : mixer.mix(C('titanium'), C('naples'), 0.25),
      brush: isHot ? 'knife' : 'flat',
      width: dashH * rr(0.9, 1.3),
      thickness: 0.85 + (isHot ? 0.15 : 0),
      viscosity: 1.0,
      pressure: 1.0,
      wetness: 0.05,
      taper: false,
    });
  }

  /* ══════════════ ⑤ 粼粼波光（太阳光路）—— 画面的主角 ══════════════
     这里刻意用「湿画干」：wetness 极低 + viscosity 极高，
     让亮色坐在半干的底色上，边缘利落、不被揉进底色里变脏。      */
  const glitterRows = 56;
  for (let ri = 0; ri < glitterRows; ri++) {
    const u = (ri + rr(0, 1)) / glitterRows;
    const y = horizon + (bottom - horizon) * Math.pow(u, 1.8);
    const hw = 0.012 + 0.24 * Math.pow(u, 1.22);            // 光路随透视张开
    const dashH = 3.4 + 30 * Math.pow(u, 1.5);
    const count = Math.round(rr(5, 10) * (1.15 - u * 0.25));
    for (let i = 0; i < count; i++) {
      const s = rnd() * 2 - 1;
      const x = sunX + Math.sign(s) * Math.pow(Math.abs(s), 1.5) * hw + rr(-0.010, 0.010) * (0.2 + u);
      const centrality = clamp(1 - Math.abs(x - sunX) / Math.max(hw, 0.02), 0, 1);
      const bright = clamp(centrality * rr(0.70, 1.35) * (1.0 - u * 0.05), 0, 1);
      let col: string;
      if (bright > 0.85) col = mixer.mix(C('titanium'), C('naples'), 0.08);
      else if (bright > 0.6) col = mixer.mix(C('titanium'), C('cadmiumYellow'), 0.30);
      else if (bright > 0.35) col = mixer.mix(C('cadmiumYellow'), C('cadmiumOrange'), 0.45);
      else col = mixer.mix(C('cadmiumOrange'), C('rawSienna'), 0.30);
      const len = dashH * rr(1.8, 4.2);
      push({
        from: { x, y: y + rr(-0.002, 0.002) },
        to: { x: x + len / 1900, y: y + rr(-0.002, 0.002) },
        color: mixer.jitter(col, 0.04, rnd),
        brush: 'flat',
        width: dashH * rr(0.95, 1.6),
        thickness: 0.72 + bright * 0.28,
        viscosity: 0.97,
        pressure: 0.88 + bright * 0.12,
        wetness: 0.08,
        angle: rr(-3, 3),
        taper: false,
      });
    }
  }

  /* ══════════════ ⑥ 镜面高光点 —— "粼粼"的灵魂 ══════════════
     最亮的几十个点：纯钛白、最大厚度、调色刀。
     它们会在 Impasto 浮雕上真正反射出高光（引擎的镜面反射项）。   */
  const specRows = 38;
  for (let ri = 0; ri < specRows; ri++) {
    const u = (ri + rr(0, 1)) / specRows;
    const y = horizon + (bottom - horizon) * Math.pow(u, 1.75);
    const hw = 0.010 + 0.22 * Math.pow(u, 1.2);
    const n = Math.round(rr(1, 4));
    for (let i = 0; i < n; i++) {
      const s = rnd() * 2 - 1;
      const x = sunX + Math.sign(s) * Math.pow(Math.abs(s), 1.7) * hw;
      const dashH = 3.6 + 22 * Math.pow(u, 1.45);
      const hottest = rnd() > 0.35;
      push({
        from: { x, y: y + rr(-0.001, 0.001) },
        to: { x: x + (dashH * rr(1.5, 3.4)) / 1900, y: y + rr(-0.001, 0.001) },
        color: hottest ? C('titanium') : mixer.mix(C('titanium'), C('naples'), 0.18),
        brush: hottest ? 'knife' : 'flat',
        width: dashH * rr(0.95, 1.45),
        thickness: hottest ? 1.0 : 0.9,
        viscosity: 1.0,
        pressure: 1.0,
        wetness: 0.05,
        angle: rr(-2, 2),
        taper: false,
      });
    }
  }

  /* ══════════════ ⑦ 零星光斑（光路之外，让整片水都在闪） ══════════════ */
  for (let i = 0; i < 85; i++) {
    const u = Math.pow(rnd(), 0.85);
    const y = horizon + (bottom - horizon) * Math.pow(u, 1.8);
    const x = rr(-0.04, 1.04);
    if (Math.abs(x - sunX) < 0.045) continue;               // 别和主光路重复
    const dashH = 2.0 + 14 * Math.pow(u, 1.7);
    push({
      from: { x, y },
      to: { x: x + (dashH * rr(1.4, 2.8)) / 1900, y: y + rr(-0.001, 0.001) },
      color: mixer.jitter(mixer.mix(C('cerulean'), C('naples'), rr(0.45, 0.8)), 0.08, rnd),
      brush: 'flat',
      width: dashH * rr(0.6, 1.05),
      thickness: 0.48,
      viscosity: 0.9,
      pressure: rr(0.55, 0.85),
      wetness: 0.12,
      taper: false,
    });
  }

  /* ══════════════ ⑧ 前景大浪 —— 拉开空间层次 ══════════════ */
  for (let i = 0; i < 12; i++) {
    const u = 0.72 + rnd() * 0.32;
    const y = horizon + (bottom - horizon) * Math.pow(u, 1.8);
    const dashH = 16 + 34 * (u - 0.7);
    const x = rr(-0.06, 0.95);
    const len = rr(0.12, 0.34);
    push({
      from: { x, y: y + rr(-0.004, 0.004) },
      to: { x: x + len, y: y + rr(-0.006, 0.006) },
      color: mixer.jitter(mixer.mix(C('phthalo'), C('ivoryBlack'), rr(0.2, 0.45)), 0.08, rnd),
      brush: 'flat',
      width: dashH * rr(0.9, 1.5),
      thickness: 0.72,
      viscosity: 0.72,
      pressure: rr(0.7, 0.95),
      wetness: 0.4,
      angle: rr(-6, 6),
      taper: true,
    });
    if (Math.abs(x + len * 0.5 - sunX) < 0.40) {
      push({
        from: { x: x + len * 0.06, y: y - 0.006 + rr(-0.002, 0.002) },
        to: { x: x + len * 0.94, y: y - 0.006 + rr(-0.003, 0.003) },
        color: mixer.jitter(mixer.mix(C('cerulean'), C('titanium'), rr(0.35, 0.65)), 0.07, rnd),
        brush: 'flat',
        width: dashH * rr(0.28, 0.5),
        thickness: 0.9,
        viscosity: 0.95,
        pressure: 0.9,
        wetness: 0.12,
        angle: rr(-4, 4),
        taper: true,
      });
    }
  }

  /* ══════════════ ⑨ 地平线 + 暖天光倒影（最后画，且必须是"湿画干"） ══════════════
     这一层如果带湿度去揉，就会把暖光和下面的蓝水揉成绿 —— 所以一律高粘度、低湿度。 */

  // 紧贴地平线的一线暖光倒影（水把天光"折"回来的那一道）
  push({
    from: { x: -0.03, y: horizon + 0.0015 },
    to: { x: 1.03, y: horizon + 0.002 },
    color: warmSky,
    brush: 'flat',
    width: 26,
    thickness: 0.8,
    viscosity: 0.96,
    pressure: 0.9,
    wetness: 0.10,
    taper: false,
  });
  // 地平线本身：极亮极细的一刀，把水天切开
  push({
    from: { x: -0.03, y: horizon - 0.0008 },
    to: { x: 1.03, y: horizon - 0.0002 },
    color: mixer.mix(skyGlow, C('titanium'), 0.45),
    brush: 'flat',
    width: 12,
    thickness: 0.9,
    viscosity: 1.0,
    pressure: 0.95,
    wetness: 0.08,
    taper: false,
  });
  // 地平线下方稀疏几道暖色反光碎片（太阳那一侧更亮）
  for (let i = 0; i < 14; i++) {
    const x = rr(-0.03, 1.0);
    const near = clamp(1 - Math.abs(x - sunX) / 0.45, 0, 1);
    push({
      from: { x, y: horizon + rr(0.004, 0.022) },
      to: { x: x + rr(0.02, 0.10), y: horizon + rr(0.004, 0.022) },
      color: mixer.jitter(mixer.mix(warmSky, C('titanium'), near * 0.45), 0.06, rnd),
      brush: 'flat',
      width: rr(5, 13),
      thickness: 0.75,
      viscosity: 0.96,
      pressure: 0.7 + near * 0.3,
      wetness: 0.10,
      taper: false,
    });
  }

  return out;
}
