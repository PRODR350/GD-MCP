// End-to-end: MCP client -> tools -> fake bridge (records what the mod would receive).
import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BatchCall, BatchItemResult, Transport } from "../bridge.js";
import type { Ctx } from "../context.js";
import { parseObjectString, propsGet, type Props } from "../gd/objects.js";
import { SymbolTable } from "../gd/placeholders.js";
import { registerBuildTools } from "../tools/build.js";
import { registerCoreTools } from "../tools/core.js";
import { runPlaytest } from "../tools/library.js";

class FakeBridge implements Transport {
    calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    placed: Props[] = [];
    private nextUid = 1;
    private nextGroup = 100;

    async call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
        this.calls.push({ method, params });
        switch (method) {
            case "object.info":
                return { id: params.id, width: 30, height: 30 } as T;
            case "ids.free": {
                const exclude = new Set((params.exclude as number[]) ?? []);
                const ids: number[] = [];
                while (ids.length < (params.count as number)) {
                    const id = this.nextGroup++;
                    if (!exclude.has(id)) ids.push(id);
                }
                return { type: params.type, ids } as T;
            }
            case "objects.add": {
                const objs = parseObjectString(params.objectString as string);
                this.placed.push(...objs);
                const uids = objs.map(() => this.nextUid++);
                return { created: objs.length, uids } as T;
            }
            case "camera.get":
                // A 512x320-point editor window zoomed out to 0.1 (what the real bridge reports).
                return { x: 15624, y: 42, zoom: 0.1, view: { x1: 13064, y1: -1558, x2: 18184, y2: 1642 } } as T;
            case "editor.screenshot":
                return { width: 1, height: 1, data: Buffer.alloc(4).toString("base64"), view: { zoom: params.zoom } } as T;
            default:
                return {} as T;
        }
    }

    async batch(calls: BatchCall[]): Promise<BatchItemResult[]> {
        const out: BatchItemResult[] = [];
        for (const c of calls) out.push({ ok: true, result: await this.call(c.method, (c.params ?? {}) as Record<string, unknown>) } as BatchItemResult);
        return out;
    }
}

async function setup() {
    const bridge = new FakeBridge();
    const ctx: Ctx = { bridge, symbols: new SymbolTable() };
    const server = new McpServer({ name: "test", version: "0" });
    registerCoreTools(server, ctx);
    registerBuildTools(server, ctx);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) => {
        const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ type: string; text?: string }> };
        const text = res.content.map((c) => c.text ?? "").join("");
        if (res.isError) throw new Error(`${name}: ${text}`);
        return JSON.parse(text) as Record<string, unknown>;
    };
    return { bridge, ctx, call, client };
}

test("every tool lists an object input schema", async () => {
    const { client } = await setup();
    const { tools } = await client.listTools();
    assert.ok(tools.length >= 20);
    for (const t of tools) assert.equal(t.inputSchema.type, "object", t.name);
});

test("gd_add_objects resolves $symbols and keeps them across calls", async () => {
    const { bridge, call } = await setup();
    const r = await call("gd_add_objects", {
        objects: [
            { id: 1, x: 15, y: 15, groups: ["$door"] },
            { object: "Move Trigger", x: -45, y: 105, fields: { target_group: "$door", move_y: 90, duration: 0.5, easing: "EaseInOut" } },
        ],
    });
    assert.equal(r.created, 2);
    const [block, move] = bridge.placed;
    const door = Number(propsGet(block!, "57"));
    assert.ok(door >= 100);
    assert.equal(Number(propsGet(move!, "51")), door);
    assert.equal(propsGet(move!, "30"), "1");

    const freeCalls = bridge.calls.filter((c) => c.method === "ids.free").length;
    await call("gd_add_objects", { objects: [{ id: 1, x: 45, y: 15, groups: ["$door"] }] });
    assert.equal(bridge.calls.filter((c) => c.method === "ids.free").length, freeCalls, "known symbol needs no new id");
    assert.equal(Number(propsGet(bridge.placed[2]!, "57")), door);
});

