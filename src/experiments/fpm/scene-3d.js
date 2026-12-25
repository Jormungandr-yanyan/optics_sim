/**
 * 傅里叶叠层显微 (FPM / tcFPM) 1:1 SI 米制经典无限远立式显微光学平台 (FpmScene3D)
 * 严格遵循 AGENTS.md 规范，全部器件位于 1500 × 600 mm 蜂窝隔振平台边界内（x ∈ [-0.750, +0.750], z ∈ [-0.300, +0.300]）：
 * - 经典无限远显微光路 (M = f_TL / f_obj)：
 *     1. 底部可编程 LED 阵列（环形 69 颗 MP-1616 圆盘 PCB 或 7×7 / 9×9 矩形 PCB），实时呈现全局偏移 (ΔX, ΔY, Δθ) 与参考光轴准星
 *     2. XY 精密载物台 (Thorlabs XYFM1/M)：Y_SAMPLE = 140 mm
 *     3. 无限远校正物镜 (Olympus PLN2X / Thorlabs RMS4X / Nikon CFI Plan Fluor 10×)：1:1 真实齐焦距与工作距
 *     4. 无限远平行光段 (∞) + 后焦面合成频谱全息环 (Y_PUPIL = 252 mm)：严格平行准直光线
 *     5. 对应标准焦距无限远筒镜 (Y_TUBE = 312 mm)：Olympus UIS2 配 Thorlabs TTL180-A (f=180mm)，Nikon CFI60 配 Thorlabs ITL200 (f=200mm)
 *     6. FLIR Blackfly S IMX264 CMOS 相机：严格位于筒镜 1:1 后焦面 Y_CMOS = Y_TUBE + f_TL (492 mm / 512 mm)
 * - 立柱导轨：Thorlabs XT66-750（66 × 66 × 590 mm）+ 60 mm 四杆精密不锈钢笼式光路
 */
import { BENCH_METRICS, WAVELENGTHS, mm } from '../../core/catalog.js';
import { disposeObject } from '../../engine/lab-stage.js';
import { createLabelSprite } from '../../engine/textures.js';
import { FPM_OBJECTIVES, FPM_LED_LAYOUTS } from './engine.js';

export const FPM_FOCUS_LABELS = Object.freeze({
    table:      '隔振平台',
    column:     'XT66 立式机架',
    led:        '可编程 LED 阵列',
    sample:     'XY 精密载物台',
    objective:  '无限远显微物镜',
    tubelens:   '匹配无限远筒镜',
    cmos:       'FLIR CMOS 相机',
    controller: '同步控制器'
});

const X_AXIS    = 0.000;
const Z_AXIS    = mm(25);
const COLUMN_Z  = mm(-115);

const Y_SAMPLE  = mm(140);
const Y_PUPIL   = mm(252);
const Y_TUBE    = mm(312);

const CTRL_X    = mm(-280);
const CTRL_Z    = mm(40);

