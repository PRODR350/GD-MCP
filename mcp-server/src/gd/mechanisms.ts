// Mechanism library: reusable, parameterized object/trigger systems ("templates") stored as JSON.
// A template is instantiated anywhere with its own fresh groups/items/blocks, so the same mechanism can be placed many
// times with small variations (params) and wired to other mechanisms through "bind".
import { evalExpr, interpolate, type Scope } from "./expr.js";
import { gdData, objectInfo } from "./data.js";
import type { ObjectSpec } from "./objects.js";
import { parseObject, propsGet, type Props } from "./objects.js";

export interface ParamSpec {
    default: number;
    min?: number;
    max?: number;
    desc?: string;
}

/** A template object: an ObjectSpec whose values may be "=expr" (number) or contain {expr} (strings, symbols). */
export type TemplateObject = Record<string, unknown> & {
    repeat?: { var?: string; count: number | string };
    if?: string;
};

export interface MechanismTest {
    /** Player start relative to the anchor. */
    /** platformer overrides the level mode on the test start pos (false = classic). */
    from: { dx: number; dy: number; platformer?: boolean };
    inputs?: unknown[];
    duration?: number;
    expect?: Record<string, unknown>;
    /** Local symbols to sample (items) or track (groups). */
    items?: string[];
    track?: string[];
}

export interface Mechanism {
    name: string;
    title?: string;
    description?: string;
    category?: string;
    tags?: string[];
    params?: Record<string, ParamSpec>;
    /** Derived values computed in order from params ({ "h": "height*30" }). */
    let?: Record<string, string>;
    /**
     * Symbols private to each instance (renamed "$<instance>.<name>"). Default: every group ($), item (@) and
     * collision block (&) symbol; color channels (%) stay shared so mechanisms follow the level palette.
     */
    locals?: string[];
    /** Named entry/exit points: { "open": { "symbol": "$open", "desc": "spawn to open the door" } }. */
    ports?: Record<string, { symbol: string; desc?: string }>;
    objects: TemplateObject[];
    test?: MechanismTest;
    /** Lessons learned while building/testing this mechanism. */
    notes?: string[];
    verified?: { date: string; result: string; details?: unknown };
    source?: "builtin" | "captured" | "user";
}

export interface InstanceOptions {
    x: number;
    y: number;
    params?: Record<string, number>;
    instance: string;
    /** Local symbol -> other symbol or numeric id ("$open": "$door2.open", "@keys": 4). */
    bind?: Record<string, string | number>;
}

export interface Instance {
    specs: ObjectSpec[];
    /** Local symbol -> symbol used in the level (or bound id). */
    symbols: Record<string, string | number>;
    params: Scope;
    ports: Record<string, string | number>;
}

const SYMBOL_RE = /^([$@%&])([A-Za-z_][\w.-]*)$/;

export function validName(name: string): boolean {
    return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name);
}

/** params defaults + overrides (range-checked) + derived "let" values. */
export function resolveParams(m: Mechanism, overrides: Record<string, number> = {}): Scope {
    const scope: Scope = {};
    for (const [k, spec] of Object.entries(m.params ?? {})) {
        const v = overrides[k] ?? spec.default;
        if (spec.min !== undefined && v < spec.min) throw new Error(`param ${k}=${v} is below its minimum ${spec.min}`);
        if (spec.max !== undefined && v > spec.max) throw new Error(`param ${k}=${v} is above its maximum ${spec.max}`);
        scope[k] = v;
    }
    for (const k of Object.keys(overrides)) {
        if (!(k in scope)) throw new Error(`unknown param '${k}' (known: ${Object.keys(m.params ?? {}).join(", ") || "none"})`);
    }
    for (const [k, e] of Object.entries(m.let ?? {})) scope[k] = evalExpr(e, scope);
    return scope;
}

function isLocal(m: Mechanism, sym: string): boolean {
    if (m.locals) return m.locals.includes(sym);
    return sym[0] !== "%";
}

/** Rewrites one template value: "=expr" -> number, "{expr}" interpolation, local symbols -> instance symbols. */
function rewrite(value: unknown, scope: Scope, m: Mechanism, opts: InstanceOptions, used: Record<string, string | number>, key?: string): unknown {
    if (typeof value === "string") {
        if (value.startsWith("=")) return round3(evalExpr(value.slice(1), scope));
        const text = interpolate(value, scope);
        if (key === "text") return text;
        const sm = SYMBOL_RE.exec(text);
        if (!sm) return text;
        // A bound or local symbol is resolved by its template name ("$seg2" may come from "$seg{i}").
        if (opts.bind && text in opts.bind) {
            used[text] = opts.bind[text]!;
            return opts.bind[text];
        }
        if (!isLocal(m, templateSymbol(m, text))) return text;
        const renamed = `${sm[1]}${opts.instance}.${sm[2]}`;
        used[text] = renamed;
        return renamed;
    }
    if (Array.isArray(value)) return value.map((v) => rewrite(v, scope, m, opts, used));
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = rewrite(v, scope, m, opts, used, k);
        return out;
    }
    return value;
}

/** "$seg3" -> "$seg{i}" when the template declares locals with interpolation; otherwise the symbol itself. */
function templateSymbol(m: Mechanism, sym: string): string {
    if (!m.locals) return sym;
    if (m.locals.includes(sym)) return sym;
    for (const l of m.locals) {
        if (!l.includes("{")) continue;
        const re = new RegExp("^" + l.replace(/[$.]/g, (c) => "\\" + c).replace(/\\?\{[^}]*\}/g, "[\\w.-]+") + "$");
        if (re.test(sym)) return l;
    }
    return sym;
}

