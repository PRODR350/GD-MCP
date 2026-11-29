// Generative tools: 2D drawing, 3D scenes (static or animated), trigger systems.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { freeIds, placeSpecs, resolveAll, spriteSize, summarizeUids, textResult, type Ctx } from "../context.js";
import {
    arcPoints,
    bezierPoints,
    catmullRomPoints,
    ellipsePoints,
    fillRects,
    placeCopies,
    rectPoints,
    rectToSpec,
    regularPolygonPoints,
    roundedRectPoints,
    samplePath,
    signedArea,
    spiralPoints,
    starPoints,
    strokeRects,
    wavePoints,
    type Rect,
    type SpriteStyle,
    type Vec2,
} from "../gd/geometry.js";
import { buildProps, serializeProps, type HSV, type ObjectSpec } from "../gd/objects.js";
import { frameAnimation, spawnLoop, stepCount } from "../gd/systems.js";
import {
    box,
    cone,
    cylinder,
    helix,
    icosphere,
    isometricCamera,
    lathe,
    octahedron,
    path3d,
    plane,
    prism,
    pyramid,
    renderScene,
    sphere,
    tetrahedron,
    torus,
    valueNoise,
    vec3,
    type Camera,
    type Mesh,
    type SceneObject,
} from "../gd/three.js";
import { defineTool } from "./define.js";
import { colorRef, groupRef, groupsSchema, hsvSchema, objectSpecShape, point2, point3 } from "./schemas.js";

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const P = (p: [number, number]): Vec2 => ({ x: p[0], y: p[1] });

const styleShape = {
    objectId: z.number().int().positive().optional().describe("sprite used to paint (default 211 = solid colorable square)"),
    color: colorRef.optional().describe("color channel (sets color1 and color2)"),
    hsv: hsvSchema.optional(),
    zLayer: z.union([z.number().int(), z.string()]).optional(),
    zOrder: z.number().int().optional(),
    groups: groupsSchema.optional(),
    editorLayer: z.number().int().min(0).optional(),
    extra: z.object(objectSpecShape).partial().strict().optional().describe("any other object properties applied to every piece (e.g. {dontFade:true, noGlow:true})"),
};

const paintShape = {
    ...styleShape,
    fill: z.boolean().optional().describe("fill the shape (default for closed shapes)"),
    stroke: z.number().positive().optional().describe("outline thickness in GD units (default 4 for open shapes)"),
    resolution: z.number().min(0.25).max(60).optional().describe("fill strip height in GD units (default 2; smaller = smoother edges, more objects)"),
    gradient: z
        .object({ from: z.number().min(0).max(2), to: z.number().min(0).max(2), angle: z.number().optional().describe("direction, degrees CCW (default 90 = bottom->top)") })
        .strict()
        .optional()
        .describe("brightness gradient (HSV value multiplier)"),
    cap: z.enum(["butt", "square"]).optional(),
    segments: z.number().int().min(2).max(2048).optional(),
};

