/**
 * 颜料混色系统 PigmentMixer（artist-grade）
 *
 * 坚决不做 RGB 平均 —— RGB 线性插值会让"黄+蓝=灰"，而真实颜料是减色的。
 *
 * 两种模型：
 *  1. Kubelka–Munk 单常数近似（默认，物理）
 *        K/S = (1-R)² / (2R)      反射率 → 吸收/散射比
 *        混合时 K/S 线性加权，再反解 R = 1 + K/S - √((K/S)² + 2K/S)
 *     再叠加"着色力"权重：w = ratio · strength，让酞菁蓝一点点就压住整盘颜色。
 *
 *  2. RYB 色环（艺术教学模型，可选，用于需要鲜艳混色的场合）
 *
 * 所有混色都在线性光空间进行，输入/输出统一为 sRGB hex。
 */

import type { RGB } from '../core/Types';
import { clamp } from '../core/Types';
import { PIGMENTS, PIGMENT_BY_ID } from './palette';

export type MixMode = 'km' | 'ryb' | 'rgb';

export interface MixOptions {
  /** 混合比例 0~1（0 = 全 a，1 = 全 b） */
  t?: number;
  mode?: MixMode;
  /** 着色力：缺省按颜料库查询，直接给颜色时取 1 */
  strengthA?: number;
  strengthB?: number;
}

/* ------------------------------ 色彩工具 ------------------------------ */

export function hexToRgb(hex: string): RGB {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  if (h.length === 8) h = h.slice(0, 6);
  const n = parseInt(h, 16);
  if (!Number.isFinite(n) || h.length !== 6) return [0, 0, 0];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(c: RGB): string {
  const to = (v: number) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0');
  return `#${to(c[0])}${to(c[1])}${to(c[2])}`;
}

export const srgbToLinear = (c: number): number =>
  c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
export const linearToSrgb = (c: number): number =>
  c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(Math.max(c, 0), 1 / 2.4) - 0.055;

export const rgbToLinear = (c: RGB): RGB => c.map((v) => srgbToLinear(v / 255)) as RGB;
export const linearToRgb255 = (c: RGB): RGB => c.map((v) => linearToSrgb(v) * 255) as RGB;

/* --------------------------- Kubelka–Munk ---------------------------- */

/** 反射率(0~1) → K/S */
function pigmentKS(r: number): number {
  const k = clamp(r, 0.004, 0.996);
  return ((1 - k) * (1 - k)) / (2 * k);
}
/** K/S → 反射率 */
function ksToR(ks: number): number {
  return 1 + ks - Math.sqrt(ks * ks + 2 * ks);
}

/** 单通道减色混色 */
function kmChannel(a: number, b: number, t: number): number {
  return ksToR(pigmentKS(a) * (1 - t) + pigmentKS(b) * t);
}

/* ------------------------------- RYB -------------------------------- */

/** 经典 RGB↔RYB 三棱锥变换（Nathan Gossett 算法），输入为 0~1 的 sRGB */
function rgbToRyb(c: RGB): RGB {
  let r = c[0];
  let g = c[1];
  let b = c[2];
  // 去白
  const w = Math.min(r, g, b);
  r -= w;
  g -= w;
  b -= w;
  const mg = Math.max(r, g, b);
  // 黄 = min(红, 绿)
  let y = Math.min(r, g);
  r -= y;
  g -= y;
  if (b > 0 && g > 0) {
    b /= 2;
    g /= 2;
  }
  y += g;
  b += g;
  const my = Math.max(r, y, b);
  if (my > 0) {
    const n = mg / my;
    r *= n;
    y *= n;
    b *= n;
  }
  return [r, y, b];
}

function rybToRgb(c: RGB): RGB {
  let r = c[0];
  let y = c[1];
  let b = c[2];
  const w = Math.min(r, y, b);
  r -= w;
  y -= w;
  b -= w;
  const my = Math.max(r, y, b);
  let g = Math.min(y, b);
  y -= g;
  b -= g;
  if (b > 0 && g > 0) {
    b *= 2;
    g *= 2;
  }
  r += y;
  g += y;
  const mg = Math.max(r, g, b);
  if (mg > 0) {
    const n = my / mg;
    r *= n;
    g *= n;
    b *= n;
  }
  return [r + w, g + w, b + w];
}

/* ------------------------------ Mixer ------------------------------- */

export class PigmentMixer {
  /** 主混色接口：接受 hex / [r,g,b] / 颜料 id，返回 hex */
  mix(a: string | RGB, b: string | RGB, opts: MixOptions | number = 0.5): string {
    const o: MixOptions = typeof opts === 'number' ? { t: opts } : opts;
    const t = clamp(o.t ?? 0.5, 0, 1);
    const ca = rgbToLinear(resolveRgb(a));
    const cb = rgbToLinear(resolveRgb(b));
    const sa = o.strengthA ?? strengthOf(a);
    const sb = o.strengthB ?? strengthOf(b);

    // 着色力加权：t=0.5 且 sa≠sb 时，强势颜料占更多比重
    const wa = (1 - t) * sa;
    const wb = t * sb;
    const tw = wb / Math.max(wa + wb, 1e-6);

    const mode = o.mode ?? 'km';
    if (mode === 'ryb') {
      // RYB 是感知模型，在 sRGB 空间插值
      const sa01 = resolveRgb(a).map((v) => v / 255) as RGB;
      const sb01 = resolveRgb(b).map((v) => v / 255) as RGB;
      const ra = rgbToRyb(sa01);
      const rb = rgbToRyb(sb01);
      const rm: RGB = [
        ra[0] + (rb[0] - ra[0]) * tw,
        ra[1] + (rb[1] - ra[1]) * tw,
        ra[2] + (rb[2] - ra[2]) * tw,
      ];
      return rgbToHex(rybToRgb(rm).map((v) => v * 255) as RGB);
    }

    const out: RGB = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      out[i] = mode === 'rgb' ? ca[i] * (1 - tw) + cb[i] * tw : kmChannel(ca[i], cb[i], tw);
    }
    return rgbToHex(linearToRgb255(out));
  }

  /**
   * 体积加权混色 —— 与画布上笔触混色**完全相同的物理逻辑**
   *
   * 画布上是：ks = Σ ks(颜料ᵢ)·体积ᵢ / Σ 体积ᵢ，再反解回反射率。
   * 调色台上就是：ks = Σ ks(颜料ᵢ)·份量ᵢ / Σ 份量ᵢ。
   * 所以"调色盘里调出来的颜色"和"在画布上用笔揉出来的颜色"是同一个结果。
   */
  mixVolume(colors: (string | RGB)[], amounts?: number[]): string {
    if (colors.length === 0) return '#000000';
    const w = amounts && amounts.length === colors.length ? amounts : colors.map(() => 1);
    const acc: RGB = [0, 0, 0];
    let total = 0;
    for (let i = 0; i < colors.length; i++) {
      const c = rgbToLinear(resolveRgb(colors[i]));
      const a = Math.max(w[i], 0);
      acc[0] += pigmentKS(c[0]) * a;
      acc[1] += pigmentKS(c[1]) * a;
      acc[2] += pigmentKS(c[2]) * a;
      total += a;
    }
    const inv = 1 / Math.max(total, 1e-6);
    return rgbToHex(linearToRgb255([ksToR(acc[0] * inv), ksToR(acc[1] * inv), ksToR(acc[2] * inv)]));
  }

  /** 提亮：与钛白按减色模型混合 */
  tint(color: string | RGB, amount = 0.5): string {
    return this.mix(color, '#f7f4ea', { t: clamp(amount, 0, 1), strengthB: 1.0 });
  }

  /** 压暗：与象牙黑混合 */
  shade(color: string | RGB, amount = 0.5): string {
    return this.mix(color, '#161513', { t: clamp(amount, 0, 1) });
  }

  /** 降低饱和度：混入补色方向的灰（比直接加灰更"脏"得自然） */
  neutralize(color: string | RGB, amount = 0.3): string {
    const c = rgbToLinear(resolveRgb(color));
    const lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const grey: RGB = [lum, lum, lum];
    const t = clamp(amount, 0, 1);
    const out: RGB = [kmChannel(c[0], grey[0], t), kmChannel(c[1], grey[1], t), kmChannel(c[2], grey[2], t)];
    return rgbToHex(linearToRgb255(out));
  }

  /** 在色相上做微小抖动，让画面不至于死板（自然笔触用） */
  jitter(color: string | RGB, amount = 0.06, rand: () => number = Math.random): string {
    const c = rgbToLinear(resolveRgb(color));
    const k = 1 + (rand() - 0.5) * 2 * amount;
    const warm = 1 + (rand() - 0.5) * amount * 0.5;
    const out: RGB = [c[0] * k * warm, c[1] * k, c[2] * k / warm];
    return rgbToHex(linearToRgb255(out));
  }

  /** hex → 线性 RGB（0~1），供着色器使用 */
  toLinear(color: string | RGB): RGB {
    return rgbToLinear(resolveRgb(color));
  }
}

