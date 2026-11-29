import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { test } from "node:test";
import { fillRects, rectToSpec, samplePath, starPoints, strokeRects } from "../gd/geometry.js";
import { decodeLevelString, parseColorString, splitLevelString } from "../gd/levelstring.js";
import { buildProps, decodeText, encodeText, fmt, parseObjectString, propsGet, serializeProps } from "../gd/objects.js";
import { collectSymbols, resolveSymbols, SymbolTable } from "../gd/placeholders.js";
import { frameAnimation, stepCount } from "../gd/systems.js";
import { box, isometricCamera, renderScene, sphere, vec3 } from "../gd/three.js";
import { encodePng } from "../png.js";

const area = (rects: Array<{ w: number; h: number }>) => rects.reduce((s, r) => s + r.w * r.h, 0);

test("fmt keeps 4 decimals and no negative zero", () => {
    assert.equal(fmt(1.23456), "1.2346");
    assert.equal(fmt(-0.00001), "0");
    assert.equal(fmt(30), "30");
});

test("buildProps: id/x/y first, defaults merged, named fields and enums resolved", () => {
    const props = buildProps({ object: "Move Trigger", x: 15, y: 45, fields: { target_group: 12, move_x: 60, easing: "EaseInOut", duration: 1 } });
    assert.deepEqual(props.slice(0, 3), [["1", "901"], ["2", "15"], ["3", "45"]]);
    assert.equal(propsGet(props, "51"), "12");
    assert.equal(propsGet(props, "28"), "60");
    assert.equal(propsGet(props, "30"), "1");
    assert.equal(propsGet(props, "10"), "1");
    assert.equal(propsGet(props, "36"), "1", "default interactible flag kept");
});

test("buildProps: common properties map to the right keys", () => {
    const props = buildProps({ id: 1, x: 15, y: 15, rotation: 45, scaleX: 2, groups: [3, 4], color1: "BG", zLayer: "T1", zOrder: 7, hsv1: { h: 10, s: 1, v: 0.5 } });
    assert.equal(propsGet(props, "6"), "45");
    assert.equal(propsGet(props, "128"), "2");
    assert.equal(propsGet(props, "57"), "3.4");
    assert.equal(propsGet(props, "21"), "1000");
    assert.equal(propsGet(props, "24"), "5");
    assert.equal(propsGet(props, "25"), "7");
    assert.equal(propsGet(props, "41"), "1");
    assert.match(propsGet(props, "43") ?? "", /^10a1a0\.5a/);
});

test("text objects are URL-safe base64 and round-trip", () => {
    const enc = encodeText("Héllo >> GD?");
    assert.ok(!/[+/]/.test(enc));
    assert.equal(decodeText(enc), "Héllo >> GD?");
    const props = buildProps({ id: 914, x: 0, y: 0, text: "Hi" });
    assert.equal(decodeText(propsGet(props, "31")!), "Hi");
});

test("object strings parse back", () => {
    const str = [buildProps({ id: 1, x: 15, y: 15 }), buildProps({ id: 8, x: 45, y: 15 })].map(serializeProps).join(";");
    const parsed = parseObjectString(str);
    assert.equal(parsed.length, 2);
    assert.equal(propsGet(parsed[1]!, "1"), "8");
});

test("fillRects covers a square exactly and a star approximately", () => {
    const sq = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 30 }, { x: 0, y: 30 }];
    const rects = fillRects([sq], 2);
    assert.equal(rects.length, 1, "identical spans are merged into one rect");
    assert.ok(Math.abs(area(rects) - 1800) < 1e-6);
    const star = starPoints(0, 0, 60, 25, 5);
    let exact = 0;
    for (let i = 0; i < star.length; i++) {
        const a = star[i]!, b = star[(i + 1) % star.length]!;
        exact += a.x * b.y - b.x * a.y;
    }
    exact = Math.abs(exact) / 2;
    assert.ok(Math.abs(area(fillRects([star], 1)) - exact) / exact < 0.03);
});

test("fillRects with holes leaves the hole empty", () => {
    const outer = [{ x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 90 }, { x: 0, y: 90 }];
    const hole = [{ x: 30, y: 30 }, { x: 60, y: 30 }, { x: 60, y: 60 }, { x: 30, y: 60 }];
    assert.ok(Math.abs(area(fillRects([outer, hole], 3)) - (8100 - 900)) < 1e-6);
});

