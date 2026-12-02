// Mechanism library tools (gd_mechanisms) and scripted playtests (gd_playtest).
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { placeObjectStrings, resolveAll, summarizeUids, textResult, type Ctx } from "../context.js";
import { resolveObjectId } from "../gd/data.js";
import {
    allTriggers,
    captureTemplate,
    instantiate,
    summary,
    templateIds,
    validName,
    type Mechanism,
} from "../gd/mechanisms.js";
import { buildProps, serializeProps, type ObjectSpec } from "../gd/objects.js";
import { resolveSymbols } from "../gd/placeholders.js";
import { defineTool } from "./define.js";
import { filterShape, pickFilter } from "./schemas.js";

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

export function libraryDir(): string {
    return process.env.GD_MCP_LIBRARY ?? fileURLToPath(new URL("../../library/", import.meta.url));
}
const mechDir = () => join(libraryDir(), "mechanisms");
const knowledgeFile = () => join(libraryDir(), "knowledge.json");

async function loadAll(): Promise<Mechanism[]> {
    let files: string[] = [];
    try {
        files = (await readdir(mechDir())).filter((f) => f.endsWith(".json"));
    } catch {
        return [];
    }
    const out: Mechanism[] = [];
    for (const f of files.sort()) {
        try {
            out.push(JSON.parse(await readFile(join(mechDir(), f), "utf8")) as Mechanism);
        } catch (err) {
            process.stderr.write(`gd-mcp: skipping invalid mechanism ${f}: ${String(err)}\n`);
        }
    }
    return out;
}

async function loadOne(name: string): Promise<Mechanism> {
    if (!validName(name)) throw new Error(`invalid mechanism name '${name}' (lowercase letters, digits, - and _)`);
    try {
        return JSON.parse(await readFile(join(mechDir(), `${name}.json`), "utf8")) as Mechanism;
    } catch {
        throw new Error(`no mechanism '${name}' in the library (gd_mechanisms action list)`);
    }
}

async function saveOne(m: Mechanism): Promise<string> {
    if (!validName(m.name)) throw new Error(`invalid mechanism name '${m.name}' (lowercase letters, digits, - and _)`);
    await mkdir(mechDir(), { recursive: true });
    const file = join(mechDir(), `${m.name}.json`);
    await writeFile(file, JSON.stringify(m, null, 2) + "\n", "utf8");
    return file;
}

interface Note {
    id: number;
    topic: string;
    text: string;
    tags?: string[];
    date: string;
}

async function loadNotes(): Promise<Note[]> {
    try {
        return JSON.parse(await readFile(knowledgeFile(), "utf8")) as Note[];
    } catch {
        return [];
    }
}

// ------------------------------------------------------------------ playtest

const button = z.enum(["jump", "left", "right"]);
const inputSchema = z
    .object({
        at: z.number().min(0).describe("seconds from the start"),
        press: button.optional(),
        release: button.optional(),
        hold: button.optional().describe("press at 'at', release after 'for' seconds"),
        for: z.number().min(0).optional(),
        tap: button.optional().describe("press then release 0.08 s later"),
        player2: z.boolean().optional(),
    })
    .strict();
type Input = z.infer<typeof inputSchema>;

const ORIENTATION = ["upsideDown", "sideways", "goingLeft"] as const;
type OrientationKey = (typeof ORIENTATION)[number];

const orientationSchema = z
    .object({ upsideDown: z.boolean().optional(), sideways: z.boolean().optional(), goingLeft: z.boolean().optional() })
    .strict();

const expectSchema = z
    .object({
        alive: z.boolean().optional().describe("true: no death; false: the player must die"),
        reachX: z.number().optional().describe("player max x must reach this"),
        stayBelowX: z.number().optional().describe("player max x must stay below this (blocked by a wall/door)"),
        reachY: z.number().optional(),
        items: z.record(z.number()).optional().describe("final item values, keys = item id or @symbol"),
        itemsAtLeast: z.record(z.number()).optional().describe("final item values must be >= these"),
        moved: z
            .array(
                z
                    .object({
                        group: z.union([z.number().int(), z.string()]).optional(),
                        uid: z.number().int().optional(),
                        dx: z.number().optional(),
                        dy: z.number().optional(),
                        rotated: z.boolean().optional(),
                        spanX: z.number().optional().describe("min x amplitude over the run (oscillating objects)"),
                        spanY: z.number().optional().describe("min y amplitude over the run"),
                        tol: z.number().optional(),
                    })
                    .strict(),
            )
            .optional()
            .describe("tracked object displacement between the first and last sample"),
        upsideDown: z.boolean().optional().describe("final player 1 gravity flipped (gravity portal/trigger, gameplay rotation ground up)"),
        sideways: z.boolean().optional().describe("final player 1 moving vertically (gameplay rotation move up/down)"),
        goingLeft: z.boolean().optional().describe("final player 1 moving left (Reverse, gameplay rotation move left)"),
        ever: orientationSchema.optional().describe("orientation values that must hold in at least one sample during the run"),
    })
    .strict();
