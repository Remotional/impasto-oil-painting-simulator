/**
 * 笔刷沉积着色器 —— 引擎的心脏
 *
 * 一个 stamp 内部由 N 根"平行子笔毛"组成，每根笔毛是一条沿运笔方向的胶囊线段。
 * 用胶囊距离场求并集得到覆盖率，因此笔痕天然带有笔毛分叉与拖痕，而不是光滑圆头。
 *
 * ══ 混色是在画布上"揉"出来的，不是在调色盘里算好的 ══
 * 一次 stamp 同时发生三件事：
 *   1. 涂抹 Smear  —— 沿 -uMotion 逆流采样上游的湿颜料，在 K/S 空间加权平均。
 *                     K/S 对颜料浓度可加，所以这一步物理上等价于
 *                     "笔毛把沿途的湿颜料颗粒揉成一团"。
 *   2. 沉积 Deposit —— 笔上携带的颜料按体积 aDep 落下（× uLoad 含色量）。
 *   3. 混色 Mix     —— 旧颜料(体积 aOld) 与新颜料(体积 aDep) 在 K/S 空间
 *                     按体积加权平均。两种颜料相遇会自动生成第三种颜色，
 *                     而不是简单的"谁盖住谁"。
 *   ⇒ 含色量 uLoad=0 时就是一支干净的笔：只揉合、不添色，
 *     这正是画家用来把两块颜色接柔的"扫笔"。
 *
 * 物理语义：
 *   viscosity 高 → 边缘锐利、堆积厚、不扩散、拖不动下层
 *   viscosity 低 → 边缘晕开、厚度自流平、把下层湿颜料拖走互溶
 *   drag         → 笔把湿颜料推走的能力（涂抹力）
 *   load         → 笔上含色量 0~1
 *   scrape       → 负沉积：削掉厚度、把颜色拉回下层（调色刀刮涂）
 */

import { GLSL_KUBELKA_MUNK, GLSL_NOISE } from './common';

export const DEPOSIT_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;

in vec2 vUV;
layout(location = 0) out vec4 outAlbedo;
layout(location = 1) out vec4 outSurf;

uniform sampler2D uAlbedo;
uniform sampler2D uSurf;

uniform vec2  uResolution;   // 画布像素尺寸
uniform vec2  uCenter;       // 当前 stamp 中心（画布像素，y 朝上）
uniform vec2  uTangent;      // 运笔方向单位向量
uniform float uWidth;        // 笔宽（横跨方向，像素）
uniform float uLength;       // 笔刃长度（沿运笔方向，像素）
uniform float uAngle;        // 笔身旋转（调色刀刀刃角）
uniform int   uBrushType;    // 0 round 1 flat 2 filbert 3 fan 4 knife
uniform vec3  uColor;        // 线性空间颜料色
uniform vec3  uReveal;       // 刮除时露出的下层色（底料）
uniform float uThickness;    // 0~1 厚度
uniform float uViscosity;    // 0~1 浓稠度
uniform float uPressure;     // 0~1 压力
uniform float uWetness;      // 0~1 新颜料的湿度
uniform float uBristles;     // 子笔毛数量
uniform float uSeed;         // 笔画种子（确定性）
uniform float uStampT;       // 绝对行程 / 笔宽（笔毛漂移用，分段绘制也连续）
uniform float uScrape;       // >0.5 为刮除模式
uniform float uAmountScale;  // 采样密度归一：保证单位面积沉积量与 stamp 步长无关
uniform float uBumpScale;    // 厚度单位换算
uniform float uMaxHeight;    // 厚度上限
uniform float uGrain;        // 颗粒/肌理强度
uniform vec2  uMotion;       // 本 stamp 的位移（画布像素），驱动涂抹平流
uniform float uDrag;         // 拖拽力：笔把湿颜料推走的能力
uniform float uLoad;         // 笔上含色量 0~1（0 = 干净的笔，只揉合不添色）

#define MAX_BRISTLES 48
#define SMEAR_TAPS 8
#define TAU 6.2831853

${GLSL_NOISE}
${GLSL_KUBELKA_MUNK}

/** 点到线段距离：每根笔毛都是一小段胶囊 */
float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
  return length(pa - ba * h);
}

