/** UI 层：把 DOM 控件接到引擎上 */

import type { PainterApp } from '../app/PainterApp';
import type { StrokeSpec } from '../brush/BrushEngine';
import { BRUSHES, BRUSH_ORDER, type BrushKind } from '../brush/BrushTypes';
import { clamp } from '../core/Types';
import { PIGMENTS, PIGMENT_BY_ID, DEFAULT_PALETTE_IDS } from '../pigment/palette';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`缺少 DOM 元素 #${id}`);
  return el as T;
};

export class UI {
  private color = '#c8201a';
  private mixA = PIGMENT_BY_ID.get('cadmiumYellow')!.hex;
  private mixB = PIGMENT_BY_ID.get('ultramarine')!.hex;
  private brush: BrushKind = 'filbert';
  private drawing = false;
  private lightDrag: { x: number; y: number; az: number; el: number } | null = null;

  constructor(private readonly app: PainterApp) {}

  mount(): void {
    this.buildBrushes();
    this.buildPalette();
    this.bindStrokeControls();
    this.bindLightControls();
    this.bindCanvasControls();
    this.bindMixer();
    this.bindButtons();
    this.bindPointer();
    this.bindKeys();
    this.layout();
    this.app.onCustomPalette = () => this.buildPalette();
    this.app.onFrame = (fps) => this.updateStatus(fps);

    if (window.ResizeObserver) {
      new ResizeObserver(() => this.layout()).observe($('stage'));
    }
    window.addEventListener('resize', () => this.layout());
  }

  /* ------------------------------ 笔刷 ------------------------------ */

  private buildBrushes(): void {
    const grid = $('brush-grid');
    grid.innerHTML = '';
    for (const kind of BRUSH_ORDER) {
      const def = BRUSHES[kind];
      const b = document.createElement('button');
      b.className = 'brush-btn' + (kind === this.brush ? ' active' : '');
      b.innerHTML = `${def.icon}<span>${def.name}</span>`;
      b.title = def.en;
      b.onclick = () => {
        this.brush = kind;
        this.app.uiDefaults.brush = kind;
        for (const el of Array.from(grid.children)) el.classList.remove('active');
        b.classList.add('active');
        $('brush-desc').textContent = def.desc;
        this.updateStatus(this.app.core.fps);
      };
      grid.appendChild(b);
    }
    $('brush-desc').textContent = BRUSHES[this.brush].desc;
  }

  /* ------------------------------ 颜料 ------------------------------ */

  private buildPalette(): void {
    const box = $('palette');
    box.innerHTML = '';
    const list = DEFAULT_PALETTE_IDS.map((id) => PIGMENT_BY_ID.get(id)).filter(Boolean);
    const custom = this.app.customPalette;
    const add = (hex: string, label: string) => {
      const s = document.createElement('button');
      s.className = 'swatch' + (hex.toLowerCase() === this.color.toLowerCase() ? ' active' : '');
      s.style.background = hex;
      s.title = label;
      s.onclick = () => this.setColor(hex);
      box.appendChild(s);
    };
    for (const p of list) if (p) add(p.hex, `${p.name} · ${p.en}`);
    for (const c of custom) add(c, `自定义 ${c}`);
    if (custom.length === 0) {
      for (const p of PIGMENTS.filter((p) => !DEFAULT_PALETTE_IDS.includes(p.id))) add(p.hex, `${p.name} · ${p.en}`);
    }
  }

  private setColor(hex: string): void {
    this.color = hex;
    this.app.uiDefaults.color = hex;
    ($('cur-color') as HTMLElement).style.background = hex;
    $('cur-hex').textContent = hex.toUpperCase();
    for (const el of Array.from($('palette').children)) {
      el.classList.toggle('active', (el as HTMLElement).style.background === hex);
    }
  }

  /* --------------------------- 笔触参数控件 --------------------------- */

  private bindRange(
    id: string,
    fmt: (v: number) => string,
    apply: (v: number) => void
  ): void {
    const el = $<HTMLInputElement>(id);
    const out = el.parentElement?.querySelector('output') ?? null;
    const sync = () => {
      const v = parseFloat(el.value);
      if (out) out.textContent = fmt(v);
      apply(v);
    };
    el.addEventListener('input', sync);
    sync();
  }