type Expect = z.infer<typeof expectSchema>;

export interface PlaytestOptions {
    from?: { x: number; y: number; platformer?: boolean };
    inputs?: Input[];
    duration?: number;
    sample?: number;
    items?: Array<number | string>;
    timers?: number[];
    track?: Array<number | string>;
    uids?: number[];
    stopOnDeath?: boolean;
    expect?: Expect;
    detail?: "summary" | "samples";
}

interface Sample {
    t: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    onGround: boolean;
    dead: boolean;
    mode: string;
    // Absent from mods built before orientation sampling.
    upsideDown?: boolean;
    sideways?: boolean;
    goingLeft?: boolean;
    items?: Record<string, number>;
    objects?: Record<string, { x: number; y: number; rotation: number; visible: boolean; opacity: number }>;
}

interface ScriptResult {
    reason: string;
    time: number;
    bounds: { minX: number; maxX: number; minY: number; maxY: number };
    events: Array<{ t: number; type: string; x?: number; y?: number }>;
    samples: Sample[];
    final?: Sample;
}

function toSteps(inputs: Input[]): Array<{ t: number; button: string; down: boolean; player2: boolean }> {
    const steps: Array<{ t: number; button: string; down: boolean; player2: boolean }> = [];
    for (const i of inputs) {
        const p2 = i.player2 ?? false;
        if (i.press) steps.push({ t: i.at, button: i.press, down: true, player2: p2 });
        if (i.release) steps.push({ t: i.at, button: i.release, down: false, player2: p2 });
        if (i.hold) {
            steps.push({ t: i.at, button: i.hold, down: true, player2: p2 });
            steps.push({ t: i.at + (i.for ?? 0.2), button: i.hold, down: false, player2: p2 });
        }
        if (i.tap) {
            steps.push({ t: i.at, button: i.tap, down: true, player2: p2 });
            steps.push({ t: i.at + 0.08, button: i.tap, down: false, player2: p2 });
        }
    }
    return steps.sort((a, b) => a.t - b.t);
}

const START_POS_KEYS =
    "kA9,1,kA10,0,kA23,0,kA24,0,kA27,1,kA40,1,kA57,1,kA58,1,kA48,1,kA41,1,kA42,1,kA63,0,kA29,0,kA31,1,kA32,1,kA36,0,kA43,0,kA44,0," +
    "kA45,1,kA46,0,kA47,0,kA33,1,kA34,1,kA35,0,kA37,1,kA38,1,kA39,1,kA19,0,kA26,0,kA20,0,kA21,0,kA49,0,kA50,0,kA51,0,kA52,0,kA54,0";

async function startPosString(ctx: Ctx, x: number, y: number, platformer?: boolean): Promise<string> {
    const info = await ctx.bridge.call<Record<string, unknown>>("level.info", {});
    const s = (info.settings ?? info) as Record<string, unknown>;
    const n = (v: unknown) => (v === true ? 1 : v === false || v === undefined ? 0 : Number(v));
    return `1,31,2,${x},3,${y},36,1,kA2,${n(s.gamemode)},kA3,${n(s.mini)},kA8,${n(s.dual)},kA4,${n(s.speed)},kA22,${n(platformer ?? s.platformer)},kA11,${n(s.flipGravity)},${START_POS_KEYS}`;
}

function resolveRef(ctx: Ctx, v: number | string): number {
    return typeof v === "number" ? v : (resolveSymbols(v, ctx.symbols) as unknown as number);
}

async function groupUids(ctx: Ctx, group: number): Promise<number[]> {
    const res = await ctx.bridge.call<{ objects: Array<{ uid: number }> }>("objects.get", { groups: [group], limit: 50 });
    return res.objects.map((o) => o.uid);
}

