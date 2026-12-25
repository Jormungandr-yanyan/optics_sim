/**
 * 深模块：傅里叶叠层显微 (FPM / tcFPM) 纯物理与两步 LED 位置校准计算引擎
 * 严格遵循平台铁律：零 DOM / 零 window / 零 Three.js 依赖，可直接由 Node 单测验证
 *
 * 核心物理与算法参考：
 *   Haojie Wei et al., "Accurate and stable two-step LED position calibration method
 *   for Fourier ptychographic microscopy", Journal of Biomedical Optics 26(10), 106502 (2021).
 *
 * 物理模型：
 *   - 高分辨率复振幅物场 O(x, y) = A(x, y) · exp(i φ(x, y))，网格 128×128，视场 51.2 μm (Δx = 0.40 μm)
 *   - 支持环形非周期 69 颗 LED 阵列 (1+8+12+16+16+16，抑制矩形阵列周期伪影) 与 7×7 / 9×9 矩形阵列
 *   - 双重 LED 位置偏差模型 (Eq. 5)：全局安装偏移 (ΔX, ΔY, Δθ) + 单颗 LED 独立焊偏 (Δx_j, Δy_j)
 *   - 连续亚像素平移光瞳算子：依据 |ℱ⁻¹{Ô(u - u₀ - δu)P(u)}|² ≡ |ℱ⁻¹{Ô(u - u₀)P(u - δu)}|²，
 *     对紧支集复光瞳 P 做连续抗锯齿亚像素平移，零吉布斯振铃、跨整像素 C¹ 连续、单帧仅需 1 次 IFFT
 *   - 两步位置校准 tcFPM (Fig. 4, Eqs. 6–11)：
 *       Step 1 (粗校正)：在 S1 子集上固定初始光瞳，最小化 E1 (Eq. 7) 恢复全局偏移 (ΔX, ΔY, Δθ)
 *       Step 2 (精校正)：在全部 LED 集合 S2 上联合更新物谱与光瞳 (Eq. 10)，并逐颗优化单珠偏移 (Δx_j, Δy_j) ∈ [-2, 2] mm (Eq. 11)
 */
import { WAVELENGTHS } from '../../core/catalog.js';
import { FFT2D } from '../../core/fft2d.js';

export const FPM_N_HR = 128;
export const FPM_N_LR = 64;
export const FPM_FOV_UM = 51.2; // 128 × 0.40 μm

// 论文 Fig. 3a 环形非周期 69 颗 LED 阵列每环灯珠数：中心 1 + 5 环 (8, 12, 16, 16, 16)
export const ANNULAR_RING_COUNTS = Object.freeze([1, 8, 12, 16, 16, 16]);

export const FPM_LED_LAYOUTS = Object.freeze({
    annular69: {
        id: 'annular69',
        label: '环形 69 颗',
        shortLabel: '环形 69',
        count: 69,
        ringCount: 5,
        defaultPitchMm: 5.0,
        defaultHeightMm: 80,
        model: 'tcFPM-Ring-69 (MP-1616)',
        descPrefix: '环形非周期 69 颗 SMD LED 阵列 (1+8+12+16+16+16)'
    },
    grid7: {
        id: 'grid7',
        label: '7×7 矩形',
        shortLabel: '7×7 (49)',
        grid: 7,
        count: 49,
        defaultPitchMm: 4.0,
        defaultHeightMm: 55,
        model: 'FPM-LED-7×7 (SMD5050)',
        descPrefix: '7×7 矩形可编程 RGB SMD LED 阵列'
    },
    grid9: {
        id: 'grid9',
        label: '9×9 矩形',
        shortLabel: '9×9 (81)',
        grid: 9,
        count: 81,
        defaultPitchMm: 4.0,
        defaultHeightMm: 55,
        model: 'FPM-LED-9×9 (SMD5050)',
        descPrefix: '9×9 矩形可编程 RGB SMD LED 阵列'
    }
});

// 真实厂商无限远校正显微物镜 + 对应标准焦距筒镜配对（M = f_TL / f_obj）
export const FPM_OBJECTIVES = Object.freeze({
    '2x': {
        key: '2x', mag: 2, na: 0.06, label: '2× NA 0.06',
        fObjMm: 90.0, wdMm: 5.8, parfocalMm: 45.0,
        opticalSystem: 'Olympus UIS2 (∞)',
        model: 'Olympus PLN2X (∞/–/FN22)',
        ringColor: 0xe2e8f0, barrelScale: 0.90,
        tubeLensFocalMm: 180,
        tubeLensShort: 'TTL180-A (f=180mm)',
        tubeLensModel: 'Thorlabs TTL180-A · f=180mm',
        tubeLensDesc: 'Olympus UIS2 匹配无限远筒镜 (f=180mm · CA Ø30mm · 60mm 笼式)',
        defaultHeightMm: 80,
        desc: '2× / NA 0.06 无限远平场物镜 (f_obj=90mm · WD 5.8mm · 配 f=180mm 筒镜)'
    },
    '4x': {
        key: '4x', mag: 4, na: 0.10, label: '4× NA 0.10',
        fObjMm: 45.0, wdMm: 18.5, parfocalMm: 45.0,
        opticalSystem: 'Olympus UIS2 (∞)',
        model: 'Thorlabs RMS4X / Olympus Plan 4× (∞)',
        ringColor: 0xef4444, barrelScale: 1.00,
        tubeLensFocalMm: 180,
        tubeLensShort: 'TTL180-A (f=180mm)',
        tubeLensModel: 'Thorlabs TTL180-A · f=180mm',
        tubeLensDesc: 'Olympus UIS2 匹配无限远筒镜 (f=180mm · CA Ø30mm · 60mm 笼式)',
        defaultHeightMm: 80,
        desc: '4× / NA 0.10 无限远平场消色差物镜 (f_obj=45mm · WD 18.5mm · 配 f=180mm 筒镜)'
    },
    '10x': {
        key: '10x', mag: 10, na: 0.30, label: '10× NA 0.30',
        fObjMm: 20.0, wdMm: 16.0, parfocalMm: 60.0,
        opticalSystem: 'Nikon CFI60 (∞)',
        model: 'Nikon CFI Plan Fluor 10× (∞/0.17)',
        ringColor: 0xfacc15, barrelScale: 1.18,
        tubeLensFocalMm: 200,
        tubeLensShort: 'ITL200 (f=200mm)',
        tubeLensModel: 'Thorlabs ITL200 · f=200mm',
        tubeLensDesc: 'Nikon CFI60 匹配无限远筒镜 (f=200mm · CA Ø30mm · 60mm 笼式)',
        defaultHeightMm: 45,
        desc: '10× / NA 0.30 无限远半复消色差物镜 (f_obj=20mm · WD 16.0mm · 配 f=200mm 筒镜 · Wei 2021)'
    }
});

export const FPM_CALIB_MODES = Object.freeze({
    none:   { id: 'none',   label: '关闭 (传统)', shortLabel: '传统 FPM' },
    global: { id: 'global', label: '仅全局校正',  shortLabel: '全局校正' },
    tcfpm:  { id: 'tcfpm',  label: '两步 tcFPM',  shortLabel: 'tcFPM' }
});

export const FPM_SAMPLES = Object.freeze([
    { id: 'usaf',      label: 'USAF 靶',  fullName: 'USAF 1951 分辨率靶' },
    { id: 'cells',     label: '血细胞',   fullName: '生物红细胞涂片' },
    { id: 'purePhase', label: '纯相位',   fullName: '纯相位生物切片' },
    { id: 'siemens',   label: '西门子星', fullName: '西门子星分辨率靶' },
    { id: 'ic',        label: '芯片电路', fullName: '半导体微芯片电路' },
    { id: 'fpmText',   label: '微字光栅', fullName: '高密光栅与相位水印' }
]);

export const FPM_SAMPLE_MAP = Object.freeze(
    Object.fromEntries(FPM_SAMPLES.map(s => [s.id, s]))
);

export const TCFPM_STEP1_ITERS = 6;   // 论文 Sec. 3.1：全局粗校正 6 轮
export const TCFPM_STEP2_ITERS = 14;  // 论文 Sec. 3.1：逐珠精校正 14 轮
const TCFPM_FINE_BOUND_MM = 2.0;      // 论文 Sec. 2.4：单珠偏移搜索范围 [-2, 2] mm

// 极简 5×7 点阵字库（零 Canvas/DOM 依赖）
const BITMAP_FONT_5X7 = Object.freeze({
    'F': ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
    'P': ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
    'M': ['10001', '11011', '10101', '10001', '10001', '10001', '10001'],
    '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
    '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
    '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100']
});