const pts = z.array(point2);
const shapeSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("line"), from: point2, to: point2, ...paintShape }).strict(),
    z.object({ type: z.literal("polyline"), points: pts.min(2), closed: z.boolean().optional(), smooth: z.boolean().optional(), ...paintShape }).strict(),
    z.object({ type: z.literal("polygon"), points: pts.min(3), holes: z.array(pts).optional(), smooth: z.boolean().optional(), ...paintShape }).strict(),
    z.object({ type: z.literal("rect"), x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive(), rotation: z.number().optional(), radius: z.number().optional(), ...paintShape }).strict(),
    z.object({ type: z.literal("circle"), x: z.number(), y: z.number(), r: z.number().positive(), sprite: z.boolean().optional().describe("one scaled circle sprite (id 3621) instead of strips"), ...paintShape }).strict(),
    z.object({ type: z.literal("ellipse"), x: z.number(), y: z.number(), rx: z.number().positive(), ry: z.number().positive(), rotation: z.number().optional(), ...paintShape }).strict(),
    z.object({ type: z.literal("ring"), x: z.number(), y: z.number(), r1: z.number().positive(), r2: z.number().positive(), ...paintShape }).strict(),
    z.object({ type: z.literal("arc"), x: z.number(), y: z.number(), r: z.number().positive(), start: z.number(), end: z.number(), pie: z.boolean().optional(), ...paintShape }).strict(),
    z.object({ type: z.literal("regular_polygon"), x: z.number(), y: z.number(), r: z.number().positive(), sides: z.number().int().min(3), rotation: z.number().optional(), ...paintShape }).strict(),
    z.object({ type: z.literal("star"), x: z.number(), y: z.number(), outer: z.number().positive(), inner: z.number().positive(), points: z.number().int().min(2), rotation: z.number().optional(), ...paintShape }).strict(),
    z.object({ type: z.literal("bezier"), points: pts.min(2).describe("control points"), ...paintShape }).strict(),
    z.object({ type: z.literal("spiral"), x: z.number(), y: z.number(), r0: z.number(), r1: z.number(), turns: z.number().positive(), start: z.number().optional(), ...paintShape }).strict(),
    z.object({ type: z.literal("wave"), x: z.number(), y: z.number(), length: z.number().positive(), amplitude: z.number(), wavelength: z.number().positive(), phase: z.number().optional(), rotation: z.number().optional(), ...paintShape }).strict(),
    z
        .object({
            type: z.literal("repeat"),
            object: z.object(objectSpecShape).partial().strict().describe("the object to copy (id/object required; x/y ignored)"),
            path: pts.optional().describe("copies along this polyline"),
            closed: z.boolean().optional(),
            circle: z.object({ x: z.number(), y: z.number(), r: z.number(), start: z.number().optional() }).strict().optional(),
            grid: z.object({ x: z.number(), y: z.number(), cols: z.number().int().min(1), rows: z.number().int().min(1), dx: z.number(), dy: z.number() }).strict().optional(),
            count: z.number().int().min(1).max(5000).optional(),
            spacing: z.number().positive().optional(),
            align: z.boolean().optional().describe("rotate copies along the path tangent"),
            ...styleShape,
        })
        .strict(),
]);

type Shape = z.infer<typeof shapeSchema>;
type StyleArgs = { [K in keyof typeof styleShape]?: z.infer<(typeof styleShape)[K]> };

function mergeStyle(defaults: StyleArgs, shape: StyleArgs): StyleArgs {
    const out: StyleArgs = { ...defaults };
    for (const [k, v] of Object.entries(shape)) if (v !== undefined && k in styleShape) (out as Record<string, unknown>)[k] = v;
    if (defaults.groups || shape.groups) out.groups = [...new Set([...(defaults.groups ?? []), ...(shape.groups ?? [])])];
    return out;
}

async function spriteStyle(ctx: Ctx, s: StyleArgs, objectId: number, gradient?: { from: number; to: number }): Promise<SpriteStyle> {
    const size = await spriteSize(ctx, objectId);
    return {
        objectId,
        spriteW: size.w,
        spriteH: size.h,
        ...(s.color !== undefined ? { color1: s.color, color2: s.color } : {}),
        ...(s.hsv ? { hsv: s.hsv as HSV } : {}),
        ...(gradient ? { gradient } : {}),
        ...(s.zLayer !== undefined ? { zLayer: s.zLayer } : {}),
        ...(s.zOrder !== undefined ? { zOrder: s.zOrder } : {}),
        ...(s.groups?.length ? { groups: s.groups as number[] } : {}),
        ...(s.editorLayer !== undefined ? { editorLayer: s.editorLayer } : {}),
        ...(s.extra ? { extra: s.extra as Partial<ObjectSpec> } : {}),
    };
}

const CLOSED = new Set(["polygon", "rect", "circle", "ellipse", "ring", "regular_polygon", "star"]);

