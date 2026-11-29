// Small 3D engine that renders meshes into GD rectangles: projection, back-face culling,
// painter's depth ordering (z order), flat Lambert shading (HSV brightness) and hidden-line removal.
import { fillRects, segmentRect, type Rect, type Vec2 } from "./geometry.js";

export interface Vec3 {
    x: number;
    y: number;
    z: number;
}

export interface Mesh {
    vertices: Vec3[];
    faces: number[][];
    /** Extra edges (wire-only shapes such as helices); face edges are derived automatically. */
    edges?: Array<[number, number]>;
}

const DEG = Math.PI / 180;
export const vec3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const sub3 = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot3 = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export function normalize3(a: Vec3): Vec3 {
    const l = Math.hypot(a.x, a.y, a.z) || 1;
    return { x: a.x / l, y: a.y / l, z: a.z / l };
}

export function rotX(p: Vec3, deg: number): Vec3 {
    const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
    return { x: p.x, y: p.y * c - p.z * s, z: p.y * s + p.z * c };
}
export function rotY(p: Vec3, deg: number): Vec3 {
    const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
    return { x: p.x * c + p.z * s, y: p.y, z: -p.x * s + p.z * c };
}
export function rotZ(p: Vec3, deg: number): Vec3 {
    const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
    return { x: p.x * c - p.y * s, y: p.x * s + p.y * c, z: p.z };
}

/** Newell normal of a polygon (robust for non-planar / non-convex faces). */
export function faceNormal(pts: Vec3[]): Vec3 {
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
        nx += (a.y - b.y) * (a.z + b.z);
        ny += (a.z - b.z) * (a.x + b.x);
        nz += (a.x - b.x) * (a.y + b.y);
    }
    return normalize3({ x: nx, y: ny, z: nz });
}

// ---------- primitives (centered on the origin, faces counter-clockwise seen from outside) ----------

export function box(w: number, h: number, d: number): Mesh {
    const x = w / 2, y = h / 2, z = d / 2;
    const v = [
        vec3(-x, -y, -z), vec3(x, -y, -z), vec3(x, y, -z), vec3(-x, y, -z),
        vec3(-x, -y, z), vec3(x, -y, z), vec3(x, y, z), vec3(-x, y, z),
    ];
    return {
        vertices: v,
        faces: [
            [4, 5, 6, 7], // front (+z)
            [1, 0, 3, 2], // back
            [5, 1, 2, 6], // right
            [0, 4, 7, 3], // left
            [7, 6, 2, 3], // top
            [0, 1, 5, 4], // bottom
        ],
    };
}

/** Surface of revolution around Y from a profile of [radius, y] points (bottom to top). */
export function lathe(profile: Array<[number, number]>, segments = 24, capped = true): Mesh {
    const vertices: Vec3[] = [];
    const faces: number[][] = [];
    const rings = profile.length;
    for (const [r, y] of profile) {
        for (let s = 0; s < segments; s++) {
            const a = (s / segments) * 2 * Math.PI;
            vertices.push(vec3(r * Math.cos(a), y, -r * Math.sin(a)));
        }
    }
    for (let i = 0; i + 1 < rings; i++) {
        for (let s = 0; s < segments; s++) {
            const a = i * segments + s, b = i * segments + ((s + 1) % segments);
            const c = (i + 1) * segments + ((s + 1) % segments), d = (i + 1) * segments + s;
            faces.push([a, b, c, d]);
        }
    }
    if (capped && rings > 1) {
        if (profile[0]![0] > 1e-9) faces.push(Array.from({ length: segments }, (_, s) => segments - 1 - s));
        const top = (rings - 1) * segments;
        if (profile[rings - 1]![0] > 1e-9) faces.push(Array.from({ length: segments }, (_, s) => top + s));
    }
    return { vertices, faces };
}

export function cylinder(r: number, h: number, segments = 24, capped = true): Mesh {
    return lathe([[r, -h / 2], [r, h / 2]], segments, capped);
}