export async function runPlaytest(ctx: Ctx, o: PlaytestOptions): Promise<Record<string, unknown>> {
    const itemIds = (o.items ?? []).map((v) => resolveRef(ctx, v));
    const itemNames = new Map<number, string>((o.items ?? []).map((v, i) => [itemIds[i]!, String(v)]));
    const tracked = new Map<number, string>();
    for (const t of o.track ?? []) {
        const g = resolveRef(ctx, t);
        for (const uid of (await groupUids(ctx, g)).slice(0, 3)) tracked.set(uid, `group ${String(t)}`);
    }
    for (const uid of o.uids ?? []) tracked.set(uid, `uid ${uid}`);

    let tempUid: number | undefined;
    // A start pos cannot switch platformer mode, so the level setting is flipped for the run and restored after.
    let restorePlatformer: boolean | undefined;
    if (o.from?.platformer !== undefined) {
        const cur = await ctx.bridge.call<Record<string, unknown>>("level.settings.get", {});
        if (Boolean(cur.platformer) !== o.from.platformer) {
            await ctx.bridge.call("level.settings.set", { platformer: o.from.platformer });
            restorePlatformer = Boolean(cur.platformer);
        }
    }
    if (o.from) {
        const res = await ctx.bridge.call<{ uids: number[] }>("objects.add", { objectString: await startPosString(ctx, o.from.x, o.from.y, o.from.platformer), undo: false });
        tempUid = res.uids[0];
    }
    let result: ScriptResult;
    try {
        // The mod answers within its request timeout (60 s by default); duration is capped at 45 s.
        result = await ctx.bridge.call<ScriptResult>("play.script", {
            steps: toSteps(o.inputs ?? []),
            duration: o.duration ?? 5,
            sample: o.sample ?? 0.1,
            items: itemIds,
            timers: o.timers ?? [],
            uids: [...tracked.keys()],
            stopOnDeath: o.stopOnDeath ?? true,
            start: true,
            stopAtEnd: true,
        });
    } finally {
        await ctx.bridge.call("editor.playtest", { action: "stop" }).catch(() => undefined);
        if (tempUid !== undefined) await ctx.bridge.call("objects.delete", { uids: [tempUid], undo: false }).catch(() => undefined);
        if (restorePlatformer !== undefined) await ctx.bridge.call("level.settings.set", { platformer: restorePlatformer }).catch(() => undefined);
    }

    const samples = result.samples ?? [];
    const first = samples[0];
    const last = result.final ?? samples[samples.length - 1];
    const death = result.events.find((e) => e.type === "death");

    // Item values only when they change.
    const itemTimeline: Array<{ t: number; values: Record<string, number> }> = [];
    let prev = "";
    for (const s of samples) {
        if (!s.items) continue;
        const named = Object.fromEntries(Object.entries(s.items).map(([id, v]) => [itemNames.get(Number(id)) ?? id, v]));
        const key = JSON.stringify(named);
        if (key !== prev) itemTimeline.push({ t: s.t, values: named });
        prev = key;
    }

    // Orientation (gravity, gameplay rotation, reverse) only when it changes.
    const orientationTimeline: Array<{ t: number } & Partial<Record<OrientationKey, boolean>>> = [];
    prev = "";
    for (const s of samples) {
        if (s.upsideDown === undefined) continue;
        const o = orientationOf(s);
        const key = JSON.stringify(o);
        if (key !== prev) orientationTimeline.push({ t: s.t, ...o });
        prev = key;
    }

    const objects: Record<string, unknown> = {};
    for (const [uid, label] of tracked) {
        const pts = samples.map((s) => s.objects?.[String(uid)]).filter((p): p is NonNullable<typeof p> => !!p);
        if (!pts.length) continue;
        const a = pts[0]!, b = pts[pts.length - 1]!;
        objects[String(uid)] = {
            of: label,
            start: { x: a.x, y: a.y, rotation: a.rotation },
            end: { x: b.x, y: b.y, rotation: b.rotation, visible: b.visible, opacity: b.opacity },
            dx: round(b.x - a.x),
            dy: round(b.y - a.y),
            range: {
                x: [Math.min(...pts.map((p) => p.x)), Math.max(...pts.map((p) => p.x))],
                y: [Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.y))],
                rotation: [Math.min(...pts.map((p) => p.rotation)), Math.max(...pts.map((p) => p.rotation))],
            },
        };
    }

    const out: Record<string, unknown> = {
        reason: result.reason,
        died: !!death,
        ...(death ? { death: { t: death.t, x: death.x, y: death.y } } : {}),
        time: result.time,
        start: first ? { x: first.x, y: first.y } : undefined,
        final: last ? { x: last.x, y: last.y, mode: last.mode, onGround: last.onGround, ...orientationOf(last) } : undefined,
        bounds: result.bounds,
        ...(orientationTimeline.length > 1 ? { orientation: orientationTimeline } : {}),
        ...(itemTimeline.length ? { items: itemTimeline } : {}),
        ...(Object.keys(objects).length ? { objects } : {}),
    };
    if (o.expect) out.expect = checkExpect(ctx, o.expect, result, last, objects, itemNames);
    if (o.detail === "samples") {
        const step = Math.max(1, Math.ceil(samples.length / 60));
        const bit = (b: boolean | undefined) => (b === undefined ? null : b ? 1 : 0);
        out.samples = samples
            .filter((_, i) => i % step === 0)
            .map((s) => [s.t, s.x, s.y, s.onGround ? 1 : 0, s.mode, bit(s.upsideDown), bit(s.sideways), bit(s.goingLeft)]);
        out.sampleColumns = ["t", "x", "y", "onGround", "mode", ...ORIENTATION];
    }
    return out;
}