function round3(n: number): number {
    return Math.round(n * 1000) / 1000;
}

/** Expands a template into placeable ObjectSpecs at (x, y). */
export function instantiate(m: Mechanism, opts: InstanceOptions): Instance {
    const params = resolveParams(m, opts.params);
    const used: Record<string, string | number> = {};
    const specs: ObjectSpec[] = [];
    for (const obj of m.objects) {
        const { repeat, if: cond, ...rest } = obj;
        const count = repeat ? Math.max(0, Math.floor(typeof repeat.count === "number" ? repeat.count : evalExpr(repeat.count, params))) : 1;
        for (let i = 0; i < count; i++) {
            const scope: Scope = repeat ? { ...params, [repeat.var ?? "i"]: i } : params;
            if (cond && !evalExpr(cond, scope)) continue;
            const spec = rewrite(rest, scope, m, opts, used) as ObjectSpec;
            spec.x = round3((typeof spec.x === "number" ? spec.x : 0) + opts.x);
            spec.y = round3((typeof spec.y === "number" ? spec.y : 0) + opts.y);
            specs.push(spec);
        }
    }
    const ports: Record<string, string | number> = {};
    for (const [name, port] of Object.entries(m.ports ?? {})) {
        const v = rewrite(port.symbol, params, m, opts, {});
        ports[name] = v as string | number;
    }
    return { specs, symbols: used, params, ports };
}

/** Object ids used by a template (for trigger coverage). Ids given by name are resolved by the caller. */
export function templateIds(m: Mechanism): number[] {
    const ids = new Set<number>();
    for (const o of m.objects) if (typeof o.id === "number") ids.add(o.id);
    return [...ids].sort((a, b) => a - b);
}

/** Every trigger id known by the data file, with its name. */
export function allTriggers(): Array<{ id: number; name: string }> {
    const out: Array<{ id: number; name: string }> = [];
    for (const o of Object.values(gdData().objects)) {
        if (o.category === "trigger") out.push({ id: o.id, name: o.name });
    }
    return out.sort((a, b) => a.id - b.id);
}

// ------------------------------------------------------------------ capture (level objects -> template)

const POSITION_KEYS = new Set(["1", "2", "3"]);
const GROUP_FIELD = /(^|_)(group|target_group|target_id|true_id|false_id|center_id|center_group|follow_group|parent_group|spawn_id|target_pos|position_group|group_id(_\d)?|mode_target_group|mode_center_group|rot_target_id|particle_group|group_effect_id|target_group_id|[mx][ia][nx]_[xy]_id)$/;
const ITEM_FIELD = /(^|_)(item_id(_\d)?|target_item_id)$/;
const BLOCK_FIELD = /(^|_)block(_[ab])?_id$/;

function fieldName(id: number, key: string): string | undefined {
    return gdData().objectFields[String(id)]?.[key];
}

export interface CaptureResult {
    template: Mechanism;
    /** Ids referenced by the captured triggers but not owned by the captured objects (kept as raw numbers). */
    external: { groups: number[] };
}

/**
 * Turns raw level objects into a template: positions become relative to the anchor, the groups owned by the
 * captured objects become local "$g<id>" symbols (also inside trigger fields), items "@i<id>", collision blocks "&b<id>".
 */
export function captureTemplate(raws: string[], anchor: { x: number; y: number }, meta: Omit<Mechanism, "objects">): CaptureResult {
    const parsed: Props[] = raws.map((r) => parseObject(r));
    const owned = new Set<number>();
    for (const p of parsed) {
        for (const g of (propsGet(p, "57") ?? "").split(".").filter(Boolean)) owned.add(Number(g));
    }
    const external = new Set<number>();
    const objects: TemplateObject[] = [];
    for (const p of parsed) {
        const id = Number(propsGet(p, "1"));
        const x = Number(propsGet(p, "2") ?? 0) - anchor.x;
        const y = Number(propsGet(p, "3") ?? 0) - anchor.y;
        const props: Record<string, string | number> = {};
        const obj: TemplateObject = { id, x: round3(x), y: round3(y) };
        for (const [k, v] of p) {
            if (POSITION_KEYS.has(k)) continue;
            if (k === "57") {
                obj.groups = v.split(".").filter(Boolean).map((g) => `$g${g}`);
                continue;
            }
            const name = fieldName(id, k);
            const n = Number(v);
            if (name && Number.isInteger(n) && n > 0) {
                if (GROUP_FIELD.test(name)) {
                    if (owned.has(n)) {
                        props[k] = `$g${n}`;
                        continue;
                    }
                    external.add(n);
                } else if (ITEM_FIELD.test(name) && !BLOCK_FIELD.test(name)) {
                    props[k] = `@i${n}`;
                    continue;
                } else if (BLOCK_FIELD.test(name)) {
                    props[k] = `&b${n}`;
                    continue;
                }
            }
            props[k] = v;
        }
        if (Object.keys(props).length) obj.props = props;
        objects.push(obj);
    }
    const template: Mechanism = { ...meta, objects, source: "captured" };
    return { template, external: { groups: [...external].sort((a, b) => a - b) } };
}

/** Short listing line of a template. */
export function summary(m: Mechanism): Record<string, unknown> {
    const ids = templateIds(m);
    const triggers = ids.filter((id) => objectInfo(id)?.category === "trigger");
    return {
        name: m.name,
        title: m.title,
        category: m.category,
        tags: m.tags,
        params: Object.fromEntries(Object.entries(m.params ?? {}).map(([k, p]) => [k, p.default])),
        ports: Object.keys(m.ports ?? {}),
        objects: m.objects.length,
        triggers,
        verified: m.verified ? `${m.verified.result} (${m.verified.date})` : "never",
    };
}