function fillRectBuf(buf, size, x0, y0, w, h, val) {
    const xStart = Math.max(0, Math.floor(x0));
    const yStart = Math.max(0, Math.floor(y0));
    const xEnd = Math.min(size, Math.floor(x0 + w));
    const yEnd = Math.min(size, Math.floor(y0 + h));
    for (let y = yStart; y < yEnd; y++) {
        const off = y * size;
        for (let x = xStart; x < xEnd; x++) {
            buf[off + x] = val;
        }
    }
}

function drawBitmapText(buf, size, text, startX, startY, scale, val) {
    let cursorX = startX;
    for (let ci = 0; ci < text.length; ci++) {
        const glyph = BITMAP_FONT_5X7[text[ci]];
        if (glyph) {
            for (let gy = 0; gy < 7; gy++) {
                for (let gx = 0; gx < 5; gx++) {
                    if (glyph[gy][gx] === '1') {
                        fillRectBuf(buf, size, cursorX + gx * scale, startY + gy * scale, scale, scale, val);
                    }
                }
            }
        }
        cursorX += 6 * scale;
    }
}

function fftShiftInPlace(re, im, size) {
    const h = size >> 1;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < h; x++) {
            const i1 = y * size + x;
            const i2 = (y + h) * size + (x + h);
            let t = re[i1]; re[i1] = re[i2]; re[i2] = t;
            t = im[i1]; im[i1] = im[i2]; im[i2] = t;

            const i3 = y * size + (x + h);
            const i4 = (y + h) * size + x;
            t = re[i3]; re[i3] = re[i4]; re[i4] = t;
            t = im[i3]; im[i3] = im[i4]; im[i4] = t;
        }
    }
}

function resolveLayout(params) {
    if (params.ledLayout && FPM_LED_LAYOUTS[params.ledLayout]) {
        return FPM_LED_LAYOUTS[params.ledLayout];
    }
    if (params.ledGrid === 9) return FPM_LED_LAYOUTS.grid9;
    if (params.ledGrid === 7) return FPM_LED_LAYOUTS.grid7;
    return FPM_LED_LAYOUTS.annular69;
}

function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

/**
 * 纯物理系统指标计算：NA_illu、合成 NA、频谱线性重叠率与衍射分辨极限
 */
export function computeFpmMetrics(params) {
    const wl = WAVELENGTHS[params.wavelength] || WAVELENGTHS.green;
    const obj = FPM_OBJECTIVES[params.objectiveKey] || FPM_OBJECTIVES['4x'];
    const layout = resolveLayout(params);
    const wlUm = wl.nm * 1e-3;

    let maxAxisMm;
    let maxDiagMm;
    if (layout.id === 'annular69') {
        maxAxisMm = layout.ringCount * params.ledPitchMm;
        maxDiagMm = maxAxisMm;
    } else {
        const halfN = (layout.grid - 1) / 2;
        maxAxisMm = halfN * params.ledPitchMm;
        maxDiagMm = Math.hypot(maxAxisMm, maxAxisMm);
    }

    const naIlluAxis = maxAxisMm / Math.hypot(maxAxisMm, params.ledHeightMm);
    const naIlluMax = maxDiagMm / Math.hypot(maxDiagMm, params.ledHeightMm);
    const naSyn = obj.na + naIlluMax;
    const naSynAxis = obj.na + naIlluAxis;

    const deltaNA = params.ledPitchMm / Math.hypot(params.ledPitchMm, params.ledHeightMm);
    const linearOverlap = Math.max(0, 1 - deltaNA / (2 * obj.na));

    const resRawUm = wlUm / (2 * obj.na);
    const resSynUm = wlUm / (2 * naSyn);
    const gain = naSyn / obj.na;
    // 固定 CMOS 传感器物理靶面下，物方视场 FOV 随物镜倍率反比缩放 (4× -> 51.2 μm, 2× -> 102.4 μm, 10× -> 20.48 μm)，
    // 保证各倍率下光瞳半径严格满足 2*r_P ≤ N_LR/2 的强度奈奎斯特采样定理
    const fovUm = FPM_FOV_UM * (4 / obj.mag);
    const rPupil = Math.min((FPM_N_LR >> 2) - 1, Math.max(4.5, (obj.na * fovUm) / wlUm));

    return {
        wl, wlUm, obj, layout, fovUm, naIlluAxis, naIlluMax, naSyn, naSynAxis,
        deltaNA, linearOverlap, resRawUm, resSynUm, gain, rPupil
    };
}

export class FpmEngine {
    constructor() {
        this.nHR = FPM_N_HR;
        this.nLR = FPM_N_LR;
        this.totalHR = this.nHR * this.nHR;
        this.totalLR = this.nLR * this.nLR;
        this.cHR = this.nHR >> 1;
        this.cLR = this.nLR >> 1;
        this.scaleLR = (this.nLR / this.nHR) * (this.nLR / this.nHR);

        this.fftHR = new FFT2D(this.nHR);
        this.fftLR = new FFT2D(this.nLR);

        // 零 GC 预分配全部高分/低分复数缓冲
        this.trueAmp    = new Float32Array(this.totalHR);
        this.truePhase  = new Float32Array(this.totalHR);
        this.trueSpecRe = new Float32Array(this.totalHR);
        this.trueSpecIm = new Float32Array(this.totalHR);

        this.recSpecRe  = new Float32Array(this.totalHR);
        this.recSpecIm  = new Float32Array(this.totalHR);
        this.recObjRe   = new Float32Array(this.totalHR);
        this.recObjIm   = new Float32Array(this.totalHR);
        this.recAmp     = new Float32Array(this.totalHR);
        this.recPhase   = new Float32Array(this.totalHR);
        this.bfUpsamp   = new Float32Array(this.totalHR);
        this.specMagLog = new Float32Array(this.totalHR);

        this.pupilMask  = new Float32Array(this.totalLR);
        this.truePRe    = new Float32Array(this.totalLR);
        this.truePIm    = new Float32Array(this.totalLR);
        this.estPRe     = new Float32Array(this.totalLR);
        this.estPIm     = new Float32Array(this.totalLR);

        // 单步平移光瞳与迭代复用缓冲（零每帧分配）
        this._shPRe     = new Float32Array(this.totalLR);
        this._shPIm     = new Float32Array(this.totalLR);
        this._shPMask   = new Float32Array(this.totalLR);
        this._psiRe     = new Float32Array(this.totalLR);
        this._psiIm     = new Float32Array(this.totalLR);
        this._fieldRe   = new Float32Array(this.totalLR);
        this._fieldIm   = new Float32Array(this.totalLR);
        this._evalRe    = new Float32Array(this.totalLR);
        this._evalIm    = new Float32Array(this.totalLR);
        this._tmpMask   = new Float32Array(this.totalHR);

        this.leds = [];
        this.measAmps = [];
        this.measIntensities = [];
        this.step1Indices = [];
        this.pupilRadiusPx = 9.6;
        this._lastWlUm = 0.532;
        this._lastFovUm = FPM_FOV_UM;
        this._lastHeightMm = 80;
        this._lastObjNa = 0.10;
        this._lastDefocusUm = 0;
        this._rngState = 202605;

        // tcFPM 校准状态追踪
        this.calibState = {
            phase: 'idle',          // 'idle' | 'step1' | 'step2' | 'refine'
            estGlobalDx: 0,
            estGlobalDy: 0,
            estGlobalThetaDeg: 0,
            trueGlobalDx: 0,
            trueGlobalDy: 0,
            trueGlobalThetaDeg: 0,
            posErrInitMm: 0,
            posErrStep1Mm: null,
            posErrCurrentMm: 0,
            posErrMaxMm: 0,
            step1Done: false
        };
    }

    _nextRand01() {
        this._rngState = (this._rngState * 1664525 + 1013904223) >>> 0;
        return this._rngState / 4294967296;
    }

    _gaussRand() {
        const u1 = Math.max(1e-7, this._nextRand01());
        const u2 = this._nextRand01();
        return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    }

    /**
     * 物理坐标 (xMm, yMm, heightMm) -> 连续频移像素 (uCont, vCont) 与照明 NA
     */
    _coordToShift(xMm, yMm, heightMm, wlUm) {
        const distMm = Math.hypot(xMm, yMm, heightMm);
        const naX = xMm / distMm;
        const naY = yMm / distMm;
        const naIllu = Math.hypot(naX, naY);
        const uCont = (naX * this._lastFovUm) / wlUm;
        const vCont = (naY * this._lastFovUm) / wlUm;
        return { naX, naY, naIllu, uCont, vCont };
    }

