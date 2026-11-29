// Shared helpers between tools: object placement in chunks, sprite sizes, id allocation, results.
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { BridgeError, type Transport } from "./bridge.js";
import { buildProps, serializeProps, type ObjectSpec } from "./gd/objects.js";
import { collectSymbols, resolveSymbols, SymbolTable, type IdKind } from "./gd/placeholders.js";

export interface Ctx {
    bridge: Transport & { health?: () => Promise<{ name: string; protocol: number } | null> };
    symbols: SymbolTable;
}

/**
 * Gives an id to every new symbol ("$door", "@coins", "%glow", "&hitbox") found in `value`, then returns `value`
 * with symbols replaced. Dry runs use provisional ids that are not remembered.
 */
export async function resolveAll<T>(ctx: Ctx, value: T, dryRun = false): Promise<{ value: T; allocated: Record<string, number> }> {
    const missing = collectSymbols(value, ctx.symbols);
    const table = dryRun ? cloneTable(ctx.symbols) : ctx.symbols;
    const allocated: Record<string, number> = {};
    const byKind = new Map<IdKind, string[]>();
    for (const [key, kind] of missing) byKind.set(kind, [...(byKind.get(kind) ?? []), key]);
    for (const [kind, keys] of byKind) {
        let ids: number[];
        try {
            ids = await freeIds(ctx, kind, keys.length, table.used(kind));
        } catch (err) {
            if (!dryRun) throw err;
            ids = keys.map((_, i) => 9000 + i);
        }
        keys.forEach((key, i) => {
            table.set(key, ids[i]!);
            allocated[key] = ids[i]!;
        });
    }
    return { value: resolveSymbols(value, table), allocated };
}

function cloneTable(src: SymbolTable): SymbolTable {
    const t = new SymbolTable();
    for (const [k, v] of src.entries()) t.set(k, v);
    return t;
}

export function textResult(value: unknown): CallToolResult {
    const text = typeof value === "string" ? value : JSON.stringify(value, null, 1);
    return { content: [{ type: "text", text }] };
}

export function errorResult(err: unknown): CallToolResult {
    const message = err instanceof Error ? err.message : String(err);
    const prefix = err instanceof BridgeError ? `[${err.kind}] ` : "";
    return { isError: true, content: [{ type: "text", text: prefix + message }] };
}

/** Wraps a tool handler so thrown errors become MCP tool errors (the model can read and fix them). */
export function safe<A>(fn: (args: A) => Promise<CallToolResult>): (args: A) => Promise<CallToolResult> {
    return async (args: A) => {
        try {
            return await fn(args);
        } catch (err) {
            return errorResult(err);
        }
    };
}

const CHUNK = 4000;

export interface PlaceResult {
    created: number;
    uids: number[];
}

/** Adds objects through objects.add in chunks (each chunk = one undo step, one game frame). */
export async function placeObjectStrings(ctx: Ctx, objects: string[], opts: { select?: boolean; undo?: boolean } = {}): Promise<PlaceResult> {
    const uids: number[] = [];
    let created = 0;
    for (let i = 0; i < objects.length; i += CHUNK) {
        const part = objects.slice(i, i + CHUNK).join(";");
        const res = await ctx.bridge.call<{ created: number; uids: number[] }>("objects.add", {
            objectString: part,
            undo: opts.undo ?? true,
            select: false,
        });
        created += res.created;
        uids.push(...res.uids);
    }
    if (opts.select && uids.length) await ctx.bridge.call("objects.select", { uids });
    return { created, uids };
}

export async function placeSpecs(ctx: Ctx, specs: ObjectSpec[], opts: { select?: boolean; undo?: boolean } = {}): Promise<PlaceResult> {
    return placeObjectStrings(ctx, specs.map((s) => serializeProps(buildProps(s))), opts);
}

/** Keeps tool answers small: full uid lists only when short. */
export function summarizeUids(uids: number[], max = 300): number[] | { count: number; first: number[]; last: number[]; range?: [number, number] } {
    if (uids.length <= max) return uids;
    const sorted = [...uids].sort((a, b) => a - b);
    const contiguous = sorted[sorted.length - 1]! - sorted[0]! + 1 === sorted.length;
    return {
        count: uids.length,
        first: uids.slice(0, 20),
        last: uids.slice(-20),
        ...(contiguous ? { range: [sorted[0]!, sorted[sorted.length - 1]!] as [number, number] } : {}),
    };
}

const spriteCache = new Map<number, { w: number; h: number }>();
const KNOWN_SIZES: Record<number, { w: number; h: number }> = { 211: { w: 30, h: 30 }, 207: { w: 30, h: 30 }, 1: { w: 30, h: 30 } };

/** Native sprite size of an object at scale 1, measured by the game (cached), with offline fallbacks. */
export async function spriteSize(ctx: Ctx, id: number, offline = false): Promise<{ w: number; h: number; measured: boolean }> {
    const hit = spriteCache.get(id);
    if (hit) return { ...hit, measured: true };
    if (!offline) {
        try {
            const info = await ctx.bridge.call<{ width: number; height: number }>("object.info", { id });
            if (info.width > 0 && info.height > 0) {
                const size = { w: info.width, h: info.height };
                spriteCache.set(id, size);
                return { ...size, measured: true };
            }
        } catch (err) {
            if (!(err instanceof BridgeError) || err.kind !== "offline") throw err;
        }
    }
    const fallback = KNOWN_SIZES[id] ?? { w: 30, h: 30 };
    return { ...fallback, measured: false };
}

export async function freeIds(ctx: Ctx, type: "group" | "item" | "block" | "color", count: number, exclude: number[] = []): Promise<number[]> {
    if (count <= 0) return [];
    const res = await ctx.bridge.call<{ ids: number[] }>("ids.free", { type, count, exclude });
    if (res.ids.length < count) throw new Error(`only ${res.ids.length} free ${type} ids available (needed ${count})`);
    return res.ids;
}