/* --------------------------- 宽容解析 ------------------------------- */

/** 把 hex / [r,g,b] / [r,g,b]归一化 / 'rgb(r,g,b)' / 颜料 id 或中文名 → RGB(0~255) */
export function resolveRgb(input: string | RGB | { r: number; g: number; b: number }): RGB {
  if (Array.isArray(input)) {
    const [r, g, b] = input;
    // 全部分量 ≤1 视为 0~1 归一化，否则视为 0~255
    const norm = Math.abs(r) <= 1.0001 && Math.abs(g) <= 1.0001 && Math.abs(b) <= 1.0001;
    return norm ? [r * 255, g * 255, b * 255] : [r, g, b];
  }
  if (typeof input === 'object' && input !== null) {
    const o = input as { r: number; g: number; b: number };
    const maxv = Math.max(Math.abs(o.r), Math.abs(o.g), Math.abs(o.b));
    const s = maxv <= 1.0001 ? 255 : 1;
    return [o.r * s, o.g * s, o.b * s];
  }
  if (typeof input === 'string') {
    const s = input.trim();
    if (s.startsWith('#') || /^[0-9a-fA-F]{3,8}$/.test(s)) return hexToRgb(s);
    const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s);
    if (m) return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3])];
    const p = PIGMENT_BY_ID.get(s) ?? PIGMENTS.find((x) => x.name === s || x.en.toLowerCase() === s.toLowerCase());
    if (p) return hexToRgb(p.hex);
  }
  return [0, 0, 0];
}

function strengthOf(input: string | RGB): number {
  if (typeof input === 'string') {
    const p = PIGMENT_BY_ID.get(input) ?? PIGMENTS.find((x) => x.name === input);
    if (p) return p.strength;
  }
  return 1;
}