function round(n: number): number {
    return Math.round(n * 100) / 100;
}

function orientationOf(s: Sample): Partial<Record<OrientationKey, boolean>> {
    const o: Partial<Record<OrientationKey, boolean>> = {};
    for (const k of ORIENTATION) if (s[k] !== undefined) o[k] = s[k];
    return o;
}

function checkExpect(
    ctx: Ctx,
    e: Expect,
    r: ScriptResult,
    last: Sample | undefined,
    objects: Record<string, unknown>,
    itemNames: Map<number, string>,
): { pass: boolean; checks: Array<{ check: string; ok: boolean; got: unknown }> } {
    const checks: Array<{ check: string; ok: boolean; got: unknown }> = [];
    const died = r.events.some((ev) => ev.type === "death");
    if (e.alive !== undefined) checks.push({ check: `alive=${e.alive}`, ok: e.alive === !died, got: died ? "died" : "alive" });
    if (e.reachX !== undefined) checks.push({ check: `reachX>=${e.reachX}`, ok: r.bounds.maxX >= e.reachX, got: r.bounds.maxX });
    if (e.stayBelowX !== undefined) checks.push({ check: `maxX<${e.stayBelowX}`, ok: r.bounds.maxX < e.stayBelowX, got: r.bounds.maxX });
    if (e.reachY !== undefined) checks.push({ check: `reachY>=${e.reachY}`, ok: r.bounds.maxY >= e.reachY, got: r.bounds.maxY });
    for (const [k, want] of Object.entries(e.items ?? {})) {
        const id = /^\d+$/.test(k) ? Number(k) : resolveRef(ctx, k);
        const got = last?.items?.[String(id)];
        checks.push({ check: `item ${k}==${want}`, ok: got !== undefined && Math.abs(got - want) < 1e-6, got: got ?? `not sampled (${itemNames.size} items sampled)` });
    }
    for (const [k, want] of Object.entries(e.itemsAtLeast ?? {})) {
        const id = /^\d+$/.test(k) ? Number(k) : resolveRef(ctx, k);
        const got = last?.items?.[String(id)];
        checks.push({ check: `item ${k}>=${want}`, ok: got !== undefined && got >= want, got: got ?? "not sampled" });
    }
    for (const m of e.moved ?? []) {
        const label = m.uid !== undefined ? `uid ${m.uid}` : `group ${String(m.group)}`;
        const entry = Object.values(objects).find((o) => (o as { of: string }).of === label) as
            | { dx: number; dy: number; range: { x: [number, number]; y: [number, number]; rotation: [number, number] } }
            | undefined;
        if (!entry) {
            checks.push({ check: `moved ${label}`, ok: false, got: "not tracked (add it to 'track' or 'uids')" });
            continue;
        }
        const tol = m.tol ?? 3;
        let ok = true;
        if (m.dx !== undefined) ok &&= Math.abs(entry.dx - m.dx) <= tol;
        if (m.dy !== undefined) ok &&= Math.abs(entry.dy - m.dy) <= tol;
        if (m.rotated) ok &&= entry.range.rotation[1] - entry.range.rotation[0] > 1;
        const span = { x: entry.range.x[1] - entry.range.x[0], y: entry.range.y[1] - entry.range.y[0] };
        if (m.spanX !== undefined) ok &&= span.x >= m.spanX - tol;
        if (m.spanY !== undefined) ok &&= span.y >= m.spanY - tol;
        const want = { dx: m.dx, dy: m.dy, rotated: m.rotated, spanX: m.spanX, spanY: m.spanY };
        checks.push({ check: `moved ${label} ${JSON.stringify(want)}`, ok, got: { dx: entry.dx, dy: entry.dy, span, rotation: entry.range.rotation } });
    }
    const oldMod = "not sampled (the mod predates orientation samples)";
    for (const k of ORIENTATION) {
        const want = e[k];
        if (want === undefined) continue;
        const got = last?.[k];
        checks.push({ check: `${k}=${want}`, ok: got === want, got: got ?? oldMod });
    }
    for (const k of ORIENTATION) {
        const want = e.ever?.[k];
        if (want === undefined) continue;
        const sampled = [...r.samples, ...(r.final ? [r.final] : [])].filter((s) => s[k] !== undefined);
        const hit = sampled.find((s) => s[k] === want);
        checks.push({
            check: `ever ${k}=${want}`,
            ok: !!hit,
            got: !sampled.length ? oldMod : hit ? `at t=${hit.t}` : `never (${sampled.length} samples)`,
        });
    }
    return { pass: checks.every((c) => c.ok), checks };
}

