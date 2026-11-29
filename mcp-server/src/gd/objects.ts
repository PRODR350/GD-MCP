// Friendly object description <-> Geometry Dash object string ("1,id,2,x,3,y,...;").
import { colorChannel, enumValue, fieldKeys, gdData, objectInfo, resolveObjectId, zLayerValue } from "./data.js";

export type Scalar = string | number | boolean;
export type FieldValue = Scalar | number[];

export interface HSV {
    /** Hue shift in degrees (-180..180). */
    h?: number;
    /** Saturation multiplier (0..2), or additive (-1..1) when sAdd. */
    s?: number;
    /** Brightness multiplier (0..2), or additive (-1..1) when vAdd. */
    v?: number;
    sAdd?: boolean;
    vAdd?: boolean;
}

export interface ObjectSpec {
    id?: number;
    /** Object name, alternative to id ("Move Trigger", "Spike"...). */
    object?: string;
    x?: number;
    y?: number;
    rotation?: number;
    scale?: number;
    scaleX?: number;
    scaleY?: number;
    flipX?: boolean;
    flipY?: boolean;
    warpX?: number;
    warpY?: number;
    groups?: number[];
    parentGroups?: number[];
    groupParent?: boolean;
    linkedGroup?: number;
    color1?: number | string;
    color2?: number | string;
    hsv1?: HSV;
    hsv2?: HSV;
    zLayer?: number | string;
    zOrder?: number;
    editorLayer?: number;
    editorLayer2?: number;
    text?: string;
    dontFade?: boolean;
    dontEnter?: boolean;
    noGlow?: boolean;
    highDetail?: boolean;
    noTouch?: boolean;
    hidden?: boolean;
    passable?: boolean;
    noEffects?: boolean;
    noParticles?: boolean;
    touchTriggered?: boolean;
    spawnTriggered?: boolean;
    multiTriggered?: boolean;
    /** Named fields of this object type (see gd_reference topic "fields"), e.g. {target_group: 5, move_x: 60, easing: "EaseInOut"}. */
    fields?: Record<string, FieldValue>;
    /** Raw object-string keys, e.g. {"51": 5}. null removes a key. */
    props?: Record<string, Scalar | null>;
}

export type Props = Array<[string, string]>;

