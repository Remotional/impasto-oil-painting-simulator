/**
 * 内置演示：用不同笔刷 / 浓稠度画几道红黄蓝，
 * 直观展示 —— 厚涂浮雕、笔毛分叉、湿画湿减色混色、调色刀刮涂。
 * 全部走 window.Painter 的同一套 API（等价于外部 AI 调用）。
 */

import type { PainterApp } from '../app/PainterApp';
import type { StrokeSpec } from '../brush/BrushEngine';
import { PIGMENT_BY_ID } from '../pigment/palette';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const P = (id: string) => PIGMENT_BY_ID.get(id)?.hex ?? '#888888';

/**
 * 「在画布上揉色」演示 —— 这是本引擎混色的核心语义：
 *   1. 先铺两条紧挨着的湿颜料带（A 上、B 下）
 *   2. 换一支**干净的笔**（含色量 ≈ 0）**纵向**来回扫过交界
 *   3. 交界处逐渐被揉出 A、B 的**第三种颜色**
 * 全程没有任何"预先算好的混合色"，第三色完全是被笔毛揉出来的。
 */
export async function demoBlend(app: PainterApp, colorA: string, colorB: string): Promise<void> {
  app.clear();

  // ① 铺两条紧挨着的水平色带（A 在上、B 在下）
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < 3; i++) {
      const yA = 0.28 + i * 0.04;
      const yB = 0.55 + i * 0.04;
      app.stroke({
        from: { x: -0.02, y: yA },
        to: { x: 1.02, y: yA + 0.004 },
        color: colorA,
        brush: 'flat',
        width: 220,
        thickness: 0.6,
        viscosity: 0.32,
        pressure: 0.88,
        wetness: 1.0,
        load: 1.0,
        drag: 0.5,
        unit: 'norm',
        taper: false,
      });
      app.stroke({
        from: { x: -0.02, y: yB },
        to: { x: 1.02, y: yB + 0.004 },
        color: colorB,
        brush: 'flat',
        width: 220,
        thickness: 0.6,
        viscosity: 0.32,
        pressure: 0.88,
        wetness: 1.0,
        load: 1.0,
        drag: 0.5,
        unit: 'norm',
        taper: false,
      });
    }
    await sleep(70);
  }
  await sleep(300);

  // ② 干净的笔（load ≈ 0）**纵向**来回扫 ——
  //    笔垂直于色带方向运动，才能把 A 拖进 B、或把 B 拖进 A。
  //    偶数笔向下（拖 A 下来），奇数笔向上（拖 B 上去），像画家那样反复 scrub。
  const N = 16;
  for (let i = 0; i < N; i++) {
    const x = 0.04 + (i / (N - 1)) * 0.92;
    const down = i % 2 === 0;
    app.stroke({
      from: down ? { x, y: 0.30 } : { x, y: 0.66 },
      to: down ? { x: x + 0.012, y: 0.66 } : { x: x + 0.012, y: 0.30 },
      color: '#ffffff',                // 含色量极低，这个颜色几乎不参与
      brush: 'filbert',
      width: 130,
      thickness: 0.42,
      viscosity: 0.24,
      pressure: 0.82,
      wetness: 1.0,
      load: 0.04,                       // ← 关键：几乎不带颜料
      drag: 2.0,                        // ← 关键：把湿颜料往对面拖
      unit: 'norm',
      taper: false,
    });
    await sleep(70);
  }

  // ③ 最后再来几道横向的轻扫把纹理拉成"画家式"的笔触
  for (let i = 0; i < 8; i++) {
    const y = 0.38 + (i / 7) * 0.22;
    app.stroke({
      from: { x: -0.02, y },
      to: { x: 1.02, y: y + (Math.random() - 0.5) * 0.01 },
      color: '#ffffff',
      brush: 'filbert',
      width: 150,
      thickness: 0.3,
      viscosity: 0.28,
      pressure: 0.6,
      wetness: 1.0,
      load: 0.0,
      drag: 1.4,
      unit: 'norm',
      taper: false,
    });
    await sleep(40);
  }

  app.markDirty();
  // eslint-disable-next-line no-console
  console.log(
    `%cIMPASTO · 画布揉合：${colorA} + ${colorB} → ${app.mixer.mixVolume([colorA, colorB], [1, 1])}（调色台用同一套体积加权 K/S 公式算出的结果）`,
    'color:#f0b464'
  );
}

interface Step extends StrokeSpec {
  label?: string;
}