// ------------------------------------------------------------------ placed instances (session memory)

interface PlacedInstance {
    mechanism: string;
    x: number;
    y: number;
    params: Record<string, number>;
    symbols: Record<string, string | number>;
    ports: Record<string, string | number>;
    uids: number[];
}
const instances = new Map<string, PlacedInstance>();
const counters = new Map<string, number>();

/** Lets the CLI keep placed instances between invocations. */
export const sessionState = {
    dump: () => ({ instances: [...instances], counters: [...counters] }),
    restore(raw: unknown) {
        const s = raw as { instances?: Array<[string, PlacedInstance]>; counters?: Array<[string, number]> };
        for (const [k, v] of s.instances ?? []) instances.set(k, v);
        for (const [k, v] of s.counters ?? []) counters.set(k, v);
    },
};

function newInstanceName(mech: string): string {
    const n = (counters.get(mech) ?? 0) + 1;
    counters.set(mech, n);
    const base = /^[A-Za-z_]/.test(mech) ? mech : `m_${mech}`;
    return `${base.replace(/-/g, "_")}${n}`;
}

/** Resolves an instance symbol map to ids (after placement). */
function resolvedSymbols(ctx: Ctx, symbols: Record<string, string | number>): Record<string, number | string> {
    const out: Record<string, number | string> = {};
    for (const [k, v] of Object.entries(symbols)) out[k] = typeof v === "number" ? v : `${v} = ${ctx.symbols.get(v) ?? "?"}`;
    return out;
}

async function placeMechanism(
    ctx: Ctx,
    m: Mechanism,
    a: { x: number; y: number; params?: Record<string, number>; instance?: string; bind?: Record<string, string | number>; dryRun?: boolean },
): Promise<Record<string, unknown>> {
    const instance = a.instance ?? newInstanceName(m.name);
    if (!/^[A-Za-z_][\w-]*$/.test(instance)) throw new Error(`invalid instance name '${instance}'`);
    const inst = instantiate(m, { x: a.x, y: a.y, params: a.params, instance, bind: a.bind });
    for (const s of inst.specs) {
        if (s.object && s.id === undefined) s.id = resolveObjectId(s.object);
    }
    const { value } = await resolveAll(ctx, inst.specs, a.dryRun);
    const strings = (value as ObjectSpec[]).map((s) => serializeProps(buildProps(s)));
    if (a.dryRun) return { dryRun: true, instance, count: strings.length, params: inst.params, symbols: inst.symbols, objectString: strings.join(";") };
    const res = await placeObjectStrings(ctx, strings);
    instances.set(instance, { mechanism: m.name, x: a.x, y: a.y, params: a.params ?? {}, symbols: inst.symbols, ports: inst.ports, uids: res.uids });
    return {
        instance,
        created: res.created,
        uids: summarizeUids(res.uids, 40),
        params: inst.params,
        symbols: resolvedSymbols(ctx, inst.symbols),
        ports: resolvedSymbols(ctx, inst.ports),
    };
}

/** Maps a template-local symbol to the symbol of a placed instance. */
function instanceSymbol(inst: PlacedInstance, sym: string): string | number {
    return inst.symbols[sym] ?? sym;
}

// ------------------------------------------------------------------ tools

