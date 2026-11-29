// Level strings: "header;obj;obj;..." possibly gzip/zlib compressed + base64 (as stored in CCLocalLevels / .gmd files).
import { gunzipSync, inflateSync } from "node:zlib";

export function decodeLevelString(input: string): string {
    const s = input.trim();
    if (/^H4sI/.test(s) || /^eJ/.test(s)) {
        const bytes = Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
        const raw = s.startsWith("H4sI") ? gunzipSync(bytes) : inflateSync(bytes);
        return raw.toString("utf8");
    }
    return s;
}

export function splitLevelString(level: string): { header: string; objects: string } {
    const idx = level.indexOf(";");
    const first = idx < 0 ? level : level.slice(0, idx);
    if (/^(k[A-Z]\d+|kS\d+),/.test(first) || (!first.startsWith("1,") && first.includes("kA"))) {
        return { header: first, objects: idx < 0 ? "" : level.slice(idx + 1) };
    }
    return { header: "", objects: level };
}

export function parseHeader(header: string): Map<string, string> {
    const parts = header.split(",");
    const out = new Map<string, string>();
    for (let i = 0; i + 1 < parts.length; i += 2) out.set(parts[i]!, parts[i + 1]!);
    return out;
}

export interface BridgeColor {
    id: number;
    r: number;
    g: number;
    b: number;
    opacity?: number;
    blending?: boolean;
    playerColor?: number;
    copyId?: number;
    copyOpacity?: boolean;
    hsv?: { h: number; s: number; v: number; sAbsolute: boolean; vAbsolute: boolean };
}

/** Parses the kS38 color string ("1_255_2_0_3_0_6_1000|...") into colors.set entries. */
export function parseColorString(kS38: string): BridgeColor[] {
    const out: BridgeColor[] = [];
    for (const entry of kS38.split("|")) {
        if (!entry) continue;
        const parts = entry.split("_");
        const m = new Map<string, string>();
        for (let i = 0; i + 1 < parts.length; i += 2) m.set(parts[i]!, parts[i + 1]!);
        const id = Number(m.get("6"));
        if (!Number.isFinite(id) || id <= 0) continue;
        const c: BridgeColor = { id, r: Number(m.get("1") ?? 255), g: Number(m.get("2") ?? 255), b: Number(m.get("3") ?? 255) };
        if (m.has("7")) c.opacity = Number(m.get("7"));
        if (m.has("5")) c.blending = m.get("5") === "1";
        if (m.has("4")) c.playerColor = Math.max(0, Number(m.get("4")));
        if (m.has("9")) c.copyId = Number(m.get("9"));
        if (m.has("17")) c.copyOpacity = m.get("17") === "1";
        const hsv = m.get("10");
        if (hsv) {
            const [h, s, v, sa, va] = hsv.split("a");
            c.hsv = { h: Number(h ?? 0), s: Number(s ?? 1), v: Number(v ?? 1), sAbsolute: sa === "1", vAbsolute: va === "1" };
        }
        out.push(c);
    }
    return out;
}

/** Level header -> level.settings.set params of the bridge. */
export function headerToSettings(h: Map<string, string>): Record<string, number | boolean> {
    const out: Record<string, number | boolean> = {};
    const num = (k: string, name: string) => {
        if (h.has(k) && h.get(k) !== "") out[name] = Number(h.get(k));
    };
    const bool = (k: string, name: string) => {
        if (h.has(k)) out[name] = h.get(k) === "1";
    };
    num("kA2", "gamemode");
    num("kA4", "speed");
    bool("kA3", "mini");
    bool("kA8", "dual");
    bool("kA10", "twoPlayer");
    bool("kA11", "flipGravity");
    num("kA13", "songOffset");
    bool("kA15", "fadeIn");
    bool("kA16", "fadeOut");
    num("kA6", "background");
    num("kA7", "ground");
    num("kA25", "middleground");
    num("kA17", "groundLine");
    num("kA18", "font");
    bool("kA20", "reverseGameplay");
    bool("kA22", "platformer");
    bool("kA28", "mirror");
    bool("kA29", "rotateGameplay");
    return out;
}
