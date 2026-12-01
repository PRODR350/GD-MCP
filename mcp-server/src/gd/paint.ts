// Image -> painterly primitives (ellipses, rectangles, triangles) fitted by randomized hill climbing, split into depth
// bands so each band can get its own parallax. Everything works in image pixels (x right, y down, angles clockwise).

export interface Img {
    w: number;
    h: number;
    /** RGB triplets in 0..1, row-major, top row first. */
    d: Float32Array;
}

export const ELLIPSE = 0;
export const RECT = 1;
export const TRIANGLE = 2;
export type Kind = typeof ELLIPSE | typeof RECT | typeof TRIANGLE;

export interface Geom {
    k: Kind;
    /** center */
    x: number;
    y: number;
    /** full width / height */
    w: number;
    h: number;
    /** degrees, clockwise on screen; a triangle points up at 0 */
    a: number;
}

export interface Shape extends Geom {
    /** RGB 0..1 */
    c: [number, number, number];
    alpha: number;
    /** additive (glow) instead of normal alpha blending */
    blend: boolean;
    /** depth band, 0 = farthest */
    band: number;
}

export function rng(seed: number): () => number {
    let s = seed >>> 0 || 1;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Writes the pixel indices covered by a shape (pixel centers inside) into `out`; returns the count. */
export function cover(s: Geom, W: number, H: number, out: Int32Array): number {
    const rad = (s.a * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const hw = s.w / 2;
    const hh = s.h / 2;
    const ex = Math.abs(hw * cos) + Math.abs(hh * sin);
    const ey = Math.abs(hw * sin) + Math.abs(hh * cos);
    const x0 = Math.max(0, Math.floor(s.x - ex));
    const x1 = Math.min(W - 1, Math.ceil(s.x + ex));
    const y0 = Math.max(0, Math.floor(s.y - ey));
    const y1 = Math.min(H - 1, Math.ceil(s.y + ey));
    let n = 0;
    for (let py = y0; py <= y1; py++) {
        const dy = py + 0.5 - s.y;
        for (let px = x0; px <= x1; px++) {
            const dx = px + 0.5 - s.x;
            // local frame of the shape (inverse of a clockwise rotation in y-down coordinates)
            const lx = dx * cos + dy * sin;
            const ly = -dx * sin + dy * cos;
            let inside: boolean;
            if (s.k === ELLIPSE) inside = (lx * lx) / (hw * hw) + (ly * ly) / (hh * hh) <= 1;
            else if (s.k === RECT) inside = Math.abs(lx) <= hw && Math.abs(ly) <= hh;
            else inside = ly >= -hh && ly <= hh && Math.abs(lx) <= (hw * (ly + hh)) / s.h;
            if (inside) out[n++] = py * W + px;
        }
    }
    return n;
}

/** Push-pull fill: pixels with known[i] = 0 get a smooth continuation of the known ones. */
export function inpaint(img: Img, known: Uint8Array): Img {
    type Level = { w: number; h: number; c: Float32Array; wt: Float32Array };
    const levels: Level[] = [];
    let cur: Level = { w: img.w, h: img.h, c: new Float32Array(img.d), wt: new Float32Array(img.w * img.h) };
    for (let i = 0; i < known.length; i++) cur.wt[i] = known[i] ? 1 : 0;
    levels.push(cur);
    while (cur.w > 1 || cur.h > 1) {
        const w = Math.max(1, Math.ceil(cur.w / 2));
        const h = Math.max(1, Math.ceil(cur.h / 2));
        const c = new Float32Array(w * h * 3);
        const wt = new Float32Array(w * h);
        for (let y = 0; y < cur.h; y++)
            for (let x = 0; x < cur.w; x++) {
                const i = y * cur.w + x;
                const j = (y >> 1) * w + (x >> 1);
                const k = cur.wt[i]!;
                wt[j]! += k;
                c[j * 3]! += cur.c[i * 3]! * k;
                c[j * 3 + 1]! += cur.c[i * 3 + 1]! * k;
                c[j * 3 + 2]! += cur.c[i * 3 + 2]! * k;
            }
        for (let j = 0; j < w * h; j++) {
            const k = wt[j]!;
            if (k > 0) for (let ch = 0; ch < 3; ch++) c[j * 3 + ch]! /= k;
            wt[j] = Math.min(1, k);
        }
        cur = { w, h, c, wt };
        levels.push(cur);
    }
    for (let l = levels.length - 2; l >= 0; l--) {
        const L = levels[l]!;
        const P = levels[l + 1]!;
        for (let y = 0; y < L.h; y++)
            for (let x = 0; x < L.w; x++) {
                const i = y * L.w + x;
                const k = L.wt[i]!;
                if (k >= 1) continue;
                const j = (y >> 1) * P.w + (x >> 1);
                for (let ch = 0; ch < 3; ch++) L.c[i * 3 + ch] = L.c[i * 3 + ch]! * k + P.c[j * 3 + ch]! * (1 - k);
                L.wt[i] = 1;
            }
    }
    // known pixels keep their exact value
    const out = new Float32Array(levels[0]!.c);
    for (let i = 0; i < known.length; i++) if (known[i]) for (let ch = 0; ch < 3; ch++) out[i * 3 + ch] = img.d[i * 3 + ch]!;
    return { w: img.w, h: img.h, d: out };
}

function boxBlur(src: Float32Array, w: number, h: number, ch: number, r: number): Float32Array {
    const tmp = new Float32Array(src.length);
    const out = new Float32Array(src.length);
    for (let y = 0; y < h; y++)
        for (let c = 0; c < ch; c++) {
            let acc = 0;
            let n = 0;
            for (let x = -r; x < w + r; x++) {
                if (x + r < w) {
                    acc += src[(y * w + x + r) * ch + c]!;
                    n++;
                }
                if (x - r - 1 >= 0) {
                    acc -= src[(y * w + x - r - 1) * ch + c]!;
                    n--;
                }
                if (x >= 0 && x < w) tmp[(y * w + x) * ch + c] = acc / n;
            }
        }
    for (let x = 0; x < w; x++)
        for (let c = 0; c < ch; c++) {
            let acc = 0;
            let n = 0;
            for (let y = -r; y < h + r; y++) {
                if (y + r < h) {
                    acc += tmp[((y + r) * w + x) * ch + c]!;
                    n++;
                }
                if (y - r - 1 >= 0) {
                    acc -= tmp[((y - r - 1) * w + x) * ch + c]!;
                    n--;
                }
                if (y >= 0 && y < h) out[(y * w + x) * ch + c] = acc / n;
            }
        }
    return out;
}

const lum = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/**
 * Heuristic depth for a painted scene, 0 = near .. 1 = far: aerial perspective (closeness to the haze color),
 * height in the frame, low local contrast and brightness push pixels back; dark saturated detail comes forward.
 */
export function autoDepth(img: Img): { depth: Float32Array; fog: [number, number, number] } {
    const { w, h, d } = img;
    const n = w * h;
    const r = Math.max(1, Math.round(Math.min(w, h) / 60));
    const blur = boxBlur(d, w, h, 3, r);
    const L = new Float32Array(n);
    for (let i = 0; i < n; i++) L[i] = lum(blur[i * 3]!, blur[i * 3 + 1]!, blur[i * 3 + 2]!);
    // haze color = mean of the brightest 4% (blurred)
    const sorted = Float32Array.from(L).sort();
    const thr = sorted[Math.floor(n * 0.96)]!;
    const fog: [number, number, number] = [0, 0, 0];
    let cnt = 0;
    for (let i = 0; i < n; i++)
        if (L[i]! >= thr) {
            for (let c = 0; c < 3; c++) fog[c] += blur[i * 3 + c]!;
            cnt++;
        }
    for (let c = 0; c < 3; c++) fog[c] /= Math.max(1, cnt);
    // local contrast: |pixel - blurred| averaged
    const diff = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        let s = 0;
        for (let c = 0; c < 3; c++) s += Math.abs(d[i * 3 + c]! - blur[i * 3 + c]!);
        diff[i] = s;
    }
    const contrast = boxBlur(diff, w, h, 1, r * 2);
    let cmax = 1e-6;
    for (let i = 0; i < n; i++) cmax = Math.max(cmax, contrast[i]!);
    const raw = new Float32Array(n);
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            const dist = Math.hypot(blur[i * 3]! - fog[0], blur[i * 3 + 1]! - fog[1], blur[i * 3 + 2]! - fog[2]) / Math.sqrt(3);
            const haze = 1 - Math.min(1, dist * 1.8);
            const high = 1 - y / (h - 1 || 1);
            const flat = 1 - contrast[i]! / cmax;
            const edge = Math.min(1, Math.min(x, w - 1 - x) / (w * 0.12)); // frame edges tend to hold foreground
            raw[i] = 0.5 * haze + 0.2 * high + 0.15 * flat + 0.15 * edge;
        }
    // smooth, then stretch to 0..1
    const sm = boxBlur(raw, w, h, 1, r * 3);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < n; i++) {
        lo = Math.min(lo, sm[i]!);
        hi = Math.max(hi, sm[i]!);
    }
    const depth = new Float32Array(n);
    for (let i = 0; i < n; i++) depth[i] = (sm[i]! - lo) / (hi - lo || 1);
    return { depth, fog };
}

