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
