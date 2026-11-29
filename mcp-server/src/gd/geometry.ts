// Exact 2D drawing with scaled/rotated rectangle sprites.
// World space = GD units (30 per block), y up, angles in degrees counter-clockwise (converted to GD's clockwise rotation on output).
import type { HSV, ObjectSpec } from "./objects.js";

export interface Vec2 {
    x: number;
    y: number;
}

/** A filled rectangle: center, size, CCW angle in degrees. `t` (0..1) is a shading coordinate for gradients. */
export interface Rect {
    cx: number;
    cy: number;
    w: number;
    h: number;
    angle: number;
    t?: number;
    /** Optional per-rect brightness multiplier (3D shading). */
    shade?: number;
    /** Optional per-rect z order override (depth sorting). */
    zOrder?: number;
}

const DEG = Math.PI / 180;

export const v2 = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scaleV = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
export const len = (a: Vec2): number => Math.hypot(a.x, a.y);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function rotate(p: Vec2, deg: number, origin: Vec2 = { x: 0, y: 0 }): Vec2 {
    const c = Math.cos(deg * DEG);
    const s = Math.sin(deg * DEG);
    const dx = p.x - origin.x;
    const dy = p.y - origin.y;
    return { x: origin.x + dx * c - dy * s, y: origin.y + dx * s + dy * c };
}

export function adaptiveSegments(arcLength: number, min = 8, max = 256, step = 12): number {
    return Math.max(min, Math.min(max, Math.ceil(Math.abs(arcLength) / step)));
}

// ---------- point generators ----------

export function ellipsePoints(cx: number, cy: number, rx: number, ry: number, segments?: number, rotation = 0): Vec2[] {
    const n = segments ?? adaptiveSegments(Math.PI * (rx + ry));
    const pts: Vec2[] = [];
    for (let i = 0; i < n; i++) {
        const a = (i / n) * 2 * Math.PI;
        pts.push(rotate({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) }, rotation, { x: cx, y: cy }));
    }
    return pts;
}