/** Splits depth (0 near..1 far) into `bands` equal-area bands; band 0 = farthest. */
export function bandsFromDepth(depth: Float32Array, bands: number): Uint8Array {
    const out = new Uint8Array(depth.length);
    if (bands <= 1) return out;
    const sorted = Float32Array.from(depth).sort();
    const cuts: number[] = [];
    for (let b = 1; b < bands; b++) cuts.push(sorted[Math.floor((sorted.length * b) / bands)]!);
    for (let i = 0; i < depth.length; i++) {
        let k = 0;
        while (k < cuts.length && depth[i]! >= cuts[k]!) k++;
        out[i] = bands - 1 - k; // far (high depth) -> band 0
    }
    return out;
}

export interface PaintOptions {
    /** total number of shapes (glow shapes included) */
    shapes: number;
    bands: Uint8Array;
    bandCount: number;
    kinds?: Kind[];
    /** opacities usable by normal shapes (each becomes a color channel) */
    alphas?: number[];
    /** opacities of additive glow shapes; empty = no glow pass */
    glowAlphas?: number[];
    /** share of the shape budget spent on glow (0..0.5) */
    glow?: number;
    /** largest shape side, pixels */
    maxSize?: number;
    minSize?: number;
    seed?: number;
    restarts?: number;
    iterations?: number;
    onProgress?: (done: number, total: number) => void;
}

