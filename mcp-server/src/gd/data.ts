// Geometry Dash 2.2 reference data (object ids, object-string keys, trigger fields, enums...).
// Built from gd-info-explorer, gmdkit, gddocs and the Geode bindings; see data/gd-data.json "sources".
import { readFileSync } from "node:fs";

export interface GDObjectInfo {
    id: number;
    name: string;
    category: string;
    geodeName?: string;
    tab?: string;
    notes?: string;
    placeOffset?: [number, number];
    defaults?: Record<string, string>;
    class?: string;
    uncertain?: boolean | string;
}

export interface KeyInfo {
    name: string;
    type: string;
    desc?: string;
    note?: string;
    format?: string[];
    contexts?: Record<string, string>;
    uncertain?: boolean | string;
}

export interface EnumInfo {
    keys: string[];
    values: Record<string, string>;
    note?: string;
}

export interface GDData {
    _meta: Record<string, unknown>;
    objects: GDObjectInfo[];
    keys: Record<string, KeyInfo>;
    triggerKeys: Record<string, string[]>;
    objectFields: Record<string, Record<string, string>>;
    enums: Record<string, EnumInfo>;
    colorChannels: Record<string, { name: string; desc: string }>;
    colorStringKeys: Record<string, { name: string; type: string; desc?: string }>;
    levelHeaderKeys: Record<string, { name: string; type?: string; desc?: string; note?: string }>;
    speeds: Record<string, { name: string; portalId: number; unitsPerSecond: number; blocksPerSecond: number } | string>;
    units: Record<string, unknown>;
    sources: Record<string, string>;
}

let cache: GDData | undefined;
let byId: Map<number, GDObjectInfo> | undefined;

export function gdData(): GDData {
    if (!cache) {
        cache = JSON.parse(readFileSync(new URL("../../data/gd-data.json", import.meta.url), "utf8")) as GDData;
    }
    return cache;
}

export function objectInfo(id: number): GDObjectInfo | undefined {
    if (!byId) byId = new Map(gdData().objects.map((o) => [o.id, o]));
    return byId.get(id);
}

function norm(s: string): string {
    return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Objects whose name/geodeName/category contain every word of `query`. */
export function searchObjects(query: string, category?: string, limit = 50): GDObjectInfo[] {
    const words = query
        .toLowerCase()
        .split(/\s+/)
        .map(norm)
        .filter(Boolean);
    const out: GDObjectInfo[] = [];
    for (const o of gdData().objects) {
        if (category && o.category !== category) continue;
        const hay = norm(`${o.name} ${o.geodeName ?? ""} ${o.category} ${o.class ?? ""}`);
        if (words.every((w) => hay.includes(w)) || (words.length === 1 && String(o.id) === words[0])) {
            out.push(o);
            if (out.length >= limit) break;
        }
    }
    return out;
}

/** Accepts a numeric id or an object name ("Move Trigger", "MoveTrigger", "move trigger"). */
export function resolveObjectId(ref: number | string): number {
    if (typeof ref === "number") return ref;
    const trimmed = ref.trim();
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    const n = norm(trimmed);
    const objects = gdData().objects;
    const exact = objects.find((o) => norm(o.name) === n || norm(o.geodeName ?? "") === n);
    if (exact) return exact.id;
    const withTrigger = objects.find((o) => o.category === "trigger" && (norm(o.name) === `${n}trigger` || norm(o.name) === n.replace(/trigger$/, "")));
    if (withTrigger) return withTrigger.id;
    const candidates = searchObjects(trimmed, undefined, 8);
    if (candidates.length === 1) return candidates[0]!.id;
    const hint = candidates.length ? ` Candidates: ${candidates.map((c) => `${c.id} "${c.name}"`).join(", ")}.` : "";
    throw new Error(`Unknown object "${ref}".${hint} Use gd_reference {topic:"objects", query} to search.`);
}

/** field name -> key for one object id (trigger/special fields such as "target_group" -> "51"). */
export function fieldKeys(id: number): Record<string, string> {
    const fields = gdData().objectFields[String(id)] ?? {};
    const out: Record<string, string> = {};
    for (const [key, name] of Object.entries(fields)) out[name] = key;
    return out;
}

export function keyInfo(key: string | number): KeyInfo | undefined {
    return gdData().keys[String(key)];
}

/** Resolves an enum value by name (case/punctuation-insensitive) or number. */
export function enumValue(enumName: string, value: string | number): number {
    if (typeof value === "number") return value;
    if (/^-?\d+$/.test(value.trim())) return Number(value);
    const info = gdData().enums[enumName];
    if (!info) throw new Error(`Unknown enum ${enumName}`);
    const n = norm(value);
    for (const [num, name] of Object.entries(info.values)) {
        if (norm(name) === n) return Number(num);
    }
    throw new Error(`"${value}" is not a valid ${enumName}. Valid: ${Object.values(info.values).join(", ")}`);
}

export const SPECIAL_COLORS: Record<string, number> = {
    BG: 1000,
    G1: 1001,
    G: 1001,
    LINE: 1002,
    L: 1002,
    "3DL": 1003,
    TDL: 1003,
    OBJ: 1004,
    P1: 1005,
    P2: 1006,
    LBG: 1007,
    G2: 1009,
    BLACK: 1010,
    WHITE: 1011,
    LIGHTER: 1012,
    MG: 1013,
    MG2: 1014,
};

/** Color channel by number (1-999 user channels, 1000+ specials) or name ("BG", "G1", "OBJ", "P1"...). */
export function colorChannel(ref: number | string): number {
    if (typeof ref === "number") return ref;
    const t = ref.trim();
    if (/^\d+$/.test(t)) return Number(t);
    const id = SPECIAL_COLORS[t.toUpperCase()];
    if (id === undefined) throw new Error(`Unknown color channel "${ref}". Use 1-999 or one of ${Object.keys(SPECIAL_COLORS).join(", ")}.`);
    return id;
}

/** Editor placement offset of an object (cell center + offset is where the editor puts it). */
export function placeOffset(id: number): [number, number] {
    return objectInfo(id)?.placeOffset ?? [0, 0];
}

export const Z_LAYERS: Record<string, number> = { B5: -5, B4: -3, B3: -1, B2: 1, B1: 3, DEFAULT: 0, T1: 5, T2: 7, T3: 9, T4: 11 };

export function zLayerValue(ref: number | string): number {
    if (typeof ref === "number") return ref;
    const v = Z_LAYERS[ref.trim().toUpperCase()];
    if (v === undefined) throw new Error(`Unknown zLayer "${ref}". Use ${Object.keys(Z_LAYERS).join(", ")}.`);
    return v;
}

export function zLayerName(value: number): string {
    for (const [name, v] of Object.entries(Z_LAYERS)) if (v === value) return name === "DEFAULT" ? "Default" : name;
    return String(value);
}
