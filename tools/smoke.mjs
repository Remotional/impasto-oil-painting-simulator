/**
 * 端到端冒烟测试：主演示 + 揉色演示 + 像素采样。
 */
import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 1000 });
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') logs.push(`[error] ${m.text()}`); });
await page.goto(process.env.URL || 'http://localhost:7235/', { waitUntil: 'networkidle2', timeout: 60000 });
// 等主演示跑完
await new Promise((r) => setTimeout(r, 18000));
await page.screenshot({ path: 'tools/shots/impasto.png' });

// 验证：API 接口 + 抹色演示
const apiAndBlend = await page.evaluate(async () => {
  const app = window.__IMPASTO__;
  const P = window.Painter;
  const sampleAt = (nx, ny) => {
    const { data, width, height } = app.composite.readPixels(app.field, app.light, 0.3);
    const x = Math.round(nx * (width - 1));
    const y = Math.round(ny * (height - 1));
    const i = (y * width + x) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');

  // 测试 API
  P.clear();
  const before = P.getState().strokes;
  P.stroke({ from: [0.1, 0.2], to: [0.9, 0.3], color: 'cadmiumRed', brush: 'flat', width: 120, thickness: 0.9, viscosity: 0.9 });
  const strokeOk = P.getState().strokes === before + 1;
  const undoOk = P.undo();
  const redoOk = P.redo();
  const mix = P.mixVolume(['cadmiumYellow', 'ultramarine'], [1, 1]);
  const exportOk = P.exportPNG({ scale: 0.1 }).length > 200;

  // 揉色演示：铺黄蓝 → 纵向 scrub → 采样交界
  P.clear();
  for (let i = 0; i < 3; i++) P.stroke({ from: [-0.02, 0.30 + i*0.04], to: [1.02, 0.30 + i*0.04], color: 'cadmiumYellow', brush: 'flat', width: 220, thickness: 0.6, viscosity: 0.3, unit: 'norm' });
  for (let i = 0; i < 3; i++) P.stroke({ from: [-0.02, 0.55 + i*0.04], to: [1.02, 0.55 + i*0.04], color: 'ultramarine', brush: 'flat', width: 220, thickness: 0.6, viscosity: 0.3, unit: 'norm' });
  // 20 列纵向 scrub，间距 0.05（刷宽 0.06 充分重叠）
  for (let i = 0; i < 20; i++) {
    const x = 0.025 + i * 0.05;
    const down = i % 2 === 0;
    P.stroke({ from: down ? [x, 0.32] : [x, 0.64], to: down ? [x+0.01, 0.64] : [x+0.01, 0.32], color: '#ffffff', brush: 'filbert', width: 120, thickness: 0.42, viscosity: 0.22, pressure: 0.82, load: 0.04, drag: 2.0, unit: 'norm' });
  }
  app.markDirty();

  // 在 x ∈ [0.40, 0.60] 横向取平均（保证落在被扫过的列内）
  const profile = [];
  for (let ny = 0.26; ny <= 0.66; ny += 0.025) {
    const { data, width, height } = app.composite.readPixels(app.field, app.light, 0.3);
    const py = Math.round(ny * (height - 1));
    let r=0,g=0,b=0,n=0;
    for (let x = Math.round(width*0.40); x < Math.round(width*0.60); x++) {
      const i = (py*width+x)*4; r+=data[i]; g+=data[i+1]; b+=data[i+2]; n++;
    }
    profile.push([ny, [Math.round(r/n), Math.round(g/n), Math.round(b/n)]]);
  }

  // 采样要在"被扫过的列"内做横向平均，单点可能落在扫笔之间的空隙
  const strip = (ny) => {
    const { data, width, height } = app.composite.readPixels(app.field, app.light, 0.3);
    const py = Math.round(ny * (height - 1));
    let r = 0, g = 0, b = 0, n = 0;
    for (let x = Math.round(width * 0.40); x < Math.round(width * 0.60); x++) {
      const i = (py * width + x) * 4; r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
    }
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
  };
  const beforeGap = 'n/a';
  const afterGap = strip(0.46);
  const afterYellow = strip(0.33);
  const afterBlue = strip(0.58);
  const palette = P.mixVolume(['cadmiumYellow', 'ultramarine'], [1, 1]);

  return {
    api: { strokeOk, undoOk, redoOk, mix, exportOk },
    sample: { beforeGap, afterGap, afterYellow, afterBlue, palette, profile },
    glError: document.getElementById('gl').getContext('webgl2').getError(),
  };
});

await new Promise((r) => setTimeout(r, 1500));
await page.screenshot({ path: 'tools/shots/blend.png' });

const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
const green = (c) => c[1] > c[0] && c[1] >= c[2];
console.log('=== API ===');
console.log(`  stroke=${apiAndBlend.api.strokeOk}  undo=${apiAndBlend.api.undoOk}  redo=${apiAndBlend.api.redoOk}  export=${apiAndBlend.api.exportOk}  KM mix=${apiAndBlend.api.mix}`);
const prof = apiAndBlend.sample.profile;
// 判定：过渡带只要有采样点出现"G ≥ R"（向绿偏移），就说明两色真的在画布上互相揉了
const shifted = prof.filter(([, c]) => c[1] >= c[0]);
console.log('=== 揉色（黄+蓝）画布采样 ===');
console.log(`  黄带 (y=0.32) = ${hex(apiAndBlend.sample.afterYellow)}`);
console.log(`  交界 (y=0.48) = ${hex(apiAndBlend.sample.afterGap)}`);
console.log(`  蓝带 (y=0.58) = ${hex(apiAndBlend.sample.afterBlue)}`);
console.log(`  调色台同公式   = ${apiAndBlend.sample.palette}`);
console.log(`  向绿偏移的采样点: ${shifted.length}/${prof.length}  ${shifted.length > 0 ? '✓ 两色在画布上互相揉合' : '✗ 未发生混色'}`);
console.log('  纵向剖面:');
for (const [y, c] of prof) {
  const tag = c[1] >= c[0] ? ' ← 绿偏移' : '';
  console.log(`    y=${y.toFixed(3)}  ${hex(c)}  R${c[0]} G${c[1]} B${c[2]}${tag}`);
}
console.log(`  glError = ${apiAndBlend.glError}`);
console.log('logs:', logs.join('\n') || '(无)');
await browser.close();