export interface PaintResult {
    shapes: Shape[];
    canvas: Float32Array;
    background: [number, number, number];
    /** root-mean-square error vs the source image, 0..1 */
    rms: number;
}

interface Ctx {
    W: number;
    H: number;
    C: Float32Array;
    T: Float32Array;
    idx: Int32Array;
    rand: () => number;
}

interface Scored {
    delta: number;
    alpha: number;
    c: [number, number, number];
}

function score(cx: Ctx, g: Geom, alphas: number[], blend: boolean): Scored | null {
    const n = cover(g, cx.W, cx.H, cx.idx);
    if (n === 0) return null;
    const S = new Float64Array(15);
    for (let k = 0; k < n; k++) {
        const p = cx.idx[k]! * 3;
        for (let ch = 0; ch < 3; ch++) {
            const c = cx.C[p + ch]!;
            const t = cx.T[p + ch]!;
            const o = ch * 5;
            S[o]! += c;
            S[o + 1]! += t;
            S[o + 2]! += c * c;
            S[o + 3]! += t * t;
            S[o + 4]! += c * t;
        }
    }
    let best: Scored | null = null;
    for (const a of alphas) {
        const keep = blend ? 1 : 1 - a;
        let delta = 0;
        const col: [number, number, number] = [0, 0, 0];
        for (let ch = 0; ch < 3; ch++) {
            const o = ch * 5;
            const [sc, st, scc, stt, sct] = [S[o]!, S[o + 1]!, S[o + 2]!, S[o + 3]!, S[o + 4]!];
            const old = scc - 2 * sct + stt;
            // new = keep*C + a*col ; U = keep*C - T
            const sU = keep * sc - st;
            const sUU = keep * keep * scc - 2 * keep * sct + stt;
            const v = Math.min(1, Math.max(0, -sU / (n * a)));
            col[ch] = v;
            delta += sUU + 2 * a * v * sU + n * a * a * v * v - old;
        }
        if (!best || delta < best.delta) best = { delta, alpha: a, c: col };
    }
    return best;
}

