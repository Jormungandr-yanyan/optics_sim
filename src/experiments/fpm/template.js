/**
 * 傅里叶叠层显微 (FPM / tcFPM) 声明式浮动 UI 模板
 * 严格遵守 AGENTS.md 契约：
 * - 包含 #exp-switcher-slot 供宿主挂载实验切换器
 * - 不重复声明全局顶栏/照明/3D层开关/窗口按钮
 * - 零内联 onclick/onchange/oninput，统一使用 data-* 事件委托
 */
import { FPM_SAMPLES } from './engine.js';

export function buildFpmMarkup() {
    const sampleButtons = FPM_SAMPLES.map((s, idx) => `
        <button data-sample="${s.id}" class="sample-btn ios-tile ${idx === 0 ? 'is-active-green' : ''} text-center py-2 px-1 text-[11.5px] font-medium">${s.label}</button>
    `).join('');

    return `
        <!-- 左上角：iOS 灵动状态胶囊 -->
        <header class="fixed top-4 left-4 z-30 flex items-center gap-2 max-w-[calc(100vw-32px)] pointer-events-none">
            <div class="ios-pill px-3.5 h-10 flex items-center gap-2.5 pointer-events-auto max-w-full overflow-hidden">
                <div class="w-6 h-6 rounded-[7px] bg-gradient-to-b from-white/20 to-white/5 border border-white/20 flex items-center justify-center shrink-0">
                    <svg class="w-3.5 h-3.5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
                        <circle cx="12" cy="12" r="8.5" stroke-dasharray="3 2" opacity="0.65"/>
                        <circle cx="12" cy="12" r="3.6" />
                        <circle cx="15.2" cy="9.2" r="2.2" opacity="0.85"/>
                        <circle cx="8.8" cy="14.8" r="2.2" opacity="0.85"/>
                    </svg>
                </div>
                <div id="exp-switcher-slot" class="flex items-center">
                    <h1 class="text-[13px] font-semibold tracking-tight text-white whitespace-nowrap">叠层显微</h1>
                </div>
                <span class="ios-bar-sep"></span>
                <div class="flex items-center gap-2 text-[11.5px] font-mono-num text-white/80 whitespace-nowrap overflow-hidden">
                    <span class="flex items-center gap-1.5">
                        <span id="hud-led-dot" class="w-2 h-2 rounded-full bg-[#ff453a] shadow-[0_0_8px_#ff453a] shrink-0"></span>
                        <span id="hud-wavelength" class="text-white font-medium">633 nm</span>
                    </span>
                    <span class="text-white/25 hidden xl:inline">·</span>
                    <span id="hud-obj-spec" class="text-white/80 hidden xl:inline">4× ∞ · f_TL 180mm</span>
                    <span class="text-white/25 hidden 2xl:inline">·</span>
                    <span id="hud-syn-na" class="text-[#64d2ff] font-medium hidden 2xl:inline">NA_syn 0.40</span>
                </div>
            </div>
        </header>

        <!-- 浮动窗口 1：四联 FPM 采集与叠层重建观测窗 -->
        <section id="win-planes" class="ios-window fpm-planes-win" aria-label="FPM 采集与叠层重建">
            <div class="ios-win-header" data-drag-handle="win-planes">
                <div class="ios-win-title">
                    <svg class="ios-win-grip" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="5" r="1.1"/><circle cx="11" cy="5" r="1.1"/><circle cx="5" cy="11" r="1.1"/><circle cx="11" cy="11" r="1.1"/></svg>
                    <span>FPM 采集与两步校准重建</span>
                    <span id="status-phase-pill" class="px-2 py-0.5 rounded-full text-[10px] font-medium bg-white/10 text-white/75">初始低分态</span>
                </div>
                <div class="flex items-center gap-1.5" data-no-drag>
                    <button data-expand-win="win-planes" class="ios-icon-btn" title="放大 / 还原">
                        <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>
                    </button>
                    <button data-collapse-win="win-planes" class="ios-icon-btn" title="收起 / 展开">
                        <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M5 12h14"/></svg>
                    </button>
                    <button data-close-win="win-planes" class="ios-icon-btn" title="关闭">
                        <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M6 6l12 12M18 6L6 18"/></svg>
                    </button>
                </div>
            </div>

            <div class="ios-win-body flex flex-col gap-2.5">
                <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                    <!-- 1. 原始低分单帧 -->
                    <div class="flex flex-col min-w-0">
                        <div class="flex items-center justify-between mb-1.5 px-0.5">
                            <span class="flex items-center gap-1.5 text-[11.5px] font-medium text-white/90 truncate">
                                <span class="w-1.5 h-1.5 rounded-full bg-[#30d158] shrink-0"></span>
                                原始低分
                            </span>
                            <span id="lr-mode-badge" class="text-[10px] font-mono-num px-1.5 rounded bg-[#64d2ff]/20 text-[#64d2ff]">明场 BF</span>
                        </div>
                        <div class="plane-frame">
                            <canvas id="canvas-lr" width="128" height="128" class="w-full h-full plane-canvas"></canvas>
                            <div id="lr-led-overlay" class="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/65 backdrop-blur-md text-[9.5px] font-mono-num text-white/80 pointer-events-none">(0, 0)</div>
                        </div>
                        <p id="lr-caption" class="mt-1.5 text-[10.5px] font-mono-num text-white/50 truncate">NA_i 0.000 · 64² px</p>
                    </div>

                    <!-- 2. 合成 k 空间频谱 / LED 位置校准图 -->
                    <div class="flex flex-col min-w-0">
                        <div class="flex items-center justify-between mb-1.5 px-0.5 gap-1">
                            <span class="flex items-center gap-1.5 text-[11.5px] font-medium text-white/90 truncate">
                                <span class="w-1.5 h-1.5 rounded-full bg-[#ff9f0a] shrink-0"></span>
                                <span id="spec-panel-title">合成频谱</span>
                            </span>
                            <span id="overlap-badge" class="text-[10px] font-mono-num text-[#30d158] shrink-0">重叠 69%</span>
                        </div>
                        <div class="plane-frame">
                            <canvas id="canvas-spectrum" width="128" height="128" class="w-full h-full plane-canvas"></canvas>
                            <button id="btn-spec-mode" data-action="cycle-spec" class="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-black/68 hover:bg-black/88 backdrop-blur-md text-[9.5px] text-[#ff9f0a] border border-[#ff9f0a]/45 transition cursor-pointer" title="切换：合成 k 空间频谱 / LED 位置校准分布图 (Fig. 3b)">频谱</button>
                        </div>
                        <p id="spec-caption" class="mt-1.5 text-[10.5px] font-mono-num text-white/50 truncate">1/49 孔径合成</p>
                    </div>

                    <!-- 3. 高分重建振幅 -->
                    <div class="flex flex-col min-w-0">
                        <div class="flex items-center justify-between mb-1.5 px-0.5 gap-1">
                            <span class="flex items-center gap-1.5 text-[11.5px] font-medium text-white/90 truncate">
                                <span class="w-1.5 h-1.5 rounded-full bg-[#0a84ff] shrink-0"></span>
                                重建振幅
                            </span>
                            <span id="amp-rmse-badge" class="text-[10px] font-mono-num text-[#64d2ff] shrink-0">低分初值</span>
                        </div>
                        <div class="plane-frame">
                            <canvas id="canvas-amp" width="128" height="128" class="w-full h-full plane-canvas touch-none"></canvas>
                            <button id="btn-amp-mode" data-action="cycle-amp" class="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-black/68 hover:bg-black/88 backdrop-blur-md text-[9.5px] text-[#64d2ff] border border-[#64d2ff]/40 transition cursor-pointer" title="切换：重建 / 分屏对比 / 真值">重建</button>
                        </div>
                        <p id="amp-caption" class="mt-1.5 text-[10.5px] text-white/50 truncate">USAF 1951 分辨率靶</p>
                    </div>

                    <!-- 4. 定量相位 / 瞳像差 -->
                    <div class="flex flex-col min-w-0">
                        <div class="flex items-center justify-between mb-1.5 px-0.5 gap-1">
                            <span class="flex items-center gap-1.5 text-[11.5px] font-medium text-white/90 truncate">
                                <span class="w-1.5 h-1.5 rounded-full bg-[#bf5af2] shrink-0"></span>
                                <span id="phase-panel-title">定量相位</span>
                            </span>
                            <span id="phase-rmse-badge" class="text-[10px] font-mono-num text-[#bf5af2] shrink-0">待恢复</span>
                        </div>
                        <div class="plane-frame">
                            <canvas id="canvas-phase" width="128" height="128" class="w-full h-full plane-canvas"></canvas>
                            <button id="btn-phase-mode" data-action="cycle-phase" class="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded-md bg-black/68 hover:bg-black/88 backdrop-blur-md text-[9.5px] text-[#bf5af2] border border-[#bf5af2]/45 transition cursor-pointer" title="切换：定量相位 / 相位真值 / 瞳函数像差">相位</button>
                        </div>
                        <p id="phase-caption" class="mt-1.5 text-[10.5px] font-mono-num text-white/50 truncate">φ ∈ [-π, π] rad</p>
                    </div>
                </div>

                <!-- 底部收敛曲线、相关系数 CC 与 LED 位置校准指标条 -->
                <div class="ios-group px-3 py-2 flex items-center justify-between gap-2.5 flex-wrap">
                    <div class="flex items-center gap-2.5 text-[11px] font-mono-num">
                        <div class="flex flex-col">
                            <span class="text-[9.5px] text-white/40">迭代轮次</span>
                            <span id="metric-iter" class="text-white font-semibold">0 / 80</span>
                        </div>
                        <span class="ios-bar-sep"></span>
                        <div class="flex flex-col">
                            <span class="text-[9.5px] text-white/40">极限分辨</span>
                            <span id="metric-res" class="text-[#30d158] font-medium">3.16 → 0.80 μm</span>
                        </div>
                        <span class="ios-bar-sep hidden sm:block"></span>
                        <div class="hidden sm:flex flex-col">
                            <span class="text-[9.5px] text-white/40">相关系数 CC</span>
                            <span id="metric-cc" class="text-[#64d2ff] font-medium">--</span>
                        </div>
                        <span class="ios-bar-sep hidden md:block"></span>
                        <div class="hidden md:flex flex-col">
                            <span class="text-[9.5px] text-white/40">LED 位置误差</span>
                            <span id="metric-pos-err" class="text-[#ff9f0a] font-medium">2.04 mm</span>
                        </div>
                    </div>
                    <div class="flex items-center gap-2 ml-auto">
                        <span id="metric-loss" class="text-[10px] font-mono-num text-white/55 hidden xl:inline">RMSE --</span>
                        <canvas id="canvas-loss" width="118" height="26" class="rounded-md bg-black/45 border border-white/10"></canvas>
                    </div>
                </div>
            </div>
        </section>

        <!-- 浮动窗口 2：控制台（实验 / 校准 / 光路） -->
        <aside id="win-controls" class="ios-window" aria-label="控制台">
            <div class="ios-win-header" data-drag-handle="win-controls">
                <div class="ios-win-title">
                    <svg class="ios-win-grip" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="5" r="1.1"/><circle cx="11" cy="5" r="1.1"/><circle cx="5" cy="11" r="1.1"/><circle cx="11" cy="11" r="1.1"/></svg>
                    <span>控制台</span>
                </div>
                <div class="flex items-center gap-1.5" data-no-drag>
                    <button data-collapse-win="win-controls" class="ios-icon-btn" title="收起 / 展开">
                        <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M5 12h14"/></svg>
                    </button>
                    <button data-close-win="win-controls" class="ios-icon-btn" title="关闭">
                        <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M6 6l12 12M18 6L6 18"/></svg>
                    </button>
                </div>
            </div>

            <div class="ios-win-body flex flex-col gap-3">
                <div class="ios-segmented" role="tablist" aria-label="控制分页">
                    <button data-tab="experiment" role="tab" class="ios-seg-btn is-active">实验</button>
                    <button data-tab="calib" role="tab" class="ios-seg-btn">校准</button>
                    <button data-tab="optics" role="tab" class="ios-seg-btn">光路</button>
                </div>

                <!-- 分页 1：核心 FPM 采图与叠层重建 -->
                <div id="tab-experiment" class="flex flex-col gap-3">
                    <div>
                        <div class="flex items-center justify-between px-1 pb-1.5">
                            <span class="text-[11px] font-medium text-white/45">复振幅样本</span>
                            <label class="cursor-pointer text-[11.5px] font-medium text-[#0a84ff] hover:text-[#409cff] transition">
                                上传
                                <input id="input-upload" type="file" accept="image/*" class="hidden" />
                            </label>
                        </div>
                        <div class="grid grid-cols-3 gap-1.5">${sampleButtons}</div>
                    </div>

                    <div>
                        <div class="flex items-center justify-between px-1 pb-1.5">
                            <span class="text-[11px] font-medium text-white/45">可编程 LED 阵列 (点击点亮)</span>
                            <span id="led-bf-count" class="text-[10.5px] font-mono-num text-white/55">BF 9 · DF 40</span>
                        </div>
                        <div class="fpm-led-board">
                            <div id="led-matrix-grid" class="fpm-led-grid"></div>
                        </div>
                    </div>

                    <div class="flex flex-col gap-2">
                        <button id="btn-run-fpm" data-action="toggle-run" class="fpm-cta-primary">
                            <svg id="icon-run-fpm" class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                            <span id="text-run-fpm">扫描采集并叠层重建</span>
                        </button>
                        <div class="grid grid-cols-3 gap-1.5">
                            <button data-action="step-iter" class="fpm-sub-btn" title="手动执行 1 轮迭代">单步 +1</button>
                            <button data-action="instant-rec" class="fpm-sub-btn text-[#64d2ff]" title="直接完成全部迭代">极速重建</button>
                            <button data-action="clear-rec" class="fpm-sub-btn" title="回到初始低分态">清空重建</button>
                        </div>
                    </div>

                    <div>
                        <div class="ios-section-label">叠层相位恢复算法</div>
                        <select id="algo-type" class="ios-select">
                            <option value="rpie" selected>rPIE · 正则化叠层 (推荐)</option>
                            <option value="epie">ePIE · 扩展叠层</option>
                            <option value="gs">GS · 交替投影</option>
                        </select>
                    </div>

                    <div class="ios-group">
                        <div class="ios-group-pad flex flex-col gap-2">
                            <div class="flex justify-between text-[12px]">
                                <span class="text-white/80">最大迭代轮次</span>
                                <span id="val-iters" class="font-mono-num text-[#0a84ff] font-medium">80 次</span>
                            </div>
                            <input id="slider-iters" type="range" min="10" max="200" step="5" value="80" style="--slider-accent: #0a84ff;" class="ios-slider" />
                        </div>
                        <label class="ios-row cursor-pointer border-t border-white/10">
                            <span>瞳函数像差校正 (ePIE)</span>
                            <span class="ios-switch">
                                <input id="chk-pupil-rec" data-param-flag="recoverPupil" type="checkbox" checked />
                                <span class="ios-switch-track"></span>
                            </span>
                        </label>
                    </div>
                </div>

                <!-- 分页 2：Wei et al. (2021) 两步 LED 位置校准 (tcFPM) -->
                <div id="tab-calib" class="hidden flex-col gap-3">
                    <div>
                        <div class="ios-section-label">LED 位置校准算法 (Wei 2021)</div>
                        <div class="grid grid-cols-3 gap-1.5">
                            <button data-calib="none" class="calib-mode-btn ios-tile text-center py-2">
                                <div class="text-[11.5px] font-semibold">传统 FPM</div>
                                <div class="text-[9.5px] text-white/45">关闭校正</div>
                            </button>
                            <button data-calib="global" class="calib-mode-btn ios-tile text-center py-2">
                                <div class="text-[11.5px] font-semibold">仅全局</div>
                                <div class="text-[9.5px] text-white/45">Step 1</div>
                            </button>
                            <button data-calib="tcfpm" class="calib-mode-btn ios-tile is-active text-center py-2">
                                <div class="text-[11.5px] font-semibold">两步 tcFPM</div>
                                <div class="text-[9.5px] text-white/45">全局+逐珠</div>
                            </button>
                        </div>
                    </div>

                    <div class="grid grid-cols-2 gap-1.5">
                        <button data-action="preset-paper-err" class="fpm-sub-btn text-[#ff9f0a]">注入典型偏差</button>
                        <button data-action="preset-zero-err" class="fpm-sub-btn text-[#30d158]">理想对准归零</button>
                    </div>

                    <div class="ios-group ios-group-pad flex flex-col gap-2.5">
                        <div class="flex flex-col gap-1">
                            <div class="flex justify-between text-[11.5px]">
                                <span class="text-white/80">全局平移 ΔX</span>
                                <span id="val-ox" class="font-mono-num text-[#ff9f0a] font-medium">+1.5 mm</span>
                            </div>
                            <input id="slider-ox" type="range" min="-3.5" max="3.5" step="0.1" value="1.5" style="--slider-accent: #ff9f0a;" class="ios-slider" />
                        </div>
                        <div class="flex flex-col gap-1">
                            <div class="flex justify-between text-[11.5px]">
                                <span class="text-white/80">全局平移 ΔY</span>
                                <span id="val-oy" class="font-mono-num text-[#ff9f0a] font-medium">-1.2 mm</span>
                            </div>
                            <input id="slider-oy" type="range" min="-3.5" max="3.5" step="0.1" value="-1.2" style="--slider-accent: #ff9f0a;" class="ios-slider" />
                        </div>
                        <div class="flex flex-col gap-1">
                            <div class="flex justify-between text-[11.5px]">
                                <span class="text-white/80">全局旋转 Δθ</span>
                                <span id="val-otheta" class="font-mono-num text-[#ff9f0a] font-medium">+3.0°</span>
                            </div>
                            <input id="slider-otheta" type="range" min="-8.0" max="8.0" step="0.5" value="3.0" style="--slider-accent: #ff9f0a;" class="ios-slider" />
                        </div>
                        <div class="flex flex-col gap-1">
                            <div class="flex justify-between text-[11.5px]">
                                <span class="text-white/80">单珠焊偏 σ_LED</span>
                                <span id="val-jitter" class="font-mono-num text-[#ff453a] font-medium">±0.5 mm</span>
                            </div>
                            <input id="slider-jitter" type="range" min="0.0" max="1.2" step="0.1" value="0.5" style="--slider-accent: #ff453a;" class="ios-slider" />
                        </div>
                    </div>

                    <div class="ios-group ios-group-pad flex flex-col gap-1.5 text-[11px] font-mono-num">
                        <div class="flex justify-between">
                            <span class="text-white/50">Step 1 估计位姿</span>
                            <span id="calib-global-est" class="text-[#64d2ff]">0.00, 0.00 mm · 0.0°</span>
                        </div>
                        <div class="flex justify-between">
                            <span class="text-white/50">平均位置误差</span>
                            <span id="calib-pos-err" class="text-[#30d158]">2.04 → 2.04 mm</span>
                        </div>
                        <div class="flex justify-between">
                            <span class="text-white/50">强度 / 相位 CC</span>
                            <span id="calib-cc-val" class="text-white/85">--</span>
                        </div>
                    </div>
                </div>

                <!-- 分页 3：经典无限远光路硬件与物理像差配置 -->
                <div id="tab-optics" class="hidden flex-col gap-3">
                    <div>
                        <div class="ios-section-label">照明波长 λ</div>
                        <div class="grid grid-cols-4 gap-1.5">
                            <button data-wl="red" class="wl-btn is-active"><span class="w-1.5 h-1.5 rounded-full bg-[#ff453a]"></span>633</button>
                            <button data-wl="green" class="wl-btn"><span class="w-1.5 h-1.5 rounded-full bg-[#30d158]"></span>532</button>
                            <button data-wl="blue" class="wl-btn"><span class="w-1.5 h-1.5 rounded-full bg-[#0a84ff]"></span>450</button>
                            <button data-wl="gray" class="wl-btn"><span class="w-1.5 h-1.5 rounded-full bg-white/80"></span>灰度</button>
                        </div>
                    </div>

                    <div>
                        <div class="ios-section-label">方形 LED 阵列规模</div>
                        <div class="grid grid-cols-3 gap-1.5">
                            <button data-layout="grid5" class="layout-btn ios-tile text-center py-2">
                                <div class="text-[11.5px] font-semibold">5×5</div>
                                <div class="text-[9.5px] text-white/45 font-mono-num">25 颗</div>
                            </button>
                            <button data-layout="grid7" class="layout-btn ios-tile is-active text-center py-2">
                                <div class="text-[11.5px] font-semibold">7×7</div>
                                <div class="text-[9.5px] text-white/45 font-mono-num">49 颗</div>
                            </button>
                            <button data-layout="grid9" class="layout-btn ios-tile text-center py-2">
                                <div class="text-[11.5px] font-semibold">9×9</div>
                                <div class="text-[9.5px] text-white/45 font-mono-num">81 颗</div>
                            </button>
                        </div>
                    </div>

                    <div>
                        <div class="ios-section-label">无限远物镜 + 匹配筒镜</div>
                        <div class="grid grid-cols-3 gap-1.5">
                            <button data-obj="2x" class="obj-spec-btn ios-tile text-center py-2">
                                <div class="text-[11.5px] font-semibold">2× / 0.06</div>
                                <div class="text-[9.5px] text-white/45 font-mono-num">f_TL 180</div>
                            </button>
                            <button data-obj="4x" class="obj-spec-btn ios-tile is-active text-center py-2">
                                <div class="text-[11.5px] font-semibold">4× / 0.10</div>
                                <div class="text-[9.5px] text-white/45 font-mono-num">f_TL 180</div>
                            </button>
                            <button data-obj="10x" class="obj-spec-btn ios-tile text-center py-2">
                                <div class="text-[11.5px] font-semibold">10× / 0.30</div>
                                <div class="text-[9.5px] text-white/45 font-mono-num">f_TL 200</div>
                            </button>
                        </div>
                        <div id="optics-pairing-badge" class="mt-1.5 px-2.5 py-1.5 rounded-lg bg-white/5 border border-white/8 text-[10.5px] font-mono-num text-[#64d2ff] text-center">
                            M = 180 / 45 = 4.0× · Olympus UIS2 (∞)
                        </div>
                    </div>

                    <div class="ios-group ios-group-pad flex flex-col gap-3">
                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between text-[12px]">
                                <span id="label-pitch" class="text-white/80">LED 间距 p</span>
                                <span id="val-pitch" class="font-mono-num text-[#64d2ff] font-medium">4.0 mm</span>
                            </div>
                            <input id="slider-pitch" type="range" min="2.0" max="7.0" step="0.5" value="4.0" style="--slider-accent: #64d2ff;" class="ios-slider" />
                        </div>
                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between text-[12px]">
                                <span class="text-white/80">阵列到样本高度 h</span>
                                <span id="val-height" class="font-mono-num text-[#64d2ff] font-medium">55 mm</span>
                            </div>
                            <input id="slider-height" type="range" min="25" max="100" step="1" value="55" style="--slider-accent: #64d2ff;" class="ios-slider" />
                        </div>
                    </div>

                    <div class="ios-group ios-group-pad flex flex-col gap-3">
                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between text-[12px]">
                                <span class="text-white/80">样本离焦量 Δz</span>
                                <span id="val-defocus" class="font-mono-num text-[#bf5af2] font-medium">0 μm</span>
                            </div>
                            <input id="slider-defocus" type="range" min="-60" max="60" step="5" value="0" style="--slider-accent: #bf5af2;" class="ios-slider" />
                        </div>
                        <div class="flex flex-col gap-1.5">
                            <div class="flex justify-between text-[12px]">
                                <span class="text-white/80">CMOS 散粒/读出噪声</span>
                                <span id="val-noise" class="font-mono-num text-[#ff9f0a] font-medium">0.5%</span>
                            </div>
                            <input id="slider-noise" type="range" min="0" max="6" step="0.5" value="0.5" style="--slider-accent: #ff9f0a;" class="ios-slider" />
                        </div>
                    </div>
                </div>
            </div>
        </aside>

        <!-- 右下角：相机视角胶囊坞 -->
        <div id="camera-dock" class="ios-pill px-1.5 h-10 flex items-center gap-0.5">
            <button data-cam="iso" class="cam-btn ios-bar-btn is-active">等轴测</button>
            <button data-cam="led" class="cam-btn ios-bar-btn">LED</button>
            <button data-cam="objective" class="cam-btn ios-bar-btn">物镜</button>
            <button data-cam="side" class="cam-btn ios-bar-btn">侧视</button>
            <button data-cam="top" class="cam-btn ios-bar-btn">俯视</button>
        </div>

        <!-- 浮动窗口 3：物理原理（非模态） -->
        <section id="win-theory" class="ios-window is-hidden" aria-label="FPM 物理原理">
            <div class="ios-win-header" data-drag-handle="win-theory">
                <div class="ios-win-title">
                    <svg class="ios-win-grip" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="5" r="1.1"/><circle cx="11" cy="5" r="1.1"/><circle cx="5" cy="11" r="1.1"/><circle cx="11" cy="11" r="1.1"/></svg>
                    <span>物理原理 · 经典 FPM &amp; tcFPM</span>
                </div>
                <div class="flex items-center gap-1.5" data-no-drag>
                    <button data-collapse-win="win-theory" class="ios-icon-btn" title="收起 / 展开"><svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M5 12h14"/></svg></button>
                    <button data-close-win="win-theory" class="ios-icon-btn" title="关闭"><svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
                </div>
            </div>
            <div class="ios-win-body space-y-2.5 text-[12.5px] text-white/75 leading-relaxed">
                <div class="ios-group ios-group-pad">
                    <div class="text-white font-medium mb-1">1. 经典无限远显微光路 (∞)</div>
                    样本置于无限远物镜前焦面，出射光在物镜与匹配筒镜间形成平行准直光段，筒镜将其聚焦于后焦面 <span class="font-mono-num text-[#64d2ff]">f_TL</span> 处的 CMOS，系统倍率满足 <span class="font-mono-num text-[#64d2ff]">M = f_TL / f_obj</span>（Olympus UIS2 配 <span class="font-mono-num">180mm</span>，Nikon CFI60 配 <span class="font-mono-num">200mm</span>）。
                </div>
                <div class="ios-group ios-group-pad">
                    <div class="text-white font-medium mb-1">2. 方形可编程 LED 阵列与合成孔径</div>
                    底部方形可编程 LED 矩阵 (<span class="font-mono-num text-white">5×5 / 7×7 / 9×9</span>) 逐颗倾斜照明将样本频谱平移至低 NA 物镜光瞳内，合成等效数值孔径 <span class="font-mono-num text-[#64d2ff]">NA_syn = NA_obj + NA_illu</span>，突破空间带宽积瓶颈。
                </div>
                <div class="ios-group ios-group-pad">
                    <div class="text-white font-medium mb-1">3. 两步 LED 位置校准 (tcFPM, Wei et al., JBO 2021)</div>
                    针对全局安装偏移 <span class="font-mono-num text-[#ff9f0a]">(ΔX, ΔY, Δθ)</span> 与单珠焊接误差 <span class="font-mono-num text-[#ff453a]">(Δx_j, Δy_j)</span>：<b>Step 1</b> 在内环子集 <span class="font-mono-num">S₁</span> 上最小化 <span class="font-mono-num">E₁</span> 粗校全局位姿；<b>Step 2</b> 在全阵列 <span class="font-mono-num">S₂</span> 上联合 rPIE 更新物谱/光瞳并逐珠精校至亚毫米级精度。
                </div>
                <div class="ios-group ios-group-pad">
                    <div class="text-white font-medium mb-1">4. 叠层相位恢复与数字重聚焦</div>
                    依托相邻子孔径 ≥ 60% 频谱重叠，rPIE/ePIE 在空域替换实测振幅、频域迭代恢复高分复振幅与物镜复光瞳 <span class="font-mono-num">P(k)</span>，无参考光即可获得定量相位并补偿样本离焦 <span class="font-mono-num">Δz</span>。
                </div>
            </div>
        </section>

        <!-- 浮动窗口 4：标准件清单 BOM（非模态） -->
        <section id="win-bom" class="ios-window is-hidden" aria-label="标准光机件清单">
            <div class="ios-win-header" data-drag-handle="win-bom">
                <div class="ios-win-title">
                    <svg class="ios-win-grip" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="5" r="1.1"/><circle cx="11" cy="5" r="1.1"/><circle cx="5" cy="11" r="1.1"/><circle cx="11" cy="11" r="1.1"/></svg>
                    <span>标准件清单 (BOM)</span>
                </div>
                <div class="flex items-center gap-1.5" data-no-drag>
                    <button data-collapse-win="win-bom" class="ios-icon-btn" title="收起 / 展开"><svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M5 12h14"/></svg></button>
                    <button data-close-win="win-bom" class="ios-icon-btn" title="关闭"><svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
                </div>
            </div>
            <div class="ios-win-body">
                <div class="ios-group overflow-x-auto">
                    <table class="w-full text-left text-[11.5px] border-collapse">
                        <thead>
                            <tr class="border-b border-white/10 text-white/45">
                                <th class="py-2 px-2.5 font-medium whitespace-nowrap">单元</th>
                                <th class="py-2 px-2.5 font-medium whitespace-nowrap">型号</th>
                                <th class="py-2 px-2.5 font-medium">真实尺寸规格</th>
                                <th class="py-2 px-2.5 text-right font-medium whitespace-nowrap">定位</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-white/8">
                            <tr class="hover:bg-white/5 transition">
                                <td class="py-2 px-2.5 font-medium text-white whitespace-nowrap">隔振平台</td>
                                <td class="py-2 px-2.5 font-mono-num text-[#64d2ff] whitespace-nowrap">ISO-6 Table</td>
                                <td class="py-2 px-2.5 text-white/60">1500×600×110mm M6×25 蜂窝平台</td>
                                <td class="py-2 px-2.5 text-right"><button data-focus="table" class="px-2.5 py-0.5 rounded-full bg-[#0a84ff]/20 hover:bg-[#0a84ff] text-[#64d2ff] hover:text-white text-[11px] font-medium transition cursor-pointer">聚焦</button></td>
                            </tr>
                            <tr class="hover:bg-white/5 transition">
                                <td class="py-2 px-2.5 font-medium text-white whitespace-nowrap">立式机架</td>
                                <td class="py-2 px-2.5 font-mono-num text-[#64d2ff] whitespace-nowrap">Thorlabs XT66-750 + LCP33/M</td>
                                <td class="py-2 px-2.5 text-white/60">66×66×580mm 立柱导轨 + 60mm 四杆精密笼式光路</td>
                                <td class="py-2 px-2.5 text-right"><button data-focus="column" class="px-2.5 py-0.5 rounded-full bg-[#0a84ff]/20 hover:bg-[#0a84ff] text-[#64d2ff] hover:text-white text-[11px] font-medium transition cursor-pointer">聚焦</button></td>
                            </tr>
                            <tr class="hover:bg-white/5 transition">
                                <td class="py-2 px-2.5 font-medium text-[#30d158] whitespace-nowrap">LED 阵列</td>
                                <td id="bom-led-model" class="py-2 px-2.5 font-mono-num text-[#64d2ff] whitespace-nowrap">FPM-LED-7×7 (SMD5050)</td>
                                <td id="bom-led-desc" class="py-2 px-2.5 text-white/60">7×7 方形可编程 RGB SMD LED 阵列 (p=4.0mm · h=55mm)</td>
                                <td class="py-2 px-2.5 text-right"><button data-focus="led" class="px-2.5 py-0.5 rounded-full bg-[#0a84ff]/20 hover:bg-[#0a84ff] text-[#64d2ff] hover:text-white text-[11px] font-medium transition cursor-pointer">聚焦</button></td>
                            </tr>
                            <tr class="hover:bg-white/5 transition">
                                <td class="py-2 px-2.5 font-medium text-[#ff9f0a] whitespace-nowrap">载物台</td>
                                <td class="py-2 px-2.5 font-mono-num text-[#64d2ff] whitespace-nowrap">Thorlabs XYFM1/M</td>
                                <td class="py-2 px-2.5 text-white/60">96×96mm 双向测微 XY 载物台 + 75×25mm 载玻片夹</td>
                                <td class="py-2 px-2.5 text-right"><button data-focus="sample" class="px-2.5 py-0.5 rounded-full bg-[#0a84ff]/20 hover:bg-[#0a84ff] text-[#64d2ff] hover:text-white text-[11px] font-medium transition cursor-pointer">聚焦</button></td>
                            </tr>
                            <tr class="hover:bg-white/5 transition">
                                <td class="py-2 px-2.5 font-medium text-[#64d2ff] whitespace-nowrap">无限远物镜</td>
                                <td id="bom-obj-model" class="py-2 px-2.5 font-mono-num text-[#64d2ff] whitespace-nowrap">Thorlabs RMS4X / Olympus Plan 4× (∞)</td>
                                <td id="bom-obj-desc" class="py-2 px-2.5 text-white/60">4× / NA 0.10 无限远平场消色差物镜 (f_obj=45mm · WD 18.5mm)</td>
                                <td class="py-2 px-2.5 text-right"><button data-focus="objective" class="px-2.5 py-0.5 rounded-full bg-[#0a84ff]/20 hover:bg-[#0a84ff] text-[#64d2ff] hover:text-white text-[11px] font-medium transition cursor-pointer">聚焦</button></td>
                            </tr>
                            <tr class="hover:bg-white/5 transition">
                                <td class="py-2 px-2.5 font-medium text-[#64d2ff] whitespace-nowrap">匹配筒镜</td>
                                <td id="bom-tube-model" class="py-2 px-2.5 font-mono-num text-[#64d2ff] whitespace-nowrap">Thorlabs TTL180-A · f=180mm</td>
                                <td id="bom-tube-desc" class="py-2 px-2.5 text-white/60">Olympus UIS2 匹配无限远筒镜 (f=180mm · CA Ø30mm · 60mm 笼式)</td>
                                <td class="py-2 px-2.5 text-right"><button data-focus="tubelens" class="px-2.5 py-0.5 rounded-full bg-[#0a84ff]/20 hover:bg-[#0a84ff] text-[#64d2ff] hover:text-white text-[11px] font-medium transition cursor-pointer">聚焦</button></td>
                            </tr>
                            <tr class="hover:bg-white/5 transition">
                                <td class="py-2 px-2.5 font-medium text-[#bf5af2] whitespace-nowrap">工业相机</td>
                                <td class="py-2 px-2.5 font-mono-num text-[#64d2ff] whitespace-nowrap">FLIR BFS-U3-50S5M (IMX264)</td>
                                <td class="py-2 px-2.5 text-white/60">C-Mount CMOS (Sony IMX264 · 3.45μm · 位于筒镜后焦面 f_TL)</td>
                                <td class="py-2 px-2.5 text-right"><button data-focus="cmos" class="px-2.5 py-0.5 rounded-full bg-[#0a84ff]/20 hover:bg-[#0a84ff] text-[#64d2ff] hover:text-white text-[11px] font-medium transition cursor-pointer">聚焦</button></td>
                            </tr>
                            <tr class="hover:bg-white/5 transition">
                                <td class="py-2 px-2.5 font-medium text-white/80 whitespace-nowrap">同步控制器</td>
                                <td class="py-2 px-2.5 font-mono-num text-[#64d2ff] whitespace-nowrap">Arduino Mega 2560 / STM32</td>
                                <td class="py-2 px-2.5 text-white/60">120×44×86mm LED 恒流驱动 + CMOS 硬件外触发盒</td>
                                <td class="py-2 px-2.5 text-right"><button data-focus="controller" class="px-2.5 py-0.5 rounded-full bg-[#0a84ff]/20 hover:bg-[#0a84ff] text-[#64d2ff] hover:text-white text-[11px] font-medium transition cursor-pointer">聚焦</button></td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>
        </section>
    `;
}