export async function runDemo(app: PainterApp): Promise<void> {
  app.clear();

  const steps: Step[] = [
    // ── 1. 趁湿铺一层薄底（低厚度、低稠度，横向平头笔） ──
    ...[0.16, 0.3, 0.44, 0.58, 0.72, 0.86].map<Step>((y, i) => ({
      from: { x: -0.02, y },
      to: { x: 1.02, y: y + 0.005 },
      color: app.mixer.mix(P('rawUmber'), P('naples'), 0.72 - i * 0.06),
      brush: 'flat',
      width: 190,
      thickness: 0.28,
      viscosity: 0.32,
      pressure: 0.7,
      wetness: 0.95,
      taper: false,
      label: '薄铺底色（湿）',
    })),

    // ── 2. 镉红 · 平头笔 · 高稠度厚涂：边缘锐利、颜料堆起 ──
    {
      from: { x: 0.12, y: 0.24 },
      to: { x: 0.86, y: 0.36 },
      color: P('cadmiumRed'),
      brush: 'flat',
      width: 130,
      thickness: 0.95,
      viscosity: 0.92,
      pressure: 0.95,
      wetness: 1.0,
      label: '镉红 · 平头 · 高稠度厚涂',
    },
    {
      from: { x: 0.14, y: 0.3 },
      to: { x: 0.84, y: 0.42 },
      color: app.mixer.tint(P('cadmiumRed'), 0.25),
      brush: 'flat',
      width: 96,
      thickness: 0.7,
      viscosity: 0.88,
      pressure: 0.8,
      label: '镉红提亮（叠层）',
    },

    // ── 3. 镉黄 · 榛形笔 · 中等稠度：与红交叉处发生真实减色混合 → 橙 ──
    {
      from: { x: 0.2, y: 0.62 },
      to: { x: 0.78, y: 0.2 },
      color: P('cadmiumYellow'),
      brush: 'filbert',
      width: 110,
      thickness: 0.85,
      viscosity: 0.6,
      pressure: 0.9,
      label: '镉黄 · 榛形 · 中稠度（湿画湿 → 橙）',
    },

    // ── 4. 群青 · 圆头笔 · 低稠度：流动、向边缘晕开、与湿颜料互溶 → 绿/灰 ──
    {
      from: { x: 0.26, y: 0.2 },
      to: { x: 0.72, y: 0.66 },
      color: P('ultramarine'),
      brush: 'round',
      width: 100,
      thickness: 0.5,
      viscosity: 0.18,
      pressure: 0.85,
      wetness: 1.0,
      label: '群青 · 圆头 · 低稠度（流动晕开）',
    },

    // ── 4b. 换一支干净的笔（含色量 ≈ 0），把红 / 黄 / 蓝在画布上揉到一起 ──
    //      笔上不带颜料，只负责把已有的湿颜料推走、搅匀 —— 第三色是被"揉"出来的
    {
      from: { x: 0.22, y: 0.26 },
      to: { x: 0.68, y: 0.52 },
      color: P('titanium'),
      brush: 'filbert',
      width: 130,
      thickness: 0.45,
      viscosity: 0.26,
      pressure: 0.78,
      wetness: 1.0,
      load: 0.05,
      drag: 1.9,
      label: '干净的笔（含色量 0.05）· 把红黄蓝揉到一起',
    },
    {
      from: { x: 0.3, y: 0.55 },
      to: { x: 0.76, y: 0.3 },
      color: P('titanium'),
      brush: 'filbert',
      width: 110,
      thickness: 0.4,
      viscosity: 0.3,
      pressure: 0.72,
      wetness: 1.0,
      load: 0.06,
      drag: 1.7,
      label: '再来一笔 · 交界继续化开',
    },

    // ── 5. 翠绿 · 扇形笔 · 枯笔皴擦：露出画布布纹 ──
    {
      from: { x: 0.5, y: 0.86 },
      to: { x: 0.95, y: 0.7 },
      color: P('viridian'),
      brush: 'fan',
      width: 150,
      thickness: 0.35,
      viscosity: 0.8,
      pressure: 0.55,
      label: '翠绿 · 扇形 · 枯笔飞白',
    },
    {
      from: { x: 0.08, y: 0.8 },
      to: { x: 0.42, y: 0.92 },
      color: P('sapGreen'),
      brush: 'fan',
      width: 130,
      thickness: 0.3,
      viscosity: 0.75,
      pressure: 0.5,
      label: '汁绿 · 扇形',
    },

    // ── 6. 调色刀：钛白厚涂高光 ──
    {
      from: { x: 0.34, y: 0.44 },
      to: { x: 0.52, y: 0.36 },
      color: P('titanium'),
      brush: 'knife',
      width: 74,
      thickness: 1.0,
      viscosity: 1.0,
      pressure: 1.0,
      angle: -22,
      label: '钛白 · 调色刀 · 最厚的高光',
    },
    {
      from: { x: 0.56, y: 0.5 },
      to: { x: 0.7, y: 0.44 },
      color: app.mixer.tint(P('naples'), 0.4),
      brush: 'knife',
      width: 58,
      thickness: 1.0,
      viscosity: 1.0,
      pressure: 0.95,
      angle: 18,
      label: '拿坡里黄 · 刀刮色块',
    },

    // ── 7. 刮除：削掉颜料露出下层，并在刀口堆出窄脊 ──
    {
      from: { x: 0.16, y: 0.5 },
      to: { x: 0.62, y: 0.56 },
      color: P('titanium'),
      brush: 'knife',
      width: 62,
      thickness: 0.9,
      viscosity: 1.0,
      pressure: 0.9,
      angle: 6,
      scrape: true,
      label: '调色刀刮除（露出下层）',
    },

    // ── 8. 收尾：几笔重色压住画面 ──
    {
      from: { x: 0.05, y: 0.95 },
      to: { x: 0.95, y: 0.9 },
      color: P('burntUmber'),
      brush: 'flat',
      width: 120,
      thickness: 0.9,
      viscosity: 0.85,
      pressure: 0.9,
      label: '煅褐 · 压边',
    },

    // ── 9. 在画布上"揉色" —— 干净的笔在关键交界处来回 scrub，让两种颜色在画布上融成第三种 ──
    //     A 区：红+黄 → 橙；B 区：黄+蓝 → 绿
    ...buildScrub(app, 0.35, 0.30, 0.22, 0.16, P('cadmiumRed'), P('cadmiumYellow'), '红+黄 · 干净的笔在画布上揉出橙色'),
    ...buildScrub(app, 0.70, 0.45, 0.22, 0.16, P('cadmiumYellow'), P('ultramarine'), '黄+蓝 · 干净的笔在画布上揉出绿色'),
  ];

  // eslint-disable-next-line no-console
  console.groupCollapsed('%cIMPASTO 演示：正在作画…', 'color:#f0b464');

  for (const s of steps) {
    const { label, ...spec } = s;
    app.stroke({ ...spec, unit: 'norm' });
    app.markDirty();
    if (label) {
      // eslint-disable-next-line no-console
      console.log(`%c▸ ${label}`, 'color:#8d8574');
    }
    await sleep(label?.includes('薄铺') ? 60 : 220);
  }
  // eslint-disable-next-line no-console
  console.groupEnd();
}

