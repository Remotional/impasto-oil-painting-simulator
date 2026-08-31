/** IMPASTO 入口：装配引擎 → 挂载 UI → 暴露 window.Painter → 跑演示 */

import { PainterApp } from './app/PainterApp';
import { installPainter } from './ai/AIBridge';
import { runDemo, demoBlend } from './demo/demo';
import { clamp } from './core/Types';
import { UI } from './ui/UI';

function fatal(err: unknown): void {
  const el = document.getElementById('fatal');
  const msg = err instanceof Error ? `${err.message}\n\n${err.stack ?? ''}` : String(err);
  if (el) {
    el.hidden = false;
    el.textContent = `IMPASTO 启动失败：\n${msg}`;
  }
  // eslint-disable-next-line no-console
  console.error(err);
}

function boot(): void {
  const canvas = document.getElementById('gl') as HTMLCanvasElement | null;
  if (!canvas) throw new Error('找不到 #gl 画布元素');

  const stage = document.getElementById('stage');
  const rect = stage?.getBoundingClientRect();
  const aspect = rect && rect.height > 40 ? clamp(rect.width / rect.height, 0.35, 3.2) : 16 / 10;

  const app = new PainterApp(canvas, { resolution: 2048, aspect });
  const ui = new UI(app);
  ui.mount();

  const api = installPainter(app);

  ui.onDemo = () => {
    void runDemo(app);
  };
  ui.onBlendDemo = (a, b) => {
    void demoBlend(app, a, b);
  };
  ui.onCompose = () => {
    const desc = window.prompt('描述你想画的画面（题材关键词：日落 / 海景 / 森林 / 花卉 / 夜色 / 抽象）', '日落下的海面');
    if (desc === null) return;
    void api
      .compose(desc || '', { clear: true })
      .then((r) => {
        // eslint-disable-next-line no-console
        console.log(`[IMPASTO] 构图完成：${r.title}（${r.recipe}）共 ${r.count} 笔`, r.notes);
      });
  };

  app.start();

  // 首屏自动演示：直接展示立体浮雕与减色混色
  void runDemo(app);

  // eslint-disable-next-line no-console
  console.log(
    '%cIMPASTO%c 油画渲染引擎已就绪 · 在控制台输入 Painter.help() 查看编程接口',
    'color:#f0b464;font-weight:bold',
    'color:#8d8574'
  );
}

try {
  boot();
} catch (e) {
  fatal(e);
}