/**
 * 沉积核：p 为笔刷局部坐标（x 沿运笔方向，y 横跨）
 * @return .x = 覆盖率 0~1
 *         .y = 笔毛压痕系数，1.0 为基准（>1 脊、<1 沟）
 *
 * 压痕来自笔毛权重的**线性累加**（不做并集饱和）：笔毛聚拢处累加值高（脊），
 * 稀疏处低（沟）。再除以"平均有多少根笔毛覆盖同一点"归一化到 ~1.0，
 * 这样压痕有正有负，只是把颜料推来推去，不会凭空改变厚度总量。
 */
vec2 depositionKernel(vec2 p) {
  float W = uWidth;
  float L = uLength;
  float reliefRaw = 0.0;

  // —— 调色刀：一整片刀刃，不做笔毛细分 ——
  if (uBrushType == 4) {
    float ca = cos(uAngle);
    float sa = sin(uAngle);
    vec2 q = vec2(ca * p.x - sa * p.y, sa * p.x + ca * p.y);
    vec2 ext = vec2(L * 0.5, W * 0.5);
    vec2 d = abs(q) - ext;
    float sd = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
    float e = max(0.8, W * 0.012);
    float cov = 1.0 - smoothstep(-e, e, sd);
    // 刀身倾斜：颜料在刀口一侧堆得更厚
    cov *= mix(0.72, 1.0, clamp(0.5 + q.y / max(W, 1.0) * 0.55, 0.0, 1.0));
    // 刀痕：细密的拖曳条纹
    cov *= 0.9 + 0.1 * vnoise(q * 0.7 + uSeed * 13.0);
    cov = clamp(cov, 0.0, 1.0);
    // 刀刃压出的是平整的"一个面"，不是笔毛脊 → 压痕系数恒为基准值
    return vec2(cov, 1.0);
  }

  int N = int(clamp(uBristles, 1.0, float(MAX_BRISTLES)));
  float soft = mix(0.88, 0.22, uViscosity);      // 边缘锐利度：稀颜料糊、稠颜料利
  float radBase = max(0.85, W * 0.055);
  float cov = 0.0;

  for (int i = 0; i < MAX_BRISTLES; i++) {
    if (i >= N) break;
    float fi = float(i);
    float t = (fi + 0.5) / float(N);
    float r1 = hash11(fi * 1.37 + uSeed * 17.11);
    float r2 = hash11(fi * 2.71 + uSeed * 7.31 + 3.3);
    float r3 = hash11(fi * 3.13 + uSeed * 11.7 + 9.1);

    float across = 0.0;
    float along = 0.0;
    float halfLen = 0.0;
    float rad = radBase * (0.62 + 0.85 * r1);
    float amp = 1.0;

    if (uBrushType == 0) {
      // 圆头笔：葵花籽分布铺满圆形截面
      //
      // ⚠ 两个坑（圆头笔"没笔触"的根因）：
      //  1. halfLen 必须 **大于 stamp 步长**（step ≈ 0.08~0.13 × W）：
      //     笔毛胶囊比步长还短，笔一移动这像素就被另一根笔毛覆盖，
      //     8 次叠加把纹理平均成光板。胶囊够长，同一根笔毛才拖得出连续脊线。
      //  2. 葵花籽分布**太均匀** —— 没有疏密变化就没有脊线。
      //     所以刻意给每根笔毛加上位置抖动 + 粗细/力度差异，让笔毛"成簇"，
      //     簇与簇之间留出沟，脊线才出来（平头笔是靠漂移波达成同样效果）。
      float rr = sqrt(t) * W * 0.5;
      float ang = fi * 2.39996323 + uSeed * TAU;
      across = rr * sin(ang) + (r2 - 0.5) * W * 0.085;   // 打散均匀性 → 成簇
      along = rr * cos(ang) + (r3 - 0.5) * W * 0.02;
      // 笔毛长度随笔刷位移自适应：
      //   原地顿笔（位移≈0）→ 笔毛短 → 落下的是圆点；
      //   正常运笔（位移≈一个 stamp 步长）→ 笔毛拉长 → 拖出连续脊线。
      float motLen = length(uMotion) / max(W, 1.0);
      float gain = clamp(motLen * 6.0, 0.0, 1.0);
      halfLen = max(0.7, W * (0.05 + 0.25 * gain)) * (0.7 + 0.8 * r2);
      rad *= 0.75 + 0.65 * r1;                           // 笔毛有粗有细
      amp *= mix(1.0, 0.5, rr / max(W * 0.5, 1e-3))      // 边缘渐弱 = 圆头笔的软尖
           * (0.70 + 0.60 * r3);                          // 每根笔毛挂的颜料不一样多
    } else if (uBrushType == 1) {
      // 平头笔：笔毛沿宽度排成一条直线，形成方正的凿形笔痕
      across = (t - 0.5) * W;
      halfLen = L * 0.5 * (0.88 + 0.24 * r1);
    } else if (uBrushType == 2) {
      // 榛形笔：中心长、两端收成椭圆（flat 与 round 之间）
      float u = t * 2.0 - 1.0;
      across = u * W * 0.5;
      halfLen = L * 0.5 * sqrt(max(0.04, 1.0 - u * u * 0.94));
    } else {
      // 扇形笔：笔毛散开成扇面，间隙大、痕迹破碎
      float u = t * 2.0 - 1.0;
      across = u * W * 0.5 * (0.82 + 0.36 * r1);
      along = -L * 0.42 * u * u + (r2 - 0.5) * L * 0.34;
      // 同样要够长：扇形笔要"散成一道道的条痕"，而不是一堆随机点
      halfLen = max(0.8, W * 0.09) * (0.6 + 0.9 * r3);
      rad *= 0.78;
      amp *= 0.5 + 0.7 * r3;
    }

    // 笔毛的自然漂移：沿笔画缓慢摆动，留下有机的分叉纹理
    // ⚠ 沿向抖动要按 **W** 计，不能按 L 计：L 随笔刷差异巨大（圆头 L=W、平头 L=0.3W），
    //   按 L 算会让圆头笔的笔毛沿笔画方向被甩开 ±0.11W，脊线断成一截一截。
    across += (r2 - 0.5) * W * 0.05 + 0.10 * W * (1.0 - uViscosity) * sin(r1 * TAU + uStampT * 2.4 + fi * 0.9);
    along  += (r3 - 0.5) * W * 0.06 + 0.05 * W * sin(r3 * TAU + uStampT * 1.7);

    // 飞白 / 枯笔：压力不足或颜料太稠时，部分笔毛挂不上颜料
    if (r1 * 0.6 + r3 * 0.4 > uPressure * 1.28 + 0.1) amp *= mix(0.0, 0.32, uPressure);
    if (amp < 0.002) continue;

    float d = segDist(p, vec2(along - halfLen, across), vec2(along + halfLen, across));
    float w = 1.0 - smoothstep(rad * (1.0 - soft), rad, d);
    w *= amp;
    // 概率并集：重叠的笔毛互相加深，但不会瞬间饱和
    cov = cov + w * (1.0 - cov) * 0.9;
    // 线性累加（不饱和）：笔毛密的地方高、疏的地方低 —— 这就是笔痕的脊与沟
    reliefRaw += w;
  }
  // 归一化：估算"平均有多少根笔毛会覆盖到同一点"，把压痕拉回 ~1.0 基准
  float radEst = max(0.85, W * 0.055);
  float spacing = W / max(uBristles, 1.0);
  float cover = clamp(2.0 * radEst / max(spacing, 1e-3), 1.0, 40.0);
  return vec2(clamp(cov, 0.0, 1.0), reliefRaw / max(cover * 0.45, 0.5));
}