    /**
     * 紧支集抗锯齿连续平移光瞳采样：在 LR 网格上计算 P(u - duFrac, v - dvFrac)
     * - 当 useAnalyticalTrue=true 时，用解析离焦相位精确求值（正向成像）
     * - 否则对估计光瞳 (estPRe, estPIm) 在有效支撑域内做双线性相位插值并乘以连续抗锯齿圆孔掩膜
     */
    _buildShiftedPupil(duFrac, dvFrac, useAnalyticalTrue) {
        const N = this.nLR;
        const cLR = this.cLR;
        const rP = this.pupilRadiusPx;
        const rOuter = rP + 0.5;
        const minX = Math.max(0, Math.floor(cLR + duFrac - rOuter - 1));
        const maxX = Math.min(N - 1, Math.ceil(cLR + duFrac + rOuter + 1));
        const minY = Math.max(0, Math.floor(cLR + dvFrac - rOuter - 1));
        const maxY = Math.min(N - 1, Math.ceil(cLR + dvFrac + rOuter + 1));

        this._shPMask.fill(0);
        this._shPRe.fill(0);
        this._shPIm.fill(0);

        if (useAnalyticalTrue) {
            const defocusUm = this._lastDefocusUm;
            const hasDefocus = Math.abs(defocusUm) > 0.01;
            const invLam = 1 / this._lastWlUm;
            const invLam2 = invLam * invLam;
            const invFov = 1 / this._lastFovUm;

            for (let y = minY; y <= maxY; y++) {
                const v = (y - cLR) - dvFrac;
                const fy = v * invFov;
                const rowOff = y * N;
                for (let x = minX; x <= maxX; x++) {
                    const u = (x - cLR) - duFrac;
                    const dist = Math.hypot(u, v);
                    const m = clamp(rOuter - dist, 0, 1);
                    if (m <= 0) continue;
                    const idx = rowOff + x;
                    this._shPMask[idx] = m;
                    if (hasDefocus) {
                        const fx = u * invFov;
                        const kz = Math.sqrt(Math.max(0, invLam2 - fx * fx - fy * fy));
                        const ph = 2 * Math.PI * defocusUm * (kz - invLam);
                        this._shPRe[idx] = m * Math.cos(ph);
                        this._shPIm[idx] = m * Math.sin(ph);
                    } else {
                        this._shPRe[idx] = m;
                        this._shPIm[idx] = 0;
                    }
                }
            }
        } else {
            const pRe = this.estPRe;
            const pIm = this.estPIm;
            const pMask = this.pupilMask;
            const lim = N - 2;
            for (let y = minY; y <= maxY; y++) {
                const v = (y - cLR) - dvFrac;
                const sy = cLR + v;
                const y0 = clamp(Math.floor(sy), 0, lim);
                const wy = clamp(sy - y0, 0, 1);
                const rowOff = y * N;
                const r0 = y0 * N;
                const r1 = r0 + N;

                for (let x = minX; x <= maxX; x++) {
                    const u = (x - cLR) - duFrac;
                    const dist = Math.hypot(u, v);
                    const m = clamp(rOuter - dist, 0, 1);
                    if (m <= 0) continue;

                    const sx = cLR + u;
                    const x0 = clamp(Math.floor(sx), 0, lim);
                    const wx = clamp(sx - x0, 0, 1);

                    const i00 = r0 + x0;
                    const i10 = i00 + 1;
                    const i01 = r1 + x0;
                    const i11 = i01 + 1;

                    const w00 = (1 - wx) * (1 - wy) * (pMask[i00] > 0.05 ? 1 : 0);
                    const w10 = wx * (1 - wy) * (pMask[i10] > 0.05 ? 1 : 0);
                    const w01 = (1 - wx) * wy * (pMask[i01] > 0.05 ? 1 : 0);
                    const w11 = wx * wy * (pMask[i11] > 0.05 ? 1 : 0);
                    const wSum = w00 + w10 + w01 + w11;

                    let pr, pi;
                    if (wSum > 1e-5) {
                        pr = (w00 * pRe[i00] + w10 * pRe[i10] + w01 * pRe[i01] + w11 * pRe[i11]);
                        pi = (w00 * pIm[i00] + w10 * pIm[i10] + w01 * pIm[i01] + w11 * pIm[i11]);
                        const mag = Math.hypot(pr, pi);
                        if (mag > 1e-6) {
                            pr /= mag;
                            pi /= mag;
                        } else {
                            pr = 1;
                            pi = 0;
                        }
                    } else {
                        pr = 1;
                        pi = 0;
                    }
                    const idx = rowOff + x;
                    this._shPMask[idx] = m;
                    this._shPRe[idx] = m * pr;
                    this._shPIm[idx] = m * pi;
                }
            }
        }
        return { minX, maxX, minY, maxY };
    }

    /**
     * 单次 IFFT 精确评估单个 LED 在任意连续频移 (uCont, vCont) 处的强度误差代价 (Eq. 7 / Eq. 11)
     */
    _evalLedCost(uCont, vCont, measInt, useAmpLoss = false, measAmp = null) {
        const u0 = Math.round(uCont);
        const v0 = Math.round(vCont);
        const duFrac = uCont - u0;
        const dvFrac = vCont - v0;
        const box = this._buildShiftedPupil(duFrac, dvFrac, false);

        const cHR = this.cHR;
        const cLR = this.cLR;
        const nHR = this.nHR;
        const nLR = this.nLR;

        this._evalRe.fill(0);
        this._evalIm.fill(0);

        for (let y = box.minY; y <= box.maxY; y++) {
            const sv = cHR + v0 + (y - cLR);
            if (sv < 0 || sv >= nHR) continue;
            const rowOff = y * nLR;
            const sRow = sv * nHR;
            for (let x = box.minX; x <= box.maxX; x++) {
                const idx = rowOff + x;
                if (this._shPMask[idx] <= 0) continue;
                const su = cHR + u0 + (x - cLR);
                if (su < 0 || su >= nHR) continue;
                const sIdx = sRow + su;
                const ore = this.recSpecRe[sIdx];
                const oim = this.recSpecIm[sIdx];
                const pre = this._shPRe[idx];
                const pim = this._shPIm[idx];
                this._evalRe[idx] = ore * pre - oim * pim;
                this._evalIm[idx] = ore * pim + oim * pre;
            }
        }

        fftShiftInPlace(this._evalRe, this._evalIm, nLR);
        this.fftLR.inverse(this._evalRe, this._evalIm);

        const s = this.scaleLR;
        const s2 = s * s;
        let cost = 0;
        if (useAmpLoss && measAmp) {
            for (let i = 0; i < this.totalLR; i++) {
                const predA = Math.hypot(this._evalRe[i], this._evalIm[i]) * s;
                const diff = measAmp[i] - predA;
                cost += diff * diff;
            }
        } else {
            for (let i = 0; i < this.totalLR; i++) {
                const re = this._evalRe[i];
                const im = this._evalIm[i];
                const predI = (re * re + im * im) * s2;
                const diff = measInt[i] - predI;
                cost += diff * diff;
            }
        }
        return cost;
    }

    /**
     * 评估 Step 1 全局偏移 (dxMm, dyMm, thetaDeg) 在子集 S1 上的总代价 E1 (Eq. 7)
     */
    _evalGlobalCost(dxMm, dyMm, thetaDeg) {
        const rad = (thetaDeg * Math.PI) / 180;
        const cosT = Math.cos(rad);
        const sinT = Math.sin(rad);
        const hMm = this._lastHeightMm;
        const wlUm = this._lastWlUm;
        let totalCost = 0;

        for (let k = 0; k < this.step1Indices.length; k++) {
            const li = this.step1Indices[k];
            const led = this.leds[li];
            const xMm = led.idealXMm * cosT + led.idealYMm * sinT + dxMm;
            const yMm = -led.idealXMm * sinT + led.idealYMm * cosT + dyMm;
            const sh = this._coordToShift(xMm, yMm, hMm, wlUm);
            totalCost += this._evalLedCost(sh.uCont, sh.vCont, this.measIntensities[li], false, null);
        }
        return totalCost;
    }

    /**
     * 应用全局刚体位姿估计 (dxMm, dyMm, thetaDeg) 更新全部 LED 估计坐标（用于 Step 1）
     */
    _applyGlobalEstimateToLeds(dxMm, dyMm, thetaDeg) {
        const rad = (thetaDeg * Math.PI) / 180;
        const cosT = Math.cos(rad);
        const sinT = Math.sin(rad);
        const hMm = this._lastHeightMm;
        const wlUm = this._lastWlUm;

        this.calibState.estGlobalDx = dxMm;
        this.calibState.estGlobalDy = dyMm;
        this.calibState.estGlobalThetaDeg = thetaDeg;

        for (let i = 0; i < this.leds.length; i++) {
            const led = this.leds[i];
            const gx = led.idealXMm * cosT + led.idealYMm * sinT + dxMm;
            const gy = -led.idealXMm * sinT + led.idealYMm * cosT + dyMm;
            led.globalEstXMm = gx;
            led.globalEstYMm = gy;
            led.estXMm = gx + led.fineDxMm;
            led.estYMm = gy + led.fineDyMm;
            const sh = this._coordToShift(led.estXMm, led.estYMm, hMm, wlUm);
            led.estUCont = sh.uCont;
            led.estVCont = sh.vCont;
            led.du = Math.round(sh.uCont);
            led.dv = Math.round(sh.vCont);
            led.estNaIllu = sh.naIllu;
        }
        this._refreshPositionErrorStats();
    }