function createTiltedBeamCone(pStart, pEnd, rStart, rEnd, colorHex, opacity) {
    const THREE = window.THREE;
    const dir = new THREE.Vector3().subVectors(pEnd, pStart);
    const len = Math.max(mm(0.5), dir.length());
    const geo = new THREE.CylinderGeometry(rEnd, rStart, len, 20, 1, true);
    const mat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(pStart).addScaledVector(dir, 0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    return mesh;
}

export class FpmScene3D {
    constructor(stage, canvases, store, engine) {
        this.stage = stage;
        this.canvases = canvases;
        this.store = store;
        this.engine = engine;

        this.ledArrayGroup = null;
        this.opticalHeadGroup = null; // 动态包含：无限远物镜 + 60mm 笼式杆 + 匹配筒镜 + 对应焦距 f_TL 处 CMOS 相机
        this.ribbonCableMesh = null;
        this.raysGroup = null;
        this.beamGlowGroup = null;
        this.ledPointLight = null;

        this.texSample = null;
        this.texSpectrum3D = null;
        this.texCmos = null;

        this.ledEmissiveMats = [];
        this.staticLabels = [];
        this.dynamicLabels = [];
        this.photons = [];
        this._stopTick = null;
        this._onTickExternal = null;
    }

    getObjectiveSpec() {
        return FPM_OBJECTIVES[this.store.params.objectiveKey] || FPM_OBJECTIVES['4x'];
    }

    getLedPlaneY() {
        return Math.max(mm(34), Y_SAMPLE - mm(this.store.params.ledHeightMm));
    }

    getOpticalElevationMetrics() {
        const obj = this.getObjectiveSpec();
        const slideTopY = Y_SAMPLE + mm(8.4);
        const visualWdMm = Math.max(9.5, obj.wdMm);
        const yObjTip = slideTopY + mm(visualWdMm);
        const objLen = mm(Math.min(54, Math.max(38, obj.parfocalMm * 0.88)));
        const yObjTop = yObjTip + objLen;
        const yTube = Y_TUBE;
        const yCmos = yTube + mm(obj.tubeLensFocalMm); // 严格 1:1 SI 匹配筒镜焦距 f_TL (180 mm 或 200 mm)
        return { obj, slideTopY, yObjTip, yObjTop, yTube, yCmos };
    }

    mount(onTickExternal) {
        if (!this.stage.ready) return;
        const THREE = window.THREE;
        const root = this.stage.experimentRoot;
        this._onTickExternal = onTickExternal || null;

        const wl = WAVELENGTHS[this.store.params.wavelength] || WAVELENGTHS.green;
        this.ledPointLight = new THREE.PointLight(wl.hex, 0.35, 0.36, 2);
        this.ledPointLight.position.set(X_AXIS, this.getLedPlaneY() + mm(18), Z_AXIS);
        root.add(this.ledPointLight);

        root.add(this._createColumn());
        root.add(this._createControllerBox());
        root.add(this._createSampleStage());
        root.add(this._createPupilRing());

        this.raysGroup = new THREE.Group();
        root.add(this.raysGroup);

        this.beamGlowGroup = new THREE.Group();
        root.add(this.beamGlowGroup);

        this.rebuildDynamicHardware();
        this.setCameraPreset('iso');

        this._stopTick = this.stage.onTick(() => {
            if (this._onTickExternal) this._onTickExternal();
            this._tickPhotons();
        });
    }

    _createColumn() {
        const THREE = window.THREE;
        const { TABLE_TOP_Y } = BENCH_METRICS;
        const group = new THREE.Group();

        const blackMat = new THREE.MeshStandardMaterial({ color: 0x151a24, metalness: 0.66, roughness: 0.34 });
        const darkMat  = new THREE.MeshStandardMaterial({ color: 0x263042, metalness: 0.74, roughness: 0.28 });
        const steelMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.94, roughness: 0.16 });
        const eoBlue   = new THREE.MeshStandardMaterial({ color: 0x0284c7, metalness: 0.72, roughness: 0.28 });

        // 1. 底部法兰底板 (150 × 12 × 150 mm) + 4 颗 M6 锁紧螺栓
        const baseH = mm(12);
        const base = new THREE.Mesh(new THREE.BoxGeometry(mm(150), baseH, mm(150)), blackMat);
        base.position.set(X_AXIS, TABLE_TOP_Y + baseH / 2, COLUMN_Z);
        group.add(base);

        const accent = new THREE.Mesh(new THREE.BoxGeometry(mm(151), mm(2.5), mm(151)), eoBlue);
        accent.position.set(X_AXIS, TABLE_TOP_Y + mm(3), COLUMN_Z);
        group.add(accent);

        [[-mm(58), -mm(58)], [mm(58), -mm(58)], [-mm(58), mm(58)], [mm(58), mm(58)]].forEach(([bx, bz]) => {
            const bolt = new THREE.Mesh(new THREE.CylinderGeometry(mm(5.0), mm(5.0), mm(10), 12), steelMat);
            bolt.position.set(X_AXIS + bx, TABLE_TOP_Y + baseH + mm(3), COLUMN_Z + bz);
            group.add(bolt);
        });

        // 2. Thorlabs XT66-750 垂直光学立柱 (66 × 580 × 66 mm，完整容纳 1:1 f_TL=200mm 无限远成像光路)
        const colH = mm(580);
        const col = new THREE.Mesh(new THREE.BoxGeometry(mm(66), colH, mm(66)), blackMat);
        col.position.set(X_AXIS, TABLE_TOP_Y + baseH + colH / 2, COLUMN_Z);
        group.add(col);

        // 立柱前侧毫米刻度尺（受光 MeshStandardMaterial，暗室不自发泛白）
        const sc = document.createElement('canvas');
        sc.width = 64; sc.height = 512;
        const sctx = sc.getContext('2d');
        sctx.fillStyle = '#18202e'; sctx.fillRect(0, 0, 64, 512);
        sctx.strokeStyle = '#cbd5e1';
        for (let i = 0; i < 64; i++) {
            const y = i * 8 + 4;
            sctx.lineWidth = (i % 8 === 0) ? 2.5 : 1.2;
            sctx.beginPath(); sctx.moveTo(0, y); sctx.lineTo((i % 8 === 0) ? 32 : 18, y); sctx.stroke();
        }
        const scaleTex = new THREE.CanvasTexture(sc);
        scaleTex.wrapT = THREE.RepeatWrapping;
        scaleTex.repeat.set(1, 5);
        const strip = new THREE.Mesh(
            new THREE.PlaneGeometry(mm(12), colH - mm(18)),
            new THREE.MeshStandardMaterial({ map: scaleTex, roughness: 0.45, metalness: 0.25 })
        );
        strip.position.set(X_AXIS + mm(20), TABLE_TOP_Y + baseH + colH / 2, COLUMN_Z + mm(33.4));
        group.add(strip);

        [-mm(36), mm(36)].forEach(sx => {
            const gusset = new THREE.Mesh(new THREE.BoxGeometry(mm(8), mm(96), mm(68)), darkMat);
            gusset.position.set(X_AXIS + sx, TABLE_TOP_Y + baseH + mm(48), COLUMN_Z + mm(32));
            group.add(gusset);
        });

        return group;
    }

    _createControllerBox() {
        const THREE = window.THREE;
        const { TABLE_TOP_Y } = BENCH_METRICS;
        const g = new THREE.Group();

        const chassisMat = new THREE.MeshStandardMaterial({ color: 0x1a2230, metalness: 0.62, roughness: 0.36 });
        const panelMat   = new THREE.MeshStandardMaterial({ color: 0x0f1520, metalness: 0.45, roughness: 0.50 });
        const steelMat   = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.90, roughness: 0.20 });

        const boxW = mm(120);
        const boxH = mm(44);
        const boxD = mm(86);
        const box = new THREE.Mesh(new THREE.BoxGeometry(boxW, boxH, boxD), chassisMat);
        box.position.y = TABLE_TOP_Y + boxH / 2;
        g.add(box);

        const front = new THREE.Mesh(new THREE.BoxGeometry(boxW - mm(8), boxH - mm(8), mm(2)), panelMat);
        front.position.set(0, TABLE_TOP_Y + boxH / 2, boxD / 2 + mm(0.8));
        g.add(front);

        const oc = document.createElement('canvas');
        oc.width = 256; oc.height = 96;
        const octx = oc.getContext('2d');
        octx.fillStyle = '#050b14'; octx.fillRect(0, 0, 256, 96);
        octx.strokeStyle = '#0a84ff'; octx.lineWidth = 3; octx.strokeRect(3, 3, 250, 90);
        octx.fillStyle = '#30d158'; octx.font = 'bold 19px monospace';
        octx.fillText('tcFPM SYNC-MCU', 14, 34);
        octx.fillStyle = '#64d2ff'; octx.font = '14px monospace';
        octx.fillText('ANNULAR 69 / MATRIX', 14, 60);
        octx.fillStyle = '#94a3b8'; octx.font = '13px monospace';
        octx.fillText('INF-OPTICS · TRIG', 14, 82);

        const oledTex = new THREE.CanvasTexture(oc);
        const oled = new THREE.Mesh(
            new THREE.PlaneGeometry(mm(58), mm(22)),
            new THREE.MeshStandardMaterial({
                map: oledTex,
                emissive: 0xffffff,
                emissiveMap: oledTex,
                emissiveIntensity: 0.65,
                roughness: 0.30,
                metalness: 0.05
            })
        );
        oled.position.set(-mm(18), TABLE_TOP_Y + boxH / 2 + mm(1), boxD / 2 + mm(2.2));
        g.add(oled);

        const knob = new THREE.Mesh(new THREE.CylinderGeometry(mm(7.5), mm(7.5), mm(7), 20), steelMat);
        knob.rotation.x = Math.PI / 2;
        knob.position.set(mm(34), TABLE_TOP_Y + boxH / 2 + mm(4), boxD / 2 + mm(4));
        g.add(knob);

        const bnc = new THREE.Mesh(new THREE.CylinderGeometry(mm(4.0), mm(4.0), mm(8), 14), steelMat);
        bnc.rotation.x = Math.PI / 2;
        bnc.position.set(mm(34), TABLE_TOP_Y + boxH / 2 - mm(10), boxD / 2 + mm(4.5));
        g.add(bnc);

        const lbl = createLabelSprite('同步控制器', 'rgba(100, 210, 255, 0.55)', this.store.view.showLabels);
        lbl.position.set(0, TABLE_TOP_Y + boxH + mm(24), 0);
        g.add(lbl);
        this.staticLabels.push(lbl);

        g.position.set(CTRL_X, 0, CTRL_Z);
        return g;
    }

    _createSampleStage() {
        const THREE = window.THREE;
        const group = new THREE.Group();

        const blackMat    = new THREE.MeshStandardMaterial({ color: 0x151a24, metalness: 0.65, roughness: 0.35 });
        const gunmetalMat = new THREE.MeshStandardMaterial({ color: 0x263042, metalness: 0.74, roughness: 0.28 });
        const steelMat    = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.94, roughness: 0.16 });
        const brassMat    = new THREE.MeshStandardMaterial({ color: 0xd9a05b, metalness: 0.85, roughness: 0.26 });

        const stageOuter = mm(96);
        const holeR = mm(24);
        const shape = new THREE.Shape();
        shape.moveTo(-stageOuter / 2, -stageOuter / 2);
        shape.lineTo( stageOuter / 2, -stageOuter / 2);
        shape.lineTo( stageOuter / 2,  stageOuter / 2);
        shape.lineTo(-stageOuter / 2,  stageOuter / 2);
        shape.closePath();
        const hole = new THREE.Path();
        hole.absarc(0, 0, holeR, 0, Math.PI * 2, true);
        shape.holes.push(hole);

        const stageGeo = new THREE.ExtrudeGeometry(shape, {
            depth: mm(11), bevelEnabled: true, bevelSize: mm(1), bevelThickness: mm(1), curveSegments: 32
        });
        stageGeo.center();
        stageGeo.rotateX(Math.PI / 2);
        const stagePlate = new THREE.Mesh(stageGeo, blackMat);
        stagePlate.position.set(X_AXIS, Y_SAMPLE, Z_AXIS);
        group.add(stagePlate);

        const armSpan = (Z_AXIS - stageOuter / 2) - COLUMN_Z;
        const arm = new THREE.Mesh(new THREE.BoxGeometry(mm(46), mm(12), Math.max(mm(20), armSpan + mm(10))), blackMat);
        arm.position.set(X_AXIS, Y_SAMPLE, COLUMN_Z + armSpan / 2);
        group.add(arm);

        const carriage = new THREE.Mesh(new THREE.BoxGeometry(mm(78), mm(34), mm(76)), gunmetalMat);
        carriage.position.set(X_AXIS, Y_SAMPLE, COLUMN_Z);
        group.add(carriage);

        const xSleeve = new THREE.Mesh(new THREE.CylinderGeometry(mm(4.0), mm(4.0), mm(18), 16), steelMat);
        xSleeve.rotation.z = Math.PI / 2; xSleeve.position.set(X_AXIS + stageOuter / 2 + mm(9), Y_SAMPLE, Z_AXIS + mm(16)); group.add(xSleeve);
        const xThimble = new THREE.Mesh(new THREE.CylinderGeometry(mm(5.4), mm(5.4), mm(20), 20), blackMat);
        xThimble.rotation.z = Math.PI / 2; xThimble.position.set(X_AXIS + stageOuter / 2 + mm(26), Y_SAMPLE, Z_AXIS + mm(16)); group.add(xThimble);
        const xRatchet = new THREE.Mesh(new THREE.CylinderGeometry(mm(3.4), mm(3.4), mm(7), 14), brassMat);
        xRatchet.rotation.z = Math.PI / 2; xRatchet.position.set(X_AXIS + stageOuter / 2 + mm(39), Y_SAMPLE, Z_AXIS + mm(16)); group.add(xRatchet);

        const zSleeve = new THREE.Mesh(new THREE.CylinderGeometry(mm(4.0), mm(4.0), mm(18), 16), steelMat);
        zSleeve.rotation.x = Math.PI / 2; zSleeve.position.set(X_AXIS - mm(18), Y_SAMPLE, Z_AXIS + stageOuter / 2 + mm(9)); group.add(zSleeve);
        const zThimble = new THREE.Mesh(new THREE.CylinderGeometry(mm(5.4), mm(5.4), mm(20), 20), blackMat);
        zThimble.rotation.x = Math.PI / 2; zThimble.position.set(X_AXIS - mm(18), Y_SAMPLE, Z_AXIS + stageOuter / 2 + mm(26)); group.add(zThimble);
        const zRatchet = new THREE.Mesh(new THREE.CylinderGeometry(mm(3.4), mm(3.4), mm(7), 14), brassMat);
        zRatchet.rotation.x = Math.PI / 2; zRatchet.position.set(X_AXIS - mm(18), Y_SAMPLE, Z_AXIS + stageOuter / 2 + mm(39)); group.add(zRatchet);

        const slideMat = new THREE.MeshPhysicalMaterial({
            color: 0xbae6fd, transparent: true, opacity: 0.30, roughness: 0.08, metalness: 0.05
        });
        const slide = new THREE.Mesh(new THREE.BoxGeometry(mm(76), mm(1.6), mm(26)), slideMat);
        slide.position.set(X_AXIS, Y_SAMPLE + mm(7.2), Z_AXIS);
        group.add(slide);

        [-mm(30), mm(30)].forEach(cx => {
            const clip = new THREE.Mesh(new THREE.BoxGeometry(mm(11), mm(1.5), mm(6)), steelMat);
            clip.position.set(X_AXIS + cx, Y_SAMPLE + mm(9.0), Z_AXIS + mm(11));
            group.add(clip);
        });

        this.texSample = new THREE.CanvasTexture(this.canvases.sample3DCanvas);
        this.texSample.minFilter = THREE.LinearFilter;
        this.texSample.magFilter = THREE.NearestFilter;

        const patch = new THREE.Mesh(
            new THREE.PlaneGeometry(mm(26), mm(26)),
            new THREE.MeshBasicMaterial({ map: this.texSample, side: THREE.DoubleSide })
        );
        patch.rotation.x = -Math.PI / 2;
        patch.position.set(X_AXIS, Y_SAMPLE + mm(8.4), Z_AXIS);
        group.add(patch);

        const border = new THREE.LineSegments(
            new THREE.EdgesGeometry(new THREE.BoxGeometry(mm(27), mm(0.6), mm(27))),
            new THREE.LineBasicMaterial({ color: 0xff9f0a, transparent: true, opacity: 0.88 })
        );
        border.position.set(X_AXIS, Y_SAMPLE + mm(8.4), Z_AXIS);
        group.add(border);

        const lbl = createLabelSprite('XY 载物台', 'rgba(255, 159, 10, 0.72)', this.store.view.showLabels);
        lbl.position.set(X_AXIS - mm(80), Y_SAMPLE + mm(12), Z_AXIS);
        group.add(lbl);
        this.staticLabels.push(lbl);

        return group;
    }

    _createPupilRing() {
        const THREE = window.THREE;
        const group = new THREE.Group();

        this.texSpectrum3D = new THREE.CanvasTexture(this.canvases.specCanvas);
        this.texSpectrum3D.minFilter = THREE.LinearFilter;
        this.texSpectrum3D.magFilter = THREE.NearestFilter;

        const specDisc = new THREE.Mesh(
            new THREE.CircleGeometry(mm(20), 36),
            new THREE.MeshBasicMaterial({ map: this.texSpectrum3D, transparent: true, opacity: 0.86, side: THREE.DoubleSide })
        );
        specDisc.rotation.x = -Math.PI / 2;
        specDisc.position.set(X_AXIS, Y_PUPIL, Z_AXIS);
        group.add(specDisc);

        const pupilRing = new THREE.Mesh(
            new THREE.TorusGeometry(mm(20.6), mm(0.85), 10, 40),
            new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.65, roughness: 0.30 })
        );
        pupilRing.rotation.x = Math.PI / 2;
        pupilRing.position.set(X_AXIS, Y_PUPIL, Z_AXIS);
        group.add(pupilRing);

        const lbl = createLabelSprite('无限远平行光段 (∞)', 'rgba(56, 189, 248, 0.62)', this.store.view.showLabels);
        lbl.position.set(X_AXIS - mm(82), (Y_PUPIL + Y_TUBE) * 0.5, Z_AXIS);
        group.add(lbl);
        this.staticLabels.push(lbl);

        return group;
    }

    /**
     * 构建动态经典无限远光学头部：无限远物镜 + 60mm 四杆笼式光路 + 对应标准焦距筒镜 + 位于 f_TL 处的 CMOS 相机
     */
    _createOpticalHeadAssembly() {
        const THREE = window.THREE;
        const { TABLE_TOP_Y } = BENCH_METRICS;
        const group = new THREE.Group();
        const { obj, yObjTip, yObjTop, yTube, yCmos } = this.getOpticalElevationMetrics();

        const blackMat  = new THREE.MeshStandardMaterial({ color: 0x151a24, metalness: 0.68, roughness: 0.30 });
        const bodyMat   = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.68, roughness: 0.32 });
        const chromeMat = new THREE.MeshStandardMaterial({ color: 0xdbeafe, metalness: 0.92, roughness: 0.16 });
        const steelMat  = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.94, roughness: 0.16 });
        const ringMat   = new THREE.MeshStandardMaterial({ color: obj.ringColor, metalness: 0.25, roughness: 0.38 });
        const glassMat  = new THREE.MeshPhysicalMaterial({
            color: 0x67e8f9, transparent: true, opacity: 0.40, roughness: 0.05, metalness: 0.08, side: THREE.DoubleSide
        });

        const plateW = mm(76);
        const armSpan = (Z_AXIS - plateW / 2) - COLUMN_Z;

        // 1. 无限远校正物镜安装板、立柱滑块、调焦手轮与阶梯物镜筒
        const objLen = yObjTop - yObjTip;
        const objPlate = new THREE.Mesh(new THREE.BoxGeometry(plateW, mm(10), plateW), blackMat);
        objPlate.position.set(X_AXIS, yObjTop, Z_AXIS);
        group.add(objPlate);

        const objArm = new THREE.Mesh(new THREE.BoxGeometry(mm(44), mm(12), Math.max(mm(20), armSpan + mm(10))), blackMat);
        objArm.position.set(X_AXIS, yObjTop, COLUMN_Z + armSpan / 2);
        group.add(objArm);

        const objCarriage = new THREE.Mesh(new THREE.BoxGeometry(mm(78), mm(32), mm(76)), blackMat);
        objCarriage.position.set(X_AXIS, yObjTop, COLUMN_Z);
        group.add(objCarriage);

        const focusKnob = new THREE.Mesh(new THREE.CylinderGeometry(mm(11), mm(11), mm(12), 24), chromeMat);
        focusKnob.rotation.z = Math.PI / 2;
        focusKnob.position.set(X_AXIS + mm(45), yObjTop, COLUMN_Z);
        group.add(focusKnob);

        const upperBarrel = new THREE.Mesh(new THREE.CylinderGeometry(mm(17.5), mm(17.5), objLen * 0.52, 32), chromeMat);
        upperBarrel.position.set(X_AXIS, yObjTop - mm(5) - objLen * 0.26, Z_AXIS);
        group.add(upperBarrel);

        const colorBand = new THREE.Mesh(new THREE.CylinderGeometry(mm(18.1), mm(18.1), mm(4.2), 32), ringMat);
        colorBand.position.set(X_AXIS, yObjTop - mm(5) - objLen * 0.34, Z_AXIS);
        group.add(colorBand);

        const taper = new THREE.Mesh(new THREE.CylinderGeometry(mm(16.0), mm(10.5), objLen * 0.42, 32), blackMat);
        taper.position.set(X_AXIS, yObjTip + objLen * 0.21, Z_AXIS);
        group.add(taper);

        const frontLens = new THREE.Mesh(new THREE.CylinderGeometry(mm(7.8), mm(7.8), mm(1.8), 24), glassMat);
        frontLens.position.set(X_AXIS, yObjTip + mm(0.5), Z_AXIS);
        group.add(frontLens);

        const objLbl = createLabelSprite(`无限远物镜 ${obj.label} (f=${obj.fObjMm}mm)`, 'rgba(100, 210, 255, 0.78)', this.store.view.showLabels);
        objLbl.position.set(X_AXIS + mm(84), (yObjTop + yObjTip) * 0.5, Z_AXIS);
        group.add(objLbl);
        this.dynamicLabels.push(objLbl);

        // 2. 60 mm 四杆精密不锈钢笼式支撑杆（贯通物镜座 -> 匹配筒镜 -> 1:1 焦距处 CMOS）
        const cageStart = yObjTop - mm(4);
        const cageEnd = yCmos - mm(4);
        const cageLen = cageEnd - cageStart;
        const cageR = mm(30);
        [[-cageR, -cageR], [-cageR, cageR], [cageR, -cageR], [cageR, cageR]].forEach(([rx, rz]) => {
            const rod = new THREE.Mesh(new THREE.CylinderGeometry(mm(3.0), mm(3.0), cageLen, 14), steelMat);
            rod.position.set(X_AXIS + rx, (cageStart + cageEnd) / 2, Z_AXIS + rz);
            group.add(rod);
        });

        // 3. 对应标准焦距无限远筒镜 (TTL180-A f=180mm / ITL200 f=200mm)
        const tubePlate = new THREE.Mesh(new THREE.BoxGeometry(plateW, mm(12), plateW), blackMat);
        tubePlate.position.set(X_AXIS, yTube, Z_AXIS);
        group.add(tubePlate);

        const tubeBarrel = new THREE.Mesh(new THREE.CylinderGeometry(mm(27), mm(27), mm(22), 32, 1, true), blackMat);
        tubeBarrel.position.set(X_AXIS, yTube, Z_AXIS);
        group.add(tubeBarrel);

        const tubeAccent = new THREE.Mesh(
            new THREE.TorusGeometry(mm(27.3), mm(1.1), 10, 36),
            new THREE.MeshStandardMaterial({ color: obj.tubeLensFocalMm === 200 ? 0xf59e0b : 0x0ea5e9, metalness: 0.7, roughness: 0.25 })
        );
        tubeAccent.rotation.x = Math.PI / 2;
        tubeAccent.position.set(X_AXIS, yTube, Z_AXIS);
        group.add(tubeAccent);

        const lensGeo = new THREE.SphereGeometry(mm(23), 32, 24);
        lensGeo.scale(1, 0.22, 1);
        const lens = new THREE.Mesh(lensGeo, glassMat);
        lens.position.set(X_AXIS, yTube, Z_AXIS);
        group.add(lens);

        const tubeArm = new THREE.Mesh(new THREE.BoxGeometry(mm(42), mm(11), Math.max(mm(20), armSpan + mm(10))), blackMat);
        tubeArm.position.set(X_AXIS, yTube, COLUMN_Z + armSpan / 2);
        group.add(tubeArm);

        const tubeCarriage = new THREE.Mesh(new THREE.BoxGeometry(mm(78), mm(28), mm(76)), blackMat);
        tubeCarriage.position.set(X_AXIS, yTube, COLUMN_Z);
        group.add(tubeCarriage);

        const tubeLbl = createLabelSprite(`筒镜 ${obj.tubeLensShort}`, 'rgba(100, 210, 255, 0.72)', this.store.view.showLabels);
        tubeLbl.position.set(X_AXIS + mm(86), yTube, Z_AXIS);
        group.add(tubeLbl);
        this.dynamicLabels.push(tubeLbl);

        // 4. 筒镜后焦距 f_TL 1:1 尺寸标尺线 (Y_TUBE -> Y_CMOS)
        const dimX = X_AXIS + mm(44);
        const dimMat = new THREE.LineBasicMaterial({ color: 0x64d2ff, transparent: true, opacity: 0.45 });
        group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(dimX, yTube, Z_AXIS),
            new THREE.Vector3(dimX, yCmos, Z_AXIS)
        ]), dimMat));
        [yTube, yCmos].forEach(yy => {
            group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([
                new THREE.Vector3(dimX - mm(4), yy, Z_AXIS),
                new THREE.Vector3(dimX + mm(4), yy, Z_AXIS)
            ]), dimMat));
        });
        const fLbl = createLabelSprite(`f_TL = ${obj.tubeLensFocalMm} mm`, 'rgba(100, 210, 255, 0.58)', this.store.view.showLabels);
        fLbl.position.set(dimX + mm(42), (yTube + yCmos) * 0.5, Z_AXIS);
        group.add(fLbl);
        this.dynamicLabels.push(fLbl);

        // 5. FLIR Blackfly S IMX264 科研工业相机（严格定位于筒镜后焦面 Y_CMOS）
        const topPlate = new THREE.Mesh(new THREE.BoxGeometry(plateW, mm(10), plateW), blackMat);
        topPlate.position.set(X_AXIS, yCmos - mm(8), Z_AXIS);
        group.add(topPlate);

        const cmosArm = new THREE.Mesh(new THREE.BoxGeometry(mm(42), mm(10), Math.max(mm(20), armSpan + mm(10))), blackMat);
        cmosArm.position.set(X_AXIS, yCmos - mm(8), COLUMN_Z + armSpan / 2);
        group.add(cmosArm);

        const cmosCarriage = new THREE.Mesh(new THREE.BoxGeometry(mm(78), mm(26), mm(76)), blackMat);
        cmosCarriage.position.set(X_AXIS, yCmos - mm(8), COLUMN_Z);
        group.add(cmosCarriage);

        const flange = new THREE.Mesh(new THREE.CylinderGeometry(mm(16), mm(16), mm(12), 28), blackMat);
        flange.position.set(X_AXIS, yCmos, Z_AXIS);
        group.add(flange);

        const focalRing = new THREE.Mesh(
            new THREE.TorusGeometry(mm(17.5), mm(0.8), 10, 32),
            new THREE.MeshStandardMaterial({ color: 0xbf5af2, metalness: 0.65, roughness: 0.30 })
        );
        focalRing.rotation.x = Math.PI / 2;
        focalRing.position.set(X_AXIS, yCmos - mm(2), Z_AXIS);
        group.add(focalRing);

        if (!this.texCmos) {
            this.texCmos = new THREE.CanvasTexture(this.canvases.lrCanvas);
            this.texCmos.minFilter = THREE.LinearFilter;
            this.texCmos.magFilter = THREE.NearestFilter;
        }
        const die = new THREE.Mesh(
            new THREE.PlaneGeometry(mm(22), mm(22)),
            new THREE.MeshBasicMaterial({ map: this.texCmos, side: THREE.DoubleSide })
        );
        die.rotation.x = Math.PI / 2;
        die.position.set(X_AXIS, yCmos - mm(3.2), Z_AXIS);
        group.add(die);

        const bodyH = mm(46);
        const bodyW = mm(44);
        const camBody = new THREE.Mesh(new THREE.BoxGeometry(bodyW, bodyH, bodyW), bodyMat);
        camBody.position.set(X_AXIS, yCmos + mm(6) + bodyH / 2, Z_AXIS);
        group.add(camBody);

        const statusLed = new THREE.Mesh(
            new THREE.SphereGeometry(mm(2.2), 10, 10),
            new THREE.MeshStandardMaterial({ color: 0x14532d, emissive: 0x30d158, emissiveIntensity: 0.68, roughness: 0.25 })
        );
        statusLed.position.set(X_AXIS + mm(14), yCmos + mm(40), Z_AXIS + bodyW / 2 + mm(0.6));
        group.add(statusLed);

        const usbPlug = new THREE.Mesh(
            new THREE.BoxGeometry(mm(11), mm(10), mm(9)),
            new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.45 })
        );
        usbPlug.position.set(X_AXIS + mm(8), yCmos + mm(6) + bodyH + mm(4), Z_AXIS - mm(8));
        group.add(usbPlug);

        const usbCurve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(X_AXIS + mm(8), yCmos + mm(6) + bodyH + mm(9), Z_AXIS - mm(8)),
            new THREE.Vector3(X_AXIS + mm(56), yCmos + mm(52), COLUMN_Z - mm(22)),
            new THREE.Vector3(X_AXIS + mm(94), mm(280), COLUMN_Z - mm(58)),
            new THREE.Vector3(X_AXIS + mm(140), mm(52), COLUMN_Z - mm(78)),
            new THREE.Vector3(X_AXIS + mm(240), TABLE_TOP_Y + mm(4), mm(-205))
        ]);
        const usbCable = new THREE.Mesh(
            new THREE.TubeGeometry(usbCurve, 32, mm(2.1), 8, false),
            new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.60 })
        );
        group.add(usbCable);

        const cmosLbl = createLabelSprite('FLIR CMOS (像面)', 'rgba(191, 90, 242, 0.78)', this.store.view.showLabels);
        cmosLbl.position.set(X_AXIS + mm(72), yCmos + mm(28), Z_AXIS);
        group.add(cmosLbl);
        this.dynamicLabels.push(cmosLbl);

        return group;
    }

    _createLedArrayAssembly() {
        const THREE = window.THREE;
        const group = new THREE.Group();
        this.ledEmissiveMats = [];

        const params = this.store.params;
        const layout = FPM_LED_LAYOUTS[params.ledLayout] || FPM_LED_LAYOUTS.annular69;
        const isAnnular = layout.id === 'annular69';
        const pitchM = mm(params.ledPitchMm);

        const blackMat  = new THREE.MeshStandardMaterial({ color: 0x151a24, metalness: 0.65, roughness: 0.35 });
        const pcbMat    = new THREE.MeshStandardMaterial({ color: 0x0d2b1f, metalness: 0.25, roughness: 0.55 });
        const goldMat   = new THREE.MeshStandardMaterial({ color: 0xd9a05b, metalness: 0.88, roughness: 0.24 });
        const smdMat    = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, metalness: 0.15, roughness: 0.45 });
        const steelMat  = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.94, roughness: 0.16 });

        const maxRadiusM = isAnnular
            ? (layout.ringCount * pitchM)
            : (((layout.grid - 1) / 2) * pitchM);
        const boardRadiusM = Math.max(mm(30), maxRadiusM + mm(11));
        const pcbSize = boardRadiusM * 2;

        // 1. 固定于立柱的理想光轴支架、悬臂与滑块
        const armSpan = (Z_AXIS - boardRadiusM) - COLUMN_Z;
        const arm = new THREE.Mesh(new THREE.BoxGeometry(mm(38), mm(9), Math.max(mm(16), armSpan + mm(14))), blackMat);
        arm.position.set(X_AXIS, -mm(6.5), COLUMN_Z + armSpan / 2);
        group.add(arm);

        const carriage = new THREE.Mesh(new THREE.BoxGeometry(mm(78), mm(30), mm(76)), blackMat);
        carriage.position.set(X_AXIS, -mm(6.5), COLUMN_Z);
        group.add(carriage);

        const lockKnob = new THREE.Mesh(new THREE.CylinderGeometry(mm(6.2), mm(6.2), mm(10), 18), steelMat);
        lockKnob.rotation.z = Math.PI / 2;
        lockKnob.position.set(X_AXIS + mm(44), -mm(6.5), COLUMN_Z);
        group.add(lockKnob);

        // 2. 理想光轴参考准星（当存在 ΔX / ΔY / Δθ 安装偏差时，直观展示机械偏心）
        const hasMisalign = Math.abs(params.offsetXMm || 0) > 0.05 ||
            Math.abs(params.offsetYMm || 0) > 0.05 ||
            Math.abs(params.offsetThetaDeg || 0) > 0.1;
        if (hasMisalign) {
            const retMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.55 });
            const refPts = [];
            const segs = 48;
            for (let i = 0; i < segs; i++) {
                const a0 = (i / segs) * Math.PI * 2;
                const a1 = ((i + 1) / segs) * Math.PI * 2;
                refPts.push(
                    new THREE.Vector3(X_AXIS + Math.cos(a0) * (maxRadiusM + mm(3)), mm(3.8), Z_AXIS + Math.sin(a0) * (maxRadiusM + mm(3))),
                    new THREE.Vector3(X_AXIS + Math.cos(a1) * (maxRadiusM + mm(3)), mm(3.8), Z_AXIS + Math.sin(a1) * (maxRadiusM + mm(3)))
                );
            }
            const crossR = mm(6);
            refPts.push(
                new THREE.Vector3(X_AXIS - crossR, mm(4.0), Z_AXIS), new THREE.Vector3(X_AXIS + crossR, mm(4.0), Z_AXIS),
                new THREE.Vector3(X_AXIS, mm(4.0), Z_AXIS - crossR), new THREE.Vector3(X_AXIS, mm(4.0), Z_AXIS + crossR)
            );
            group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(refPts), retMat));
        }

        // 3. 受全局机械偏移 (ΔX, ΔY, Δθ) 驱动的散热底盘与沉金 PCB 子组
        const boardGroup = new THREE.Group();
        boardGroup.position.set(
            X_AXIS + mm(params.offsetXMm || 0),
            0,
            Z_AXIS + mm(params.offsetYMm || 0)
        );
        boardGroup.rotation.y = ((params.offsetThetaDeg || 0) * Math.PI) / 180;

        if (isAnnular) {
            // 论文 Fig. 3a & Fig. 7 环形非周期 69 颗 LED 圆形沉金 PCB
            const heatsink = new THREE.Mesh(
                new THREE.CylinderGeometry(boardRadiusM + mm(4.5), boardRadiusM + mm(4.5), mm(7), 48),
                blackMat
            );
            heatsink.position.set(0, -mm(5.0), 0);
            boardGroup.add(heatsink);

            const pcb = new THREE.Mesh(
                new THREE.CylinderGeometry(boardRadiusM, boardRadiusM, mm(3.0), 48),
                pcbMat
            );
            pcb.position.set(0, 0, 0);
            boardGroup.add(pcb);

            // 5 道沉金同心布线参考环（MeshStandardMaterial）
            for (let r = 1; r <= layout.ringCount; r++) {
                const ringTrack = new THREE.Mesh(
                    new THREE.TorusGeometry(r * pitchM, mm(0.28), 6, 48),
                    goldMat
                );
                ringTrack.rotation.x = Math.PI / 2;
                ringTrack.position.set(0, mm(1.58), 0);
                boardGroup.add(ringTrack);
            }

            // 4 颗圆周沉金安装孔
            for (let k = 0; k < 4; k++) {
                const a = (k * Math.PI) / 2 + Math.PI / 4;
                const pad = new THREE.Mesh(new THREE.CylinderGeometry(mm(3.0), mm(3.0), mm(3.8), 12), goldMat);
                pad.position.set(Math.cos(a) * (boardRadiusM - mm(5)), mm(0.3), Math.sin(a) * (boardRadiusM - mm(5)));
                boardGroup.add(pad);
            }
        } else {
            const heatsink = new THREE.Mesh(new THREE.BoxGeometry(pcbSize + mm(8), mm(7), pcbSize + mm(8)), blackMat);
            heatsink.position.set(0, -mm(5.0), 0);
            boardGroup.add(heatsink);

            const pcb = new THREE.Mesh(new THREE.BoxGeometry(pcbSize, mm(3.0), pcbSize), pcbMat);
            pcb.position.set(0, 0, 0);
            boardGroup.add(pcb);

            const cOff = boardRadiusM - mm(6.5);
            [[-cOff, -cOff], [cOff, -cOff], [-cOff, cOff], [cOff, cOff]].forEach(([cx, cz]) => {
                const pad = new THREE.Mesh(new THREE.CylinderGeometry(mm(3.4), mm(3.4), mm(3.8), 12), goldMat);
                pad.position.set(cx, mm(0.3), cz);
                boardGroup.add(pad);
            });
        }
        group.add(boardGroup);

        // 4. 逐颗按真实物理坐标 (trueXMm, trueYMm)（含单珠焊偏）构建 SMD LED 灯珠
        const smdSize = isAnnular
            ? Math.min(mm(2.2), pitchM * 0.44)
            : Math.min(mm(3.0), pitchM * 0.58);
        const smdGeo = new THREE.BoxGeometry(smdSize, mm(1.5), smdSize);
        const domeGeo = new THREE.SphereGeometry(smdSize * 0.38, 10, 10);

        for (let i = 0; i < this.engine.leds.length; i++) {
            const led = this.engine.leds[i];
            const lx = X_AXIS + mm(led.trueXMm);
            const lz = Z_AXIS + mm(led.trueYMm);

            const body = new THREE.Mesh(smdGeo, smdMat);
            body.position.set(lx, mm(2.1), lz);
            group.add(body);

            const emMat = new THREE.MeshStandardMaterial({
                color: 0x1e293b,
                emissive: 0x000000,
                emissiveIntensity: 0.0,
                roughness: 0.25
            });
            const dome = new THREE.Mesh(domeGeo, emMat);
            dome.position.set(lx, mm(3.0), lz);
            group.add(dome);
            this.ledEmissiveMats.push(emMat);
        }

        const lblText = isAnnular ? '环形 69-LED 阵列' : `${layout.grid}×${layout.grid} LED 阵列`;
        const lbl = createLabelSprite(lblText, 'rgba(48, 209, 88, 0.72)', this.store.view.showLabels);
        lbl.position.set(X_AXIS + boardRadiusM + mm(46), mm(6), Z_AXIS);
        group.add(lbl);
        this.dynamicLabels.push(lbl);

        group.position.y = this.getLedPlaneY();
        return group;
    }

    _rebuildRibbonCable() {
        const THREE = window.THREE;
        const root = this.stage.experimentRoot;
        if (this.ribbonCableMesh) {
            root.remove(this.ribbonCableMesh);
            disposeObject(this.ribbonCableMesh);
            this.ribbonCableMesh = null;
        }
        const yLed = this.getLedPlaneY();
        const curve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(CTRL_X + mm(60), mm(20), CTRL_Z),
            new THREE.Vector3(mm(-155), mm(16), mm(36)),
            new THREE.Vector3(mm(-92), Math.max(mm(14), yLed - mm(14)), mm(30)),
            new THREE.Vector3(X_AXIS - mm(34), yLed - mm(4), Z_AXIS)
        ]);
        this.ribbonCableMesh = new THREE.Mesh(
            new THREE.TubeGeometry(curve, 24, mm(2.4), 8, false),
            new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.72 })
        );
        root.add(this.ribbonCableMesh);
    }

    rebuildDynamicHardware() {
        if (!this.stage.ready) return;
        const root = this.stage.experimentRoot;
        [this.ledArrayGroup, this.opticalHeadGroup].forEach(g => {
            if (g) {
                root.remove(g);
                disposeObject(g);
            }
        });
        this.dynamicLabels = [];

        this.ledArrayGroup = this._createLedArrayAssembly();
        root.add(this.ledArrayGroup);

        this.opticalHeadGroup = this._createOpticalHeadAssembly();
        root.add(this.opticalHeadGroup);

        this._rebuildRibbonCable();
        this.syncGeometry();
    }

    /**
     * 同步 LED 高度、发光状态、无限远平行光束、筒镜汇聚光锥与明/暗场衍射光线
     */
    syncGeometry() {
        if (!this.stage.ready || !this.raysGroup || !this.beamGlowGroup) return;
        const THREE = window.THREE;

        while (this.raysGroup.children.length > 0) {
            const c = this.raysGroup.children[0];
            this.raysGroup.remove(c);
            disposeObject(c);
        }
        while (this.beamGlowGroup.children.length > 0) {
            const c = this.beamGlowGroup.children[0];
            this.beamGlowGroup.remove(c);
            disposeObject(c);
        }
        this.photons = [];

        const { params, view, runtime } = this.store;
        const wl = WAVELENGTHS[params.wavelength] || WAVELENGTHS.green;
        const leds = this.engine.leds;
        if (!leds.length) return;

        const { slideTopY, yObjTip, yObjTop, yTube, yCmos } = this.getOpticalElevationMetrics();

        const yLed = this.getLedPlaneY();
        if (this.ledArrayGroup) {
            const prevY = this.ledArrayGroup.position.y;
            this.ledArrayGroup.position.y = yLed;
            if (Math.abs(prevY - yLed) > mm(0.5)) this._rebuildRibbonCable();
        }

        const activeIdx = Math.max(0, Math.min(leds.length - 1, runtime.activeLedIdx));
        const activeLed = leds[activeIdx];
        const visCount = runtime.iterCount > 0 ? leds.length : runtime.scannedCount;

        for (let i = 0; i < this.ledEmissiveMats.length && i < leds.length; i++) {
            const mat = this.ledEmissiveMats[i];
            if (i === activeIdx) {
                mat.color.setHex(0xffffff);
                mat.emissive.setHex(wl.hex);
                mat.emissiveIntensity = 3.2;
            } else if (i < visCount) {
                mat.color.setHex(leds[i].isBrightfield ? 0x38bdf8 : 0xf59e0b);
                mat.emissive.setHex(leds[i].isBrightfield ? 0x0ea5e9 : 0xd97706);
                mat.emissiveIntensity = 0.45;
            } else {
                mat.color.setHex(0x1e293b);
                mat.emissive.setHex(0x000000);
                mat.emissiveIntensity = 0.0;
            }
        }

        const lx = X_AXIS + mm(activeLed.trueXMm);
        const lz = Z_AXIS + mm(activeLed.trueYMm);
        const pLed = new THREE.Vector3(lx, yLed + mm(3.3), lz);
        const pSampleC = new THREE.Vector3(X_AXIS, slideTopY, Z_AXIS);

        if (this.ledPointLight) {
            this.ledPointLight.color.setHex(wl.hex);
            this.ledPointLight.position.set(lx, yLed + mm(18), lz);
            this.ledPointLight.intensity = this.stage.lightMode === 'dark' ? 0.36 : 0.20;
        }
        this.stage.setLaserLight(wl.hex, activeLed.isBrightfield ? 0.95 : 0.45, [X_AXIS, Y_SAMPLE, Z_AXIS]);

        const isBF = activeLed.isBrightfield;
        const glowScale = this.stage.lightMode === 'dark' ? 1.0 : 0.45;

        // 1. 倾斜照明光锥 (LED -> 样本)
        this.beamGlowGroup.add(createTiltedBeamCone(pLed, pSampleC, mm(2.0), mm(14), wl.hex, 0.16 * glowScale));
        // 2. 物镜收集光锥 (样本 -> 无限远物镜前镜片)
        this.beamGlowGroup.add(createTiltedBeamCone(
            pSampleC, new THREE.Vector3(X_AXIS, yObjTip + mm(2), Z_AXIS),
            mm(12), mm(7.8), wl.hex, (isBF ? 0.12 : 0.055) * glowScale
        ));
        // 3. 无限远平行准直光柱 (物镜出瞳 -> 匹配筒镜，等直径平行圆柱)
        this.beamGlowGroup.add(createTiltedBeamCone(
            new THREE.Vector3(X_AXIS, yObjTop, Z_AXIS), new THREE.Vector3(X_AXIS, yTube, Z_AXIS),
            mm(13.5), mm(13.5), wl.hex, (isBF ? 0.095 : 0.045) * glowScale
        ));
        // 4. 筒镜汇聚成像光锥 (筒镜 -> f_TL 后焦面 CMOS)
        this.beamGlowGroup.add(createTiltedBeamCone(
            new THREE.Vector3(X_AXIS, yTube, Z_AXIS), new THREE.Vector3(X_AXIS, yCmos - mm(3.2), Z_AXIS),
            mm(13.5), mm(7.2), wl.hex, (isBF ? 0.10 : 0.05) * glowScale
        ));
        this.beamGlowGroup.visible = view.showBeamGlow;

        // 明场 (BF) vs 暗场 (DF) 经典无限远显微光线追踪（物镜与筒镜间严格平行准直）
        const photonGeo = new THREE.SphereGeometry(mm(2.0), 8, 8);
        const offsets = [
            { dx: 0, dz: 0 },
            { dx: mm(9.5), dz: 0 }, { dx: -mm(9.5), dz: 0 },
            { dx: 0, dz: mm(9.5) }, { dx: 0, dz: -mm(9.5) }
        ];
        const illuDir = new THREE.Vector3().subVectors(pSampleC, pLed).normalize();
        const dyToObj = yObjTip - slideTopY;

        offsets.forEach((off, idx) => {
            const pS = new THREE.Vector3(X_AXIS + off.dx, slideTopY, Z_AXIS + off.dz);
            const incMat = new THREE.LineBasicMaterial({ color: wl.hex, transparent: true, opacity: 0.65 });
            this.raysGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([pLed, pS]), incMat));

            const stepToObj = dyToObj / Math.max(0.15, illuDir.y);
            const zeroAtObj = new THREE.Vector3(
                pS.x + illuDir.x * stepToObj,
                yObjTip,
                pS.z + illuDir.z * stepToObj
            );

            if (isBF) {
                const dx0 = zeroAtObj.x - X_AXIS;
                const dz0 = zeroAtObj.z - Z_AXIS;
                const r0 = Math.hypot(dx0, dz0);
                const clamp = r0 > mm(7.4) ? (mm(7.4) / r0) : 1.0;
                const colX = X_AXIS + dx0 * clamp * 1.45;
                const colZ = Z_AXIS + dz0 * clamp * 1.45;

                const pObjIn  = new THREE.Vector3(X_AXIS + dx0 * clamp, yObjTip, Z_AXIS + dz0 * clamp);
                const pObjOut = new THREE.Vector3(colX, yObjTop, colZ);
                const pPupil  = new THREE.Vector3(colX, Y_PUPIL, colZ);
                const pTube   = new THREE.Vector3(colX, yTube, colZ); // 严格平行于光轴（无限远光段）
                const pCmos   = new THREE.Vector3(X_AXIS - off.dx * 0.72, yCmos - mm(3.2), Z_AXIS - off.dz * 0.72);

                const bfMat = new THREE.LineBasicMaterial({ color: wl.hex, transparent: true, opacity: 0.74 });
                this.raysGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([pS, pObjIn, pObjOut, pPupil, pTube, pCmos]), bfMat));

                const pm = new THREE.Mesh(photonGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }));
                this.raysGroup.add(pm);
                this.photons.push({ mesh: pm, path: [pLed, pS, pObjIn, pObjOut, pPupil, pTube, pCmos], t: (idx * 0.19) % 1.0 });
            } else {
                // 暗场：零级直透光超出物镜孔径角被截断（红点警示）
                if (idx === 0 || idx === 1 || idx === 3) {
                    const pBlocked = new THREE.Vector3(
                        pS.x + illuDir.x * stepToObj * 1.15,
                        yObjTip + mm(3.0),
                        pS.z + illuDir.z * stepToObj * 1.15
                    );
                    const blkMat = new THREE.LineBasicMaterial({ color: 0xff453a, transparent: true, opacity: 0.50 });
                    this.raysGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([pS, pBlocked]), blkMat));
                    const stopDot = new THREE.Mesh(
                        new THREE.SphereGeometry(mm(2.0), 8, 8),
                        new THREE.MeshBasicMaterial({ color: 0xff453a })
                    );
                    stopDot.position.copy(pBlocked);
                    this.raysGroup.add(stopDot);
                }

                // 高频散射衍射光被物镜准直为平行光进入无限远光段，再由匹配筒镜聚焦于 CMOS
                const colX = X_AXIS + off.dx * 1.18;
                const colZ = Z_AXIS + off.dz * 1.18;
                const pObjIn  = new THREE.Vector3(X_AXIS + off.dx * 0.45, yObjTip, Z_AXIS + off.dz * 0.45);
                const pObjOut = new THREE.Vector3(colX, yObjTop, colZ);
                const pPupil  = new THREE.Vector3(colX, Y_PUPIL, colZ);
                const pTube   = new THREE.Vector3(colX, yTube, colZ);
                const pCmos   = new THREE.Vector3(X_AXIS - off.dx * 0.72, yCmos - mm(3.2), Z_AXIS - off.dz * 0.72);

                const dfMat = new THREE.LineBasicMaterial({ color: 0xff9f0a, transparent: true, opacity: 0.78 });
                this.raysGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([pS, pObjIn, pObjOut, pPupil, pTube, pCmos]), dfMat));

                const pm = new THREE.Mesh(photonGeo, new THREE.MeshBasicMaterial({ color: 0xfde68a }));
                this.raysGroup.add(pm);
                this.photons.push({ mesh: pm, path: [pLed, pS, pObjIn, pObjOut, pPupil, pTube, pCmos], t: (idx * 0.21) % 1.0 });
            }
        });

        this.raysGroup.visible = view.showRays;

        const allLabels = this.staticLabels.concat(this.dynamicLabels);
        for (let i = 0; i < allLabels.length; i++) {
            allLabels[i].visible = view.showLabels;
        }
        this.markTexturesDirty();
    }

    markTexturesDirty() {
        if (this.texSample) this.texSample.needsUpdate = true;
        if (this.texSpectrum3D) this.texSpectrum3D.needsUpdate = true;
        if (this.texCmos) this.texCmos.needsUpdate = true;
    }

    setCameraPreset(preset) {
        const { yObjTip, yObjTop, yTube, yCmos } = this.getOpticalElevationMetrics();
        if (preset === 'iso') {
            this.stage.setCameraTarget({ theta: 0.58, phi: 1.16, radius: 0.96, center: [-0.02, 0.27, 0.00] });
        } else if (preset === 'led') {
            this.stage.setCameraTarget({ theta: 0.52, phi: 1.04, radius: 0.32, center: [X_AXIS, (this.getLedPlaneY() + Y_SAMPLE) * 0.52, Z_AXIS] });
        } else if (preset === 'objective') {
            this.stage.setCameraTarget({ theta: 0.74, phi: 1.26, radius: 0.34, center: [X_AXIS, (yObjTip + yTube) * 0.5, Z_AXIS] });
        } else if (preset === 'side') {
            this.stage.setCameraTarget({ theta: Math.PI / 2, phi: 1.44, radius: 0.94, center: [0, 0.28, -0.02] });
        } else if (preset === 'top') {
            this.stage.setCameraTarget({ theta: 0.001, phi: 0.16, radius: 1.05, center: [0, 0.20, -0.02] });
        }
    }

    focusComponent(key) {
        if (key === 'led' || key === 'objective') {
            this.setCameraPreset(key);
            return;
        }
        const { yTube, yCmos } = this.getOpticalElevationMetrics();
        const map = {
            table:      { theta: 0.58, phi: 1.08, radius: 1.95, center: [0, 0.08, 0] },
            column:     { theta: 1.12, phi: 1.24, radius: 0.84, center: [X_AXIS, 0.30, COLUMN_Z + 0.04] },
            sample:     { theta: 0.68, phi: 1.18, radius: 0.26, center: [X_AXIS, Y_SAMPLE + mm(6), Z_AXIS] },
            tubelens:   { theta: 0.72, phi: 1.26, radius: 0.34, center: [X_AXIS, (Y_PUPIL + yTube) * 0.5 + mm(20), Z_AXIS] },
            cmos:       { theta: 0.68, phi: 1.22, radius: 0.28, center: [X_AXIS, yCmos + mm(20), Z_AXIS] },
            controller: { theta: 0.35, phi: 1.14, radius: 0.30, center: [CTRL_X, mm(30), CTRL_Z] }
        };
        if (map[key]) this.stage.setCameraTarget(map[key]);
    }

    _tickPhotons() {
        const active = this.store.view.animatePhotons && this.store.view.showRays;
        for (let i = 0; i < this.photons.length; i++) {
            const p = this.photons[i];
            p.mesh.visible = active;
            if (!active) continue;
            p.t = (p.t + 0.0085) % 1.0;
            const segs = p.path.length - 1;
            const scaled = p.t * segs;
            const idx = Math.min(segs - 1, Math.floor(scaled));
            p.mesh.position.lerpVectors(p.path[idx], p.path[idx + 1], scaled - idx);
        }
    }

    destroy() {
        if (this._stopTick) {
            this._stopTick();
            this._stopTick = null;
        }
        if (this.texSample) { this.texSample.dispose(); this.texSample = null; }
        if (this.texSpectrum3D) { this.texSpectrum3D.dispose(); this.texSpectrum3D = null; }
        if (this.texCmos) { this.texCmos.dispose(); this.texCmos = null; }
        this.stage.clearExperimentRoot();
        this.ledEmissiveMats = [];
        this.staticLabels = [];
        this.dynamicLabels = [];
        this.photons = [];
    }
}