test("gd_screenshot rect: the camera frames exactly that world rectangle", async () => {
    const { bridge, call } = await setup();
    const shotParams = () => bridge.calls.filter((c) => c.method === "editor.screenshot").at(-1)!.params;
    const close = (a: unknown, b: number) => assert.ok(Math.abs((a as number) - b) < 1e-6, `${a} != ${b}`);

    // 600x300 on a 512x320 screen: the width limits the zoom, so exactly x 4000..4600 is visible.
    const r = await call("gd_screenshot", { rect: { x1: 4000, y1: 0, x2: 4600, y2: 300 } });
    let p = shotParams();
    assert.equal(p.x, 4300);
    assert.equal(p.y, 150);
    close(p.zoom, 512 / 600);
    close(512 / (p.zoom as number), 600);
    assert.deepEqual(r.camera, { x: 4300, y: 150, zoom: p.zoom });

    // {x,y,w,h} form (bottom-left origin) with a tall rect: the height limits the zoom; margin pads both sides.
    await call("gd_screenshot", { rect: { x: 100, y: 0, w: 90, h: 600 }, margin: 20 });
    p = shotParams();
    assert.equal(p.x, 145);
    assert.equal(p.y, 300);
    close(p.zoom, 320 / 640);

    // Corners in any order, explicit zoom overrides the computed one, tiny rects clamp to the editor's max zoom.
    await call("gd_screenshot", { rect: { x1: 4600, y1: 300, x2: 4000, y2: 0 }, zoom: 2 });
    p = shotParams();
    assert.deepEqual([p.x, p.y, p.zoom], [4300, 150, 2]);
    await call("gd_screenshot", { rect: { x: 0, y: 0, w: 10, h: 10 } });
    assert.equal(shotParams().zoom, 4);

    // No rect, no fit: the current camera is kept.
    await call("gd_screenshot", {});
    p = shotParams();
    assert.deepEqual([p.x, p.y, p.zoom], [undefined, undefined, undefined]);
});

test("gd_draw: a plain filled rect is exactly one scaled, rotated object", async () => {
    const { bridge, call } = await setup();
    await call("gd_draw", { color: 7, shapes: [{ type: "rect", x: 300, y: 100, w: 90, h: 15, rotation: 30 }] });
    assert.equal(bridge.placed.length, 1);
    const o = bridge.placed[0]!;
    assert.equal(propsGet(o, "1"), "211");
    assert.equal(propsGet(o, "6"), "-30");
    assert.equal(propsGet(o, "128"), "3");
    assert.equal(propsGet(o, "129"), "0.5");
    assert.equal(propsGet(o, "21"), "7");
});

test("gd_draw: shapes, repeat and maxObjects guard", async () => {
    const { bridge, call } = await setup();
    const r = await call("gd_draw", {
        shapes: [
            { type: "circle", x: 0, y: 0, r: 45 },
            { type: "repeat", object: { id: 1 }, circle: { x: 0, y: 0, r: 120 }, count: 12, align: true },
        ],
    });
    assert.deepEqual((r.perShape as number[])[1], 12);
    assert.equal(bridge.placed.length, r.created);
    await assert.rejects(call("gd_draw", { maxObjects: 5, shapes: [{ type: "circle", x: 0, y: 0, r: 300, resolution: 1 }] }), /maxObjects/);
});

test("gd_build_3d animate: frames in their own groups plus a toggle/spawn flip-book", async () => {
    const { bridge, call } = await setup();
    const r = await call("gd_build_3d", {
        color: 2,
        camera: { x: 600, y: 300 },
        objects: [{ shape: "cube", size: 60, spin: [0, 90, 0] }],
        animate: { frames: 4, loopTime: 1 },
    });
    const frameGroups = r.frameGroups as number[];
    assert.equal(frameGroups.length, 4);
    const ids = bridge.placed.map((p) => propsGet(p, "1"));
    assert.ok(ids.includes("1049") && ids.includes("1268"));
    for (const g of frameGroups) assert.ok(bridge.placed.some((p) => (propsGet(p, "57") ?? "").split(".").includes(String(g))));
});

