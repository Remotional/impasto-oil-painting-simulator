/** 笔刷库：每种笔刷 = 一种"沉积核"（deposition kernel）的参数组合 */

export type BrushKind = 'flat' | 'round' | 'filbert' | 'fan' | 'knife';

export interface BrushDef {
  id: BrushKind;
  name: string;
  en: string;
  /** 与 deposit.ts 中 uBrushType 对应的整数 */
  glslType: number;
  /** 沿运笔方向的笔刃长度 / 笔宽 */
  aspect: number;
  /** stamp 步长 = width * spacing * f(viscosity) */
  spacing: number;
  /** 单位笔宽的笔毛数量 */
  bristleDensity: number;
  /** 该笔刷的颗粒强度 */
  grain: number;
  desc: string;
  icon: string;
}

const svg = (body: string) =>
  `<svg viewBox="0 0 40 22" xmlns="http://www.w3.org/2000/svg"><g class="ink" fill="#b9ad95">${body}</g></svg>`;

export const BRUSHES: Record<BrushKind, BrushDef> = {
  flat: {
    id: 'flat',
    name: '平头',
    en: 'Flat',
    glslType: 1,
    aspect: 0.3,
    spacing: 0.1,
    bristleDensity: 0.9,
    grain: 0.5,
    desc: '笔毛排成一条直列，凿形笔痕、边缘方正。适合铺大色块与硬边厚涂。',
    icon: svg(
      '<rect x="6" y="4" width="28" height="7" rx="1"/><path d="M8 11h24l-3 7H11z" opacity=".55"/><path d="M2 5l4 2v4l-4 2z"/>'
    ),
  },
  round: {
    id: 'round',
    name: '圆头',
    en: 'Round',
    glslType: 0,
    aspect: 1.0,
    spacing: 0.09,
    bristleDensity: 0.55,
    grain: 0.6,
    desc: '葵花籽分布铺满圆形截面，笔尖收拢。适合勾线、点簇与柔和过渡。',
    icon: svg(
      '<path d="M14 4c6 0 10 3 10 7s-4 7-10 7-10-3-10-7 4-7 10-7z"/><path d="M12 18l4 4 4-4z" opacity=".55"/><path d="M2 6l6 5-6 5z" opacity=".5"/>'
    ),
  },
  filbert: {
    id: 'filbert',
    name: '榛形',
    en: 'Filbert',
    glslType: 2,
    aspect: 0.48,
    spacing: 0.1,
    bristleDensity: 0.85,
    grain: 0.55,
    desc: '平头与圆头之间：两端收成椭圆。软边厚涂与形体的万能笔。',
    icon: svg(
      '<path d="M8 4h24c3 0 4 7 0 7H8c-3 0-3-7 0-7z"/><path d="M11 11h18l-2 7H13z" opacity=".55"/><path d="M2 5l5 3v3l-5 3z" opacity=".5"/>'
    ),
  },
  fan: {
    id: 'fan',
    name: '扇形',
    en: 'Fan',
    glslType: 3,
    aspect: 0.55,
    spacing: 0.12,
    bristleDensity: 1.15,
    grain: 1.0,
    desc: '笔毛散成扇面、间隙大。适合枯笔皴擦、草丛、云与飞白肌理。',
    icon: svg(
      '<path d="M20 20 L6 3l1.6-.6L20 15z"/><path d="M20 20 L18 2l1.7.2L20 17z"/><path d="M20 20 L34 3l-1.6-.6L20 15z"/><path d="M20 20 L30 2l-1.5.8L20 17z"/><path d="M20 20 L10 2l1.5.8L20 17z"/>'
    ),
  },
  knife: {
    id: 'knife',
    name: '调色刀',
    en: 'Palette Knife',
    glslType: 4,
    aspect: 0.34,
    spacing: 0.13,
    bristleDensity: 0,
    grain: 0.2,
    desc: '无笔毛的整片刀刃。厚涂堆叠、锐利色块；开启刮除模式可削掉颜料露出下层。',
    icon: svg(
      '<path d="M4 6l22-3 3 3-22 3z"/><path d="M12 10l14 6-2 3-14-6z" opacity=".8"/><path d="M2 7l4-1 1 4-4 1z" opacity=".6"/>'
    ),
  },
};

export const BRUSH_ORDER: BrushKind[] = ['flat', 'round', 'filbert', 'fan', 'knife'];

export function brushFrom(input: BrushKind | number | string | undefined): BrushDef {
  if (input === undefined || input === null) return BRUSHES.filbert;
  if (typeof input === 'number') {
    for (const k of BRUSH_ORDER) if (BRUSHES[k].glslType === input) return BRUSHES[k];
    return BRUSHES.filbert;
  }
  const s = String(input).toLowerCase();
  for (const k of BRUSH_ORDER) if (k === s || BRUSHES[k].name === input || BRUSHES[k].en.toLowerCase() === s) {
    return BRUSHES[k];
  }
  return BRUSHES.filbert;
}