function apply(cx: Ctx, s: Shape): void {
    const n = cover(s, cx.W, cx.H, cx.idx);
    const keep = s.blend ? 1 : 1 - s.alpha;
    for (let k = 0; k < n; k++) {
        const p = cx.idx[k]! * 3;
        for (let ch = 0; ch < 3; ch++) cx.C[p + ch] = Math.min(1, keep * cx.C[p + ch]! + s.alpha * s.c[ch]!);
    }
}

/** Fits `opts.shapes` primitives to the image, far bands first; each band targets the image with nearer bands inpainted. */
export function paint(img: Img, opts: PaintOptions): PaintResult {
    const { w: W, h: H } = img;
    const N = W * H;
    const rand = rng(opts.seed ?? 1);
    const kinds: Kind[] = opts.kinds?.length ? opts.kinds : [ELLIPSE, ELLIPSE, RECT, TRIANGLE];
    const alphas = opts.alphas?.length ? opts.alphas : [1, 0.7, 0.45, 0.25];
    const glowAlphas = opts.glowAlphas ?? [0.6, 0.3];
    const glowShare = glowAlphas.length ? Math.min(0.5, Math.max(0, opts.glow ?? 0.06)) : 0;
    const maxSize = opts.maxSize ?? Math.max(W, H) / 3;
    const minSize = opts.minSize ?? 2;
    const restarts = opts.restarts ?? 24;
    const iterations = opts.iterations ?? 120;
    const B = Math.max(1, opts.bandCount);
    const bands = opts.bands;

    const area = new Array<number>(B).fill(0);
    for (let i = 0; i < N; i++) area[bands[i]!]!++;
    const nearer = (b: number) => area.slice(b + 1).reduce((s, v) => s + v, 0);
    const weights = area.map((a, b) => a + 0.35 * nearer(b));
    const wsum = weights.reduce((s, v) => s + v, 0) || 1;
    const glowCount = Math.round(opts.shapes * glowShare);
    const normal = opts.shapes - glowCount;
    const perBand = weights.map((v) => Math.round((normal * v) / wsum));

    const shapes: Shape[] = [];
    const C = new Float32Array(N * 3);
    const idx = new Int32Array(N);
    let total = 0;
    const budget = opts.shapes;

    const known = new Uint8Array(N);
    let background: [number, number, number] = [0, 0, 0];
    for (let b = 0; b < B; b++) {
        for (let i = 0; i < N; i++) known[i] = bands[i]! <= b ? 1 : 0;
        const T = b === B - 1 ? img.d : inpaint(img, known).d;
        if (b === 0) {
            for (let i = 0; i < N; i++) for (let ch = 0; ch < 3; ch++) background[ch] += T[i * 3 + ch]! / N;
            for (let i = 0; i < N; i++) C.set(background, i * 3);
        }
        const allowed: number[] = [];
        for (let i = 0; i < N; i++) if (bands[i]! >= b) allowed.push(i);
        if (!allowed.length || !perBand[b]) continue;
        const cx: Ctx = { W, H, C, T, idx, rand };
        total += fill(cx, allowed, perBand[b]!, b, false, alphas);
    }
    if (glowCount > 0) {
        const cx: Ctx = { W, H, C, T: img.d, idx, rand };
        const allowed: number[] = [];
        for (let i = 0; i < N; i++) {
            const p = i * 3;
            if (lum(img.d[p]!, img.d[p + 1]!, img.d[p + 2]!) - lum(C[p]!, C[p + 1]!, C[p + 2]!) > 0.03) allowed.push(i);
        }
        if (allowed.length) total += fill(cx, allowed, glowCount, -1, true, glowAlphas);
    }

    let err = 0;
    for (let i = 0; i < N * 3; i++) err += (C[i]! - img.d[i]!) ** 2;
    return { shapes, canvas: C, background, rms: Math.sqrt(err / (N * 3)) };

    function fill(cx: Ctx, allowed: number[], count: number, band: number, blend: boolean, alphaSet: number[]): number {
        let made = 0;
        let fails = 0;
        for (let i = 0; i < count && fails < 40; i++) {
            const prog = i / Math.max(1, count);
            const hi = Math.max(minSize + 1, maxSize * Math.pow(1 - prog, 1.4) + minSize * 2);
            let best: (Geom & Scored) | null = null;
            for (let r = 0; r < restarts; r++) {
                // pick the worst of a few random allowed pixels as the seed position
                let seed = allowed[Math.floor(rand() * allowed.length)]!;
                let worst = -1;
                for (let t = 0; t < 4; t++) {
                    const cand = allowed[Math.floor(rand() * allowed.length)]!;
                    const p = cand * 3;
                    const e = (C[p]! - cx.T[p]!) ** 2 + (C[p + 1]! - cx.T[p + 1]!) ** 2 + (C[p + 2]! - cx.T[p + 2]!) ** 2;
                    if (e > worst) {
                        worst = e;
                        seed = cand;
                    }
                }
                const g: Geom = {
                    k: kinds[Math.floor(rand() * kinds.length)]!,
                    x: (seed % W) + rand(),
                    y: Math.floor(seed / W) + rand(),
                    w: minSize + rand() * (hi - minSize),
                    h: minSize + rand() * (hi - minSize),
                    a: rand() * 360,
                };
                const s = score(cx, g, alphaSet, blend);
                if (s && (!best || s.delta < best.delta)) best = { ...g, ...s };
            }
            if (!best) {
                fails++;
                continue;
            }
            for (let it = 0; it < iterations; it++) {
                const g: Geom = { k: best.k, x: best.x, y: best.y, w: best.w, h: best.h, a: best.a };
                const m = Math.floor(rand() * 4);
                const step = Math.max(1, (best.w + best.h) / 8);
                if (m === 0) {
                    g.x += (rand() - 0.5) * 2 * step;
                    g.y += (rand() - 0.5) * 2 * step;
                } else if (m === 1) g.w = Math.min(hi, Math.max(minSize, g.w * Math.exp((rand() - 0.5) * 0.6)));
                else if (m === 2) g.h = Math.min(hi, Math.max(minSize, g.h * Math.exp((rand() - 0.5) * 0.6)));
                else g.a += (rand() - 0.5) * 40;
                const s = score(cx, g, alphaSet, blend);
                if (s && s.delta < best.delta) best = { ...g, ...s };
            }
            if (best.delta >= -1e-4) {
                fails++;
                continue;
            }
            const shape: Shape = { k: best.k, x: best.x, y: best.y, w: best.w, h: best.h, a: ((best.a % 360) + 360) % 360, c: best.c, alpha: best.alpha, blend, band };
            if (band < 0) shape.band = bands[Math.min(N - 1, Math.max(0, Math.floor(shape.y) * W + Math.floor(shape.x)))]!;
            apply(cx, shape);
            shapes.push(shape);
            made++;
            opts.onProgress?.(shapes.length, budget);
        }
        return made;
    }
}