    _updateSingleLedEstimate(led, fineDxMm, fineDyMm) {
        led.fineDxMm = clamp(fineDxMm, -TCFPM_FINE_BOUND_MM, TCFPM_FINE_BOUND_MM);
        led.fineDyMm = clamp(fineDyMm, -TCFPM_FINE_BOUND_MM, TCFPM_FINE_BOUND_MM);
        led.estXMm = led.globalEstXMm + led.fineDxMm;
        led.estYMm = led.globalEstYMm + led.fineDyMm;
        const sh = this._coordToShift(led.estXMm, led.estYMm, this._lastHeightMm, this._lastWlUm);
        led.estUCont = sh.uCont;
        led.estVCont = sh.vCont;
        led.du = Math.round(sh.uCont);
        led.dv = Math.round(sh.vCont);
        led.estNaIllu = sh.naIllu;
    }

    _refreshPositionErrorStats() {
        if (!this.leds.length) return;
        let sum = 0;
        let maxE = 0;
        for (let i = 0; i < this.leds.length; i++) {
            const led = this.leds[i];
            const e = Math.hypot(led.estXMm - led.trueXMm, led.estYMm - led.trueYMm);
            sum += e;
            if (e > maxE) maxE = e;
        }
        this.calibState.posErrCurrentMm = sum / this.leds.length;
        this.calibState.posErrMaxMm = maxE;
    }

    /**
     * 加载高分辨率复振幅样本（零 DOM 依赖纯数学光栅生成，或接收外部上传灰度数组）
     */
    loadSample(type, customGrayFloat) {
        const N = this.nHR;
        const total = this.totalHR;
        const mask = this._tmpMask;

        if (type === 'upload' && customGrayFloat && customGrayFloat.length === total) {
            for (let i = 0; i < total; i++) {
                const lum = Math.max(0, Math.min(1, customGrayFloat[i]));
                this.trueAmp[i] = 0.22 + 0.76 * lum;
                this.truePhase[i] = (lum - 0.5) * 1.1;
            }
        } else if (type === 'usaf') {
            mask.fill(1.0);
            const drawTriplet = (x, y, w, len, horiz) => {
                for (let k = 0; k < 3; k++) {
                    if (horiz) fillRectBuf(mask, N, x, y + k * w * 2, len, w, 0.0);
                    else fillRectBuf(mask, N, x + k * w * 2, y, w, len, 0.0);
                }
            };
            drawTriplet(12, 14, 4, 22, false);
            drawTriplet(12, 42, 4, 22, true);
            drawTriplet(46, 16, 3, 18, false);
            drawTriplet(46, 38, 3, 18, true);
            drawTriplet(76, 18, 2, 14, false);
            drawTriplet(76, 36, 2, 14, true);
            drawTriplet(98, 20, 1, 12, false);
            drawTriplet(98, 36, 1, 12, true);
            drawTriplet(16, 74, 2, 16, false);
            drawTriplet(38, 74, 2, 16, true);
            drawTriplet(64, 72, 3, 18, false);
            drawTriplet(90, 72, 1, 14, true);
            drawTriplet(90, 92, 1, 14, false);
            fillRectBuf(mask, N, 16, 98, 16, 16, 0.0);
            fillRectBuf(mask, N, 42, 98, 10, 10, 0.0);
            drawBitmapText(mask, N, '1951', 62, 100, 2, 0.0);

            for (let y = 0; y < N; y++) {
                for (let x = 0; x < N; x++) {
                    const i = y * N + x;
                    const v = mask[i];
                    this.trueAmp[i] = 0.18 + 0.80 * v;
                    const r = Math.hypot(x - 64, y - 64) / 64;
                    this.truePhase[i] = (1 - v) * 0.65 + 0.45 * Math.cos(r * 2.8);
                }
            }
        } else if (type === 'cells') {
            const cells = [
                { x: 34, y: 34, r: 15, ph: 1.45 },
                { x: 76, y: 30, r: 13, ph: 1.30 },
                { x: 102, y: 58, r: 14, ph: 1.40 },
                { x: 60, y: 66, r: 17, ph: 1.55 },
                { x: 28, y: 84, r: 14, ph: 1.35 },
                { x: 92, y: 98, r: 15, ph: 1.48 },
                { x: 56, y: 106, r: 11, ph: 1.20 }
            ];
            for (let y = 0; y < N; y++) {
                for (let x = 0; x < N; x++) {
                    const i = y * N + x;
                    let amp = 0.94;
                    let ph = 0.0;
                    for (let c = 0; c < cells.length; c++) {
                        const cl = cells[c];
                        const rn = Math.hypot(x - cl.x, y - cl.y) / cl.r;
                        if (rn < 1.0) {
                            const profile = Math.sqrt(Math.max(0, 1 - rn * rn)) * (0.42 + 1.15 * rn * rn);
                            ph += cl.ph * profile;
                            amp -= 0.24 * profile;
                            if (Math.hypot(x - (cl.x + 3), y - (cl.y - 2)) < 2.2) {
                                ph += 0.35;
                                amp -= 0.12;
                            }
                        }
                    }
                    this.trueAmp[i] = Math.max(0.25, amp);
                    this.truePhase[i] = ph;
                }
            }
        } else if (type === 'purePhase') {
            for (let y = 0; y < N; y++) {
                for (let x = 0; x < N; x++) {
                    const i = y * N + x;
                    const dx = x - 64;
                    const dy = y - 64;
                    const r = Math.hypot(dx, dy);
                    this.trueAmp[i] = 0.95;
                    let ph = 0.0;
                    if (r < 42 && r > 33) ph += 0.95 * Math.sin(((r - 33) / 9) * Math.PI);
                    if (r < 16) ph += 1.35 * Math.cos((r / 16) * (Math.PI / 2));
                    const d1 = Math.hypot(dx + 20, dy + 14);
                    const d2 = Math.hypot(dx - 20, dy - 16);
                    const d3 = Math.hypot(dx - 18, dy + 18);
                    if (d1 < 9) ph += 1.1 * (1 - d1 / 9);
                    if (d2 < 8) ph += 1.0 * (1 - d2 / 8);
                    if (d3 < 7) ph += 0.9 * (1 - d3 / 7);
                    if (Math.abs(dx) < 28 && Math.abs(dy + 46) < 9) {
                        ph += 0.65 * (0.5 + 0.5 * Math.cos(dx * 1.1));
                    }
                    this.truePhase[i] = ph;
                }
            }
        } else if (type === 'siemens') {
            for (let y = 0; y < N; y++) {
                for (let x = 0; x < N; x++) {
                    const i = y * N + x;
                    const dx = x - 64;
                    const dy = y - 64;
                    const r = Math.hypot(dx, dy);
                    const ang = Math.atan2(dy, dx);
                    if (r > 6 && r < 54) {
                        const spoke = Math.cos(ang * 20) >= 0 ? 1 : 0;
                        this.trueAmp[i] = 0.20 + 0.76 * spoke;
                        this.truePhase[i] = spoke * 0.55 + 0.4 * Math.sin(r * 0.14);
                    } else if (r <= 6) {
                        this.trueAmp[i] = 0.55;
                        this.truePhase[i] = 0.90;
                    } else {
                        this.trueAmp[i] = 0.92;
                        this.truePhase[i] = 0.0;
                    }
                }
            }
        } else if (type === 'ic') {
            mask.fill(0.0);
            for (let k = 0; k < 10; k++) {
                fillRectBuf(mask, N, 14, 16 + k * 4, 44, 2, 1.0);
                fillRectBuf(mask, N, 72 + k * 4, 16, 2, 46, 1.0);
            }
            fillRectBuf(mask, N, 16, 68, 42, 42, 1.0);
            for (let gy = 0; gy < 4; gy++) {
                for (let gx = 0; gx < 4; gx++) {
                    fillRectBuf(mask, N, 20 + gx * 9, 72 + gy * 9, 5, 5, 0.0);
                }
            }
            for (let k = 0; k < 7; k++) {
                fillRectBuf(mask, N, 68, 72 + k * 6, 46, 3, 1.0);
            }
            for (let i = 0; i < total; i++) {
                const v = mask[i];
                this.trueAmp[i] = 0.22 + 0.74 * v;
                this.truePhase[i] = v * 1.15;
            }
        } else {
            mask.fill(0.0);
            drawBitmapText(mask, N, 'FPM', 22, 24, 5, 1.0);
            for (let x = 14; x < 114; x += 4) {
                fillRectBuf(mask, N, x, 76, 2, 32, 1.0);
            }
            for (let y = 0; y < N; y++) {
                for (let x = 0; x < N; x++) {
                    const i = y * N + x;
                    const v = mask[i];
                    this.trueAmp[i] = 0.20 + 0.78 * v;
                    const r = Math.hypot(x - 64, y - 64);
                    this.truePhase[i] = 1.15 * Math.exp(-Math.pow((r - 32) / 9, 2)) + 0.4 * v;
                }
            }
        }

        for (let i = 0; i < total; i++) {
            const a = this.trueAmp[i];
            const p = this.truePhase[i];
            this.trueSpecRe[i] = a * Math.cos(p);
            this.trueSpecIm[i] = a * Math.sin(p);
        }
        this.fftHR.forward(this.trueSpecRe, this.trueSpecIm);
        fftShiftInPlace(this.trueSpecRe, this.trueSpecIm, this.nHR);
    }