  private bindStrokeControls(): void {
    const d = this.app.uiDefaults;
    this.bindRange('s-width', (v) => String(Math.round(v)), (v) => (d.width = v));
    this.bindRange('s-thickness', (v) => v.toFixed(2), (v) => (d.thickness = v));
    this.bindRange('s-viscosity', (v) => v.toFixed(2), (v) => (d.viscosity = v));
    this.bindRange('s-pressure', (v) => v.toFixed(2), (v) => (d.pressure = v));
    this.bindRange('s-wetness', (v) => v.toFixed(2), (v) => (d.wetness = v));
    this.bindRange('s-load', (v) => v.toFixed(2), (v) => (d.load = v));
    this.bindRange('s-drag', (v) => v.toFixed(2), (v) => (d.drag = v));
    this.bindRange('s-angle', (v) => `${Math.round(v)}°`, (v) => (d.angle = v));
    this.bindRange('s-drying', (v) => v.toFixed(2), (v) => {
      this.app.dryingSlider = v;
      this.app.markDirty();
    });
    const scrape = $<HTMLInputElement>('c-scrape');
    scrape.addEventListener('change', () => {
      d.scrape = scrape.checked;
      if (scrape.checked) {
        this.brush = 'knife';
        d.brush = 'knife';
        this.buildBrushes();
      }
    });
  }

  private bindLightControls(): void {
    const L = this.app.light;
    this.bindRange('s-azimuth', (v) => `${Math.round(v)}°`, (v) => {
      L.azimuth = v;
      this.app.markDirty();
    });
    this.bindRange('s-elevation', (v) => `${Math.round(v)}°`, (v) => {
      L.elevation = v;
      this.app.markDirty();
    });
    this.bindRange('s-relief', (v) => v.toFixed(2), (v) => {
      L.relief = v;
      this.app.markDirty();
    });
    this.bindRange('s-gloss', (v) => v.toFixed(2), (v) => {
      L.gloss = v;
      this.app.markDirty();
    });
    this.bindRange('s-shadow', (v) => v.toFixed(2), (v) => {
      L.shadow = v;
      this.app.markDirty();
    });
  }

  private bindCanvasControls(): void {
    this.bindRange('s-weave', (v) => v.toFixed(2), (v) => {
      this.app.light.weave = v;
      this.app.markDirty();
    });
    const res = $<HTMLSelectElement>('sel-res');
    res.value = String(this.app.resolution);
    res.addEventListener('change', () => this.app.setResolution(parseInt(res.value, 10)));
    const primer = $<HTMLSelectElement>('sel-primer');
    primer.value = this.app.light.primer;
    primer.addEventListener('change', () => this.app.setPrimer(primer.value));
    $('btn-rebuild').onclick = () => {
      const r = document.getElementById('stage')!.getBoundingClientRect();
      this.app.setResolution(parseInt(res.value, 10), clamp(r.width / Math.max(r.height, 1), 0.3, 4));
      this.layout();
    };
  }

  /* ------------------------------ 混色台 ------------------------------ */

  private bindMixer(): void {
    const a = $<HTMLButtonElement>('mix-a');
    const b = $<HTMLButtonElement>('mix-b');
    const result = $('mix-result');
    const ratio = $<HTMLInputElement>('s-mix');
    const note = $('mix-note');

    const sync = () => {
      a.style.background = this.mixA;
      b.style.background = this.mixB;
      const t = parseFloat(ratio.value);
      // 用与画布上笔触混色完全相同的「体积加权 K/S」公式
      const mixed = this.app.mixer.mixVolume([this.mixA, this.mixB], [1 - t, t]);
      result.style.background = mixed;
      const rgb = this.app.mixer.mix(this.mixA, this.mixB, { t, mode: 'rgb' });
      note.textContent =
        `体积加权 K/S 混色 ${mixed.toUpperCase()}　（若按 RGB 平均会得到 ${rgb.toUpperCase()}）` +
        `　·　画布上用笔揉出来的也是这个颜色`;
      (ratio.parentElement?.querySelector('output') as HTMLOutputElement | null)!.textContent = t.toFixed(2);
      result.title = mixed;
    };
    ratio.addEventListener('input', sync);
    a.onclick = () => {
      this.mixA = this.color;
      sync();
    };
    b.onclick = () => {
      this.mixB = this.color;
      sync();
    };
    $('btn-mix-apply').onclick = () => {
      const t = parseFloat(ratio.value);
      this.setColor(this.app.mixer.mixVolume([this.mixA, this.mixB], [1 - t, t]));
    };
    $('btn-blend-demo').onclick = () => this.onBlendDemo?.(this.mixA, this.mixB);
    $('btn-mix-random').onclick = () => {
      const pick = () => PIGMENTS[Math.floor(Math.random() * PIGMENTS.length)].hex;
      this.mixA = pick();
      this.mixB = pick();
      sync();
    };
    sync();
  }