async function shapeSpecs(ctx: Ctx, shape: Shape, defaults: StyleArgs): Promise<ObjectSpec[]> {
    const style = mergeStyle(defaults, shape);
    if (shape.type === "repeat") {
        let placements: Array<Vec2 & { angle?: number }> = [];
        if (shape.grid) {
            const g = shape.grid;
            for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) placements.push({ x: g.x + c * g.dx, y: g.y + r * g.dy });
        } else if (shape.circle) {
            const c = shape.circle;
            const n = shape.count ?? Math.max(3, Math.round((2 * Math.PI * c.r) / (shape.spacing ?? 30)));
            for (let i = 0; i < n; i++) {
                const a = (c.start ?? 0) + (360 * i) / n;
                placements.push({ x: c.x + c.r * Math.cos((a * Math.PI) / 180), y: c.y + c.r * Math.sin((a * Math.PI) / 180), angle: a - 90 });
            }
        } else if (shape.path) {
            placements = samplePath(shape.path.map(P), { count: shape.count, spacing: shape.spacing, closed: shape.closed });
        } else throw new Error("repeat needs path, circle or grid");
        const template: ObjectSpec = { ...(style.extra as Partial<ObjectSpec>), ...(shape.object as ObjectSpec) };
        if (style.color !== undefined) template.color1 = template.color2 = style.color;
        if (style.hsv) template.hsv1 = template.hsv2 = style.hsv as HSV;
        if (style.zLayer !== undefined) template.zLayer = style.zLayer;
        if (style.zOrder !== undefined) template.zOrder = style.zOrder;
        if (style.editorLayer !== undefined) template.editorLayer = style.editorLayer;
        if (style.groups?.length) template.groups = [...new Set([...((template.groups as number[]) ?? []), ...(style.groups as number[])])];
        return placeCopies(template, placements, shape.align ?? false);
    }

    const fill = shape.fill ?? (shape.stroke === undefined && (CLOSED.has(shape.type) || (shape.type === "arc" && !!shape.pie)));
    const strokeW = shape.stroke ?? (fill ? undefined : 4);
    const res = shape.resolution ?? 2;
    const gAngle = shape.gradient?.angle ?? 90;
    const gradient = shape.gradient ? { from: shape.gradient.from, to: shape.gradient.to } : undefined;

    if (shape.type === "circle" && shape.sprite && fill) {
        const s = await spriteStyle(ctx, style, 3621);
        return [rectToSpec({ cx: shape.x, cy: shape.y, w: 2 * shape.r, h: 2 * shape.r, angle: 0 }, s)];
    }

    let outline: Vec2[] = [];
    let holes: Vec2[][] = [];
    let closed = true;
    switch (shape.type) {
        case "line":
            outline = [P(shape.from), P(shape.to)];
            closed = false;
            break;
        case "polyline":
            outline = shape.smooth ? catmullRomPoints(shape.points.map(P), !!shape.closed, shape.segments ?? 8) : shape.points.map(P);
            closed = !!shape.closed;
            break;
        case "polygon":
            outline = shape.smooth ? catmullRomPoints(shape.points.map(P), true, shape.segments ?? 8) : shape.points.map(P);
            holes = (shape.holes ?? []).map((h) => h.map(P));
            break;
        case "rect":
            if (fill && !shape.radius) {
                const s = await spriteStyle(ctx, style, style.objectId ?? 211, gradient);
                if (!gradient) return [rectToSpec({ cx: shape.x, cy: shape.y, w: shape.w, h: shape.h, angle: shape.rotation ?? 0 }, s)];
            }
            outline = shape.radius ? roundedRectPoints(shape.x, shape.y, shape.w, shape.h, shape.radius, shape.rotation ?? 0) : rectPoints(shape.x, shape.y, shape.w, shape.h, shape.rotation ?? 0);
            break;
        case "circle":
            outline = ellipsePoints(shape.x, shape.y, shape.r, shape.r, shape.segments);
            break;
        case "ellipse":
            outline = ellipsePoints(shape.x, shape.y, shape.rx, shape.ry, shape.segments, shape.rotation ?? 0);
            break;
        case "ring": {
            const [ri, ro] = shape.r1 < shape.r2 ? [shape.r1, shape.r2] : [shape.r2, shape.r1];
            outline = ellipsePoints(shape.x, shape.y, ro, ro, shape.segments);
            holes = [ellipsePoints(shape.x, shape.y, ri, ri, shape.segments)];
            break;
        }
        case "arc":
            outline = arcPoints(shape.x, shape.y, shape.r, shape.start, shape.end, shape.segments);
            if (shape.pie) outline.unshift({ x: shape.x, y: shape.y });
            closed = !!shape.pie;
            break;
        case "regular_polygon":
            outline = regularPolygonPoints(shape.x, shape.y, shape.r, shape.sides, 90 + (shape.rotation ?? 0));
            break;
        case "star":
            outline = starPoints(shape.x, shape.y, shape.outer, shape.inner, shape.points, 90 + (shape.rotation ?? 0));
            break;
        case "bezier":
            outline = bezierPoints(shape.points.map(P), shape.segments);
            closed = false;
            break;
        case "spiral":
            outline = spiralPoints(shape.x, shape.y, shape.r0, shape.r1, shape.turns, shape.start ?? 0, shape.segments);
            closed = false;
            break;
        case "wave":
            outline = wavePoints(shape.x, shape.y, shape.length, shape.amplitude, shape.wavelength, shape.phase ?? 0, shape.rotation ?? 0, shape.segments);
            closed = false;
            break;
    }

    const rects: Rect[] = [];
    if (fill) {
        if (!closed) throw new Error(`${shape.type} is open and cannot be filled (use stroke)`);
        if (signedArea(outline) === 0) throw new Error(`${shape.type} has no area`);
        rects.push(...fillRects([outline, ...holes], res, gAngle - 90, true, 0.1));
    }
    if (strokeW) {
        rects.push(...strokeRects(outline, strokeW, closed, shape.cap ?? "butt"));
        for (const h of holes) rects.push(...strokeRects(h, strokeW, true));
    }
    const s = await spriteStyle(ctx, style, style.objectId ?? 211, gradient);
    return rects.map((r) => rectToSpec(r, s));
}