export function cone(r: number, h: number, segments = 24, capped = true): Mesh {
    const m = lathe([[r, -h / 2], [0, h / 2]], segments, capped);
    return weld(m);
}

export function sphere(r: number, latSegments = 12, lonSegments = 24): Mesh {
    const profile: Array<[number, number]> = [];
    for (let i = 0; i <= latSegments; i++) {
        const a = -Math.PI / 2 + (i / latSegments) * Math.PI;
        profile.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    return weld(lathe(profile, lonSegments, false));
}

export function torus(R: number, r: number, segments = 24, tubeSegments = 12): Mesh {
    const vertices: Vec3[] = [];
    const faces: number[][] = [];
    for (let i = 0; i < segments; i++) {
        const u = (i / segments) * 2 * Math.PI;
        for (let j = 0; j < tubeSegments; j++) {
            const v = (j / tubeSegments) * 2 * Math.PI;
            const rr = R + r * Math.cos(v);
            vertices.push(vec3(rr * Math.cos(u), r * Math.sin(v), -rr * Math.sin(u)));
        }
    }
    for (let i = 0; i < segments; i++) {
        for (let j = 0; j < tubeSegments; j++) {
            const a = i * tubeSegments + j;
            const b = ((i + 1) % segments) * tubeSegments + j;
            const c = ((i + 1) % segments) * tubeSegments + ((j + 1) % tubeSegments);
            const d = i * tubeSegments + ((j + 1) % tubeSegments);
            faces.push([a, b, c, d]);
        }
    }
    return { vertices, faces };
}

export function pyramid(base: number, h: number, sides = 4): Mesh {
    return weld(lathe([[base / 2 / Math.cos(Math.PI / sides), -h / 2], [0, h / 2]], sides, true));
}

export function prism(sides: number, r: number, h: number): Mesh {
    return lathe([[r, -h / 2], [r, h / 2]], sides, true);
}

export function tetrahedron(r: number): Mesh {
    const s = r / Math.sqrt(3);
    return {
        vertices: [vec3(s, s, s), vec3(-s, -s, s), vec3(-s, s, -s), vec3(s, -s, -s)],
        faces: [[0, 1, 3], [0, 2, 1], [0, 3, 2], [1, 2, 3]],
    };
}

export function octahedron(r: number): Mesh {
    return {
        vertices: [vec3(r, 0, 0), vec3(-r, 0, 0), vec3(0, r, 0), vec3(0, -r, 0), vec3(0, 0, r), vec3(0, 0, -r)],
        faces: [[4, 0, 2], [0, 5, 2], [5, 1, 2], [1, 4, 2], [0, 4, 3], [5, 0, 3], [1, 5, 3], [4, 1, 3]],
    };
}

export function icosphere(r: number, subdivisions = 0): Mesh {
    const t = (1 + Math.sqrt(5)) / 2;
    let vertices = [
        [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
        [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
    ].map(([x, y, z]) => normalize3(vec3(x!, y!, z!)));
    let faces = [
        [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
        [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
    ];
    for (let s = 0; s < Math.min(4, subdivisions); s++) {
        const cache = new Map<string, number>();
        const mid = (a: number, b: number): number => {
            const key = a < b ? `${a}_${b}` : `${b}_${a}`;
            const hit = cache.get(key);
            if (hit !== undefined) return hit;
            const p = vertices[a]!, q = vertices[b]!;
            vertices.push(normalize3(vec3((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2)));
            cache.set(key, vertices.length - 1);
            return vertices.length - 1;
        };
        const next: number[][] = [];
        for (const [a, b, c] of faces) {
            const ab = mid(a!, b!), bc = mid(b!, c!), ca = mid(c!, a!);
            next.push([a!, ab, ca], [b!, bc, ab], [c!, ca, bc], [ab, bc, ca]);
        }
        faces = next;
    }
    vertices = vertices.map((v) => vec3(v.x * r, v.y * r, v.z * r));
    return { vertices, faces };
}

/** Flat grid in the XZ plane (y = 0), optionally displaced by a height function. */
export function plane(w: number, d: number, segX = 1, segZ = 1, height?: (x: number, z: number) => number): Mesh {
    const vertices: Vec3[] = [];
    const faces: number[][] = [];
    for (let j = 0; j <= segZ; j++) {
        for (let i = 0; i <= segX; i++) {
            const x = -w / 2 + (w * i) / segX, z = d / 2 - (d * j) / segZ;
            vertices.push(vec3(x, height ? height(x, z) : 0, z));
        }
    }
    const row = segX + 1;
    for (let j = 0; j < segZ; j++) for (let i = 0; i < segX; i++) {
        const a = j * row + i;
        faces.push([a, a + 1, a + 1 + row, a + row]);
    }
    return { vertices, faces };
}

/** Deterministic smooth value noise in [-1, 1] (for terrains). */
export function valueNoise(seed: number): (x: number, z: number) => number {
    const hash = (i: number, j: number): number => {
        let h = (i * 374761393 + j * 668265263 + seed * 2147483647) | 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
    };
    const smooth = (t: number) => t * t * (3 - 2 * t);
    return (x: number, z: number) => {
        let total = 0, amp = 1, freq = 1, norm = 0;
        for (let o = 0; o < 4; o++) {
            const fx = x * freq, fz = z * freq;
            const i = Math.floor(fx), j = Math.floor(fz);
            const tx = smooth(fx - i), tz = smooth(fz - j);
            const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
            total += amp * ((a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz);
            norm += amp;
            amp *= 0.5;
            freq *= 2;
        }
        return (total / norm) * 2 - 1;
    };
}

export function helix(radius: number, height: number, turns: number, segments?: number): Mesh {
    const n = segments ?? Math.max(16, Math.ceil(turns * 32));
    const vertices: Vec3[] = [];
    const edges: Array<[number, number]> = [];
    for (let i = 0; i <= n; i++) {
        const t = i / n, a = t * turns * 2 * Math.PI;
        vertices.push(vec3(radius * Math.cos(a), -height / 2 + height * t, -radius * Math.sin(a)));
        if (i > 0) edges.push([i - 1, i]);
    }
    return { vertices, faces: [], edges };
}

/** 3D polyline (wire only). */
export function path3d(points: Vec3[], closed = false): Mesh {
    const edges: Array<[number, number]> = [];
    for (let i = 0; i + 1 < points.length; i++) edges.push([i, i + 1]);
    if (closed && points.length > 2) edges.push([points.length - 1, 0]);
    return { vertices: points.slice(), faces: [], edges };
}

/** Merges duplicate vertices (poles of spheres/cones) and drops degenerate face corners. */
export function weld(mesh: Mesh, eps = 1e-6): Mesh {
    const map: number[] = [];
    const vertices: Vec3[] = [];
    const index = new Map<string, number>();
    const q = (n: number) => Math.round(n / eps);
    mesh.vertices.forEach((v, i) => {
        const key = `${q(v.x)},${q(v.y)},${q(v.z)}`;
        let k = index.get(key);
        if (k === undefined) {
            k = vertices.length;
            vertices.push(v);
            index.set(key, k);
        }
        map[i] = k;
    });
    const faces: number[][] = [];
    for (const f of mesh.faces) {
        const out: number[] = [];
        for (const i of f) {
            const m = map[i]!;
            if (out[out.length - 1] !== m) out.push(m);
        }
        if (out.length > 1 && out[0] === out[out.length - 1]) out.pop();
        if (out.length >= 3) faces.push(out);
    }
    const edges = mesh.edges?.map(([a, b]) => [map[a]!, map[b]!] as [number, number]).filter(([a, b]) => a !== b);
    return edges ? { vertices, faces, edges } : { vertices, faces };
}

// ---------- scene ----------

export interface Transform3 {
    position?: Vec3;
    /** Euler degrees applied X, then Y, then Z. */
    rotation?: Vec3;
    scale?: Vec3 | number;
}

export function transformPoint(p: Vec3, t: Transform3): Vec3 {
    const s = typeof t.scale === "number" ? vec3(t.scale, t.scale, t.scale) : (t.scale ?? vec3(1, 1, 1));
    let q = vec3(p.x * s.x, p.y * s.y, p.z * s.z);
    if (t.rotation) q = rotZ(rotY(rotX(q, t.rotation.x), t.rotation.y), t.rotation.z);
    const o = t.position ?? vec3(0, 0, 0);
    return vec3(q.x + o.x, q.y + o.y, q.z + o.z);
}

export interface Camera {
    projection: "perspective" | "orthographic";
    /** Scene point shown at `screen` (default origin). */
    target?: Vec3;
    /** Degrees: yaw > 0 shows more of the +x side, pitch > 0 looks from above, roll tilts the image CCW. */
    yaw?: number;
    pitch?: number;
    roll?: number;
    /** Perspective: distance from the camera to the target plane (smaller = stronger perspective). */
    distance?: number;
    /** GD units per scene unit at the target plane. */
    zoom?: number;
    /** GD world position where the target appears. */
    screen: Vec2;
}

export function isometricCamera(screen: Vec2, zoom = 1): Camera {
    return { projection: "orthographic", yaw: 45, pitch: 35.264, roll: 0, zoom, screen };
}

export interface Projected {
    p: Vec2;
    depth: number;
    /** Perspective scale factor (1 at the target plane). */
    f: number;
    visible: boolean;
}

export function toCamera(p: Vec3, cam: Camera): Vec3 {
    const t = cam.target ?? vec3(0, 0, 0);
    return rotZ(rotX(rotY(sub3(p, t), -(cam.yaw ?? 0)), cam.pitch ?? 0), cam.roll ?? 0);
}

export function project(p: Vec3, cam: Camera): Projected {
    const c = toCamera(p, cam);
    const zoom = cam.zoom ?? 1;
    if (cam.projection === "orthographic") {
        return { p: { x: cam.screen.x + c.x * zoom, y: cam.screen.y + c.y * zoom }, depth: c.z, f: 1, visible: true };
    }
    const D = cam.distance ?? 600;
    const denom = D - c.z;
    if (denom < D * 0.02) return { p: { x: cam.screen.x, y: cam.screen.y }, depth: c.z, f: 0, visible: false };
    const f = D / denom;
    return { p: { x: cam.screen.x + c.x * f * zoom, y: cam.screen.y + c.y * f * zoom }, depth: c.z, f, visible: true };
}

export interface SceneObject {
    mesh: Mesh;
    transform?: Transform3;
    /** Color channel used for this object's faces / lines. */
    color?: number | string;
    lineColor?: number | string;
    /** Per-face color channel overrides (same order as mesh.faces). */
    faceColors?: Array<number | string | undefined>;
    /** Base brightness multiplier for this object (1 = channel color). */
    brightness?: number;
    /** Draw back faces too (open surfaces such as planes). */
    doubleSided?: boolean;
}

export interface RenderOptions {
    mode: "solid" | "wireframe" | "solid+wire" | "points";
    camera: Camera;
    /** World light direction (towards the light). */
    light?: Vec3;
    ambient?: number;
    diffuse?: number;
    /** 0..1: how much darker the farthest geometry gets. */
    depthCue?: number;
    /** Strip height (GD units) of face fills. */
    resolution?: number;
    /** overlap between face strips in GD units (default 0.35) */
    bleed?: number;
    lineWidth?: number;
    /** Scale line width with perspective. */
    perspectiveLines?: boolean;
    /** Wireframe: hide edges whose adjacent faces all face away. */
    hiddenLines?: boolean;
    pointSize?: number;
    /** z order range used for depth sorting. */
    zOrderRange?: [number, number];
}

export interface DrawItem extends Rect {
    color?: number | string;
    kind: "face" | "line" | "point";
}

export interface RenderStats {
    faces: number;
    visibleFaces: number;
    edges: number;
    items: number;
    bounds: { x1: number; y1: number; x2: number; y2: number } | null;
}

export function renderScene(objects: SceneObject[], opts: RenderOptions): { items: DrawItem[]; stats: RenderStats } {
    const cam = opts.camera;
    const light = normalize3(opts.light ?? vec3(-0.45, 0.75, 0.5));
    const ambient = opts.ambient ?? 0.35;
    const diffuse = opts.diffuse ?? 0.75;
    const resolution = opts.resolution ?? 2;
    const lineWidth = opts.lineWidth ?? 2;
    const bleed = opts.bleed ?? 0.35;
    const wantFaces = opts.mode === "solid" || opts.mode === "solid+wire";
    const wantLines = opts.mode === "wireframe" || opts.mode === "solid+wire";

    interface FaceRec { pts2: Vec2[]; depth: number; shade: number; color?: number | string; visible: boolean }
    interface EdgeRec { a: Projected; b: Projected; depth: number; color?: number | string; faces: number[]; brightness: number }
    const faces: FaceRec[] = [];
    const edges: EdgeRec[] = [];
    const points: Array<{ pr: Projected; color?: number | string; brightness: number }> = [];
    let totalFaces = 0;

    for (const obj of objects) {
        const world = obj.mesh.vertices.map((v) => transformPoint(v, obj.transform ?? {}));
        const proj = world.map((v) => project(v, cam));
        const brightness = obj.brightness ?? 1;
        const faceIndexBase = faces.length;
        obj.mesh.faces.forEach((f, fi) => {
            totalFaces++;
            const wpts = f.map((i) => world[i]!);
            const n = faceNormal(wpts);
            const cpts = wpts.map((p) => toCamera(p, cam));
            const nc = faceNormal(cpts);
            const center = cpts.reduce((s, p) => vec3(s.x + p.x / cpts.length, s.y + p.y / cpts.length, s.z + p.z / cpts.length), vec3(0, 0, 0));
            const viewDir = cam.projection === "orthographic" ? vec3(0, 0, 1) : sub3(vec3(0, 0, cam.distance ?? 600), center);
            let front = dot3(nc, viewDir) > 0;
            const allVisible = f.every((i) => proj[i]!.visible);
            let lambert = Math.max(0, dot3(n, light));
            if (!front && obj.doubleSided) {
                front = true;
                lambert = Math.max(0, -dot3(n, light));
            }
            faces.push({
                pts2: f.map((i) => proj[i]!.p),
                depth: center.z,
                shade: brightness * (ambient + diffuse * lambert),
                color: obj.faceColors?.[fi] ?? obj.color,
                visible: front && allVisible,
            });
        });
        if (wantLines) {
            const edgeFaces = new Map<string, { a: number; b: number; faces: number[] }>();
            const addEdge = (a: number, b: number, face?: number) => {
                const key = a < b ? `${a}_${b}` : `${b}_${a}`;
                let e = edgeFaces.get(key);
                if (!e) edgeFaces.set(key, (e = { a, b, faces: [] }));
                if (face !== undefined) e.faces.push(face);
            };
            obj.mesh.faces.forEach((f, fi) => f.forEach((v, k) => addEdge(v, f[(k + 1) % f.length]!, faceIndexBase + fi)));
            obj.mesh.edges?.forEach(([a, b]) => addEdge(a, b));
            for (const e of edgeFaces.values()) {
                const pa = proj[e.a]!, pb = proj[e.b]!;
                if (!pa.visible || !pb.visible) continue;
                edges.push({ a: pa, b: pb, depth: (pa.depth + pb.depth) / 2, color: obj.lineColor ?? obj.color, faces: e.faces, brightness });
            }
        }
        if (opts.mode === "points") {
            for (const pr of proj) if (pr.visible) points.push({ pr, color: obj.color, brightness });
        }
    }

    const depths = [...faces.map((f) => f.depth), ...edges.map((e) => e.depth), ...points.map((p) => p.pr.depth)];
    let dMin = Infinity, dMax = -Infinity;
    for (const d of depths) {
        if (d < dMin) dMin = d;
        if (d > dMax) dMax = d;
    }
    const cue = (depth: number) => {
        if (!opts.depthCue || dMax - dMin < 1e-9) return 1;
        return 1 - opts.depthCue * (1 - (depth - dMin) / (dMax - dMin));
    };

    // Painter's algorithm: far (most negative camera z) first; ranks are spread over the z order range.
    type Pending = { depth: number; build: (z: number) => DrawItem[]; tie: number };
    const pending: Pending[] = [];
    const [zMin, zMax] = opts.zOrderRange ?? [-99, 99];

    if (wantFaces) {
        faces.forEach((f) => {
            if (!f.visible) return;
            pending.push({
                depth: f.depth,
                tie: 0,
                build: (z) => {
                    const longest = longestEdgeAngle(f.pts2);
                    return fillRects([f.pts2], resolution, longest, true, bleed).map((r) => ({ ...r, shade: f.shade * cue(f.depth), zOrder: z, color: f.color, kind: "face" as const }));
                },
            });
        });
    }
    if (wantLines) {
        for (const e of edges) {
            if (opts.hiddenLines !== false && e.faces.length > 0 && e.faces.every((fi) => !faces[fi]!.visible)) continue;
            // In solid+wire mode, draw edges right above their nearest visible face.
            const ownerDepth = e.faces.filter((fi) => faces[fi]!.visible).reduce((m, fi) => Math.max(m, faces[fi]!.depth), -Infinity);
            const depth = Number.isFinite(ownerDepth) && opts.mode === "solid+wire" ? ownerDepth : e.depth;
            pending.push({
                depth,
                tie: 1,
                build: (z) => {
                    const scale = opts.perspectiveLines === false ? 1 : (e.a.f + e.b.f) / 2;
                    const w = lineWidth * scale;
                    const r = segmentRect(e.a.p, e.b.p, w, w / 2, w / 2);
                    return r ? [{ ...r, shade: e.brightness * cue(e.depth), zOrder: z, color: e.color, kind: "line" as const }] : [];
                },
            });
        }
    }
    for (const p of points) {
        pending.push({
            depth: p.pr.depth,
            tie: 2,
            build: (z) => {
                const s = (opts.pointSize ?? 4) * (opts.perspectiveLines === false ? 1 : p.pr.f);
                return [{ cx: p.pr.p.x, cy: p.pr.p.y, w: s, h: s, angle: 0, shade: p.brightness * cue(p.pr.depth), zOrder: z, color: p.color, kind: "point" as const }];
            },
        });
    }
    pending.sort((a, b) => a.depth - b.depth || a.tie - b.tie);
    const items: DrawItem[] = [];
    const n = pending.length;
    pending.forEach((p, rank) => {
        const z = n <= 1 ? zMin : Math.round(zMin + ((zMax - zMin) * rank) / (n - 1));
        items.push(...p.build(z));
    });

    let bounds: RenderStats["bounds"] = null;
    for (const it of items) {
        const r = Math.hypot(it.w, it.h) / 2;
        if (!bounds) bounds = { x1: it.cx - r, y1: it.cy - r, x2: it.cx + r, y2: it.cy + r };
        else {
            bounds.x1 = Math.min(bounds.x1, it.cx - r);
            bounds.y1 = Math.min(bounds.y1, it.cy - r);
            bounds.x2 = Math.max(bounds.x2, it.cx + r);
            bounds.y2 = Math.max(bounds.y2, it.cy + r);
        }
    }
    return {
        items,
        stats: { faces: totalFaces, visibleFaces: faces.filter((f) => f.visible).length, edges: edges.length, items: items.length, bounds },
    };
}

function longestEdgeAngle(pts: Vec2[]): number {
    let best = 0, angle = 0;
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
        const l = Math.hypot(b.x - a.x, b.y - a.y);
        if (l > best) {
            best = l;
            angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
        }
    }
    return angle;
}