export function arcPoints(cx: number, cy: number, r: number, startDeg: number, endDeg: number, segments?: number): Vec2[] {
    const sweep = endDeg - startDeg;
    const n = segments ?? adaptiveSegments(Math.abs(sweep * DEG) * r, 2);
    const pts: Vec2[] = [];
    for (let i = 0; i <= n; i++) {
        const a = (startDeg + (sweep * i) / n) * DEG;
        pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    return pts;
}

export function regularPolygonPoints(cx: number, cy: number, r: number, sides: number, rotation = 90): Vec2[] {
    const pts: Vec2[] = [];
    for (let i = 0; i < sides; i++) {
        const a = (rotation + (360 * i) / sides) * DEG;
        pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    return pts;
}

export function starPoints(cx: number, cy: number, rOuter: number, rInner: number, points: number, rotation = 90): Vec2[] {
    const pts: Vec2[] = [];
    for (let i = 0; i < points * 2; i++) {
        const r = i % 2 === 0 ? rOuter : rInner;
        const a = (rotation + (180 * i) / points) * DEG;
        pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    return pts;
}

export function rectPoints(cx: number, cy: number, w: number, h: number, rotation = 0): Vec2[] {
    const c = { x: cx, y: cy };
    return [
        { x: cx - w / 2, y: cy - h / 2 },
        { x: cx + w / 2, y: cy - h / 2 },
        { x: cx + w / 2, y: cy + h / 2 },
        { x: cx - w / 2, y: cy + h / 2 },
    ].map((p) => rotate(p, rotation, c));
}

export function roundedRectPoints(cx: number, cy: number, w: number, h: number, radius: number, rotation = 0, cornerSegments = 6): Vec2[] {
    const r = Math.max(0, Math.min(radius, w / 2, h / 2));
    if (r === 0) return rectPoints(cx, cy, w, h, rotation);
    const corners: Array<[number, number, number]> = [
        [cx + w / 2 - r, cy - h / 2 + r, -90],
        [cx + w / 2 - r, cy + h / 2 - r, 0],
        [cx - w / 2 + r, cy + h / 2 - r, 90],
        [cx - w / 2 + r, cy - h / 2 + r, 180],
    ];
    const pts: Vec2[] = [];
    for (const [x, y, a0] of corners) pts.push(...arcPoints(x, y, r, a0, a0 + 90, cornerSegments));
    return pts.map((p) => rotate(p, rotation, { x: cx, y: cy }));
}

/** Bezier curve of any degree through De Casteljau (2 points = line, 3 = quadratic, 4 = cubic...). */
export function bezierPoints(control: Vec2[], segments?: number): Vec2[] {
    if (control.length < 2) throw new Error("a bezier needs at least 2 control points");
    let approx = 0;
    for (let i = 1; i < control.length; i++) approx += len(sub(control[i]!, control[i - 1]!));
    const n = segments ?? adaptiveSegments(approx, 4);
    const pts: Vec2[] = [];
    for (let s = 0; s <= n; s++) {
        const t = s / n;
        let work = control.map((p) => ({ ...p }));
        while (work.length > 1) {
            const next: Vec2[] = [];
            for (let i = 0; i + 1 < work.length; i++) next.push({ x: lerp(work[i]!.x, work[i + 1]!.x, t), y: lerp(work[i]!.y, work[i + 1]!.y, t) });
            work = next;
        }
        pts.push(work[0]!);
    }
    return pts;
}

/** Centripetal-free uniform Catmull-Rom spline passing through every point. */
export function catmullRomPoints(points: Vec2[], closed = false, segmentsPerSpan = 8): Vec2[] {
    if (points.length < 2) return points.slice();
    const n = points.length;
    const get = (i: number): Vec2 => {
        if (closed) return points[((i % n) + n) % n]!;
        return points[Math.max(0, Math.min(n - 1, i))]!;
    };
    const spans = closed ? n : n - 1;
    const out: Vec2[] = [];
    for (let i = 0; i < spans; i++) {
        const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
        for (let s = 0; s < segmentsPerSpan; s++) {
            const t = s / segmentsPerSpan, t2 = t * t, t3 = t2 * t;
            const f = (a: number, b: number, c: number, d: number) =>
                0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
            out.push({ x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y) });
        }
    }
    if (!closed) out.push(points[n - 1]!);
    return out;
}

export function spiralPoints(cx: number, cy: number, r0: number, r1: number, turns: number, startDeg = 0, segments?: number): Vec2[] {
    const n = segments ?? adaptiveSegments(Math.PI * (r0 + r1) * turns, 8, 1024);
    const pts: Vec2[] = [];
    for (let i = 0; i <= n; i++) {
        const t = i / n;
        const a = (startDeg + 360 * turns * t) * DEG;
        const r = lerp(r0, r1, t);
        pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    return pts;
}

export function wavePoints(x0: number, y0: number, length: number, amplitude: number, wavelength: number, phaseDeg = 0, rotation = 0, segments?: number): Vec2[] {
    const n = segments ?? adaptiveSegments(length * (1 + amplitude / Math.max(1, wavelength)), 8, 1024, 8);
    const pts: Vec2[] = [];
    for (let i = 0; i <= n; i++) {
        const x = (length * i) / n;
        const y = amplitude * Math.sin((2 * Math.PI * x) / wavelength + phaseDeg * DEG);
        pts.push(rotate({ x: x0 + x, y: y0 + y }, rotation, { x: x0, y: y0 }));
    }
    return pts;
}

// ---------- strokes ----------

/** One rectangle covering segment a-b with the given thickness; `extA/extB` extend each end along the segment. */
export function segmentRect(a: Vec2, b: Vec2, thickness: number, extA = 0, extB = 0): Rect | null {
    const d = sub(b, a);
    const l = len(d);
    if (l < 1e-9) return null;
    const ux = d.x / l, uy = d.y / l;
    const start = { x: a.x - ux * extA, y: a.y - uy * extA };
    const end = { x: b.x + ux * extB, y: b.y + uy * extB };
    return {
        cx: (start.x + end.x) / 2,
        cy: (start.y + end.y) / 2,
        w: l + extA + extB,
        h: thickness,
        angle: Math.atan2(uy, ux) / DEG,
    };
}

export type Cap = "butt" | "square";

/**
 * Polyline stroke. Interior joints are extended exactly to the miter line (t/2 * tan(turn/2), capped)
 * so outer corners close without gaps and without overshoot.
 */
export function strokeRects(points: Vec2[], thickness: number, closed = false, cap: Cap = "butt"): Rect[] {
    const pts = points.filter((p, i) => i === 0 || len(sub(p, points[i - 1]!)) > 1e-9);
    if (closed && pts.length > 2 && len(sub(pts[0]!, pts[pts.length - 1]!)) < 1e-9) pts.pop();
    const n = pts.length;
    if (n < 2) return [];
    const segCount = closed ? n : n - 1;
    const joinExt = (prev: Vec2, at: Vec2, next: Vec2): number => {
        const d1 = sub(at, prev), d2 = sub(next, at);
        const a1 = Math.atan2(d1.y, d1.x), a2 = Math.atan2(d2.y, d2.x);
        let turn = Math.abs(a2 - a1);
        if (turn > Math.PI) turn = 2 * Math.PI - turn;
        return Math.min((thickness / 2) * Math.tan(turn / 2), thickness * 2);
    };
    const rects: Rect[] = [];
    for (let i = 0; i < segCount; i++) {
        const a = pts[i]!, b = pts[(i + 1) % n]!;
        const hasPrev = closed || i > 0;
        const hasNext = closed || i + 1 < n - 1;
        const extA = hasPrev ? joinExt(pts[(i - 1 + n) % n]!, a, b) : cap === "square" ? thickness / 2 : 0;
        const extB = hasNext ? joinExt(a, b, pts[(i + 2) % n]!) : cap === "square" ? thickness / 2 : 0;
        const r = segmentRect(a, b, thickness, extA, extB);
        if (r) {
            r.t = segCount > 1 ? i / (segCount - 1) : 0;
            rects.push(r);
        }
    }
    return rects;
}

// ---------- fills ----------

/**
 * Scanline fill (even-odd, holes allowed) with strips of height <= `resolution`, oriented by `angle`.
 * Strips with identical spans are merged, so axis-aligned shapes stay a handful of objects.
 */
/** `bleed` grows every strip on all sides so neighbouring strips/faces overlap and no seam shows in game. */
export function fillRects(rings: Vec2[][], resolution = 3, angle = 0, merge = true, bleed = 0): Rect[] {
    const local = rings.map((ring) => ring.map((p) => rotate(p, -angle)));
    let minY = Infinity, maxY = -Infinity;
    for (const ring of local) for (const p of ring) {
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
    }
    if (!Number.isFinite(minY) || maxY - minY < 1e-9) return [];
    const rows = Math.max(1, Math.ceil((maxY - minY) / Math.max(0.05, resolution) - 1e-9));
    const stripH = (maxY - minY) / rows;

    type Span = [number, number];
    const spansAt = (y: number): Span[] => {
        const xs: number[] = [];
        for (const ring of local) {
            for (let i = 0; i < ring.length; i++) {
                const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
                if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
            }
        }
        xs.sort((p, q) => p - q);
        const spans: Span[] = [];
        for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1]! - xs[i]! > 1e-6) spans.push([xs[i]!, xs[i + 1]!]);
        return spans;
    };

    const out: Rect[] = [];
    let run: { spans: Span[]; y0: number; rows: number } | null = null;
    const flush = () => {
        if (!run) return;
        const h = run.rows * stripH;
        const cy = run.y0 + h / 2;
        for (const [x0, x1] of run.spans) {
            const c = rotate({ x: (x0 + x1) / 2, y: cy }, angle);
            out.push({ cx: c.x, cy: c.y, w: x1 - x0 + 2 * bleed, h: h + 2 * bleed, angle, t: (cy - minY) / (maxY - minY) });
        }
        run = null;
    };
    const same = (a: Span[], b: Span[]) => a.length === b.length && a.every((s, i) => Math.abs(s[0] - b[i]![0]) < 0.01 && Math.abs(s[1] - b[i]![1]) < 0.01);
    for (let r = 0; r < rows; r++) {
        const spans = spansAt(minY + (r + 0.5) * stripH);
        if (merge && run && same(run.spans, spans)) {
            run.rows++;
            continue;
        }
        flush();
        if (spans.length) run = { spans, y0: minY + r * stripH, rows: 1 };
    }
    flush();
    return out;
}

/** Signed area (positive = counter-clockwise). */
export function signedArea(ring: Vec2[]): number {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i]!, q = ring[(i + 1) % ring.length]!;
        a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
}