// ---------------------------------------------------------------- 3D

const object3dSchema = z
    .object({
        shape: z.enum(["box", "cube", "sphere", "icosphere", "cylinder", "cone", "torus", "pyramid", "prism", "tetrahedron", "octahedron", "plane", "terrain", "helix", "lathe", "path", "mesh"]),
        size: z.union([z.number(), point3]).optional().describe("box [w,h,d] / cube edge (GD units)"),
        radius: z.number().optional(),
        height: z.number().optional(),
        majorRadius: z.number().optional().describe("torus ring radius"),
        tubeRadius: z.number().optional().describe("torus tube radius"),
        width: z.number().optional().describe("plane/terrain width (x)"),
        depth: z.number().optional().describe("plane/terrain depth (z)"),
        segments: z.number().int().min(3).max(256).optional(),
        rings: z.number().int().min(2).max(128).optional().describe("sphere latitude rings / torus tube segments"),
        subdivisions: z.number().int().min(0).max(4).optional(),
        sides: z.number().int().min(3).max(64).optional(),
        turns: z.number().optional(),
        amplitude: z.number().optional().describe("terrain height"),
        frequency: z.number().optional().describe("terrain noise frequency (per GD unit, default 0.01)"),
        seed: z.number().int().optional(),
        profile: z.array(point2).optional().describe("lathe profile [[radius, y], ...] bottom to top"),
        points: z.array(point3).optional().describe("path points"),
        closed: z.boolean().optional(),
        vertices: z.array(point3).optional(),
        faces: z.array(z.array(z.number().int().min(0))).optional().describe("mesh faces, counter-clockwise seen from outside"),
        edges: z.array(z.tuple([z.number().int(), z.number().int()])).optional(),
        position: point3.optional(),
        rotation: point3.optional().describe("degrees around x, y, z"),
        scale: z.union([z.number(), point3]).optional(),
        spin: point3.optional().describe("animation: degrees added over one loop"),
        color: colorRef.optional(),
        lineColor: colorRef.optional(),
        faceColors: z.array(colorRef).optional(),
        brightness: z.number().min(0).max(2).optional(),
        doubleSided: z.boolean().optional(),
    })
    .strict();

type Object3D = z.infer<typeof object3dSchema>;
const V = (p: [number, number, number]) => vec3(p[0], p[1], p[2]);