    /**
     * 构建 LED 阵列（环形 69 颗 / 矩形网格）、注入 Eq. (5) 双重位置偏差、构建复光瞳并正向模拟低分图像
     */
    buildSystemAndForward(params) {
        const metrics = computeFpmMetrics(params);
        const { wlUm, obj, layout, fovUm, rPupil } = metrics;
        this.pupilRadiusPx = rPupil;
        this._lastWlUm = wlUm;
        this._lastFovUm = fovUm;
        this._lastHeightMm = params.ledHeightMm;
        this._lastObjNa = obj.na;
        this._lastDefocusUm = params.defocusUm || 0;

        const cLR = this.cLR;
        const cHR = this.cHR;
        const defocusUm = this._lastDefocusUm;
        const invLam = 1 / wlUm;
        const invLam2 = invLam * invLam;
        const rOuter = rPupil + 0.5;

        // 1. 中心基准复光瞳 P_true（用于参考与 2D 瞳像差可视化）
        for (let y = 0; y < this.nLR; y++) {
            const v = y - cLR;
            const fy = v / fovUm;
            for (let x = 0; x < this.nLR; x++) {
                const u = x - cLR;
                const fx = u / fovUm;
                const idx = y * this.nLR + x;
                const m = clamp(rOuter - Math.hypot(u, v), 0, 1);
                this.pupilMask[idx] = m;
                if (m > 0) {
                    if (Math.abs(defocusUm) > 0.01) {
                        const kz = Math.sqrt(Math.max(0, invLam2 - fx * fx - fy * fy));
                        const ph = 2 * Math.PI * defocusUm * (kz - invLam);
                        this.truePRe[idx] = m * Math.cos(ph);
                        this.truePIm[idx] = m * Math.sin(ph);
                    } else {
                        this.truePRe[idx] = m;
                        this.truePIm[idx] = 0.0;
                    }
                } else {
                    this.truePRe[idx] = 0.0;
                    this.truePIm[idx] = 0.0;
                }
            }
        }

        // 2. 构建理想 LED 几何并注入 Eq. (5) 双重位置偏差 (ΔX, ΔY, Δθ) + (Δx_j, Δy_j)
        const offsetXMm = params.offsetXMm || 0;
        const offsetYMm = params.offsetYMm || 0;
        const offsetThetaDeg = params.offsetThetaDeg || 0;
        const ledJitterMm = params.ledJitterMm || 0;
        const thetaRad = (offsetThetaDeg * Math.PI) / 180;
        const cosT = Math.cos(thetaRad);
        const sinT = Math.sin(thetaRad);

        // 确定性独立随机种子用于单珠焊偏，确保切换校准模式时物理偏差完全一致可横向对比
        this._rngState = 20211065;
        const list = [];

        if (layout.id === 'annular69') {
            for (let ring = 0; ring < ANNULAR_RING_COUNTS.length; ring++) {
                const count = ANNULAR_RING_COUNTS[ring];
                const radiusMm = ring * params.ledPitchMm;
                for (let n = 0; n < count; n++) {
                    const ang = ring === 0 ? 0 : (2 * Math.PI * n) / count;
                    const idealXMm = ring === 0 ? 0 : radiusMm * Math.sin(ang);
                    const idealYMm = ring === 0 ? 0 : radiusMm * Math.cos(ang);
                    const jx = ledJitterMm > 0 ? (this._nextRand01() * 2 - 1) * ledJitterMm : 0;
                    const jy = ledJitterMm > 0 ? (this._nextRand01() * 2 - 1) * ledJitterMm : 0;
                    const trueXMm = idealXMm * cosT + idealYMm * sinT + offsetXMm + jx;
                    const trueYMm = -idealXMm * sinT + idealYMm * cosT + offsetYMm + jy;
                    const trueSh = this._coordToShift(trueXMm, trueYMm, params.ledHeightMm, wlUm);
                    const idealSh = this._coordToShift(idealXMm, idealYMm, params.ledHeightMm, wlUm);
                    list.push({
                        ring, ringSlot: n, row: ring, col: n, m: ring, n,
                        coordLabel: ring === 0 ? 'R0·C' : `R${ring}·#${n + 1}`,
                        idealXMm, idealYMm,
                        jitterXMm: jx, jitterYMm: jy,
                        trueXMm, trueYMm,
                        globalEstXMm: idealXMm, globalEstYMm: idealYMm,
                        fineDxMm: 0, fineDyMm: 0,
                        estXMm: idealXMm, estYMm: idealYMm,
                        xMm: trueXMm, yMm: trueYMm,
                        naX: trueSh.naX, naY: trueSh.naY, naIllu: trueSh.naIllu,
                        trueUCont: trueSh.uCont, trueVCont: trueSh.vCont,
                        estUCont: idealSh.uCont, estVCont: idealSh.vCont,
                        estNaIllu: idealSh.naIllu,
                        du: Math.round(idealSh.uCont), dv: Math.round(idealSh.vCont),
                        isBrightfield: trueSh.naIllu <= obj.na + 1e-4,
                        r2: idealXMm * idealXMm + idealYMm * idealYMm,
                        ang
                    });
                }
            }
        } else {
            const grid = layout.grid;
            const halfN = (grid - 1) / 2;
            for (let row = 0; row < grid; row++) {
                for (let col = 0; col < grid; col++) {
                    const m = col - halfN;
                    const n = row - halfN;
                    const idealXMm = m * params.ledPitchMm;
                    const idealYMm = n * params.ledPitchMm;
                    const jx = ledJitterMm > 0 ? (this._nextRand01() * 2 - 1) * ledJitterMm : 0;
                    const jy = ledJitterMm > 0 ? (this._nextRand01() * 2 - 1) * ledJitterMm : 0;
                    const trueXMm = idealXMm * cosT + idealYMm * sinT + offsetXMm + jx;
                    const trueYMm = -idealXMm * sinT + idealYMm * cosT + offsetYMm + jy;
                    const trueSh = this._coordToShift(trueXMm, trueYMm, params.ledHeightMm, wlUm);
                    const idealSh = this._coordToShift(idealXMm, idealYMm, params.ledHeightMm, wlUm);
                    const ring = Math.round(Math.max(Math.abs(m), Math.abs(n)));
                    list.push({
                        ring, ringSlot: 0, row, col, m, n,
                        coordLabel: `(${m}, ${n})`,
                        idealXMm, idealYMm,
                        jitterXMm: jx, jitterYMm: jy,
                        trueXMm, trueYMm,
                        globalEstXMm: idealXMm, globalEstYMm: idealYMm,
                        fineDxMm: 0, fineDyMm: 0,
                        estXMm: idealXMm, estYMm: idealYMm,
                        xMm: trueXMm, yMm: trueYMm,
                        naX: trueSh.naX, naY: trueSh.naY, naIllu: trueSh.naIllu,
                        trueUCont: trueSh.uCont, trueVCont: trueSh.vCont,
                        estUCont: idealSh.uCont, estVCont: idealSh.vCont,
                        estNaIllu: idealSh.naIllu,
                        du: Math.round(idealSh.uCont), dv: Math.round(idealSh.vCont),
                        isBrightfield: trueSh.naIllu <= obj.na + 1e-4,
                        r2: idealXMm * idealXMm + idealYMm * idealYMm,
                        ang: Math.atan2(n, m)
                    });
                }
            }
            list.sort((a, b) => (a.r2 - b.r2) || (a.ang - b.ang));
        }

        list.forEach((led, idx) => { led.idx = idx; });
        this.leds = list;

        // 确定 Step 1 粗校正子集 S1（论文中心 + 内 2 环 = 21 颗；若物镜 NA 较大覆盖内 2 环则补充全部外环 16 颗以锚定明暗场边界与旋转臂）
        this.step1Indices = [];
        if (layout.id === 'annular69') {
            for (let i = 0; i < list.length; i++) {
                if (list[i].ring <= 2) this.step1Indices.push(i);
            }
            if (obj.na >= 0.22) {
                for (let i = 0; i < list.length; i++) {
                    if (list[i].ring === 5) this.step1Indices.push(i);
                }
            }
        } else {
            const s1Count = Math.min(25, list.length);
            for (let i = 0; i < s1Count; i++) this.step1Indices.push(i);
        }

        // 记录初始位置偏差统计
        let initErrSum = 0;
        let initErrMax = 0;
        for (let i = 0; i < list.length; i++) {
            const e = Math.hypot(list[i].idealXMm - list[i].trueXMm, list[i].idealYMm - list[i].trueYMm);
            initErrSum += e;
            if (e > initErrMax) initErrMax = e;
        }
        this.calibState.trueGlobalDx = offsetXMm;
        this.calibState.trueGlobalDy = offsetYMm;
        this.calibState.trueGlobalThetaDeg = offsetThetaDeg;
        this.calibState.posErrInitMm = initErrSum / Math.max(1, list.length);
        this.calibState.posErrMaxMm = initErrMax;

        // 3. 正向仿真每颗 LED 在连续真实坐标 (trueUCont, trueVCont) 下的 64×64 低分强度与振幅图
        this._rngState = 202605;
        const noiseStd = (params.noisePct || 0) * 0.01;
        this.measAmps = new Array(list.length);
        this.measIntensities = new Array(list.length);

        for (let li = 0; li < list.length; li++) {
            const led = list[li];
            const u0 = Math.round(led.trueUCont);
            const v0 = Math.round(led.trueVCont);
            const duFrac = led.trueUCont - u0;
            const dvFrac = led.trueVCont - v0;
            const box = this._buildShiftedPupil(duFrac, dvFrac, true);

            this._psiRe.fill(0);
            this._psiIm.fill(0);
            for (let y = box.minY; y <= box.maxY; y++) {
                const sv = cHR + v0 + (y - cLR);
                if (sv < 0 || sv >= this.nHR) continue;
                const rowOff = y * this.nLR;
                const sRow = sv * this.nHR;
                for (let x = box.minX; x <= box.maxX; x++) {
                    const idx = rowOff + x;
                    if (this._shPMask[idx] <= 0) continue;
                    const su = cHR + u0 + (x - cLR);
                    if (su < 0 || su >= this.nHR) continue;
                    const sIdx = sRow + su;
                    const ore = this.trueSpecRe[sIdx];
                    const oim = this.trueSpecIm[sIdx];
                    const pre = this._shPRe[idx];
                    const pim = this._shPIm[idx];
                    this._psiRe[idx] = ore * pre - oim * pim;
                    this._psiIm[idx] = ore * pim + oim * pre;
                }
            }

            fftShiftInPlace(this._psiRe, this._psiIm, this.nLR);
            this.fftLR.inverse(this._psiRe, this._psiIm);

            const amp = new Float32Array(this.totalLR);
            const inten = new Float32Array(this.totalLR);
            for (let i = 0; i < this.totalLR; i++) {
                const aClean = Math.hypot(this._psiRe[i], this._psiIm[i]) * this.scaleLR;
                let intensity = aClean * aClean;
                if (noiseStd > 0) {
                    const sigmaI = noiseStd * (0.12 * aClean + 0.0025);
                    intensity = Math.max(0, intensity + this._gaussRand() * sigmaI);
                }
                inten[i] = intensity;
                amp[i] = Math.sqrt(intensity);
            }
            this.measAmps[li] = amp;
            this.measIntensities[li] = inten;
        }

        this.resetReconstruction();
        return metrics;
    }