test("color symbols are resolved in gd_draw and gd_build_3d", async () => {
    const { bridge, call } = await setup();
    await call("gd_draw", { color: "%neon", shapes: [{ type: "rect", x: 0, y: 0, w: 30, h: 30 }] });
    const neon = propsGet(bridge.placed[0]!, "21");
    assert.ok(Number(neon) >= 100);
    await call("gd_build_3d", { camera: { x: 0, y: 0 }, objects: [{ shape: "cube", color: "%neon", faceColors: ["%neon", "%gem"] }] });
    assert.ok(bridge.placed.slice(1).every((p) => ["21"].every((k) => Number(propsGet(p, k)) >= 100)));
});

test("gd_trigger_system spawn_loop allocates a loop group", async () => {
    const { bridge, call } = await setup();
    const r = await call("gd_trigger_system", { system: "spawn_loop", target: 42, period: 0.5, x: 15, y: 315 });
    assert.ok(typeof r.loopGroup === "number");
    assert.ok(bridge.placed.length >= 2);
});

test("runPlaytest: orientation timeline, final state and expect checks", async () => {
    const sample = (t: number, x: number, upsideDown: boolean, goingLeft: boolean) => ({
        t, x, y: 15, vx: 0, vy: 0, onGround: true, dead: false, mode: "cube", upsideDown, sideways: false, goingLeft,
    });
    const samples = [sample(0, 0, false, false), sample(0.5, 150, true, false), sample(1, 300, false, false), sample(1.5, 250, false, true)];
    const bridge = {
        async call<T>(method: string): Promise<T> {
            if (method !== "play.script") return {} as T;
            return { reason: "duration", time: 1.5, bounds: { minX: 0, maxX: 300, minY: 15, maxY: 15 }, events: [], samples, final: samples[3] } as T;
        },
        async batch(): Promise<BatchItemResult[]> {
            return [];
        },
    } as Transport;
    const r = await runPlaytest({ bridge, symbols: new SymbolTable() }, {
        detail: "samples",
        expect: { upsideDown: false, goingLeft: true, sideways: true, ever: { upsideDown: true, sideways: true } },
    });
    assert.deepEqual((r.orientation as Array<{ t: number }>).map((o) => o.t), [0, 0.5, 1, 1.5]);
    assert.deepEqual(r.final, { x: 250, y: 15, mode: "cube", onGround: true, upsideDown: false, sideways: false, goingLeft: true });
    const checks = (r.expect as { pass: boolean; checks: Array<{ check: string; ok: boolean; got: unknown }> }).checks;
    assert.deepEqual(
        checks.map((c) => [c.check, c.ok]),
        [["upsideDown=false", true], ["sideways=true", false], ["goingLeft=true", true], ["ever upsideDown=true", true], ["ever sideways=true", false]],
    );
    assert.equal(checks[3]!.got, "at t=0.5");
    assert.deepEqual((r.samples as unknown[][])[1], [0.5, 150, 15, 1, "cube", 1, 0, 0]);
    assert.deepEqual(r.sampleColumns, ["t", "x", "y", "onGround", "mode", "upsideDown", "sideways", "goingLeft"]);
});

test("runPlaytest: orientation checks fail clearly on a mod without orientation samples", async () => {
    const old = { t: 0, x: 0, y: 15, vx: 0, vy: 0, onGround: true, dead: false, mode: "cube" };
    const bridge = {
        async call<T>(method: string): Promise<T> {
            if (method !== "play.script") return {} as T;
            return { reason: "duration", time: 1, bounds: { minX: 0, maxX: 0, minY: 15, maxY: 15 }, events: [], samples: [old], final: old } as T;
        },
        async batch(): Promise<BatchItemResult[]> {
            return [];
        },
    } as Transport;
    const r = await runPlaytest({ bridge, symbols: new SymbolTable() }, { expect: { upsideDown: false, ever: { goingLeft: false } } });
    const e = r.expect as { pass: boolean; checks: Array<{ ok: boolean; got: unknown }> };
    assert.equal(e.pass, false);
    assert.ok(e.checks.every((c) => !c.ok && String(c.got).startsWith("not sampled")));
    assert.equal(r.orientation, undefined);
});