/** Compact decimal formatting: no exponent, at most 4 decimals, no trailing zeros, no "-0". */
export function fmt(n: number): string {
    if (!Number.isFinite(n)) throw new Error(`invalid number ${n}`);
    const r = Math.round(n * 10000) / 10000;
    if (Object.is(r, -0) || r === 0) return "0";
    if (Number.isInteger(r)) return String(r);
    return r.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

export function scalar(v: FieldValue): string {
    if (typeof v === "boolean") return v ? "1" : "0";
    if (typeof v === "number") return fmt(v);
    if (Array.isArray(v)) return v.map((n) => fmt(n)).join(".");
    if (/[,;]/.test(v)) throw new Error(`object-string values cannot contain ',' or ';' (got "${v}")`);
    return v;
}

export function hsvString(h: HSV): string {
    return `${fmt(h.h ?? 0)}a${fmt(h.s ?? 1)}a${fmt(h.v ?? 1)}a${h.sAdd ? 1 : 0}a${h.vAdd ? 1 : 0}`;
}

export function parseHsv(s: string): HSV {
    const [h, sat, v, sAdd, vAdd] = s.split("a");
    return { h: Number(h ?? 0), s: Number(sat ?? 1), v: Number(v ?? 1), sAdd: sAdd === "1", vAdd: vAdd === "1" };
}

/** GD stores text as URL-safe base64 with padding. */
export function encodeText(text: string): string {
    return Buffer.from(text, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
}

export function decodeText(b64: string): string {
    return Buffer.from(b64.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function groupList(groups: number[], what: string): string {
    const unique = [...new Set(groups.map((g) => Math.trunc(g)))];
    for (const g of unique) if (g < 1 || g > 9999) throw new Error(`${what}: group ids must be 1-9999 (got ${g})`);
    if (unique.length > 10) throw new Error(`${what}: an object can have at most 10 groups (got ${unique.length})`);
    return unique.join(".");
}

let enumByKey: Map<string, string> | undefined;
/** Enum used by a key, if any (e.g. "30" -> "easing"). */
export function enumForKey(key: string): string | undefined {
    if (!enumByKey) {
        enumByKey = new Map();
        for (const [name, info] of Object.entries(gdData().enums)) {
            for (const k of info.keys) if (/^\d+$/.test(k) && !enumByKey.has(k)) enumByKey.set(k, name);
        }
        enumByKey.set("85", "");
    }
    return enumByKey.get(key) || undefined;
}

function fieldValue(key: string, value: FieldValue): string {
    if (typeof value === "string" && !/^-?[\d.]+$/.test(value)) {
        const en = enumForKey(key);
        if (en) return String(enumValue(en, value));
    }
    if (key === "57" || key === "274") return Array.isArray(value) ? groupList(value, `key ${key}`) : scalar(value);
    return scalar(value);
}

/** Maps a named field (or a numeric key) of object `id` to its object-string key. */
export function fieldKey(id: number, name: string): string {
    if (/^\d+$/.test(name)) return name;
    const fields = fieldKeys(id);
    const direct = fields[name] ?? fields[name.toLowerCase()] ?? fields[name.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase()];
    if (direct) return direct;
    const known = Object.keys(fields);
    throw new Error(
        `Object ${id} (${objectInfo(id)?.name ?? "?"}) has no field "${name}".` +
            (known.length ? ` Fields: ${known.join(", ")}.` : " It has no named fields; use raw numeric keys in props."),
    );
}

class PropBag {
    private map = new Map<string, string>();
    set(key: string, value: string | undefined): void {
        if (value === undefined) return;
        this.map.set(key, value);
    }
    remove(key: string): void {
        this.map.delete(key);
    }
    get(key: string): string | undefined {
        return this.map.get(key);
    }
    entries(): Props {
        const order = ["1", "2", "3"];
        const out: Props = [];
        for (const k of order) if (this.map.has(k)) out.push([k, this.map.get(k)!]);
        for (const [k, v] of this.map) if (!order.includes(k)) out.push([k, v]);
        return out;
    }
}

const FLAG_KEYS: Array<[keyof ObjectSpec, string]> = [
    ["flipX", "4"],
    ["flipY", "5"],
    ["groupParent", "34"],
    ["dontFade", "64"],
    ["dontEnter", "67"],
    ["noGlow", "96"],
    ["highDetail", "103"],
    ["noEffects", "116"],
    ["noTouch", "121"],
    ["passable", "134"],
    ["hidden", "135"],
    ["noParticles", "507"],
    ["touchTriggered", "11"],
    ["spawnTriggered", "62"],
    ["multiTriggered", "87"],
];

/** Common (non-id) properties of a spec as key -> value; undefined values are skipped. Used for creation and edits. */
export function commonProps(spec: ObjectSpec, id: number | undefined): Map<string, string | null> {
    const out = new Map<string, string | null>();
    const put = (k: string, v: string | undefined) => v !== undefined && out.set(k, v);
    if (spec.x !== undefined) put("2", fmt(spec.x));
    if (spec.y !== undefined) put("3", fmt(spec.y));
    if (spec.rotation !== undefined) put("6", fmt(spec.rotation));
    if (spec.scale !== undefined) {
        put("128", fmt(spec.scale));
        put("129", fmt(spec.scale));
    }
    if (spec.scaleX !== undefined) put("128", fmt(spec.scaleX));
    if (spec.scaleY !== undefined) put("129", fmt(spec.scaleY));
    if (spec.warpX !== undefined) put("132", fmt(spec.warpX));
    if (spec.warpY !== undefined) put("131", fmt(spec.warpY));
    if (spec.groups) {
        if (spec.groups.length) put("57", groupList(spec.groups, "groups"));
        else out.set("57", null);
    }
    if (spec.parentGroups) {
        if (spec.parentGroups.length) put("274", groupList(spec.parentGroups, "parentGroups"));
        else out.set("274", null);
    }
    if (spec.linkedGroup !== undefined) put("108", fmt(spec.linkedGroup));
    if (spec.color1 !== undefined) put("21", fmt(colorChannel(spec.color1)));
    if (spec.color2 !== undefined) put("22", fmt(colorChannel(spec.color2)));
    if (spec.hsv1) {
        put("41", "1");
        put("43", hsvString(spec.hsv1));
    }
    if (spec.hsv2) {
        put("42", "1");
        put("44", hsvString(spec.hsv2));
    }
    if (spec.zLayer !== undefined) put("24", fmt(zLayerValue(spec.zLayer)));
    if (spec.zOrder !== undefined) put("25", fmt(Math.round(spec.zOrder)));
    if (spec.editorLayer !== undefined) put("20", fmt(Math.round(spec.editorLayer)));
    if (spec.editorLayer2 !== undefined) put("61", fmt(Math.round(spec.editorLayer2)));
    if (spec.text !== undefined) put("31", encodeText(spec.text));
    for (const [name, key] of FLAG_KEYS) {
        const v = spec[name];
        if (typeof v === "boolean") put(key, v ? "1" : "0");
    }
    if (spec.fields) {
        if (id === undefined) throw new Error("named 'fields' need the object id");
        for (const [name, value] of Object.entries(spec.fields)) {
            const key = fieldKey(id, name);
            put(key, fieldValue(key, value));
        }
    }
    if (spec.props) {
        for (const [key, value] of Object.entries(spec.props)) {
            if (!/^\d+$/.test(key)) throw new Error(`props keys must be numeric object-string keys (got "${key}")`);
            if (value === null) out.set(key, null);
            else put(key, fieldValue(key, value));
        }
    }
    return out;
}

export function specId(spec: ObjectSpec): number {
    if (spec.id !== undefined) return spec.id;
    if (spec.object !== undefined) return resolveObjectId(spec.object);
    throw new Error("each object needs an 'id' or an 'object' name");
}

/** Builds the object-string properties of one object, starting from the game's default keys for that id. */
export function buildProps(spec: ObjectSpec, opts: { defaults?: boolean } = {}): Props {
    const id = specId(spec);
    const bag = new PropBag();
    bag.set("1", String(id));
    bag.set("2", "0");
    bag.set("3", "0");
    if (opts.defaults !== false) {
        for (const [k, v] of Object.entries(objectInfo(id)?.defaults ?? {})) bag.set(k, v);
    }
    for (const [k, v] of commonProps(spec, id)) {
        if (k === "1") continue;
        if (v === null) bag.remove(k);
        else bag.set(k, v);
    }
    return bag.entries();
}

export function serializeProps(props: Props): string {
    return props.map(([k, v]) => `${k},${v}`).join(",");
}

export function buildObjectString(specs: ObjectSpec[]): string {
    return specs.map((s) => serializeProps(buildProps(s))).join(";");
}

export function parseObject(str: string): Props {
    const parts = str.split(",");
    const out: Props = [];
    for (let i = 0; i + 1 < parts.length; i += 2) out.push([parts[i]!, parts[i + 1]!]);
    return out;
}

export function parseObjectString(str: string): Props[] {
    return str
        .split(";")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .map(parseObject);
}

export function propsGet(props: Props, key: string): string | undefined {
    for (const [k, v] of props) if (k === key) return v;
    return undefined;
}

export function propsSet(props: Props, key: string, value: string): void {
    for (const p of props) {
        if (p[0] === key) {
            p[1] = value;
            return;
        }
    }
    props.push([key, value]);
}

/** Translates objects between two positions (used for "offset" options and level imports). */
export function offsetObjectString(str: string, dx: number, dy: number): string {
    if (dx === 0 && dy === 0) return str;
    return parseObjectString(str)
        .map((props) => {
            propsSet(props, "2", fmt(Number(propsGet(props, "2") ?? 0) + dx));
            propsSet(props, "3", fmt(Number(propsGet(props, "3") ?? 0) + dy));
            return serializeProps(props);
        })
        .join(";");
}

/** Adds extra groups to every object of an object string (keeps existing groups). */
export function addGroupsToObjectString(str: string, groups: number[]): string {
    if (!groups.length) return str;
    return parseObjectString(str)
        .map((props) => {
            const existing = (propsGet(props, "57") ?? "").split(".").filter(Boolean).map(Number);
            propsSet(props, "57", groupList([...existing, ...groups], "groups"));
            return serializeProps(props);
        })
        .join(";");
}
