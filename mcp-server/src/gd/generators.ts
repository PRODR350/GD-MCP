// Procedural 3D decoration built from the three paint primitives. Coordinates are world units at the piece's own
// depth z (1 = gameplay plane): the piece shows (x - camera) / z away from the screen center, at size w / z.
// `from`..`to` is the CAMERA range the scene must cover; deeper rows are spread wider so they fill the view the
// whole way, and the item count follows on-screen density (far rows are not over-populated).
import { ELLIPSE, RECT, TRIANGLE, rng, type Kind } from "./paint.js";

export interface Piece3 {
    k: Kind;
    x: number;
    y: number;
    z: number;
    w: number;
    h: number;
    /** clockwise degrees */
    a: number;
    /** 0..255 */
    rgb: [number, number, number];
    alpha: number;
    blend: boolean;
    /** emissive pieces skip depth fog */
    emissive?: boolean;
}

export const GENERATOR_KINDS = ["hills", "ground", "forest", "ruins", "ferns", "mushrooms", "vines", "rays", "mist", "fireflies"] as const;
export type GeneratorKind = (typeof GENERATOR_KINDS)[number];

type RGB = [number, number, number];
export type PaletteKey = "dark" | "mid" | "light" | "accent" | "glow" | "stone" | "moss" | "sky";

export interface GenOptions {
    /** camera x range to cover */
    from: number;
    to: number;
    zMin: number;
    zMax: number;
    /** items per 1000 units of SCREEN width, summed over all depth rows (each kind has its own default) */
    density?: number;
    /** depth rows (evenly spaced in parallax speed) */
    rows?: number;
    seed?: number;
    palette?: Partial<Record<PaletteKey, RGB>>;
    /** world y of the ground */
    groundY?: number;
    /** size multiplier */
    size?: number;
    /** half view width in world units at z = 1 (wider screens need more) */
    halfView?: number;
}

export const DEFAULT_PALETTE: Record<PaletteKey, RGB> = {
    dark: [22, 34, 26],
    mid: [44, 78, 46],
    light: [128, 176, 78],
    accent: [190, 96, 230],
    glow: [96, 244, 228],
    stone: [104, 112, 98],
    moss: [86, 146, 56],
    sky: [150, 190, 170],
};

const DENSITY: Record<GeneratorKind, number> = {
    hills: 3,
    ground: 6,
    forest: 7,
    ruins: 0.8,
    ferns: 14,
    mushrooms: 4,
    vines: 6,
    rays: 2.5,
    mist: 6,
    fireflies: 40,
};

/** Max projected piece size: GD culls big objects by their center. */
export const MAX_PIECE = 240;

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const shade = (c: RGB, k: number): RGB => c.map((v) => Math.min(255, Math.max(0, v * k))) as RGB;

