// 2.5D scenes: depth slices that follow the camera (Move trigger "lock to camera" with mod = 1 - 1/z), projection of
// 3D points or of screen-space designs onto GD positions, exact RGB through HSV on pure-red channels, fog by depth.
import { ELLIPSE, RECT, TRIANGLE, type Kind } from "./paint.js";

/**
 * z = distance factor: 1 = gameplay plane, 2 = twice as far (moves at half speed, half size), 0.5 = foreground.
 * A slice is one group + one camera-locked Move trigger; objects of the same slice move together.
 */
export interface SceneConfig {
    name: string;
    /** x where the slice triggers fire (the player must pass it; start positions after it skip them) */
    anchorX: number;
    anchorY: number;
    zNear: number;
    zFar: number;
    slices: number;
    lockY: boolean;
    /** y the far layers converge to (vanishing line) */
    horizonY: number;
    fog: [number, number, number];
    /** fog density: share of fog color at depth z is 1 - exp(-fogDensity * (z - 1)) */
    fogDensity: number;
    /** camera lag: how much less the camera has moved than the player between the anchor and a view point */
    lag: number;
    bgLayer: string;
    bgGlowLayer: string;
    fgLayer: string;
    fgGlowLayer: string;
    editorLayer: number;
    /** used slices: index -> group id */
    groups: Record<string, number>;
}

export const SCENE_DEFAULTS = {
    zNear: 0.5,
    zFar: 20,
    slices: 512,
    lockY: true,
    horizonY: 210,
    fog: [150, 120, 90] as [number, number, number],
    fogDensity: 0.12,
    lag: 0,
    bgLayer: "B5",
    bgGlowLayer: "B4",
    fgLayer: "T3",
    fgGlowLayer: "T4",
    editorLayer: 20,
};

/** Slice index for a depth; slices are spaced evenly in 1/z (= evenly in parallax speed). */
export function sliceOf(cfg: SceneConfig, z: number): number {
    const uN = 1 / cfg.zNear;
    const uF = 1 / cfg.zFar;
    const u = Math.min(uN, Math.max(uF, 1 / z));
    return Math.round(((uN - u) / (uN - uF)) * (cfg.slices - 1));
}

/** Depth of a slice center. */
export function sliceZ(cfg: SceneConfig, k: number): number {
    const uN = 1 / cfg.zNear;
    const uF = 1 / cfg.zFar;
    return 1 / (uN - ((uN - uF) * k) / (cfg.slices - 1));
}

/** Parallax factor of a depth: the share of the camera motion the object follows. */
export const parallax = (z: number) => 1 - 1 / z;

/** The gameplay plane needs no trigger. */
export function isStatic(z: number): boolean {
    return Math.abs(parallax(z)) < 1e-3;
}

/** zLayer + zOrder so that farther slices always draw first (unique order for up to ~1900 slices per side). */
export function sliceOrder(cfg: SceneConfig, z: number, glow: boolean): { zLayer: string; zOrder: number } {
    const u = 1 / z;
    if (u <= 1) {
        const uF = 1 / cfg.zFar;
        const t = (u - uF) / (1 - uF || 1);
        return { zLayer: glow ? cfg.bgGlowLayer : cfg.bgLayer, zOrder: Math.round(-950 + 1900 * Math.min(1, Math.max(0, t))) };
    }
    const uN = 1 / cfg.zNear;
    const t = (u - 1) / (uN - 1 || 1);
    return { zLayer: glow ? cfg.fgGlowLayer : cfg.fgLayer, zOrder: Math.round(-950 + 1900 * Math.min(1, Math.max(0, t))) };
}

/**
 * Where to place an object so that, when the player reaches `viewX`, it shows at design position (dx, dy).
 * The layer has moved f * (camera travel since the anchor) by then.
 */
export function placeForView(cfg: SceneConfig, z: number, dx: number, dy: number, viewX: number, viewDY = 0): { x: number; y: number } {
    const f = parallax(z);
    const travel = viewX - cfg.anchorX - cfg.lag;
    return { x: dx - f * travel, y: dy - (cfg.lockY ? f * viewDY : 0) };
}

/** 3D point -> design (screen-aligned) position seen from a camera centered on viewX, with perspective toward the horizon. */
export function project(cfg: SceneConfig, p: { x: number; y: number; z: number }, viewX: number): { dx: number; dy: number; scale: number } {
    return { dx: viewX + (p.x - viewX) / p.z, dy: cfg.horizonY + (p.y - cfg.horizonY) / p.z, scale: 1 / p.z };
}

/** Where the object of depth z is seen when the camera has moved to cameraX (inverse of placeForView, for previews). */
export function seenAt(cfg: SceneConfig, z: number, x: number, y: number, cameraX: number, cameraDY = 0): { x: number; y: number } {
    const f = parallax(z);
    return { x: x + f * (cameraX - cfg.anchorX - cfg.lag), y: y + (cfg.lockY ? f * cameraDY : 0) };
}