    /**
     * 以最亮明场低分图初始化高分估计频谱，并重置 LED 位置估计为理想标称位置
     */
    resetReconstruction() {
        this.recSpecRe.fill(0);
        this.recSpecIm.fill(0);
        for (let i = 0; i < this.totalLR; i++) {
            this.estPRe[i] = this.pupilMask[i] > 0.05 ? 1.0 : 0.0;
            this.estPIm[i] = 0.0;
        }

        for (let i = 0; i < this.leds.length; i++) {
            const led = this.leds[i];
            led.globalEstXMm = led.idealXMm;
            led.globalEstYMm = led.idealYMm;
            led.fineDxMm = 0;
            led.fineDyMm = 0;
            led.estXMm = led.idealXMm;
            led.estYMm = led.idealYMm;
            const sh = this._coordToShift(led.idealXMm, led.idealYMm, this._lastHeightMm, this._lastWlUm);
            led.estUCont = sh.uCont;
            led.estVCont = sh.vCont;
            led.du = Math.round(sh.uCont);
            led.dv = Math.round(sh.vCont);
            led.estNaIllu = sh.naIllu;
        }

        this.calibState.phase = 'idle';
        this.calibState.estGlobalDx = 0;
        this.calibState.estGlobalDy = 0;
        this.calibState.estGlobalThetaDeg = 0;
        this.calibState.posErrStep1Mm = null;
        this.calibState.step1Done = false;
        this._refreshPositionErrorStats();

        if (!this.measAmps.length) return;

        // 选取 S1 中平均光强最高的明场帧初始化低频估计
        let bestIdx = 0;
        let bestEnergy = -1;
        const searchN = Math.min(this.step1Indices.length || 1, this.measIntensities.length);
        for (let k = 0; k < searchN; k++) {
            const li = this.step1Indices[k] ?? k;
            const inten = this.measIntensities[li];
            let sum = 0;
            for (let i = 0; i < inten.length; i++) sum += inten[i];
            if (sum > bestEnergy) {
                bestEnergy = sum;
                bestIdx = li;
            }
        }

        const bfAmp = this.measAmps[bestIdx];
        for (let i = 0; i < this.totalLR; i++) {
            this._fieldRe[i] = bfAmp[i];
            this._fieldIm[i] = 0;
        }
        this.fftLR.forward(this._fieldRe, this._fieldIm);
        fftShiftInPlace(this._fieldRe, this._fieldIm, this.nLR);

        const invScale = 1 / this.scaleLR;
        for (let y = 0; y < this.nLR; y++) {
            const hy = this.cHR - this.cLR + y;
            for (let x = 0; x < this.nLR; x++) {
                const hx = this.cHR - this.cLR + x;
                const idx = y * this.nLR + x;
                const hIdx = hy * this.nHR + hx;
                this.recSpecRe[hIdx] = this._fieldRe[idx] * invScale;
                this.recSpecIm[hIdx] = this._fieldIm[idx] * invScale;
            }
        }

        this._updateSpatialFromSpectrum();
        this.bfUpsamp.set(this.recAmp);
    }