function buildMesh(o: Object3D): Mesh {
    const segs = o.segments;
    switch (o.shape) {
        case "box":
        case "cube": {
            const s = o.size ?? 60;
            return typeof s === "number" ? box(s, s, s) : box(s[0], s[1], s[2]);
        }
        case "sphere":
            return sphere(o.radius ?? 60, o.rings ?? 12, segs ?? 24);
        case "icosphere":
            return icosphere(o.radius ?? 60, o.subdivisions ?? 1);
        case "cylinder":
            return cylinder(o.radius ?? 40, o.height ?? 90, segs ?? 24);
        case "cone":
            return cone(o.radius ?? 40, o.height ?? 90, segs ?? 24);
        case "torus":
            return torus(o.majorRadius ?? 60, o.tubeRadius ?? 20, segs ?? 24, o.rings ?? 12);
        case "pyramid":
            return pyramid(typeof o.size === "number" ? o.size : 60, o.height ?? 60, o.sides ?? 4);
        case "prism":
            return prism(o.sides ?? 6, o.radius ?? 40, o.height ?? 60);
        case "tetrahedron":
            return tetrahedron(o.radius ?? 60);
        case "octahedron":
            return octahedron(o.radius ?? 60);
        case "plane":
            return plane(o.width ?? 120, o.depth ?? 120, segs ?? 1, segs ?? 1);
        case "terrain": {
            const noise = valueNoise(o.seed ?? 1);
            const f = o.frequency ?? 0.01, amp = o.amplitude ?? 40;
            return plane(o.width ?? 600, o.depth ?? 600, segs ?? 16, segs ?? 16, (x, z) => noise(x * f, z * f) * amp);
        }
        case "helix":
            return helix(o.radius ?? 40, o.height ?? 120, o.turns ?? 3, segs);
        case "lathe":
            if (!o.profile || o.profile.length < 2) throw new Error("lathe needs a profile of at least 2 [radius, y] points");
            return lathe(o.profile, segs ?? 24, true);
        case "path":
            if (!o.points || o.points.length < 2) throw new Error("path needs at least 2 points");
            return path3d(o.points.map(V), !!o.closed);
        case "mesh":
            if (!o.vertices) throw new Error("mesh needs vertices");
            return { vertices: o.vertices.map(V), faces: o.faces ?? [], ...(o.edges ? { edges: o.edges } : {}) };
    }
}