export function fogged(cfg: SceneConfig, rgb: [number, number, number], z: number): [number, number, number] {
    if (z <= 1) {
        // foreground: slightly darker and cooler, like a silhouette against the light
        const k = Math.min(0.45, (1 - z) * 0.6);
        return [rgb[0] * (1 - k), rgb[1] * (1 - k), rgb[2] * (1 - k * 0.7)];
    }
    const t = 1 - Math.exp(-cfg.fogDensity * (z - 1));
    return [rgb[0] + (cfg.fog[0] - rgb[0]) * t, rgb[1] + (cfg.fog[1] - rgb[1]) * t, rgb[2] + (cfg.fog[2] - rgb[2]) * t];
}

/** HSV adjustment that turns a pure red (255,0,0) channel into this RGB (0..255) exactly (verified in game). */
export function hsvForRgb(r: number, g: number, b: number): { h: number; s: number; v: number } {
    const R = r / 255;
    const G = g / 255;
    const B = b / 255;
    const mx = Math.max(R, G, B);
    const mn = Math.min(R, G, B);
    const d = mx - mn;
    let h = 0;
    if (d > 1e-9) h = mx === R ? ((G - B) / d) % 6 : mx === G ? (B - R) / d + 2 : (R - G) / d + 4;
    h *= 60;
    if (h > 180) h -= 360;
    if (h < -180) h += 360;
    const round = (v: number) => Math.round(v * 1000) / 1000;
    return { h: round(h), s: round(mx > 0 ? d / mx : 0), v: round(mx) };
}

/** Inverse of hsvForRgb applied to a base channel color (for previews of what the game draws). */
export function rgbFromHsv(base: [number, number, number], hsv: { h: number; s: number; v: number; sAdd?: boolean; vAdd?: boolean }): [number, number, number] {
    const [r, g, b] = base.map((v) => v / 255) as [number, number, number];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const d = mx - mn;
    let h = 0;
    if (d > 1e-9) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (((h * 60 + hsv.h) % 360) + 360) % 360;
    let s = mx > 0 ? d / mx : 0;
    let v = mx;
    s = Math.min(1, Math.max(0, hsv.sAdd ? s + hsv.s : s * hsv.s));
    v = Math.min(1, Math.max(0, hsv.vAdd ? v + hsv.v : v * hsv.v));
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return [(r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255];
}

/** Sprite used for each primitive and its size at scale 1 (measured in game). */
export const PRIMITIVE_IDS: Record<Kind, { id: number; size: number }> = {
    [ELLIPSE]: { id: 3621, size: 30 },
    [RECT]: { id: 3627, size: 27.5 },
    [TRIANGLE]: { id: 3628, size: 30 },
};

export function kindOfId(id: number): Kind | undefined {
    if (id === 3621) return ELLIPSE;
    if (id === 3627) return RECT;
    if (id === 3628) return TRIANGLE;
    return undefined;
}

/** Channel symbol for a paint opacity (pure red channel, optionally additive). */
export function paintChannel(alpha: number, blend: boolean): string {
    return `%paint_${blend ? "glow" : "a"}${Math.round(alpha * 100)}`;
}

export const MARKER_PREFIX = "GDMCP_SCENE ";
/** GD keeps only ~390 characters of a text object, so the config is split over several markers. */
export const MARKER_CHUNK = 200;

/** Scene config -> marker texts "GDMCP_SCENE <name> <i>/<n> <json part>". The slice groups are not stored (read from the triggers). */
export function encodeScene(cfg: SceneConfig): string[] {
    const { groups: _groups, ...rest } = cfg;
    const json = JSON.stringify(rest);
    const n = Math.max(1, Math.ceil(json.length / MARKER_CHUNK));
    return Array.from({ length: n }, (_, i) => `${MARKER_PREFIX}${cfg.name} ${i}/${n} ${json.slice(i * MARKER_CHUNK, (i + 1) * MARKER_CHUNK)}`);
}

/** Marker texts (any order, other texts ignored) -> complete configs by name, with `groups` empty. */
export function decodeScenes(texts: Array<{ text: string; uid: number }>): Map<string, { cfg: SceneConfig; uids: number[] }> {
    const parts = new Map<string, { n: number; chunks: Map<number, string>; uids: number[] }>();
    for (const { text, uid } of texts) {
        const m = /^GDMCP_SCENE (\S+) (\d+)\/(\d+) ([\s\S]*)$/.exec(text);
        if (!m) continue;
        const entry = parts.get(m[1]!) ?? { n: Number(m[3]), chunks: new Map<number, string>(), uids: [] as number[] };
        entry.chunks.set(Number(m[2]), m[4]!);
        entry.uids.push(uid);
        parts.set(m[1]!, entry);
    }
    const out = new Map<string, { cfg: SceneConfig; uids: number[] }>();
    for (const [name, e] of parts) {
        if (e.chunks.size !== e.n) continue;
        try {
            const json = Array.from({ length: e.n }, (_, i) => e.chunks.get(i) ?? "").join("");
            out.set(name, { cfg: { ...(JSON.parse(json) as SceneConfig), groups: {} }, uids: e.uids });
        } catch {
            /* damaged marker */
        }
    }
    return out;
}