void main() {
  vec2 px = vUV * uResolution;
  vec2 rel = px - uCenter;
  vec2 nrm = vec2(-uTangent.y, uTangent.x);
  vec2 p = vec2(dot(rel, uTangent), dot(rel, nrm));

  vec2 kernel = depositionKernel(p);
  float covBristle = kernel.x;   // **笔毛真正压到**的覆盖率
  float reliefNorm = kernel.y;   // 1.0 = 基准，>1 笔毛聚拢成脊，<1 稀疏成沟

  float cov = covBristle;

  // 低粘度：颜料向四周渗开，形成一圈稀薄的晕环（只在湿区真正起作用）
  // ⚠ 晕环的**外沿**决定"两笔不相交时会不会混色"：
  //   原来外沿到 1.42× 笔宽，等于把颜料铺到笔刷外 42% —— 两条靠近的笔触，
  //   它们的晕环会在中间重叠并按体积加权 KM 混合，于是"没相交却混色"。
  //   油画颜料很稠，渗开的只是很窄的一圈边，这里收到 1.12×（笔刷外 ~12%）。
  float flow = 1.0 - uViscosity;
  if (flow > 0.02) {
    float ext = max(max(uWidth, uLength) * 0.5, 1.0);
    float halo = (1.0 - smoothstep(0.94, 1.12, length(p) / ext)) * 0.22 * flow * uPressure;
    cov = max(cov, halo);
  }

  // 画布齿纹：薄颜料会被布纹打断，形成飞白（scumbling）
  float tooth = vnoise(px * 0.42) * 0.65 + vnoise(px * 1.73) * 0.35;
  float thinness = clamp(1.0 - uThickness * 1.5, 0.0, 1.0);
  float thinBreak = mix(1.0, 0.32 + 0.78 * tooth, thinness * 0.85);
  cov *= thinBreak;
  float covB = covBristle * thinBreak;   // 笔毛部分（不含晕环）

  vec4 srcAlbedo = texture(uAlbedo, vUV);
  vec4 srcSurf = texture(uSurf, vUV);

  float h0 = srcSurf.r;
  float wet0 = srcSurf.g;
  float rgh0 = srcSurf.b;
  float cure0 = srcSurf.a;
  float cov0 = srcAlbedo.a;

  float c = clamp(cov * uPressure, 0.0, 1.0);
  // ⚠ 只有**笔毛压到的地方**才具备"拖拽 / 压痕"的力学作用。
  //   晕环是颜料自己渗出去的一层薄膜，它没有笔毛的机械力 ——
  //   若让晕环也参与涂抹，笔就会在**自己够不到的地方**把旁边笔触的颜色吸过来，
  //   造成"两条笔触没相交却出现轻度混色"。
  float cB = clamp(covB * uPressure, 0.0, 1.0);

  // —————————— 刮除 / 位移（调色刀）——————————
  if (uScrape > 0.5) {
    float amt = c;
    float sc = clamp(uAmountScale * 2.5, 0.12, 1.0);
    float removed = amt * uThickness * uBumpScale * 1.7 * sc;
    float h = max(0.0, h0 - removed);
    // 被推开的颜料在刀口边缘堆成一道窄脊
    float edgeBand = smoothstep(0.5, 0.92, cov) * (1.0 - smoothstep(0.95, 1.2, cov));
    h += removed * edgeBand * 0.45;
    vec3 col = mix(srcAlbedo.rgb, uReveal, clamp(amt * 0.92, 0.0, 1.0));
    outAlbedo = vec4(col, cov0 * (1.0 - amt * 0.72));
    outSurf = vec4(h, wet0 * (1.0 - amt * 0.4), mix(rgh0, 0.62, amt), mix(cure0, 1.0, amt * 0.5));
    return;
  }

  // ════════════════════════════════════════════════════════════════
  //  —————————— 涂抹（Smear）：笔把画布上的湿颜料"揉"起来 ——————————
  //
  //  真实油画里，混色不是"算"出来的，而是笔毛把画布上已有的湿颜料
  //  沿运笔方向推挤、拖拽、搅动，两种颜料的颗粒在笔底下被揉在一起。
  //  这里用半拉格朗日方式实现：沿 -uMotion 逆流采样若干个上游点，
  //  在 **K/S 空间** 做加权平均 —— K/S 对颜料浓度是可加的，
  //  所以"K/S 加权平均"在物理上就等于把这些颜料颗粒揉成一团。
  // ════════════════════════════════════════════════════════════════

  vec2 motionUV = uMotion / uResolution;

  // 逆流采样：把笔痕上游一整段的湿颜料"捞"过来
  // ⚠ 权重必须是**颜料体积**（厚度），不能是常数 ——
  //   空白画布的 albedo 是 (0,0,0)，pigmentKS(黑) 高达 124，
  //   若按常数加权，裸露画布会被当成一大团黑色颜料，把所有混色都污染成脏灰。
  vec3 ksDrag = vec3(0.0);
  float volDrag = 0.0;   // 捞到的颜料体积
  float hDrag = 0.0;     // 上游的厚度（用于流平）
  float covDrag = 0.0;

  for (int k = 1; k <= SMEAR_TAPS; k++) {
    // 采样跨度取到 2.5 倍位移：笔毛是"一撮"而不是一条线，
    // 被带走的是笔痕上游一整条"尾巴"，来回扫几遍就能把两块颜色接上
    float f = float(k) / float(SMEAR_TAPS) * 2.5;
    vec2 suv = vUV - motionUV * f;
    vec4 upA = texture(uAlbedo, suv);
    vec4 upS = texture(uSurf, suv);
    // 体积 × 湿度：没有颜料、或颜料已经干了，就拖不动
    float w = (1.0 - 0.22 * f) * upS.r * upS.g;
    ksDrag += pigmentKS(upA.rgb) * w;
    volDrag += w;
    hDrag += upS.r * w;
    covDrag += upA.a * w;
  }
  vec3 dragCol = ksToReflectance(ksDrag / max(volDrag, 1e-5));
  float dragH = hDrag / max(volDrag, 1e-5);
  float dragCov = covDrag / max(volDrag, 1e-5);

  // 涂抹强度：湿、稀、压得重 → 拖得多；干、稠 → 拖不动
  // 新颜料本身很湿时，也会把下层稍微"溶"起来一点（真实油画里的 re-wetting）
  float wetEnv = max(wet0, uWetness * 0.55);
  float dragK = uDrag * uAmountScale * 2.0 * wetEnv
              * (0.30 + 0.95 * (1.0 - uViscosity))
              * (0.40 + 0.60 * uPressure);
  // 用 cB（笔毛覆盖）而不是 c（含晕环）：晕环不参与涂抹
  float smearAmt = clamp(cB * dragK, 0.0, 0.85);

  // ── 本地颜料 + 被拖来的颜料，按体积在 K/S 空间加权 ──
  float volLocal = h0 * mix(0.25, 0.90, wet0);  // 本地湿颜料容易被搅动，干颜料基本不动
  float volIn = volDrag * smearAmt;             // 实际被笔带过来的量
  float volUnder = volLocal + volIn;
  vec3 under = (volUnder > 1e-5)
    ? ksToReflectance((pigmentKS(srcAlbedo.rgb) * volLocal + pigmentKS(dragCol) * volIn) / volUnder)
    : srcAlbedo.rgb;
  // 被拖来的颜料会把笔痕推平，但只推平一部分 —— 全抹平就成了没有笔触的一滩色
  float underH = mix(h0, dragH, smearAmt * 0.42);

  // 颜料颗粒（granulation）：群青、赭石一类颜料会沉淀在布纹凹陷里
  float gran = vnoise(px * 0.16 + uSeed * 31.0) - 0.5;
  vec3 pigment = clamp(uColor * (1.0 + gran * 0.16 * uGrain * (1.0 - 0.5 * uViscosity)), 0.0, 4.0);

  // ── 沉积量：uLoad = 笔上含色量（0 = 干净的笔，只揉不添色） ──────────
  // uAmountScale 让"单位面积沉积量"与 stamp 采样步长无关（否则慢笔会比快笔厚好几倍）
  float dh = c * uAmountScale * uThickness * uBumpScale * mix(0.5, 1.0, uViscosity) * uLoad;
  dh *= 1.0 - smoothstep(uMaxHeight * 0.55, uMaxHeight, underH);   // 颜料堆到一定程度就挂不住了

  // ══ 笔毛压痕 ══
  // 笔是一把有形状的刮板：就算一笔颜料都不带，它压过湿颜料也会压出脊与沟。
  // 没有这一项，"含色量=0"的干净笔扫过之后画面会变成一滩没有笔触的平色。
  // 以 1.0 为中心 → 有加有减，厚度总量守恒（只是被推来推去，不是凭空生成）。
  //
  // ⚠ 但压痕必须门控在"有颜料可推"的前提下，否则会凭空造出高度：
  //   空白画布上 load=0 → 一点颜料都没有，却因为压痕产生了 h，
  //   上屏时把空白处的 albedo(0,0,0) 显示出来 → 画出一道黑笔触。
  //   物理上干净的笔划过空白画布应该什么都不留下。
  //   （调色刀的 reliefNorm 恒为 1.0，压痕项为 0，所以它天然没这个问题 —— 这也反证了成因）
  // gate = "这一处到底有没有留下痕迹的资格"。
  // 空白画布 + 含色量 0 → paintAmt=0 → gate=0：不留高度、不留湿气、不改粗糙度。
  // 有颜料时可推可压 → gate=1（含色量 0 也能把已有湿颜料揉出笔触）。
  float paintAmt = underH + dh;                            // 这一处有多少颜料可被推动
  float gate = clamp(paintAmt * 1.4, 0.0, 1.0);
  float imprint = cB * uThickness * uBumpScale * 0.70 * gate
                * (0.12 + 0.88 * clamp(wet0, 0.0, 1.0))    // 干颜料基本压不动
                * (0.45 + 0.55 * uPressure);
  float h = min(underH + dh + clamp(reliefNorm - 1.0, -0.8, 1.2) * imprint, uMaxHeight);
  h = max(h, 0.0);

  // ════════════════════════════════════════════════════════════════
  //  —————————— 体积加权 K/S 混色 ——————————
  //  混合后的颜色 = 各颜料吸收散射比按"颜料体积"加权平均。
  //   · aOld 被覆盖压制（不透明笔触盖住下层），但湿画湿时被搅起来的部分要加倍计入
  //   · aDep 本次真正落下的新颜料
  //  两个颜色叠在一起会自动得到"第三种颜色"，而不是谁盖住谁。
  // ════════════════════════════════════════════════════════════════
  // ── 遮盖 vs 混色，必须分开算 ──
  // KM 单常数模型里，暗色的 K/S 极大（蓝的红通道 K/S≈24），
  // 所以"按体积比例残留一点旧色"仍然会把钛白压成绿 —— 这不符合物理：
  // 钛白是靠**散射**遮盖的，不透明笔触应该真正盖住下层。
  //   cover     : 不透明笔触的遮盖（c 越高，旧颜料贡献越少，三次方衰减）
  //   wetBlend  : 湿画湿互溶。稀颜料溶得多，稠颜料溶得少 —— 但**不能归零**，
  //              否则中等粘度的笔就完全混不了色（这里是之前踩过的坑）
  //   glaze     : 薄颜料天然带罩染感（厚颜料盖住，薄颜料透出下层）
  float cover = pow(1.0 - clamp(c, 0.0, 1.0), 3.0);
  float wetBlend = wet0 * pow(1.0 - uViscosity * 0.85, 2.0) * 0.55;
  float glaze = (1.0 - clamp(uThickness, 0.0, 1.0)) * 0.22;
  float aOld = underH * (cover * 0.35 + wetBlend + glaze) * mix(1.0, 2.1, smearAmt);
  float aDep = dh;
  float aTot = aOld + aDep;
  // aTot→0 表示这一笔根本没碰到这里，原样保留
  vec3 col = (aTot > 1e-5)
    ? ksToReflectance((pigmentKS(under) * aOld + pigmentKS(pigment) * aDep) / aTot)
    : srcAlbedo.rgb;
  col = clamp(col, 0.0, 1.0);

  // 通道更新：被涂抹时覆盖度也会跟着被推开
  float covNew = max(cov0 + c * uLoad * (1.0 - cov0) * 0.9, mix(cov0, dragCov, smearAmt));
  // 新湿度只由**真正落下的颜料**带来：含色量 0 的干净笔不该把空白画布弄湿
  //（湿表面在上屏时会被压暗，那正是"干净笔画出黑道"的最后一点残留）
  float wetNew = max(srcSurf.g * (1.0 - c * 0.1), uWetness * clamp(dh * 4.0, 0.0, 1.0));
  float rghNew = mix(0.12, 0.44, 1.0 - uWetness);         // 湿 = 镜面感，干 = 哑光
  outAlbedo = vec4(col, clamp(covNew, 0.0, 1.0));
  outSurf = vec4(h, wetNew, mix(rgh0, rghNew, c * gate), mix(cure0, 0.0, c * gate * uLoad));
}
`;
