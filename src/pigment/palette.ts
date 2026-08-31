/** 基础颜料库：真实的油画颜料名 + 近似色 + 着色力（tinting strength） */

export interface Pigment {
  id: string;
  /** 中文名 */
  name: string;
  /** 常用英文名 */
  en: string;
  hex: string;
  /** 着色力：数值越大，混色时越"霸道"（如酞菁蓝只需一点点） */
  strength: number;
  /** 透明度：0 = 完全透明（如玫瑰红），1 = 完全遮盖（如钛白） */
  opacity: number;
}

export const PIGMENTS: Pigment[] = [
  { id: 'titanium', name: '钛白', en: 'Titanium White', hex: '#f7f4ea', strength: 1.0, opacity: 1.0 },
  { id: 'naples', name: '拿坡里黄', en: 'Naples Yellow', hex: '#f2dc9b', strength: 0.75, opacity: 0.9 },
  { id: 'cadmiumYellow', name: '镉黄', en: 'Cadmium Yellow', hex: '#f5c20f', strength: 1.15, opacity: 0.95 },
  { id: 'yellowOchre', name: '土黄', en: 'Yellow Ochre', hex: '#c99433', strength: 0.6, opacity: 0.9 },
  { id: 'cadmiumOrange', name: '镉橙', en: 'Cadmium Orange', hex: '#e8701a', strength: 1.1, opacity: 0.95 },
  { id: 'vermilion', name: '朱红', en: 'Vermilion', hex: '#e0391c', strength: 1.05, opacity: 0.95 },
  { id: 'cadmiumRed', name: '镉红', en: 'Cadmium Red', hex: '#c8201a', strength: 1.1, opacity: 0.95 },
  { id: 'alizarin', name: '茜素红', en: 'Alizarin Crimson', hex: '#8e1230', strength: 1.3, opacity: 0.45 },
  { id: 'rawSienna', name: '生赭', en: 'Raw Sienna', hex: '#b06b21', strength: 0.7, opacity: 0.7 },
  { id: 'burntSienna', name: '煅赭', en: 'Burnt Sienna', hex: '#8c3d18', strength: 0.95, opacity: 0.8 },
  { id: 'rawUmber', name: '生褐', en: 'Raw Umber', hex: '#5d4526', strength: 0.8, opacity: 0.75 },
  { id: 'burntUmber', name: '煅褐', en: 'Burnt Umber', hex: '#4a2c18', strength: 0.95, opacity: 0.8 },
  { id: 'viridian', name: '翠绿', en: 'Viridian', hex: '#0d6b52', strength: 1.25, opacity: 0.6 },
  { id: 'sapGreen', name: '汁绿', en: 'Sap Green', hex: '#4f7a1e', strength: 0.85, opacity: 0.5 },
  { id: 'terreVerte', name: '土绿', en: 'Terre Verte', hex: '#6b7a4a', strength: 0.6, opacity: 0.6 },
  { id: 'cerulean', name: '天蓝', en: 'Cerulean Blue', hex: '#2b7fb8', strength: 1.1, opacity: 0.85 },
  { id: 'cobalt', name: '钴蓝', en: 'Cobalt Blue', hex: '#1f4fa0', strength: 1.2, opacity: 0.8 },
  { id: 'ultramarine', name: '群青', en: 'Ultramarine', hex: '#20277f', strength: 1.25, opacity: 0.7 },
  { id: 'phthalo', name: '酞菁蓝', en: 'Phthalo Blue', hex: '#0b3b7a', strength: 2.0, opacity: 0.55 },
  { id: 'dioxazine', name: '紫色', en: 'Dioxazine Violet', hex: '#4c2a63', strength: 1.6, opacity: 0.5 },
  { id: 'payne', name: '培恩灰', en: "Payne's Grey", hex: '#37434f', strength: 1.0, opacity: 0.7 },
  { id: 'ivoryBlack', name: '象牙黑', en: 'Ivory Black', hex: '#161513', strength: 1.0, opacity: 0.85 },
  { id: 'lampBlack', name: '煤黑', en: 'Lamp Black', hex: '#0c0c0d', strength: 1.1, opacity: 0.9 },
];

export const PIGMENT_BY_ID = new Map(PIGMENTS.map((p) => [p.id, p]));

/** 默认调色盘（UI 首屏展示的 18 色，其余颜料在无自定义调色盘时补在后面） */
export const DEFAULT_PALETTE_IDS = [
  'titanium',
  'naples',
  'cadmiumYellow',
  'yellowOchre',
  'cadmiumOrange',
  'cadmiumRed',
  'alizarin',
  'burntSienna',
  'rawUmber',
  'viridian',
  'cerulean',
  'ultramarine',
  'dioxazine',
  'payne',
  'ivoryBlack',
  'phthalo',
  'sapGreen',
  'cobalt',
];