export function generate(kind: GeneratorKind, o: GenOptions): Piece3[] {
    const r = rng((o.seed ?? 7) * 7919 + GENERATOR_KINDS.indexOf(kind) * 104729);
    const pal = { ...DEFAULT_PALETTE, ...(o.palette ?? {}) };
    const gy = o.groundY ?? 0;
    const size = o.size ?? 1;
    const M = o.halfView ?? 360;
    const rows = Math.max(1, o.rows ?? 8);
    const density = o.density ?? DENSITY[kind];
    const out: Piece3[] = [];
    const span = Math.max(0, o.to - o.from);

    /** Item anchors spread over depth rows, far first. */
    const places = (): Array<{ x: number; z: number; t: number }> => {
        const uNear = 1 / o.zMin;
        const uFar = 1 / o.zMax;
        const list: Array<{ x: number; z: number; t: number }> = [];
        for (let row = 0; row < rows; row++) {
            const t = (row + 0.5) / rows;
            const zRow = 1 / (uFar + (uNear - uFar) * t);
            const expected = (density * (span / zRow + 2 * M)) / 1000 / rows;
            const cnt = Math.floor(expected) + (r() < expected % 1 ? 1 : 0);
            for (let i = 0; i < cnt; i++) {
                const tj = Math.min(1, Math.max(0, t + (r() - 0.5) / rows));
                const z = 1 / (uFar + (uNear - uFar) * tj);
                list.push({ x: o.from - M * z + (span + 2 * M * z) * r(), z, t: tj });
            }
        }
        return list.sort((p, q) => q.z - p.z);
    };

    /** Vertical bar split into stacked pieces whose projected height stays under MAX_PIECE. */
    const column = (x: number, y0: number, z: number, w: number, h: number, lean: number, rgb: RGB, taper = 1) => {
        const seg = Math.max(1, Math.ceil(h / (MAX_PIECE * z)));
        const rad = (lean * Math.PI) / 180;
        for (let i = 0; i < seg; i++) {
            const t = (i + 0.5) / seg;
            out.push({ k: RECT, x: x + Math.sin(rad) * h * t, y: y0 + Math.cos(rad) * h * t, z, w: w * (1 - (1 - taper) * t), h: h / seg + 2 * z, a: lean, rgb: shade(rgb, 0.85 + 0.3 * t), alpha: 1, blend: false });
        }
    };

    switch (kind) {
        case "hills": {
            for (const { x, z } of places()) {
                const w = Math.min(MAX_PIECE * z, (180 + 140 * r()) * z);
                const h = Math.min(MAX_PIECE * z, (120 + 160 * r()) * z * size);
                const c = mix(pal.dark, pal.sky, 0.25 + 0.2 * r());
                out.push({ k: TRIANGLE, x, y: gy + h / 2 - 20 * z, z, w: Math.min(MAX_PIECE * z, w * 1.4), h, a: (r() - 0.5) * 6, rgb: c, alpha: 1, blend: false });
                out.push({ k: ELLIPSE, x: x + (r() - 0.5) * w * 0.4, y: gy + 10 * z, z, w, h: h * 0.45, a: 0, rgb: shade(c, 0.95), alpha: 1, blend: false });
            }
            break;
        }
        case "ground": {
            // one continuous strip of overlapping mounds per depth row, far rows first
            const uNear = 1 / o.zMin;
            const uFar = 1 / o.zMax;
            for (let row = 0; row < rows; row++) {
                const t = (row + 0.5) / rows;
                const z = 1 / (uFar + (uNear - uFar) * t);
                const c = mix(pal.dark, pal.mid, 0.2 + 0.5 * t);
                for (let x = o.from - M * z; x <= o.to + M * z; x += (90 + 50 * r()) * z) {
                    out.push({ k: ELLIPSE, x, y: gy - 24 * z, z, w: Math.min(MAX_PIECE, 200 + 40 * r()) * z, h: (46 + 26 * r()) * z, a: (r() - 0.5) * 6, rgb: shade(c, 0.9 + 0.2 * r()), alpha: 1, blend: false });
                    if (r() < 0.5) out.push({ k: ELLIPSE, x: x + (r() - 0.5) * 60 * z, y: gy + 6 * z, z, w: (70 + 50 * r()) * z, h: 10 * z, a: (r() - 0.5) * 8, rgb: mix(c, pal.moss, 0.5), alpha: 0.7, blend: false });
                    if (r() < 0.6) for (let g = 0; g < 4; g++) out.push({ k: TRIANGLE, x: x + (r() - 0.5) * 120 * z, y: gy + 9 * z, z, w: 5 * z, h: (12 + 14 * r()) * z, a: (r() - 0.5) * 40, rgb: mix(c, pal.light, 0.35 * r()), alpha: 1, blend: false });
                }
            }
            break;
        }
        case "forest": {
            for (const { x, z } of places()) {
                const h = (420 + 520 * r()) * size;
                const w = (34 + 50 * r()) * size;
                const lean = (r() - 0.5) * 7;
                const bark = mix(pal.dark, pal.stone, 0.15 + 0.25 * r());
                column(x, gy - 20, z, w, h + 20, lean, bark, 0.7);
                for (const s of [-1, 1]) out.push({ k: TRIANGLE, x: x + s * w * 0.55, y: gy + 18, z, w: w * 0.9, h: 60 + 40 * r(), a: s * (22 + 16 * r()), rgb: shade(bark, 0.8), alpha: 1, blend: false });
                const moss = 2 + Math.floor(r() * 3);
                for (let m = 0; m < moss; m++) out.push({ k: ELLIPSE, x: x + (r() - 0.5) * w * 0.4, y: gy + h * (0.08 + 0.55 * r()), z, w: w * 0.5, h: 30 + 60 * r(), a: lean, rgb: mix(bark, pal.moss, 0.55), alpha: 0.5, blend: false });
                const top = gy + h;
                const tx = x + Math.sin((lean * Math.PI) / 180) * h;
                const blobs = 7 + Math.floor(r() * 8);
                for (let b = 0; b < blobs; b++) {
                    const bx = tx + (r() - 0.5) * 280 * size;
                    const by = top + (r() - 0.35) * 150 * size;
                    out.push({ k: ELLIPSE, x: bx, y: by, z, w: Math.min(MAX_PIECE * z, (110 + 130 * r()) * size), h: (70 + 90 * r()) * size, a: (r() - 0.5) * 40, rgb: mix(pal.dark, pal.mid, 0.3 + 0.7 * r()), alpha: 1, blend: false });
                    if (r() < 0.55) out.push({ k: ELLIPSE, x: bx + 18 * size, y: by + 22 * size, z, w: 64 * size, h: 30 * size, a: (r() - 0.5) * 30, rgb: pal.light, alpha: 0.45, blend: false });
                }
                if (r() < 0.45) {
                    const vx = tx + (r() - 0.5) * 180 * size;
                    const len = (120 + 220 * r()) * size;
                    for (let s = 0; s < len; s += 14) out.push({ k: ELLIPSE, x: vx + Math.sin(s / 30) * 6, y: top - 20 - s, z, w: 10, h: 16, a: 0, rgb: mix(pal.moss, pal.glow, s / len), alpha: 1, blend: false });
                }
            }
            break;
        }
        case "ruins": {
            for (const { x, z } of places()) {
                const R = (100 + 60 * r()) * size;
                const legH = (110 + 90 * r()) * size;
                const thick = 32 * size;
                for (const s of [-1, 1]) column(x + s * R, gy - 10, z, thick, legH + 10, 0, pal.stone, 1);
                const stones = 11;
                for (let k = 0; k <= stones; k++) {
                    const th = Math.PI * (k / stones);
                    const sx = x - Math.cos(th) * R;
                    const sy = gy + legH + Math.sin(th) * R;
                    out.push({ k: RECT, x: sx, y: sy, z, w: thick, h: (Math.PI * R) / stones + 4, a: 90 - (th * 180) / Math.PI, rgb: shade(pal.stone, 0.8 + 0.3 * r()), alpha: 1, blend: false });
                    if (r() < 0.55) out.push({ k: ELLIPSE, x: sx, y: sy - 4, z, w: 9, h: 9, a: 0, rgb: pal.glow, alpha: 0.9, blend: true, emissive: true });
                }
                for (let m = 0; m < 7; m++) out.push({ k: ELLIPSE, x: x + (r() - 0.5) * R * 1.8, y: gy + legH + R * (0.55 + 0.45 * r()), z, w: 42, h: 16, a: (r() - 0.5) * 40, rgb: pal.moss, alpha: 0.85, blend: false });
                for (let v = 0; v < 3; v++) {
                    const vx = x + (r() - 0.5) * R * 1.6;
                    const len = 80 + 80 * r();
                    for (let s = 0; s < len; s += 12) out.push({ k: ELLIPSE, x: vx + Math.sin(s / 20) * 4, y: gy + legH + R * 0.8 - s, z, w: 8, h: 13, a: 0, rgb: pal.moss, alpha: 1, blend: false });
                }
            }
            break;
        }
        case "ferns": {
            for (const { x, z } of places()) {
                const blades = 5 + Math.floor(r() * 7);
                const base = mix(pal.mid, pal.light, r() * 0.6);
                for (let b = 0; b < blades; b++) {
                    const ang = (b / (blades - 1) - 0.5) * 110 + (r() - 0.5) * 15;
                    const len = (40 + 70 * r()) * size;
                    const rad = (ang * Math.PI) / 180;
                    out.push({ k: TRIANGLE, x: x + Math.sin(rad) * len * 0.5, y: gy + Math.cos(rad) * len * 0.5, z, w: 12 + 10 * r(), h: len, a: ang, rgb: shade(base, 0.7 + 0.5 * r()), alpha: 1, blend: false });
                }
            }
            break;
        }
        case "mushrooms": {
            for (const { x: cx, z } of places()) {
                const cnt = 2 + Math.floor(r() * 4);
                const hue = r() < 0.5 ? pal.glow : pal.accent;
                for (let i = 0; i < cnt; i++) {
                    const x = cx + (r() - 0.5) * 90;
                    const s = (0.35 + 0.6 * r()) * size;
                    const stem = 24 + 30 * s;
                    out.push({ k: ELLIPSE, x, y: gy + stem, z, w: 80 * s, h: 60 * s, a: 0, rgb: shade(hue, 0.8), alpha: 0.15, blend: true, emissive: true });
                    out.push({ k: RECT, x, y: gy + stem / 2, z, w: 8 * s, h: stem, a: (r() - 0.5) * 12, rgb: mix(hue, [170, 180, 185], 0.7), alpha: 1, blend: false, emissive: true });
                    out.push({ k: ELLIPSE, x, y: gy + stem, z, w: 46 * s, h: 26 * s, a: 0, rgb: shade(hue, 0.7), alpha: 1, blend: false, emissive: true });
                    out.push({ k: ELLIPSE, x, y: gy + stem + 5 * s, z, w: 40 * s, h: 18 * s, a: 0, rgb: mix(hue, [255, 255, 255], 0.25), alpha: 1, blend: false, emissive: true });
                    for (let d = 0; d < 3; d++) out.push({ k: ELLIPSE, x: x + (r() - 0.5) * 30 * s, y: gy + stem + (2 + 6 * r()) * s, z, w: 5 * s, h: 4 * s, a: 0, rgb: [255, 255, 255], alpha: 0.85, blend: false, emissive: true });
                }
            }
            break;
        }
        case "vines": {
            let i = 0;
            for (const { x, z } of places()) {
                const len = (150 + 300 * r()) * size;
                const top = gy + 640 * size;
                for (let s = 0; s < len; s += 12) {
                    const vx = x + Math.sin(s / 40 + i) * 10;
                    out.push({ k: ELLIPSE, x: vx, y: top - s, z, w: 9, h: 14, a: 0, rgb: pal.moss, alpha: 1, blend: false });
                    if (r() < 0.2) out.push({ k: ELLIPSE, x: vx, y: top - s, z, w: 16, h: 16, a: 0, rgb: pal.glow, alpha: 0.55, blend: true, emissive: true });
                }
                i++;
            }
            break;
        }
        case "rays": {
            for (const { x, z } of places()) {
                const len = (520 + 420 * r()) * size;
                const ang = 12 + 14 * r();
                const segs = Math.max(1, Math.ceil(len / (MAX_PIECE * z)));
                const rad = (ang * Math.PI) / 180;
                const w0 = 18 + 34 * r();
                for (let s = 0; s < segs; s++) {
                    const t = (s + 0.5) / segs;
                    out.push({ k: RECT, x: x - Math.sin(rad) * len * t, y: gy + 560 * size - Math.cos(rad) * len * t, z, w: w0 * (0.6 + 0.8 * t), h: len / segs + 2, a: -ang, rgb: [255, 214, 150], alpha: 0.1 * (1 - 0.5 * t), blend: true, emissive: true });
                }
            }
            break;
        }
        case "mist": {
            for (const { x, z } of places()) {
                out.push({ k: ELLIPSE, x, y: gy + (6 + 60 * r()) * size, z, w: Math.min(MAX_PIECE * z, 240 + 160 * r()), h: 26 + 26 * r(), a: 0, rgb: mix(pal.sky, [235, 230, 215], 0.6), alpha: 0.1, blend: false });
            }
            break;
        }
        case "fireflies": {
            for (const { x, z } of places()) {
                const y = gy + 30 + 380 * r() * size;
                out.push({ k: ELLIPSE, x, y, z, w: 18, h: 18, a: 0, rgb: [255, 210, 90], alpha: 0.3, blend: true, emissive: true });
                out.push({ k: ELLIPSE, x, y, z, w: 4, h: 4, a: 0, rgb: [255, 244, 170], alpha: 1, blend: true, emissive: true });
            }
            break;
        }
    }
    return out;
}