test("rectToSpec: CCW angle becomes clockwise rotation, size becomes scale", () => {
    const spec = rectToSpec({ cx: 100, cy: 50, w: 90, h: 15, angle: 30 }, { objectId: 211, spriteW: 30, spriteH: 30, color1: 4 });
    assert.equal(spec.rotation, -30);
    assert.equal(spec.scaleX, 3);
    assert.equal(spec.scaleY, 0.5);
    assert.equal(spec.color1, 4);
});

test("strokeRects: one rect per segment, closed adds the closing segment", () => {
    const tri = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 30, y: 50 }];
    assert.equal(strokeRects(tri, 4, false).length, 2);
    assert.equal(strokeRects(tri, 4, true).length, 3);
});

test("samplePath: evenly spaced points with tangent angles", () => {
    const pts = samplePath([{ x: 0, y: 0 }, { x: 300, y: 0 }], { spacing: 30 });
    assert.equal(pts.length, 11);
    assert.ok(pts.every((p) => Math.abs(p.angle) < 1e-9));
});

test("3D: an isometric cube shows exactly 3 faces, z orders stay in range", () => {
    const { items, stats } = renderScene([{ mesh: box(60, 60, 60), transform: {}, color: 1 }], { mode: "solid", camera: isometricCamera({ x: 0, y: 0 }) });
    assert.equal(stats.faces, 6);
    assert.equal(stats.visibleFaces, 3);
    assert.ok(items.length > 0);
    assert.ok(items.every((it) => (it.zOrder ?? 0) >= -99 && (it.zOrder ?? 0) <= 99));
});

test("3D: lit side of a sphere is brighter than the dark side", () => {
    const { items } = renderScene([{ mesh: sphere(60, 10, 20), transform: {}, color: 1 }], {
        mode: "solid",
        camera: { projection: "orthographic", screen: { x: 0, y: 0 }, yaw: 0, pitch: 0, roll: 0 },
        light: vec3(-1, 0, 0.2),
    });
    const left = items.filter((i) => i.cx < -30), right = items.filter((i) => i.cx > 30);
    const avg = (xs: typeof items) => xs.reduce((s, i) => s + (i.shade ?? 1), 0) / xs.length;
    assert.ok(avg(left) > avg(right));
});

test("frame animation: frames + steps + loop trigger counts", () => {
    assert.equal(stepCount(4, true), 4);
    assert.equal(stepCount(4, false), 3);
    const specs = frameAnimation({ frameGroups: [1, 2, 3, 4], stepGroups: [5, 6, 7, 8], loopGroup: 9, frameTime: 0.1, loop: true, x: 0, y: 0 });
    const ids = specs.map((s) => s.id ?? s.object);
    assert.ok(ids.includes(1049) && ids.includes(1268));
});

test("symbols: collected once, resolved deeply, text left alone", () => {
    const table = new SymbolTable();
    const value = { groups: ["$door", 4], fields: { target_group: "$door", item: "@coins" }, text: "$door" };
    const missing = collectSymbols(value, table);
    assert.deepEqual([...missing.entries()].sort(), [["$door", "group"], ["@coins", "item"]]);
    table.set("$door", 10);
    table.set("@coins", 3);
    const out = resolveSymbols(value, table);
    assert.deepEqual(out, { groups: [10, 4], fields: { target_group: 10, item: 3 }, text: "$door" });
    assert.deepEqual(table.used("group"), [10]);
});

test("level strings: gzip base64 decode, header split, color parsing", () => {
    const raw = "kS38,1_255_2_0_3_0_6_1000_7_1|1_0_2_0_3_255_6_1_7_0.5_15_1|,kA2,1;1,1,2,15,3,15;";
    const enc = gzipSync(Buffer.from(raw)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
    const dec = decodeLevelString(enc);
    assert.equal(dec, raw);
    const { header, objects } = splitLevelString(dec);
    assert.ok(header.startsWith("kS38"));
    assert.ok(objects.startsWith("1,1,"));
    const colors = parseColorString("1_255_2_0_3_0_6_1000_7_1|1_0_2_0_3_255_6_1_7_0.5_15_1|");
    assert.equal(colors.length, 2);
    assert.equal(colors[0]!.id, 1000);
});

test("png encoder writes a valid header", () => {
    const png = encodePng(2, 2, Buffer.alloc(16, 255));
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.equal(png.readUInt32BE(16), 2);
    assert.equal(png.readUInt32BE(20), 2);
});
