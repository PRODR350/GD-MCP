import assert from "node:assert/strict";
import { test } from "node:test";
import { GENERATOR_KINDS, generate, MAX_PIECE } from "../gd/generators.js";
import { autoDepth, bandsFromDepth, cover, ELLIPSE, inpaint, paint, RECT, render, type Img } from "../gd/paint.js";
import {
    decodeScenes,
    encodeScene,
    hsvForRgb,
    parallax,
    placeForView,
    project,
    rgbFromHsv,
    SCENE_DEFAULTS,
    seenAt,
    sliceOf,
    sliceOrder,
    sliceZ,
    type SceneConfig,
} from "../gd/scene.js";

const cfg: SceneConfig = { ...SCENE_DEFAULTS, name: "t", anchorX: 1000, anchorY: 75, horizonY: 90, lag: -65, groups: {} };

test("cover: rasterized areas match the analytic shapes", () => {
    const idx = new Int32Array(200 * 200);
    const rect = cover({ k: RECT, x: 100, y: 100, w: 60, h: 40, a: 0 }, 200, 200, idx);
    assert.ok(Math.abs(rect - 2400) / 2400 < 0.03, `rect ${rect}`);
    const ell = cover({ k: ELLIPSE, x: 100, y: 100, w: 80, h: 50, a: 30 }, 200, 200, idx);
    assert.ok(Math.abs(ell - Math.PI * 40 * 25) / (Math.PI * 1000) < 0.03, `ellipse ${ell}`);
});

test("inpaint fills unknown pixels from their known neighbours", () => {
    const w = 16;
    const h = 16;
    const d = new Float32Array(w * h * 3);
    const known = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
        const x = i % w;
        if (x < 8) {
            d.set([1, 0, 0], i * 3);
            known[i] = 1;
        }
    }
    const out = inpaint({ w, h, d }, known);
    const p = (8 * w + 12) * 3;
    assert.ok(out.d[p]! > 0.8 && out.d[p + 1]! < 0.1, "unknown area takes the red of the known side");
});

test("HSV on a pure red channel reproduces any RGB", () => {
    for (const c of [[255, 0, 0], [12, 200, 90], [250, 240, 10], [40, 40, 40], [0, 0, 0], [130, 20, 230], [255, 255, 255]] as Array<[number, number, number]>) {
        const back = rgbFromHsv([255, 0, 0], hsvForRgb(...c));
        for (let i = 0; i < 3; i++) assert.ok(Math.abs(back[i]! - c[i]!) <= 1, `${c} -> ${back}`);
        const h = hsvForRgb(...c).h;
        assert.ok(h >= -180 && h <= 180);
    }
});

test("slices: evenly spaced in parallax speed, round trip, far slices draw first", () => {
    assert.equal(sliceOf(cfg, cfg.zNear), 0);
    assert.equal(sliceOf(cfg, cfg.zFar), cfg.slices - 1);
    for (const z of [0.6, 1.3, 4, 12]) assert.ok(Math.abs(1 / sliceZ(cfg, sliceOf(cfg, z)) - 1 / z) < 0.002);
    const far = sliceOrder(cfg, 10, false);
    const mid = sliceOrder(cfg, 2, false);
    const fg = sliceOrder(cfg, 0.7, false);
    assert.equal(far.zLayer, mid.zLayer);
    assert.ok(far.zOrder < mid.zOrder);
    assert.equal(fg.zLayer, cfg.fgLayer);
    assert.equal(sliceOrder(cfg, 2, true).zLayer, cfg.bgGlowLayer);
});

test("placement: a design point shows where it was designed, and 3D points keep true perspective", () => {
    const z = 3;
    const viewX = 1800;
    const p = placeForView(cfg, z, 1900, 140, viewX);
    const seen = seenAt(cfg, z, p.x, p.y, viewX);
    assert.ok(Math.abs(seen.x - 1900) < 1e-9 && Math.abs(seen.y - 140) < 1e-9);
    // a 3D point: placement does not depend on the view used to compute it, and shows (X - camera) / z from the camera
    const X = 2500;
    const a = project(cfg, { x: X, y: 0, z }, cfg.anchorX + cfg.lag);
    const placed = placeForView(cfg, z, a.dx, a.dy, cfg.anchorX + cfg.lag);
    for (const cam of [1200, 2500, 4000]) {
        const s = seenAt(cfg, z, placed.x, placed.y, cam);
        assert.ok(Math.abs(s.x - cam - (X - cam) / z) < 1e-6, `camera ${cam}`);
    }
    assert.equal(parallax(1), 0);
});

test("scene marker: split under GD's text limit and restored in any order", () => {
    const big: SceneConfig = { ...cfg, name: "forest", groups: { "3": 40 } };
    const texts = encodeScene(big);
    assert.ok(texts.length > 1);
    for (const t of texts) assert.ok(t.length < 380, `chunk of ${t.length} chars`);
    const shuffled = texts.map((text, uid) => ({ text, uid })).reverse();
    shuffled.push({ text: "some other text", uid: 99 });
    const back = decodeScenes(shuffled).get("forest");
    assert.ok(back);
    assert.equal(back.cfg.anchorX, big.anchorX);
    assert.deepEqual(back.cfg.groups, {}, "slice groups are read from the triggers, not stored");
    assert.equal(back.uids.length, texts.length);
});

test("paint: shapes approach the image and respect depth bands", () => {
    const w = 48;
    const h = 32;
    const d = new Float32Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
        const x = i % w;
        const y = Math.floor(i / w);
        d.set(y < 16 ? [0.9, 0.6, 0.2] : x < 24 ? [0.1, 0.3, 0.1] : [0.2, 0.5, 0.9], i * 3);
    }
    const img: Img = { w, h, d };
    const depth = autoDepth(img).depth;
    const bands = bandsFromDepth(depth, 2);
    const res = paint(img, { shapes: 60, bands, bandCount: 2, seed: 3, iterations: 40, restarts: 8 });
    let flat = 0;
    for (let i = 0; i < w * h * 3; i++) flat += (d[i]! - res.background[i % 3]!) ** 2;
    assert.ok(res.rms < Math.sqrt(flat / (w * h * 3)) * 0.6, `rms ${res.rms}`);
    assert.ok(res.shapes.every((s) => s.band >= -1 && s.band < 2));
    const again = render(res.shapes, w, h, res.background);
    let diff = 0;
    for (let i = 0; i < again.length; i++) diff = Math.max(diff, Math.abs(again[i]! - res.canvas[i]!));
    assert.ok(diff < 1e-5, "render() replays the painted canvas");
});

test("generators: deterministic, depth inside the range, pieces small enough for GD culling", () => {
    for (const kind of GENERATOR_KINDS) {
        const o = { from: 0, to: 2000, zMin: 1.5, zMax: 6, seed: 4 };
        const a = generate(kind, o);
        assert.ok(a.length > 0, kind);
        assert.deepEqual(generate(kind, o), a, `${kind} deterministic`);
        for (const p of a) {
            assert.ok(p.z >= 1.5 - 1e-9 && p.z <= 6 + 1e-9, `${kind} z ${p.z}`);
            assert.ok(p.w / p.z <= MAX_PIECE + 5 && p.h / p.z <= MAX_PIECE + 5, `${kind} piece ${p.w}x${p.h} at z ${p.z}`);
        }
    }
});