/** Free group ids; dry runs without the game get provisional ids (9000+). */
async function groupIds(ctx: Ctx, count: number, exclude: number[], dryRun?: boolean): Promise<number[]> {
    try {
        return await freeIds(ctx, "group", count, exclude);
    } catch (err) {
        if (!dryRun) throw err;
        return Array.from({ length: count }, (_, i) => 9000 + i);
    }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function registerBuildTools(server: McpServer, ctx: Ctx): void {
    defineTool(
        server,
        "gd_draw",
        {
            title: "Draw precise 2D shapes",
            description:
                "Draws exact vector shapes with scaled/rotated objects: line, polyline (smooth=Catmull-Rom), polygon (+holes), rect " +
                "(+rounded radius), circle, ellipse, ring, arc (pie), regular_polygon, star, bezier, spiral, wave, and 'repeat' " +
                "(copies of any object along a path/circle/grid, optionally aligned). Fill uses strips of 'resolution' height; strokes " +
                "join exactly at the miter. Coordinates in GD units (1 block = 30), angles CCW in degrees for shapes. " +
                "Style per shape or as defaults: color channel, hsv, brightness gradient, zLayer, zOrder, groups ($symbols ok), editorLayer, objectId.",
            inputSchema: {
                shapes: z.array(shapeSchema).min(1),
                ...styleShape,
                maxObjects: z.number().int().positive().optional().describe("safety limit (default 20000)"),
                select: z.boolean().optional(),
                dryRun: z.boolean().optional(),
            },
            annotations: WRITE,
        },
        async (args) => {
            const { value, allocated } = await resolveAll(ctx, { shapes: args.shapes, groups: args.groups, extra: args.extra, color: args.color }, args.dryRun);
            const defaults: StyleArgs = { ...args, groups: value.groups, extra: value.extra, color: value.color };
            const specs: ObjectSpec[] = [];
            const perShape: number[] = [];
            for (const shape of value.shapes as Shape[]) {
                const s = await shapeSpecs(ctx, shape, defaults);
                perShape.push(s.length);
                specs.push(...s);
            }
            const max = args.maxObjects ?? 20000;
            if (specs.length > max) throw new Error(`${specs.length} objects exceed maxObjects=${max}; raise 'resolution' or maxObjects`);
            if (args.dryRun) return textResult({ dryRun: true, count: specs.length, perShape, symbols: allocated, objectString: specs.map((s) => serializeProps(buildProps(s))).join(";").slice(0, 20000) });
            const res = await placeSpecs(ctx, specs, { select: args.select });
            return textResult({ created: res.created, perShape, uids: summarizeUids(res.uids), ...(Object.keys(allocated).length ? { symbols: allocated } : {}) });
        },
    );

    defineTool(
        server,
        "gd_build_3d",
        {
            title: "Render a 3D scene into the level",
            description:
                "Builds real 3D art from GD objects: meshes (box, sphere, icosphere, cylinder, cone, torus, pyramid, prism, tetrahedron, " +
                "octahedron, plane, terrain, helix, lathe, path, custom mesh) with position/rotation/scale in 3D units (= GD units at the " +
                "target plane), a camera (perspective with distance, orthographic or isometric; yaw/pitch/roll; screen x/y = where the " +
                "target appears in the level), back-face culling, painter's depth sorting into z order, flat Lambert shading as HSV brightness " +
                "(one color channel per object looks shaded), depth cue, hidden-line removal. Modes: solid, wireframe, solid+wire, points. " +
                "animate: renders N frames (object 'spin' and/or camera yaw orbit) into separate groups and wires a looping flip-book with " +
                "Toggle+Spawn triggers starting when the player crosses triggerX.",
            inputSchema: {
                objects: z.array(object3dSchema).min(1),
                camera: z
                    .object({
                        x: z.number().describe("level x where the target appears"),
                        y: z.number().describe("level y where the target appears"),
                        projection: z.enum(["perspective", "orthographic", "isometric"]).optional(),
                        yaw: z.number().optional(),
                        pitch: z.number().optional(),
                        roll: z.number().optional(),
                        distance: z.number().positive().optional().describe("perspective camera distance (default 600)"),
                        zoom: z.number().positive().optional(),
                        target: point3.optional(),
                    })
                    .strict(),
                mode: z.enum(["solid", "wireframe", "solid+wire", "points"]).optional(),
                light: point3.optional().describe("direction towards the light (default upper-left-front)"),
                ambient: z.number().min(0).max(2).optional(),
                diffuse: z.number().min(0).max(2).optional(),
                depthCue: z.number().min(0).max(1).optional(),
                resolution: z.number().min(0.25).max(30).optional().describe("face strip height (default 2)"),
                bleed: z.number().min(0).max(3).optional().describe("overlap between face strips to hide seams (default 0.35)"),
                lineWidth: z.number().positive().optional(),
                perspectiveLines: z.boolean().optional(),
                hiddenLines: z.boolean().optional(),
                pointSize: z.number().positive().optional(),
                pointObjectId: z.number().int().optional().describe("sprite for points mode (default 211)"),
                zOrderRange: z.tuple([z.number().int(), z.number().int()]).optional(),
                ...styleShape,
                animate: z
                    .object({
                        frames: z.number().int().min(2).max(120),
                        loopTime: z.number().positive().describe("seconds for one full loop"),
                        cameraYaw: z.number().optional().describe("degrees the camera orbits per loop"),
                        loop: z.boolean().optional(),
                        triggerX: z.number().optional(),
                        triggerY: z.number().optional(),
                        startMode: z.enum(["position", "spawn", "touch"]).optional(),
                        startGroup: groupRef.optional(),
                        frameEditorLayers: z.boolean().optional().describe("put frame k on editor layer base+k (default true)"),
                    })
                    .strict()
                    .optional(),
                maxObjects: z.number().int().positive().optional().describe("safety limit (default 30000)"),
                dryRun: z.boolean().optional(),
            },
            annotations: WRITE,
        },
        async (args) => {
            const { value, allocated } = await resolveAll(
                ctx,
                { objects: args.objects, groups: args.groups, extra: args.extra, color: args.color, startGroup: args.animate?.startGroup },
                args.dryRun,
            );
            const style: StyleArgs = { ...args, groups: value.groups, extra: value.extra, color: value.color };
            const objects3d = value.objects as Object3D[];
            const meshes = objects3d.map(buildMesh);
            const cam0: Camera =
                args.camera.projection === "isometric"
                    ? { ...isometricCamera({ x: args.camera.x, y: args.camera.y }, args.camera.zoom ?? 1), ...(args.camera.yaw !== undefined ? { yaw: args.camera.yaw } : {}), ...(args.camera.pitch !== undefined ? { pitch: args.camera.pitch } : {}), ...(args.camera.target ? { target: V(args.camera.target) } : {}) }
                    : {
                          projection: args.camera.projection ?? "perspective",
                          screen: { x: args.camera.x, y: args.camera.y },
                          yaw: args.camera.yaw ?? 30,
                          pitch: args.camera.pitch ?? 20,
                          roll: args.camera.roll ?? 0,
                          distance: args.camera.distance ?? 600,
                          zoom: args.camera.zoom ?? 1,
                          ...(args.camera.target ? { target: V(args.camera.target) } : {}),
                      };
            const faceStyle = await spriteStyle(ctx, style, style.objectId ?? 211);
            const pointStyle = await spriteStyle(ctx, style, args.pointObjectId ?? style.objectId ?? 211);
            const frames = args.animate?.frames ?? 1;

            const renderFrame = (k: number) => {
                const t = k / frames;
                const scene: SceneObject[] = objects3d.map((o, i) => ({
                    mesh: meshes[i]!,
                    transform: {
                        position: o.position ? V(o.position) : undefined,
                        rotation: vec3((o.rotation?.[0] ?? 0) + (o.spin?.[0] ?? 0) * t, (o.rotation?.[1] ?? 0) + (o.spin?.[1] ?? 0) * t, (o.rotation?.[2] ?? 0) + (o.spin?.[2] ?? 0) * t),
                        scale: typeof o.scale === "number" ? o.scale : o.scale ? V(o.scale) : undefined,
                    },
                    color: o.color ?? style.color,
                    lineColor: o.lineColor ?? o.color ?? style.color,
                    faceColors: o.faceColors,
                    brightness: o.brightness,
                    doubleSided: o.doubleSided ?? (o.shape === "plane" || o.shape === "terrain"),
                }));
                const camera = { ...cam0, yaw: (cam0.yaw ?? 0) + (args.animate?.cameraYaw ?? 0) * t };
                return renderScene(scene, {
                    mode: args.mode ?? "solid",
                    camera,
                    light: args.light ? V(args.light) : undefined,
                    ambient: args.ambient,
                    diffuse: args.diffuse,
                    depthCue: args.depthCue,
                    resolution: args.resolution,
                    bleed: args.bleed,
                    lineWidth: args.lineWidth,
                    perspectiveLines: args.perspectiveLines,
                    hiddenLines: args.hiddenLines,
                    pointSize: args.pointSize,
                    zOrderRange: args.zOrderRange,
                });
            };

            // Groups: one per frame, one per animation step, one loop group.
            const anim = args.animate;
            const loop = anim?.loop ?? true;
            let frameGroups: number[] = [], stepGroups: number[] = [], loopGroup = 0;
            if (anim) {
                const need = frames + stepCount(frames, loop) + 1;
                const ids = await groupIds(ctx, need, ctx.symbols.used("group"), args.dryRun);
                frameGroups = ids.slice(0, frames);
                stepGroups = ids.slice(frames, frames + stepCount(frames, loop));
                loopGroup = ids[ids.length - 1]!;
            }

            const specs: ObjectSpec[] = [];
            const stats = [];
            let bounds: { x1: number; y1: number; x2: number; y2: number } | null = null;
            for (let k = 0; k < frames; k++) {
                const { items, stats: st } = renderFrame(k);
                stats.push(st);
                if (st.bounds) bounds = bounds ? { x1: Math.min(bounds.x1, st.bounds.x1), y1: Math.min(bounds.y1, st.bounds.y1), x2: Math.max(bounds.x2, st.bounds.x2), y2: Math.max(bounds.y2, st.bounds.y2) } : st.bounds;
                const layer = anim && anim.frameEditorLayers !== false ? (style.editorLayer ?? 0) + k : style.editorLayer;
                for (const it of items) {
                    const base = it.kind === "point" ? pointStyle : faceStyle;
                    const s: SpriteStyle = {
                        ...base,
                        ...(it.color !== undefined ? { color1: it.color, color2: it.color } : {}),
                        ...(anim ? { groups: [...(base.groups ?? []), frameGroups[k]!] } : {}),
                        ...(layer !== undefined ? { editorLayer: layer } : {}),
                    };
                    specs.push(rectToSpec(it, s));
                }
            }
            if (anim) {
                const b = bounds ?? { x1: args.camera.x, y1: args.camera.y, x2: args.camera.x, y2: args.camera.y };
                specs.push(
                    ...frameAnimation({
                        frameGroups,
                        stepGroups,
                        loopGroup,
                        frameTime: anim.loopTime / frames,
                        loop,
                        x: anim.triggerX ?? Math.floor((b.x1 - 150) / 30) * 30 + 15,
                        y: anim.triggerY ?? Math.ceil((b.y2 + 60) / 30) * 30 + 15,
                        startMode: anim.startMode,
                        startGroup: value.startGroup as number | undefined,
                    }),
                );
            }
            const max = args.maxObjects ?? 30000;
            if (specs.length > max) throw new Error(`${specs.length} objects exceed maxObjects=${max}; raise 'resolution', lower segments/frames, or raise maxObjects`);
            const summary = {
                objects: specs.length,
                frames,
                perFrame: stats.map((s) => s.items),
                faces: stats[0]?.faces,
                visibleFaces: stats[0]?.visibleFaces,
                bounds: bounds && { x1: round2(bounds.x1), y1: round2(bounds.y1), x2: round2(bounds.x2), y2: round2(bounds.y2) },
                ...(anim ? { frameGroups, loopGroup, stepGroups: stepGroups.length } : {}),
                ...(Object.keys(allocated).length ? { symbols: allocated } : {}),
            };
            if (args.dryRun) return textResult({ dryRun: true, ...summary });
            const res = await placeSpecs(ctx, specs);
            return textResult({ created: res.created, ...summary, uids: summarizeUids(res.uids) });
        },
    );

    defineTool(
        server,
        "gd_trigger_system",
        {
            title: "Generate trigger systems",
            description:
                "frame_animation: flip-book over existing frame groups (Toggle + Spawn triggers; frame 0 visible first, each frame shown " +
                "frameTime seconds, optional loop). spawn_loop: spawns a group every 'period' seconds forever. Both start when the player " +
                "crosses x (startMode position), on touch, or when startGroup is spawned. Extra groups are allocated automatically.",
            inputSchema: {
                system: z.enum(["frame_animation", "spawn_loop"]),
                frameGroups: z.array(groupRef).optional(),
                frameTime: z.number().positive().optional(),
                loop: z.boolean().optional(),
                target: groupRef.optional(),
                period: z.number().positive().optional(),
                x: z.number(),
                y: z.number(),
                startMode: z.enum(["position", "spawn", "touch"]).optional(),
                startGroup: groupRef.optional(),
                dryRun: z.boolean().optional(),
            },
            annotations: WRITE,
        },
        async (args) => {
            const { value, allocated } = await resolveAll(ctx, { frameGroups: args.frameGroups, target: args.target, startGroup: args.startGroup }, args.dryRun);
            if (args.startMode === "spawn" && value.startGroup === undefined) throw new Error("startMode spawn needs startGroup");
            let specs: ObjectSpec[];
            let extra: Record<string, unknown>;
            if (args.system === "frame_animation") {
                const frames = (value.frameGroups ?? []) as number[];
                if (frames.length < 2) throw new Error("frameGroups needs at least 2 groups");
                const loop = args.loop ?? true;
                const ids = await groupIds(ctx, stepCount(frames.length, loop) + 1, [...ctx.symbols.used("group"), ...frames], args.dryRun);
                const stepGroups = ids.slice(0, -1), loopGroup = ids[ids.length - 1]!;
                specs = frameAnimation({ frameGroups: frames, stepGroups, loopGroup, frameTime: args.frameTime ?? 0.1, loop, x: args.x, y: args.y, startMode: args.startMode, startGroup: value.startGroup as number | undefined });
                extra = { loopGroup, stepGroups };
            } else {
                if (value.target === undefined) throw new Error("spawn_loop needs target");
                const [loopGroup] = await groupIds(ctx, 1, [...ctx.symbols.used("group"), value.target as number], args.dryRun);
                specs = spawnLoop({ target: value.target as number, loopGroup: loopGroup!, period: args.period ?? 1, x: args.x, y: args.y, startMode: args.startMode, startGroup: value.startGroup as number | undefined });
                extra = { loopGroup };
            }
            if (args.dryRun) return textResult({ dryRun: true, count: specs.length, ...extra, objectString: specs.map((s) => serializeProps(buildProps(s))).join(";") });
            const res = await placeSpecs(ctx, specs);
            return textResult({ created: res.created, ...extra, uids: summarizeUids(res.uids), ...(Object.keys(allocated).length ? { symbols: allocated } : {}) });
        },
    );
}