    /**
     * 对单颗 LED 执行一次连续亚像素 rPIE / ePIE / GS 物谱与复光瞳更新 (Eq. 10)
     */
    _updateObjectAndPupilForLed(li, algo, doPupil) {
        const led = this.leds[li];
        const ampM = this.measAmps[li];
        const invScale = 1 / this.scaleLR;
        const cHR = this.cHR;
        const cLR = this.cLR;
        const nHR = this.nHR;
        const nLR = this.nLR;

        const alphaObj = algo === 'gs' ? 1.0 : (algo === 'epie' ? 0.72 : 0.92);
        const regObj = algo === 'gs' ? 1e-6 : (algo === 'epie' ? 0.04 : 0.02);

        const u0 = Math.round(led.estUCont);
        const v0 = Math.round(led.estVCont);
        const duFrac = led.estUCont - u0;
        const dvFrac = led.estVCont - v0;
        const box = this._buildShiftedPupil(duFrac, dvFrac, false);

        this._psiRe.fill(0);
        this._psiIm.fill(0);
        let o2Sum = 0;
        let o2Count = 0;

        for (let y = box.minY; y <= box.maxY; y++) {
            const sv = cHR + v0 + (y - cLR);
            if (sv < 0 || sv >= nHR) continue;
            const rowOff = y * nLR;
            const sRow = sv * nHR;
            for (let x = box.minX; x <= box.maxX; x++) {
                const idx = rowOff + x;
                if (this._shPMask[idx] <= 0) continue;
                const su = cHR + u0 + (x - cLR);
                if (su < 0 || su >= nHR) continue;
                const sIdx = sRow + su;
                const ore = this.recSpecRe[sIdx];
                const oim = this.recSpecIm[sIdx];
                const pre = this._shPRe[idx];
                const pim = this._shPIm[idx];
                this._psiRe[idx] = ore * pre - oim * pim;
                this._psiIm[idx] = ore * pim + oim * pre;
                o2Sum += ore * ore + oim * oim;
                o2Count++;
            }
        }

        this._fieldRe.set(this._psiRe);
        this._fieldIm.set(this._psiIm);
        fftShiftInPlace(this._fieldRe, this._fieldIm, nLR);
        this.fftLR.inverse(this._fieldRe, this._fieldIm);

        let errSum = 0;
        let refSum = 0;
        for (let i = 0; i < this.totalLR; i++) {
            const fr = this._fieldRe[i] * this.scaleLR;
            const fi = this._fieldIm[i] * this.scaleLR;
            const aEst = Math.hypot(fr, fi);
            const aM = ampM[i];
            const diff = aEst - aM;
            errSum += diff * diff;
            refSum += aM * aM;
            const ratio = aM / (aEst + 1e-7);
            this._fieldRe[i] = fr * ratio;
            this._fieldIm[i] = fi * ratio;
        }

        this.fftLR.forward(this._fieldRe, this._fieldIm);
        fftShiftInPlace(this._fieldRe, this._fieldIm, nLR);

        const regP = 0.25 * (o2Sum / Math.max(1, o2Count)) + 1e-6;

        for (let y = box.minY; y <= box.maxY; y++) {
            const sv = cHR + v0 + (y - cLR);
            if (sv < 0 || sv >= nHR) continue;
            const rowOff = y * nLR;
            const sRow = sv * nHR;
            for (let x = box.minX; x <= box.maxX; x++) {
                const idx = rowOff + x;
                const m = this._shPMask[idx];
                if (m <= 0) continue;
                const su = cHR + u0 + (x - cLR);
                if (su < 0 || su >= nHR) continue;

                const sIdx = sRow + su;
                const dRe = this._fieldRe[idx] * invScale - this._psiRe[idx];
                const dIm = this._fieldIm[idx] * invScale - this._psiIm[idx];
                const ore = this.recSpecRe[sIdx];
                const oim = this.recSpecIm[sIdx];
                const pre = this._shPRe[idx];
                const pim = this._shPIm[idx];

                const pDen = pre * pre + pim * pim + regObj;
                this.recSpecRe[sIdx] = ore + alphaObj * (pre * dRe + pim * dIm) / pDen;
                this.recSpecIm[sIdx] = oim + alphaObj * (pre * dIm - pim * dRe) / pDen;

                if (doPupil && m > 0.85) {
                    const px = Math.round(x - duFrac);
                    const py = Math.round(y - dvFrac);
                    if (px >= 0 && px < nLR && py >= 0 && py < nLR) {
                        const pIdx = py * nLR + px;
                        if (this.pupilMask[pIdx] > 0.5) {
                            const oDen = ore * ore + oim * oim + regP;
                            const npr = this.estPRe[pIdx] + 0.32 * (ore * dRe + oim * dIm) / oDen;
                            const npi = this.estPIm[pIdx] + 0.32 * (ore * dIm - oim * dRe) / oDen;
                            const pm = Math.hypot(npr, npi) + 1e-7;
                            this.estPRe[pIdx] = npr / pm;
                            this.estPIm[pIdx] = npi / pm;
                        }
                    }
                }
            }
        }

        return { errSum, refSum };
    }

    /**
     * tcFPM Step 1：全局偏移 (ΔX, ΔY, Δθ) 粗校正（固定初始光瞳，多尺度退火搜索最小化 E1, Eq. 7）
     */
    _runStep1GlobalCalibrationIter(params, step1Iter) {
        const algo = params.algorithm || 'rpie';

        let bestDx = this.calibState.estGlobalDx;
        let bestDy = this.calibState.estGlobalDy;
        let bestTh = this.calibState.estGlobalThetaDeg;

        // 第 0 轮：在明场初值上先做全局 2D 粗网格扫描 + 局部精修，锁定明暗场边界大盆地
        if (step1Iter === 0) {
            let bestC = Infinity;
            for (let gx = -3.6; gx <= 3.601; gx += 0.6) {
                for (let gy = -3.6; gy <= 3.601; gy += 0.6) {
                    const c = this._evalGlobalCost(gx, gy, 0);
                    if (c < bestC) {
                        bestC = c;
                        bestDx = gx;
                        bestDy = gy;
                    }
                }
            }
            for (const step of [0.30, 0.15]) {
                let improved = true;
                let guard = 0;
                while (improved && guard < 3) {
                    improved = false;
                    guard++;
                    const cands = [
                        [bestDx + step, bestDy], [bestDx - step, bestDy],
                        [bestDx, bestDy + step], [bestDx, bestDy - step]
                    ];
                    for (let k = 0; k < cands.length; k++) {
                        const nx = clamp(cands[k][0], -4.5, 4.5);
                        const ny = clamp(cands[k][1], -4.5, 4.5);
                        const c = this._evalGlobalCost(nx, ny, 0);
                        if (c < bestC) {
                            bestC = c;
                            bestDx = nx;
                            bestDy = ny;
                            improved = true;
                        }
                    }
                }
            }
            this._applyGlobalEstimateToLeds(bestDx, bestDy, bestTh);
        }

        // 在 S1 子集上更新物谱（论文 Fig. 4：Step 1 保持理想光瞳 P0 不变）
        let errSum = 0;
        let refSum = 1e-9;
        for (let k = 0; k < this.step1Indices.length; k++) {
            const li = this.step1Indices[k];
            const res = this._updateObjectAndPupilForLed(li, algo, false);
            errSum += res.errSum;
            refSum += res.refSum;
        }

        // 退火步长几何衰减：联合优化 (ΔX, ΔY, Δθ)
        const decay = Math.pow(0.58, step1Iter);
        const stepXY = Math.max(0.05, 0.80 * decay);
        const stepTh = Math.max(0.15, 3.50 * decay);
        let bestCost = this._evalGlobalCost(bestDx, bestDy, bestTh);

        const trials = [
            [stepXY, 0, 0], [-stepXY, 0, 0],
            [0, stepXY, 0], [0, -stepXY, 0],
            [0, 0, stepTh], [0, 0, -stepTh],
            [stepXY * 0.7, stepXY * 0.7, 0], [-stepXY * 0.7, -stepXY * 0.7, 0],
            [stepXY * 0.7, -stepXY * 0.7, 0], [-stepXY * 0.7, stepXY * 0.7, 0]
        ];
        for (let t = 0; t < trials.length; t++) {
            const nx = clamp(bestDx + trials[t][0], -4.5, 4.5);
            const ny = clamp(bestDy + trials[t][1], -4.5, 4.5);
            const nt = clamp(bestTh + trials[t][2], -12.0, 12.0);
            const c = this._evalGlobalCost(nx, ny, nt);
            if (c < bestCost) {
                bestCost = c;
                bestDx = nx;
                bestDy = ny;
                bestTh = nt;
            }
        }

        const halfXY = stepXY * 0.45;
        const halfTh = stepTh * 0.45;
        const refineTrials = [
            [halfXY, 0, 0], [-halfXY, 0, 0],
            [0, halfXY, 0], [0, -halfXY, 0],
            [0, 0, halfTh], [0, 0, -halfTh]
        ];
        for (let t = 0; t < refineTrials.length; t++) {
            const nx = clamp(bestDx + refineTrials[t][0], -4.5, 4.5);
            const ny = clamp(bestDy + refineTrials[t][1], -4.5, 4.5);
            const nt = clamp(bestTh + refineTrials[t][2], -12.0, 12.0);
            const c = this._evalGlobalCost(nx, ny, nt);
            if (c < bestCost) {
                bestCost = c;
                bestDx = nx;
                bestDy = ny;
                bestTh = nt;
            }
        }

        this._applyGlobalEstimateToLeds(bestDx, bestDy, bestTh);
        if (step1Iter === TCFPM_STEP1_ITERS - 1) {
            this.calibState.step1Done = true;
            this.calibState.posErrStep1Mm = this.calibState.posErrCurrentMm;
        }

        return { errSum, refSum };
    }