/** 在画布的小块区域上"放两种颜料 + 用干净的笔来回揉" */
function buildScrub(
  _app: PainterApp,
  cx: number,
  cy: number,
  w: number,
  h: number,
  colorA: string,
  colorB: string,
  label: string
): Step[] {
  void _app;
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const y0 = cy - h / 2;
  const y1 = cy + h / 2;
  return [
    {
      from: { x: x0, y: y0 + h * 0.15 },
      to: { x: x1, y: y0 + h * 0.15 },
      color: colorA,
      brush: 'flat',
      width: 110,
      thickness: 0.65,
      viscosity: 0.3,
      pressure: 0.85,
      wetness: 1.0,
      load: 1.0,
      drag: 0.4,
      label: `${label} · 铺色 A`,
    },
    {
      from: { x: x0, y: y1 - h * 0.15 },
      to: { x: x1, y: y1 - h * 0.15 },
      color: colorB,
      brush: 'flat',
      width: 110,
      thickness: 0.65,
      viscosity: 0.3,
      pressure: 0.85,
      wetness: 1.0,
      load: 1.0,
      drag: 0.4,
      label: `${label} · 铺色 B`,
    },
    // 干净的笔纵向来回 scrub 4 道
    {
      from: { x: x0 + 0.03, y: y0 + 0.02 },
      to: { x: x0 + 0.03, y: y1 - 0.02 },
      color: '#ffffff',
      brush: 'filbert',
      width: 60,
      thickness: 0.45,
      viscosity: 0.22,
      pressure: 0.85,
      wetness: 1.0,
      load: 0.04,
      drag: 2.0,
      label: `${label} · 干净笔 scrub ↓`,
    },
    {
      from: { x: x1 - 0.03, y: y1 - 0.02 },
      to: { x: x1 - 0.03, y: y0 + 0.02 },
      color: '#ffffff',
      brush: 'filbert',
      width: 60,
      thickness: 0.45,
      viscosity: 0.22,
      pressure: 0.85,
      wetness: 1.0,
      load: 0.04,
      drag: 2.0,
      label: `${label} · 干净笔 scrub ↑`,
    },
  ];
}