export function bounds(points: Vec2[]): { x1: number; y1: number; x2: number; y2: number } {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const p of points) {
        x1 = Math.min(x1, p.x);
        y1 = Math.min(y1, p.y);
        x2 = Math.max(x2, p.x);
        y2 = Math.max(y2, p.y);
    }
    return { x1, y1, x2, y2 };
}

// ---------- rect -> GD object ----------

export interface SpriteStyle {
    /** Object used to paint (default 211 "Colored Inner Square"). */
    objectId: number;
    /** Native sprite size in GD units at scale 1. */
    spriteW: number;
    spriteH: number;
    color1?: number | string;
    color2?: number | string;
    hsv?: HSV;
    /** Brightness gradient along each shape's t coordinate (HSV v multiplier from -> to). */
    gradient?: { from: number; to: number };
    zLayer?: number | string;
    zOrder?: number;
    groups?: number[];
    editorLayer?: number;
    /** Any extra spec fields merged into every object. */
    extra?: Partial<ObjectSpec>;
}

export function rectToSpec(r: Rect, style: SpriteStyle): ObjectSpec {
    const spec: ObjectSpec = {
        ...(style.extra ?? {}),
        id: style.objectId,
        x: r.cx,
        y: r.cy,
        rotation: -r.angle,
        scaleX: r.w / style.spriteW,
        scaleY: r.h / style.spriteH,
    };
    if (style.color1 !== undefined) spec.color1 = style.color1;
    if (style.color2 !== undefined) spec.color2 = style.color2;
    let hsv = style.hsv ? { ...style.hsv } : undefined;
    const shade = r.shade ?? (style.gradient && r.t !== undefined ? lerp(style.gradient.from, style.gradient.to, r.t) : undefined);
    if (shade !== undefined) {
        hsv = hsv ?? {};
        hsv.v = Math.min(2, Math.max(0, (hsv.vAdd ? 1 : (hsv.v ?? 1)) * shade));
        hsv.vAdd = false;
    }
    if (hsv) {
        spec.hsv1 = hsv;
        spec.hsv2 = hsv;
    }
    if (style.zLayer !== undefined) spec.zLayer = style.zLayer;
    if (r.zOrder !== undefined) spec.zOrder = r.zOrder;
    else if (style.zOrder !== undefined) spec.zOrder = style.zOrder;
    if (style.groups?.length) spec.groups = [...style.groups, ...(spec.groups ?? [])];
    if (style.editorLayer !== undefined) spec.editorLayer = style.editorLayer;
    return spec;
}