const paramsSchema = z.record(z.number()).optional().describe("template parameters (see action show)");
const bindSchema = z
    .record(z.union([z.string(), z.number().int()]))
    .optional()
    .describe("local symbol -> another symbol or id, to wire mechanisms together ({'$open': '$door1.open'})");

export function registerLibraryTools(server: McpServer, ctx: Ctx): void {
    defineTool(
        server,
        "gd_playtest",
        {
            title: "Scripted playtest",
            description:
                "Runs an editor playtest with timed inputs (jump/left/right, hold or tap, both players) and returns what happened: " +
                "death (time/position), player bounds and final state, orientation changes (upsideDown/sideways/goingLeft), " +
                "item values over time, tracked object movement, and " +
                "pass/fail 'expect' checks. 'from' places a temporary Start Pos (level start settings) and removes it afterwards. " +
                "Example: {from:{x:2795,y:255}, inputs:[{at:0,hold:'right',for:1.5},{at:0.4,tap:'jump'}], items:['@keys'], " +
                "track:['$door'], expect:{alive:true, reachX:3250}}. Needs the bridge play.* commands (mod >= 1.1).",
            inputSchema: {
                from: z.object({ x: z.number(), y: z.number(), platformer: z.boolean().optional() }).strict().optional().describe("player start (center); omit = level start. platformer overrides the level mode (false = classic)"),
                inputs: z.array(inputSchema).optional(),
                duration: z.number().min(0.1).max(45).optional().describe("seconds (default 5)"),
                sample: z.number().min(0).max(5).optional().describe("sampling period in seconds (default 0.1)"),
                items: z.array(z.union([z.number().int(), z.string()])).optional().describe("item ids or @symbols to sample"),
                timers: z.array(z.number().int()).optional(),
                track: z.array(z.union([z.number().int(), z.string()])).optional().describe("groups or $symbols whose objects are tracked (3 per group)"),
                uids: z.array(z.number().int()).optional().describe("object uids to track"),
                stopOnDeath: z.boolean().optional(),
                expect: expectSchema.optional(),
                detail: z.enum(["summary", "samples"]).optional(),
            },
            annotations: WRITE,
        },
        async (args) => textResult(await runPlaytest(ctx, args)),
    );

    defineTool(
        server,
        "gd_mechanisms",
        {
            title: "Mechanism library (memory of reusable systems)",
            description:
                "Persistent library of tested, parameterized mechanisms (trigger systems + their objects) and of lessons learned. " +
                "list (filter by tag/category/trigger id/search) | show {name} | place {name, x, y, params, bind, instance} " +
                "(fresh groups/items per instance; bind wires local symbols to other mechanisms' ports) | save {template} or " +
                "save {name, capture:{filter, anchor}} (turn level objects into a template) | update {name, patch} | delete {name} | " +
                "test {name or instance} (runs the template's stored playtest and records the verdict) | instances | " +
                "coverage (which GD triggers the library uses) | notes {search} | note {topic, text, tags}. " +
                "Template values: '=expr' numbers (params, let, loop var), '{expr}' inside strings ('$seg{i}'), " +
                "objects[].repeat {var, count} and objects[].if.",
            inputSchema: {
                action: z.enum(["list", "show", "place", "save", "update", "delete", "test", "instances", "remove", "coverage", "notes", "note"]),
                name: z.string().optional(),
                search: z.string().optional(),
                tag: z.string().optional(),
                category: z.string().optional(),
                trigger: z.number().int().optional().describe("list: mechanisms using this object/trigger id"),
                x: z.number().optional(),
                y: z.number().optional(),
                params: paramsSchema,
                bind: bindSchema,
                instance: z.string().optional().describe("instance name (place: optional custom name; test: run on this placed instance; remove: delete its objects)"),
                dryRun: z.boolean().optional(),
                template: z.record(z.unknown()).optional().describe("save: full template JSON (name, title, description, tags, params, let, ports, objects, test, notes)"),
                capture: z
                    .object({
                        ...filterShape,
                        anchor: z.object({ x: z.number(), y: z.number() }).strict(),
                        meta: z.record(z.unknown()).optional().describe("title, description, tags, category, params, ports, test, notes"),
                    })
                    .optional(),
                overwrite: z.boolean().optional(),
                patch: z.record(z.unknown()).optional().describe("update: fields merged into the template (notes are appended)"),
                record: z.boolean().optional().describe("test: store the verdict in the template (default true)"),
                topic: z.string().optional(),
                text: z.string().optional(),
                tags: z.array(z.string()).optional(),
            },
            annotations: WRITE,
        },
        async (args) => {
            switch (args.action) {
                case "list": {
                    let all = await loadAll();
                    if (args.tag) all = all.filter((m) => m.tags?.includes(args.tag!));
                    if (args.category) all = all.filter((m) => m.category === args.category);
                    if (args.trigger !== undefined) all = all.filter((m) => templateIds(m).includes(args.trigger!));
                    if (args.search) {
                        const q = args.search.toLowerCase();
                        all = all.filter((m) => JSON.stringify([m.name, m.title, m.description, m.tags]).toLowerCase().includes(q));
                    }
                    return textResult({ library: libraryDir(), count: all.length, mechanisms: all.map(summary) });
                }
                case "show":
                    return textResult(await loadOne(need(args.name, "name")));
                case "place": {
                    const m = await loadOne(need(args.name, "name"));
                    return textResult(await placeMechanism(ctx, m, { x: need(args.x, "x"), y: need(args.y, "y"), params: args.params, instance: args.instance, bind: args.bind, dryRun: args.dryRun }));
                }
                case "save": {
                    let m: Mechanism;
                    let external: unknown;
                    if (args.template) {
                        m = args.template as unknown as Mechanism;
                        if (!Array.isArray(m.objects)) throw new Error("template.objects must be an array");
                        m.source ??= "user";
                    } else if (args.capture) {
                        const { anchor, meta, ...filter } = args.capture;
                        const res = await ctx.bridge.call<{ objects: Array<{ raw: string }> }>("objects.get", {
                            ...resolveSymbols(pickFilter(filter as Record<string, unknown>), ctx.symbols),
                            props: true,
                            limit: 5000,
                        });
                        if (!res.objects.length) throw new Error("capture filter matched no objects");
                        const cap = captureTemplate(res.objects.map((o) => o.raw), anchor, { ...(meta ?? {}), name: need(args.name, "name") } as Mechanism);
                        m = cap.template;
                        external = cap.external;
                    } else {
                        throw new Error("save needs 'template' or 'capture'");
                    }
                    if (args.name) m.name = args.name;
                    let exists = false;
                    try {
                        await loadOne(m.name);
                        exists = true;
                    } catch {
                        /* new */
                    }
                    if (exists && !args.overwrite) throw new Error(`mechanism '${m.name}' exists; pass overwrite:true or use update`);
                    // Validate by expanding with default params.
                    instantiate(m, { x: 0, y: 0, instance: "check" });
                    const file = await saveOne(m);
                    return textResult({ saved: m.name, file, objects: m.objects.length, ...(external ? { external } : {}) });
                }
                case "update": {
                    const m = await loadOne(need(args.name, "name"));
                    const patch = (args.patch ?? {}) as Partial<Mechanism>;
                    const notes = [...(m.notes ?? []), ...(patch.notes ?? [])];
                    const next = { ...m, ...patch, name: m.name, notes: notes.length ? notes : undefined } as Mechanism;
                    instantiate(next, { x: 0, y: 0, instance: "check" });
                    await saveOne(next);
                    return textResult({ updated: m.name });
                }
                case "delete": {
                    const name = need(args.name, "name");
                    await loadOne(name);
                    await rm(join(mechDir(), `${name}.json`));
                    return textResult({ deleted: name });
                }
                case "remove": {
                    const name = need(args.instance, "instance");
                    const inst = instances.get(name);
                    if (!inst) throw new Error(`no placed instance '${name}' in this session`);
                    const deleted = await deleteUids(ctx, inst.uids);
                    instances.delete(name);
                    return textResult({ removed: name, deleted });
                }
                case "instances":
                    return textResult(
                        Object.fromEntries([...instances].map(([k, v]) => [k, { mechanism: v.mechanism, x: v.x, y: v.y, params: v.params, ports: resolvedSymbols(ctx, v.ports), objects: v.uids.length }])),
                    );
                case "test": {
                    let inst = args.instance ? instances.get(args.instance) : undefined;
                    if (args.instance && !inst) throw new Error(`no placed instance '${args.instance}' in this session`);
                    const m = await loadOne(inst?.mechanism ?? need(args.name, "name"));
                    if (!m.test) throw new Error(`mechanism '${m.name}' has no 'test' section`);
                    let instanceName = args.instance;
                    if (!inst) {
                        const placed = await placeMechanism(ctx, m, { x: need(args.x, "x"), y: need(args.y, "y"), params: args.params, bind: args.bind });
                        instanceName = placed.instance as string;
                        inst = instances.get(instanceName)!;
                    }
                    const t = m.test;
                    const mapSym = (s: string) => instanceSymbol(inst!, s);
                    const expect = t.expect ? (JSON.parse(JSON.stringify(t.expect)) as Expect) : undefined;
                    if (expect?.items) expect.items = Object.fromEntries(Object.entries(expect.items).map(([k, v]) => [String(mapSym(k)), v]));
                    if (expect?.itemsAtLeast) expect.itemsAtLeast = Object.fromEntries(Object.entries(expect.itemsAtLeast).map(([k, v]) => [String(mapSym(k)), v]));
                    if (expect?.moved) expect.moved = expect.moved.map((mv) => (typeof mv.group === "string" ? { ...mv, group: mapSym(mv.group) } : mv));
                    // Stored positions are relative to the instance anchor.
                    if (expect?.reachX !== undefined) expect.reachX += inst.x;
                    if (expect?.stayBelowX !== undefined) expect.stayBelowX += inst.x;
                    if (expect?.reachY !== undefined) expect.reachY += inst.y;
                    const result = await runPlaytest(ctx, {
                        from: { x: inst.x + t.from.dx, y: inst.y + t.from.dy, platformer: t.from.platformer },
                        inputs: (t.inputs ?? []) as Input[],
                        duration: t.duration ?? 5,
                        items: (t.items ?? []).map(mapSym),
                        track: (t.track ?? []).map(mapSym),
                        expect,
                    });
                    const verdict = (result.expect as { pass: boolean } | undefined)?.pass;
                    if (args.record ?? true) {
                        m.verified = {
                            date: new Date().toISOString().slice(0, 10),
                            result: verdict === undefined ? "ran (no expect)" : verdict ? "pass" : "fail",
                            details: result.expect,
                        };
                        await saveOne(m);
                    }
                    return textResult({ instance: instanceName, ...result });
                }
                case "coverage": {
                    const all = await loadAll();
                    const used = new Map<number, string[]>();
                    for (const m of all) for (const id of templateIds(m)) used.set(id, [...(used.get(id) ?? []), m.name]);
                    const triggers = allTriggers();
                    const covered = triggers.filter((t) => used.has(t.id)).map((t) => ({ id: t.id, name: t.name, in: used.get(t.id) }));
                    const missing = triggers.filter((t) => !used.has(t.id)).map((t) => `${t.id} ${t.name}`);
                    return textResult({ triggers: triggers.length, covered: covered.length, coveredList: covered, missing });
                }
                case "notes": {
                    let notes = await loadNotes();
                    if (args.search) {
                        const q = args.search.toLowerCase();
                        notes = notes.filter((n) => JSON.stringify(n).toLowerCase().includes(q));
                    }
                    if (args.topic) notes = notes.filter((n) => n.topic === args.topic);
                    return textResult({ count: notes.length, notes });
                }
                case "note": {
                    const notes = await loadNotes();
                    const note: Note = {
                        id: Math.max(0, ...notes.map((n) => n.id)) + 1,
                        topic: need(args.topic, "topic"),
                        text: need(args.text, "text"),
                        ...(args.tags?.length ? { tags: args.tags } : {}),
                        date: new Date().toISOString().slice(0, 10),
                    };
                    notes.push(note);
                    await mkdir(libraryDir(), { recursive: true });
                    await writeFile(knowledgeFile(), JSON.stringify(notes, null, 2) + "\n", "utf8");
                    return textResult({ added: note });
                }
            }
        },
    );
}

/** Deletes objects by uid, skipping uids that no longer exist (objects recreated by edits). */
async function deleteUids(ctx: Ctx, uids: number[]): Promise<number> {
    let left = [...uids];
    for (let attempt = 0; attempt < 3 && left.length; attempt++) {
        try {
            const r = (await ctx.bridge.call("objects.delete", { uids: left })) as { deleted?: number };
            return r.deleted ?? left.length;
        } catch (err) {
            const m = /unknown object uid\(s\): ([\d, ]+)/.exec(err instanceof Error ? err.message : String(err));
            if (!m) throw err;
            const gone = new Set(m[1]!.split(/,\s*/).map(Number));
            left = left.filter((u) => !gone.has(u));
        }
    }
    return 0;
}

function need<T>(v: T | undefined, name: string): T {
    if (v === undefined || v === null || v === "") throw new Error(`'${name}' is required for this action`);
    return v;
}