    /**
     * tcFPM Step 2：对单颗 LED 执行局部退火搜索，最小化 Eq. (11) 代价 E2，更新 (Δx_j, Δy_j) ∈ [-2, 2] mm
     */
    _calibrateSingleLedFine(li, stepMm) {
        const led = this.leds[li];
        const measInt = this.measIntensities[li];
        const measAmp = this.measAmps[li];
        const hMm = this._lastHeightMm;
        const wlUm = this._lastWlUm;

        // 暗场外环采用振幅误差避免 I² ~ 10⁻⁶ 下溢，明场内环采用强度误差 Eq. (11)
        const useAmp = !led.isBrightfield;

        let bestFx = led.fineDxMm;
        let bestFy = led.fineDyMm;
        let bestCost = this._evalLedCost(led.estUCont, led.estVCont, measInt, useAmp, measAmp);

        const dDiag = stepMm * 0.7071;
        const offsets = [
            [stepMm, 0], [-stepMm, 0],
            [0, stepMm], [0, -stepMm],
            [dDiag, dDiag], [-dDiag, dDiag],
            [dDiag, -dDiag], [-dDiag, -dDiag]
        ];

        for (let k = 0; k < offsets.length; k++) {
            const nfx = clamp(bestFx + offsets[k][0], -TCFPM_FINE_BOUND_MM, TCFPM_FINE_BOUND_MM);
            const nfy = clamp(bestFy + offsets[k][1], -TCFPM_FINE_BOUND_MM, TCFPM_FINE_BOUND_MM);
            const sh = this._coordToShift(led.globalEstXMm + nfx, led.globalEstYMm + nfy, hMm, wlUm);
            const c = this._evalLedCost(sh.uCont, sh.vCont, measInt, useAmp, measAmp);
            if (c < bestCost) {
                bestCost = c;
                bestFx = nfx;
                bestFy = nfy;
            }
        }

        if (bestFx !== led.fineDxMm || bestFy !== led.fineDyMm) {
            this._updateSingleLedEstimate(led, bestFx, bestFy);
        }
    }

    /**
     * 执行一轮完整的 FPM / tcFPM 叠层迭代（自动分阶段调度 Step 1 全局校正 -> Step 2 逐珠精校 -> 叠层精修）
     */
    runOneIteration(params, iterIndex) {
        const algo = params.algorithm || 'rpie';
        const calibMode = params.calibMode || 'none';
        const useGlobal = calibMode === 'global' || calibMode === 'tcfpm';
        const useFine = calibMode === 'tcfpm';

        let errSum = 0;
        let refSum = 1e-9;

        if (useGlobal && iterIndex < TCFPM_STEP1_ITERS) {
            // 阶段 1：全局偏移 (ΔX, ΔY, Δθ) 粗校正
            this.calibState.phase = 'step1';
            const res = this._runStep1GlobalCalibrationIter(params, iterIndex);
            errSum = res.errSum;
            refSum = res.refSum;
        } else {
            const step2Offset = useGlobal ? (iterIndex - TCFPM_STEP1_ITERS) : iterIndex;
            // 先给全部 S2 LED 2 轮预热填充外环高频频谱，再启动 14 轮逐珠精校 (Step 2)
            const warmupIters = 2;
            const doFineThisIter = useFine && step2Offset >= warmupIters && step2Offset < warmupIters + TCFPM_STEP2_ITERS;
            // 在位置校准稳定后再开启光瞳像差恢复，防止位置误差被光瞳线性相位斜坡吸收
            const pupilStart = useFine ? (TCFPM_STEP1_ITERS + warmupIters + 4) : (useGlobal ? (TCFPM_STEP1_ITERS + 2) : 1);
            const doPupil = params.recoverPupil && iterIndex >= pupilStart && algo !== 'gs';

            if (doFineThisIter) {
                this.calibState.phase = 'step2';
            } else {
                this.calibState.phase = 'refine';
            }

            const fineIdx = step2Offset - warmupIters;
            const fineStepMm = doFineThisIter
                ? Math.max(0.03, 0.45 * Math.pow(0.78, fineIdx))
                : 0;

            for (let li = 0; li < this.leds.length; li++) {
                if (doFineThisIter) {
                    this._calibrateSingleLedFine(li, fineStepMm);
                }
                const res = this._updateObjectAndPupilForLed(li, algo, doPupil);
                errSum += res.errSum;
                refSum += res.refSum;
            }

            if (doFineThisIter) {
                this._refreshPositionErrorStats();
            }
        }

        this._updateSpatialFromSpectrum();
        const err = this.computeReconstructionErrors();
        return {
            dataRmse: Math.sqrt(errSum / refSum),
            ampRmse: err.ampRmse,
            phaseRmse: err.phaseRmse,
            intensityCC: err.intensityCC,
            phaseCC: err.phaseCC,
            posErrMeanMm: this.calibState.posErrCurrentMm,
            posErrMaxMm: this.calibState.posErrMaxMm,
            calibPhase: this.calibState.phase
        };
    }

    _updateSpatialFromSpectrum() {
        this.recObjRe.set(this.recSpecRe);
        this.recObjIm.set(this.recSpecIm);
        fftShiftInPlace(this.recObjRe, this.recObjIm, this.nHR);
        this.fftHR.inverse(this.recObjRe, this.recObjIm);

        // 盲 DC 全局相位对齐（不接触真值）
        const dcIdx = this.cHR * this.nHR + this.cHR;
        const dcPhase = Math.atan2(this.recSpecIm[dcIdx], this.recSpecRe[dcIdx]);
        const cosD = Math.cos(-dcPhase);
        const sinD = Math.sin(-dcPhase);

        let maxLog = 1e-6;
        for (let i = 0; i < this.totalHR; i++) {
            const re = this.recObjRe[i];
            const im = this.recObjIm[i];
            this.recAmp[i] = Math.hypot(re, im);
            const ar = re * cosD - im * sinD;
            const ai = re * sinD + im * cosD;
            this.recPhase[i] = Math.atan2(ai, ar);

            const lg = Math.log1p(Math.hypot(this.recSpecRe[i], this.recSpecIm[i]) * 0.08);
            this.specMagLog[i] = lg;
            if (lg > maxLog) maxLog = lg;
        }
        const invMax = 1 / maxLog;
        for (let i = 0; i < this.totalHR; i++) {
            this.specMagLog[i] *= invMax;
        }
    }

    /**
     * 计算重建振幅/相位 RMSE 及论文 Fig. 6 所用强度/相位皮尔逊相关系数 (CC)
     */
    computeReconstructionErrors() {
        const total = this.totalHR;
        let dotRe = 0;
        let dotIm = 0;
        for (let i = 0; i < total; i++) {
            const tre = this.trueAmp[i] * Math.cos(this.truePhase[i]);
            const tim = this.trueAmp[i] * Math.sin(this.truePhase[i]);
            const rre = this.recObjRe[i];
            const rim = this.recObjIm[i];
            dotRe += rre * tre + rim * tim;
            dotIm += rim * tre - rre * tim;
        }
        const gPh = Math.atan2(dotIm, dotRe);
        const cG = Math.cos(-gPh);
        const sG = Math.sin(-gPh);

        let aSum = 0;
        let pSum = 0;
        let meanTI = 0;
        let meanRI = 0;
        let meanTP = 0;
        let meanRP = 0;

        const alignedPh = this._tmpMask;
        for (let i = 0; i < total; i++) {
            const ta = this.trueAmp[i];
            const ra = this.recAmp[i];
            const da = ra - ta;
            aSum += da * da;
            meanTI += ta * ta;
            meanRI += ra * ra;

            const rre = this.recObjRe[i] * cG - this.recObjIm[i] * sG;
            const rim = this.recObjRe[i] * sG + this.recObjIm[i] * cG;
            let rp = Math.atan2(rim, rre);
            let dp = rp - this.truePhase[i];
            while (dp > Math.PI) dp -= 2 * Math.PI;
            while (dp < -Math.PI) dp += 2 * Math.PI;
            pSum += dp * dp;
            const unwrappedRP = this.truePhase[i] + dp;
            alignedPh[i] = unwrappedRP;
            meanTP += this.truePhase[i];
            meanRP += unwrappedRP;
        }
        meanTI /= total;
        meanRI /= total;
        meanTP /= total;
        meanRP /= total;

        let covI = 0, varTI = 0, varRI = 0;
        let covP = 0, varTP = 0, varRP = 0;
        for (let i = 0; i < total; i++) {
            const ti = this.trueAmp[i] * this.trueAmp[i] - meanTI;
            const ri = this.recAmp[i] * this.recAmp[i] - meanRI;
            covI += ti * ri;
            varTI += ti * ti;
            varRI += ri * ri;

            const tp = this.truePhase[i] - meanTP;
            const rp = alignedPh[i] - meanRP;
            covP += tp * rp;
            varTP += tp * tp;
            varRP += rp * rp;
        }

        const intensityCC = (varTI > 1e-12 && varRI > 1e-12) ? (covI / Math.sqrt(varTI * varRI)) : 0;
        const phaseCC = (varTP > 1e-12 && varRP > 1e-12) ? (covP / Math.sqrt(varTP * varRP)) : 0;

        return {
            ampRmse: Math.sqrt(aSum / total),
            phaseRmse: Math.sqrt(pSum / total),
            intensityCC: clamp(intensityCC, -1, 1),
            phaseCC: clamp(phaseCC, -1, 1)
        };
    }
}