  /* ------------------------------ 按钮 ------------------------------ */

  private bindButtons(): void {
    $('btn-undo').onclick = () => this.app.undo();
    $('btn-redo').onclick = () => this.app.redo();
    $('btn-clear').onclick = () => this.app.clear();
    $('btn-export').onclick = () => {
      this.app.exportPNG(1, true, `impasto-${Date.now()}.png`);
    };
    $('btn-demo').onclick = () => this.onDemo?.();
    $('btn-compose').onclick = () => this.onCompose?.();
  }

  /** 由 main.ts 注入演示 / 构图的实现 */
  onDemo?: () => void;
  onCompose?: () => void;
  /** 在画布上把两种颜料揉在一起 */
  onBlendDemo?: (a: string, b: string) => void;

  /* ------------------------------ 画布交互 ------------------------------ */

  private bindPointer(): void {
    const canvas = this.app.core.canvas;
    const toNorm = (e: PointerEvent) => this.app.clientToNorm(e.clientX, e.clientY);

    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture(e.pointerId);
      if (e.altKey) {
        this.lightDrag = { x: e.clientX, y: e.clientY, az: this.app.light.azimuth, el: this.app.light.elevation };
        return;
      }
      this.drawing = true;
      const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : undefined;
      const spec: StrokeSpec = { ...this.app.uiDefaults, brush: this.brush, color: this.color };
      if (pressure !== undefined) spec.pressure = pressure;
      this.app.beginStroke(spec, toNorm(e));
    });

    canvas.addEventListener('pointermove', (e) => {
      if (this.lightDrag) {
        const dx = e.clientX - this.lightDrag.x;
        const dy = e.clientY - this.lightDrag.y;
        this.app.light.azimuth = (this.lightDrag.az + dx * 0.6 + 360) % 360;
        this.app.light.elevation = clamp(this.lightDrag.el - dy * 0.35, 4, 88);
        this.setRangeValue('s-azimuth', this.app.light.azimuth);
        this.setRangeValue('s-elevation', this.app.light.elevation);
        this.app.markDirty();
        return;
      }
      if (!this.drawing) return;
      const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : undefined;
      this.app.extendStroke(toNorm(e), pressure);
    });

    const end = (e: PointerEvent) => {
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      this.lightDrag = null;
      if (this.drawing) {
        this.drawing = false;
        this.app.endStroke();
      }
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private setRangeValue(id: string, v: number): void {
    const el = $<HTMLInputElement>(id);
    el.value = String(v);
    el.dispatchEvent(new Event('input'));
  }

  private bindKeys(): void {
    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.app.redo();
        else this.app.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        this.app.redo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        this.app.exportPNG(1, true, `impasto-${Date.now()}.png`);
      } else if (e.key === '[') {
        this.setRangeValue('s-width', Math.max(2, (this.app.uiDefaults.width ?? 40) - 4));
      } else if (e.key === ']') {
        this.setRangeValue('s-width', Math.min(420, (this.app.uiDefaults.width ?? 40) + 4));
      }
    });
  }

  /* ------------------------------ 布局 / 状态 ------------------------------ */

  layout(): void {
    const stage = $('stage');
    const canvas = this.app.core.canvas;
    const pad = 36;
    const sw = Math.max(120, stage.clientWidth - pad);
    const sh = Math.max(120, stage.clientHeight - pad);
    const ar = this.app.fieldWidth / this.app.fieldHeight;
    let w = sw;
    let h = w / ar;
    if (h > sh) {
      h = sh;
      w = h * ar;
    }
    canvas.style.width = `${Math.round(w)}px`;
    canvas.style.height = `${Math.round(h)}px`;
    this.app.syncBackbuffer();
    this.app.markDirty();
  }

  private statusTick = 0;

  private updateStatus(fps: number): void {
    if (performance.now() - this.statusTick < 400) return;
    this.statusTick = performance.now();
    $('st-fps').textContent = `${fps.toFixed(0)} FPS`;
    $('st-size').textContent = `颜料场 ${this.app.fieldWidth}×${this.app.fieldHeight}`;
    $('st-strokes').textContent = `笔画 ${this.app.history.position}`;
    $('st-brush').textContent = `${BRUSHES[this.brush].name} · ${Math.round(this.app.uiDefaults.width ?? 0)}px`;
  }
}