/**
 * Renders shapes back to RGB (0..1). `shift(band)` moves a band horizontally (pixels) to preview parallax;
 * shapes are drawn in list order.
 */
export function render(shapes: Shape[], W: number, H: number, background: [number, number, number], shift?: (band: number) => [number, number]): Float32Array {
    const C = new Float32Array(W * H * 3);
    for (let i = 0; i < W * H; i++) C.set(background, i * 3);
    const cx: Ctx = { W, H, C, T: C, idx: new Int32Array(W * H), rand: Math.random };
    for (const s of shapes) {
        const [dx, dy] = shift ? shift(s.band) : [0, 0];
        apply(cx, { ...s, x: s.x + dx, y: s.y + dy });
    }
    return C;
}

export function toRgba(rgb: Float32Array): Buffer {
    const n = rgb.length / 3;
    const out = Buffer.alloc(n * 4);
    for (let i = 0; i < n; i++) {
        out[i * 4] = Math.round(Math.min(1, Math.max(0, rgb[i * 3]!)) * 255);
        out[i * 4 + 1] = Math.round(Math.min(1, Math.max(0, rgb[i * 3 + 1]!)) * 255);
        out[i * 4 + 2] = Math.round(Math.min(1, Math.max(0, rgb[i * 3 + 2]!)) * 255);
        out[i * 4 + 3] = 255;
    }
    return out;
}