/** Copies of `template` placed at each point, optionally rotated by the point's angle (CCW degrees). */
export function placeCopies(template: ObjectSpec, placements: Array<Vec2 & { angle?: number }>, alignRotation: boolean): ObjectSpec[] {
    return placements.map((p) => ({
        ...template,
        x: p.x,
        y: p.y,
        rotation: (template.rotation ?? 0) + (alignRotation && p.angle !== undefined ? -p.angle : 0),
    }));
}

/** Points along a polyline at a fixed spacing (or `count` evenly spaced), with the tangent angle. */
export function samplePath(points: Vec2[], opts: { spacing?: number; count?: number; closed?: boolean }): Array<Vec2 & { angle: number }> {
    const pts = opts.closed ? [...points, points[0]!] : points;
    const segs: Array<{ a: Vec2; b: Vec2; l: number; start: number }> = [];
    let total = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
        const l = len(sub(pts[i + 1]!, pts[i]!));
        if (l < 1e-9) continue;
        segs.push({ a: pts[i]!, b: pts[i + 1]!, l, start: total });
        total += l;
    }
    if (!segs.length) return [];
    let distances: number[];
    if (opts.count !== undefined) {
        const c = Math.max(1, Math.floor(opts.count));
        const div = opts.closed ? c : Math.max(1, c - 1);
        distances = Array.from({ length: c }, (_, i) => (c === 1 ? 0 : (total * i) / div));
    } else {
        const spacing = Math.max(0.5, opts.spacing ?? 30);
        distances = [];
        for (let d = 0; d <= total + 1e-6; d += spacing) distances.push(Math.min(d, total));
        if (opts.closed && distances.length > 1 && total - distances[distances.length - 1]! < spacing * 0.5) distances.pop();
    }
    let si = 0;
    return distances.map((d) => {
        while (si + 1 < segs.length && d > segs[si]!.start + segs[si]!.l) si++;
        const s = segs[si]!;
        const t = Math.min(1, Math.max(0, (d - s.start) / s.l));
        return {
            x: lerp(s.a.x, s.b.x, t),
            y: lerp(s.a.y, s.b.y, t),
            angle: Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x) / DEG,
        };
    });
}
