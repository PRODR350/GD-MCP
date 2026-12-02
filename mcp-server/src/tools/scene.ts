// gd_scene: 2.5D scenes with hundreds of camera-locked depth slices, image -> primitive decoration, procedural 3D
// decoration and an offline renderer of what the game shows at runtime (editor screenshots cannot show parallax).
import { writeFile } from "node:fs/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import sharp from "sharp";
import { z } from "zod";
import { freeIds, placeSpecs, textResult, type Ctx } from "../context.js";
import { GENERATOR_KINDS, generate, type Piece3 } from "../gd/generators.js";
import { decodeText, parseHsv, type ObjectSpec } from "../gd/objects.js";
import { autoDepth, bandsFromDepth, ELLIPSE, paint, RECT, render, toRgba, TRIANGLE, type Img, type Kind, type Shape } from "../gd/paint.js";
import {
    decodeScenes,
    encodeScene,
    fogged,
    hsvForRgb,
    isStatic,
    kindOfId,
    parallax,
    placeForView,
    PRIMITIVE_IDS,
    rgbFromHsv,
    SCENE_DEFAULTS,
    seenAt,
    sliceOf,
    sliceOrder,
    sliceZ,
    type SceneConfig,
} from "../gd/scene.js";
import { encodePng } from "../png.js";
import { defineTool } from "./define.js";

const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const MARKER_ID = 914;
const MAX_PIECE = 240;
const KIND_NAMES: Record<string, Kind> = { ellipse: ELLIPSE, rect: RECT, triangle: TRIANGLE };

interface StoredScene extends SceneConfig {
    /** group carried by every object of the scene (clear / preview) */
    tag: number;
    /** paint channel name -> color channel id */
    channels: Record<string, number>;
    /** label -> group, to remove one picture or generator pass */
    labels: Record<string, number>;
}

type RGB = [number, number, number];

// ------------------------------------------------------------------ scene storage (hidden text object in the level)

async function findScenes(ctx: Ctx): Promise<Array<{ uid: number[]; cfg: StoredScene }>> {
    const res = await ctx.bridge.call<{ objects: Array<{ uid: number; props?: Record<string, string> }> }>("objects.get", { ids: [MARKER_ID], props: true, limit: 5000 });
    const texts = res.objects.filter((o) => o.props?.["31"]).map((o) => ({ uid: o.uid, text: decodeText(o.props!["31"]!) }));
    const out: Array<{ uid: number[]; cfg: StoredScene }> = [];
    for (const { cfg, uids } of decodeScenes(texts).values()) {
        const scene = cfg as StoredScene;
        scene.groups = await sliceGroups(ctx, scene);
        out.push({ uid: uids, cfg: scene });
    }
    return out;
}

/** Slice index -> group, read back from the scene's camera-locked Move triggers (their mod gives the depth). */
async function sliceGroups(ctx: Ctx, cfg: StoredScene): Promise<Record<string, number>> {
    const res = await ctx.bridge.call<{ objects: Array<{ props?: Record<string, string> }> }>("objects.get", { ids: [901], groups: [cfg.tag], props: true, limit: 20000 });
    const groups: Record<string, number> = {};
    for (const o of res.objects) {
        const g = Number(o.props?.["51"]);
        const f = Number(o.props?.["143"] ?? 0);
        if (g > 0 && f < 1) groups[sliceOf(cfg, 1 / (1 - f))] = g;
    }
    return groups;
}

async function loadScene(ctx: Ctx, name?: string): Promise<{ uid: number[]; cfg: StoredScene }> {
    const all = await findScenes(ctx);
    if (!all.length) throw new Error("no scene in this level: run gd_scene setup first");
    if (!name) {
        if (all.length > 1) throw new Error(`several scenes (${all.map((s) => s.cfg.name).join(", ")}): give 'scene'`);
        return all[0]!;
    }
    const hit = all.find((s) => s.cfg.name === name);
    if (!hit) throw new Error(`no scene "${name}" (have: ${all.map((s) => s.cfg.name).join(", ")})`);
    return hit;
}

async function saveScene(ctx: Ctx, cfg: StoredScene, oldUids: number[] = []): Promise<void> {
    // objects.edit may re-create objects, so the markers are replaced
    if (oldUids.length) await ctx.bridge.call("objects.delete", { uids: oldUids, undo: false });
    const specs: ObjectSpec[] = encodeScene(cfg).map((text, i) => ({ id: MARKER_ID, x: cfg.anchorX, y: cfg.anchorY - 3600 - 30 * i, text, hidden: true, editorLayer: cfg.editorLayer, groups: [cfg.tag] }));
    await placeSpecs(ctx, specs, { undo: false });
}

// ------------------------------------------------------------------ channels and slices

const quantAlpha = (a: number) => Math.min(1, Math.max(0.05, Math.round(a * 20) / 20));
const channelName = (alpha: number, blend: boolean) => `${blend ? "glow" : "a"}${Math.round(quantAlpha(alpha) * 100)}`;

async function ensureChannels(ctx: Ctx, cfg: StoredScene, names: Set<string>): Promise<void> {
    const missing = [...names].filter((n) => cfg.channels[n] === undefined);
    if (!missing.length) return;
    const ids = await freeIds(ctx, "color", missing.length, Object.values(cfg.channels));
    const colors = missing.map((n, i) => {
        cfg.channels[n] = ids[i]!;
        const blend = n.startsWith("glow");
        return { id: ids[i]!, r: 255, g: 0, b: 0, opacity: Number(n.replace(/\D+/g, "")) / 100, blending: blend };
    });
    await ctx.bridge.call("colors.set", { colors });
}

/** Creates the group + camera-locked Move trigger of every new slice. */
async function ensureSlices(ctx: Ctx, cfg: StoredScene, slices: Set<number>): Promise<number> {
    const missing = [...slices].filter((k) => cfg.groups[k] === undefined).sort((a, b) => a - b);
    if (!missing.length) return 0;
    const ids = await freeIds(ctx, "group", missing.length, [cfg.tag, ...Object.values(cfg.groups), ...Object.values(cfg.labels)]);
    const specs: ObjectSpec[] = missing.map((k, i) => {
        cfg.groups[k] = ids[i]!;
        const f = parallax(sliceZ(cfg, k));
        return {
            id: 901,
            x: cfg.anchorX,
            y: cfg.anchorY - 300 - 6 * (k % 500),
            editorLayer: cfg.editorLayer,
            groups: [cfg.tag],
            // 51 target, 10 duration, 141/142 lock to camera x/y, 143/144 mod x/y
            props: { "51": ids[i]!, "10": 9999, "141": 1, "142": cfg.lockY ? 1 : 0, "143": round4(f), "144": round4(cfg.lockY ? f : 0) },
        };
    });
    await placeSpecs(ctx, specs, { undo: false });
    return missing.length;
}

const round4 = (v: number) => Math.round(v * 10000) / 10000;

// ------------------------------------------------------------------ pieces -> objects

/** One primitive in DESIGN space: where it shows when the camera reaches `viewX`, with its on-screen size. */
interface DesignPiece {
    k: Kind;
    x: number;
    y: number;
    z: number;
    w: number;
    h: number;
    a: number;
    rgb: RGB;
    alpha: number;
    blend: boolean;
}

interface Placed {
    specs: ObjectSpec[];
    slices: Set<number>;
    channels: Set<string>;
}

function collect(cfg: StoredScene, pieces: DesignPiece[]): Placed {
    const slices = new Set<number>();
    const channels = new Set<string>();
    for (const p of pieces) {
        channels.add(channelName(p.alpha, p.blend));
        if (!isStatic(p.z)) slices.add(sliceOf(cfg, p.z));
    }
    return { specs: [], slices, channels };
}

/** Design pieces at a view position -> object specs (call after ensureChannels / ensureSlices). */
function toSpecs(cfg: StoredScene, pieces: DesignPiece[], viewX: number, label?: number): ObjectSpec[] {
    return pieces.map((p) => {
        const stat = isStatic(p.z);
        const k = stat ? -1 : sliceOf(cfg, p.z);
        const zq = stat ? 1 : sliceZ(cfg, k);
        const pos = stat ? { x: p.x, y: p.y } : placeForView(cfg, zq, p.x, p.y, viewX);
        const { zLayer, zOrder } = sliceOrder(cfg, zq, p.blend);
        const prim = PRIMITIVE_IDS[p.k];
        const groups = [cfg.tag];
        if (!stat) groups.push(cfg.groups[k]!);
        if (label !== undefined) groups.push(label);
        return {
            id: prim.id,
            x: round2(pos.x),
            y: round2(pos.y),
            rotation: round2(p.a),
            scaleX: Math.max(0.01, round3(p.w / prim.size)),
            scaleY: Math.max(0.01, round3(p.h / prim.size)),
            color1: cfg.channels[channelName(p.alpha, p.blend)]!,
            hsv1: hsvForRgb(p.rgb[0], p.rgb[1], p.rgb[2]),
            zLayer,
            zOrder,
            groups,
            editorLayer: cfg.editorLayer,
            dontFade: true,
            dontEnter: true,
        };
    });
}

const round2 = (v: number) => Math.round(v * 100) / 100;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** 3D world piece -> design piece seen from viewX = anchorX + lag (placement is then independent of the view). */
function fromWorld(cfg: StoredScene, p: Piece3, fog: boolean): DesignPiece {
    const zq = isStatic(p.z) ? 1 : sliceZ(cfg, sliceOf(cfg, p.z));
    const vx = cfg.anchorX + cfg.lag;
    return {
        k: p.k,
        x: vx + (p.x - vx) / zq,
        y: cfg.horizonY + (p.y - cfg.horizonY) / zq,
        z: zq,
        w: p.w / zq,
        h: p.h / zq,
        a: p.a,
        rgb: fog && !p.emissive ? fogged(cfg, p.rgb, zq) : p.rgb,
        alpha: p.alpha,
        blend: p.blend,
    };
}

async function placePieces(ctx: Ctx, cfg: StoredScene, uid: number[], pieces: DesignPiece[], viewX: number, labelName?: string) {
    let label: number | undefined;
    if (labelName) {
        label = cfg.labels[labelName];
        if (label === undefined) {
            label = (await freeIds(ctx, "group", 1, [cfg.tag, ...Object.values(cfg.groups), ...Object.values(cfg.labels)]))[0]!;
            cfg.labels[labelName] = label;
        }
    }
    const need = collect(cfg, pieces);
    await ensureChannels(ctx, cfg, need.channels);
    const newSlices = await ensureSlices(ctx, cfg, need.slices);
    const specs = toSpecs(cfg, pieces, viewX, label);
    const res = await placeSpecs(ctx, specs);
    await saveScene(ctx, cfg, uid);
    return { created: res.created, slicesUsed: need.slices.size, newSlices, totalSlices: Object.keys(cfg.groups).length, channels: [...need.channels].length, ...(labelName ? { label: labelName, labelGroup: label } : {}) };
}

// ------------------------------------------------------------------ images

async function loadImage(path: string, workWidth: number, crop?: { x: number; y: number; w: number; h: number }, extend = 0): Promise<{ img: Img; padLeft: number }> {
    let pipe = sharp(path).rotate();
    if (crop) {
        const meta = await sharp(path).metadata();
        const W = meta.width ?? 1;
        const H = meta.height ?? 1;
        const f = (v: number, size: number) => (v <= 1 ? Math.round(v * size) : Math.round(v));
        pipe = pipe.extract({ left: f(crop.x, W), top: f(crop.y, H), width: Math.max(1, f(crop.w, W)), height: Math.max(1, f(crop.h, H)) });
    }
    const inner = Math.max(8, Math.round(workWidth / (1 + 2 * extend)));
    let buf = await pipe.flatten({ background: "#000000" }).resize({ width: inner, fit: "inside" }).removeAlpha().png().toBuffer();
    // mirrored margins: the picture continues past its borders so far slices still cover the view after long camera travel
    const padLeft = Math.round(inner * extend);
    if (padLeft > 0) buf = await sharp(buf).extend({ left: padLeft, right: padLeft, extendWith: "mirror" }).png().toBuffer();
    const { data, info } = await sharp(buf).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const d = new Float32Array(info.width * info.height * 3);
    for (let i = 0; i < info.width * info.height; i++) for (let c = 0; c < 3; c++) d[i * 3 + c] = data[i * info.channels + c]! / 255;
    return { img: { w: info.width, h: info.height, d }, padLeft };
}

async function loadDepth(path: string, w: number, h: number, invert: boolean): Promise<Float32Array> {
    const { data } = await sharp(path).rotate().resize({ width: w, height: h, fit: "fill" }).greyscale().raw().toBuffer({ resolveWithObject: true });
    const out = new Float32Array(w * h);
    // white = near by default; depth is 0 near .. 1 far
    for (let i = 0; i < w * h; i++) out[i] = invert ? data[i]! / 255 : 1 - data[i]! / 255;
    return out;
}

/** Side-by-side RGB panels -> PNG. */
function strip(panels: Float32Array[], w: number, h: number, gap = 4): Buffer {
    const W = panels.length * w + (panels.length - 1) * gap;
    const rgb = new Float32Array(W * h * 3).fill(0.12);
    panels.forEach((p, n) => {
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) rgb[(y * W + n * (w + gap) + x) * 3 + c] = p[(y * w + x) * 3 + c]!;
    });
    return encodePng(W, h, toRgba(rgb));
}

function imageResult(png: Buffer, info: unknown): CallToolResult {
    return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }, { type: "text", text: JSON.stringify(info, null, 1) }] };
}

// ------------------------------------------------------------------ runtime preview

interface LevelObject {
    uid: number;
    id: number;
    x: number;
    y: number;
    rotation?: number;
    scaleX?: number;
    scaleY?: number;
    groups?: number[];
    zLayer?: number;
    zOrder?: number;
    color1?: number;
    props?: Record<string, string>;
}

async function renderRuntime(ctx: Ctx, cfg: StoredScene, cams: Array<{ x: number; y: number }>, viewW: number, viewH: number, ppu: number): Promise<{ frames: Float32Array[]; W: number; H: number; objects: number }> {
    const res = await ctx.bridge.call<{ objects: LevelObject[] }>("objects.get", { groups: [cfg.tag], props: true, limit: 200000 });
    const objs = res.objects.filter((o) => kindOfId(o.id) !== undefined);
    const sliceByGroup = new Map<number, number>();
    for (const [k, g] of Object.entries(cfg.groups)) sliceByGroup.set(g, Number(k));
    const chIds = [...new Set(objs.map((o) => o.color1 ?? 0)), 1000];
    const cols = await ctx.bridge.call<{ colors: Array<{ id: number; r: number; g: number; b: number; opacity: number; blending: boolean }> }>("colors.get", { ids: chIds });
    const chan = new Map(cols.colors.map((c) => [c.id, c]));
    const bgc = chan.get(1000);
    const background: RGB = bgc ? [bgc.r / 255, bgc.g / 255, bgc.b / 255] : [0.1, 0.1, 0.1];

    const items = objs.map((o, i) => {
        let z = 1;
        for (const g of o.groups ?? []) {
            const k = sliceByGroup.get(g);
            if (k !== undefined) z = sliceZ(cfg, k);
        }
        const ch = chan.get(o.color1 ?? 0);
        const base: RGB = ch ? [ch.r, ch.g, ch.b] : [255, 255, 255];
        const hsv = o.props?.["41"] === "1" && o.props?.["43"] ? parseHsv(o.props["43"]) : undefined;
        const rgb = hsv ? rgbFromHsv(base, { h: hsv.h ?? 0, s: hsv.s ?? 1, v: hsv.v ?? 1, sAdd: hsv.sAdd, vAdd: hsv.vAdd }) : base;
        const blend = ch?.blending ?? false;
        // GD draws a zLayer's additive objects under its normal ones
        const sortKey = [o.zLayer ?? 0, blend ? 0 : 1, o.zOrder ?? 0, i];
        return { o, z, rgb, alpha: ch?.opacity ?? 1, blend, sortKey };
    });
    items.sort((p, q) => {
        for (let n = 0; n < 4; n++) if (p.sortKey[n] !== q.sortKey[n]) return p.sortKey[n]! - q.sortKey[n]!;
        return 0;
    });
    const W = Math.round(viewW * ppu);
    const H = Math.round(viewH * ppu);
    const frames = cams.map((cam) => {
        const shapes: Shape[] = items.map(({ o, z, rgb, alpha, blend }) => {
            const s = isStatic(z) ? { x: o.x, y: o.y } : seenAt(cfg, z, o.x, o.y, cam.x, cam.y - cfg.anchorY);
            const prim = PRIMITIVE_IDS[kindOfId(o.id)!];
            return {
                k: kindOfId(o.id)!,
                x: (s.x - (cam.x - viewW / 2)) * ppu,
                y: (cam.y + viewH / 2 - s.y) * ppu,
                w: (o.scaleX ?? 1) * prim.size * ppu,
                h: (o.scaleY ?? 1) * prim.size * ppu,
                a: o.rotation ?? 0,
                c: [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255],
                alpha,
                blend,
                band: 0,
            };
        });
        return render(shapes, W, H, background);
    });
    return { frames, W, H, objects: items.length };
}

// ------------------------------------------------------------------ tool

const rgbSchema = z.union([z.string().regex(/^#?[0-9a-fA-F]{6}$/), z.tuple([z.number(), z.number(), z.number()])]);
const parseRgb = (c: z.infer<typeof rgbSchema>): RGB => {
    if (Array.isArray(c)) return c as RGB;
    const h = c.replace("#", "");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};

export function registerSceneTools(server: McpServer, ctx: Ctx): void {
    defineTool(
        server,
        "gd_scene",
        {
            title: "2.5D scenes: depth slices, image to deco, 3D generators",
            description:
                "Builds parallax/3D decoration on hundreds of depth slices (default 512). Each slice = one group moved by a Move trigger " +
                "locked to the camera (mod = 1 - 1/z), so depth z shows at 1/z speed: z 1 = gameplay plane, 2 = half speed, 20 = almost " +
                "static sky, 0.5 = foreground in front of the player. Colors are exact RGB (HSV on pure-red channels, one channel per opacity). " +
                "Actions: setup {scene, anchorX (camera x where the slices start following; the player must pass it, keep it >= 300 after " +
                "the level start or any start position), anchorY (camera center y there), zNear, zFar, slices, lockY, horizonY, fog, fogDensity, lag} | " +
                "info | image {path, x, y (center of the picture at viewX), width, viewX, shapes, bands, depth auto|flat|<depth map path>, " +
                "zRange, z (flat), kinds, glow, crop, workWidth, dryRun, previewPath} — paints any picture (file path, e.g. an image the user " +
                "sent) with primitives, far parts on far slices so it moves in 3D | add {objects:[{shape, x, y, z, w, h, rotation, color, alpha, " +
                "glow, emissive}], space world|screen, viewX} | generate {kinds:[hills, ground, forest, ruins, ferns, mushrooms, vines, rays, mist, " +
                "fireflies], from, to (camera x range), zMin, zMax, density, rows, groundY, size, palette, seed} | preview {cameraX (one or " +
                "several), cameraY, width, height, scale, path} renders what the game shows at runtime | clear {label} removes one labelled " +
                "pass, or the whole scene. Every build action takes 'label' so it can be removed alone.",
            inputSchema: {
                action: z.enum(["setup", "info", "image", "add", "generate", "preview", "clear"]),
                scene: z.string().optional().describe("scene name (needed when the level has several)"),
                label: z.string().optional().describe("name this build pass (clear {label} removes it)"),
                // setup
                anchorX: z.number().optional(),
                anchorY: z.number().optional(),
                zNear: z.number().min(0.05).max(0.99).optional(),
                zFar: z.number().min(1.5).max(1000).optional(),
                slices: z.number().int().min(16).max(1800).optional(),
                lockY: z.boolean().optional(),
                horizonY: z.number().optional(),
                fog: rgbSchema.optional(),
                fogDensity: z.number().min(0).max(5).optional(),
                lag: z.number().optional().describe("how far the camera trails the player at viewX (platformer camera dead zone)"),
                editorLayer: z.number().int().min(0).optional(),
                force: z.boolean().optional(),
                // image
                path: z.string().optional(),
                x: z.number().optional(),
                y: z.number().optional(),
                width: z.number().positive().optional(),
                height: z.number().positive().optional(),
                viewX: z.number().optional().describe("camera center x when the picture must look exactly like the source (default: its center)"),
                shapes: z.number().int().min(10).max(20000).optional(),
                bands: z.number().int().min(1).max(32).optional(),
                depth: z.string().optional().describe("auto (estimated), flat, or the path of a depth map (white = near)"),
                invertDepth: z.boolean().optional(),
                zRange: z.tuple([z.number(), z.number()]).optional().describe("[near, far] depth of the picture's nearest and farthest bands"),
                z: z.number().optional().describe("depth of a flat picture (default 1 = no parallax)"),
                kinds: z.array(z.string()).optional().describe("image: ellipse|rect|triangle; generate: generator names"),
                glow: z.number().min(0).max(0.5).optional(),
                alphas: z.array(z.number().min(0.05).max(1)).optional(),
                crop: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).strict().optional().describe("source crop, pixels or 0..1 fractions"),
                workWidth: z.number().int().min(32).max(640).optional(),
                extend: z.number().min(0).max(2).optional().describe("image: mirrored margin on each side, as a share of the width (covers longer camera travel)"),
                iterations: z.number().int().min(10).max(1000).optional(),
                backdrop: z.boolean().optional().describe("image: fill the picture rect with its average color on the farthest band (default true)"),
                dryRun: z.boolean().optional(),
                previewPath: z.string().optional(),
                seed: z.number().int().optional(),
                // add
                objects: z
                    .array(
                        z
                            .object({
                                shape: z.enum(["ellipse", "rect", "triangle"]),
                                x: z.number(),
                                y: z.number(),
                                z: z.number().positive(),
                                w: z.number().positive(),
                                h: z.number().positive(),
                                rotation: z.number().optional(),
                                color: rgbSchema,
                                alpha: z.number().min(0.05).max(1).optional(),
                                glow: z.boolean().optional(),
                                emissive: z.boolean().optional(),
                            })
                            .strict(),
                    )
                    .optional(),
                space: z.enum(["world", "screen"]).optional().describe("world: true 3D (size and offset / z); screen: x,y,w,h as seen at viewX"),
                // generate
                from: z.number().optional(),
                to: z.number().optional(),
                zMin: z.number().positive().optional(),
                zMax: z.number().positive().optional(),
                density: z.number().positive().optional(),
                rows: z.number().int().min(1).max(64).optional(),
                groundY: z.number().optional(),
                size: z.number().positive().optional(),
                palette: z.record(rgbSchema).optional().describe("dark, mid, light, accent, glow, stone, moss, sky"),
                applyFog: z.boolean().optional(),
                // preview
                cameraX: z.union([z.number(), z.array(z.number())]).optional(),
                cameraY: z.number().optional(),
                scale: z.number().min(0.25).max(4).optional().describe("preview pixels per GD unit (default 1)"),
            },
            annotations: WRITE,
        },
        async (args) => {
            switch (args.action) {
                case "setup": {
                    const all = await findScenes(ctx);
                    const name = args.scene ?? "scene";
                    const old = all.find((s) => s.cfg.name === name);
                    if (old) {
                        const cfg = old.cfg;
                        const structural = (["anchorX", "zNear", "zFar", "slices", "lockY"] as const).filter((k) => args[k] !== undefined && args[k] !== cfg[k]);
                        if (structural.length && Object.keys(cfg.groups).length && !args.force)
                            throw new Error(`scene "${name}" already has ${Object.keys(cfg.groups).length} slices; changing ${structural.join(", ")} would misplace them (clear first, or force)`);
                        Object.assign(cfg, pick(args, ["anchorX", "anchorY", "zNear", "zFar", "slices", "lockY", "horizonY", "fogDensity", "lag", "editorLayer"]));
                        if (args.fog) cfg.fog = parseRgb(args.fog);
                        await saveScene(ctx, cfg, old.uid);
                        return textResult({ updated: name, config: summary(cfg) });
                    }
                    if (args.anchorX === undefined) throw new Error("setup needs anchorX");
                    const anchorY = args.anchorY ?? 165;
                    const tag = (await freeIds(ctx, "group", 1))[0]!;
                    const cfg: StoredScene = {
                        ...SCENE_DEFAULTS,
                        name,
                        anchorX: args.anchorX,
                        anchorY,
                        horizonY: args.horizonY ?? anchorY,
                        ...pick(args, ["zNear", "zFar", "slices", "lockY", "fogDensity", "lag", "editorLayer"]),
                        fog: args.fog ? parseRgb(args.fog) : SCENE_DEFAULTS.fog,
                        groups: {},
                        tag,
                        channels: {},
                        labels: {},
                    };
                    await saveScene(ctx, cfg);
                    return textResult({ created: name, config: summary(cfg) });
                }
                case "info": {
                    const all = await findScenes(ctx);
                    const list = args.scene ? all.filter((s) => s.cfg.name === args.scene) : all;
                    const out = [];
                    for (const { cfg } of list) {
                        const n = await ctx.bridge.call<{ objects: unknown[]; total?: number }>("objects.get", { groups: [cfg.tag], limit: 1 });
                        out.push({ ...summary(cfg), objects: n.total ?? n.objects.length });
                    }
                    return textResult(out.length ? out : "no scene in this level");
                }
                case "image": {
                    if (!args.path) throw new Error("image needs 'path'");
                    const dry = args.dryRun ?? false;
                    const scene = dry ? await loadScene(ctx, args.scene).catch(() => undefined) : await loadScene(ctx, args.scene);
                    const cfg: StoredScene = scene?.cfg ?? { ...SCENE_DEFAULTS, name: "dry", anchorX: 0, anchorY: 165, horizonY: 165, groups: {}, tag: 0, channels: {}, labels: {} };
                    const ext = args.extend ?? 0;
                    const { img, padLeft } = await loadImage(args.path, Math.round((args.workWidth ?? 256) * (1 + 2 * ext)), args.crop, ext);
                    const width = args.width ?? 600;
                    const u = width / (img.w - 2 * padLeft);
                    const cx = args.x ?? cfg.anchorX + 600;
                    const cy = args.y ?? cfg.anchorY;
                    const viewX = args.viewX ?? cx;
                    const depthMode = args.depth ?? "auto";
                    const B = depthMode === "flat" ? 1 : Math.max(1, args.bands ?? 6);
                    let depth: Float32Array;
                    if (depthMode === "flat") depth = new Float32Array(img.w * img.h);
                    else if (depthMode === "auto") depth = autoDepth(img).depth;
                    else depth = await loadDepth(depthMode, img.w, img.h, args.invertDepth ?? false);
                    if (depthMode === "auto" && args.invertDepth) depth = depth.map((v) => 1 - v);
                    const bands = bandsFromDepth(depth, B);
                    const t0 = Date.now();
                    const painted = paint(img, {
                        shapes: args.shapes ?? 2500,
                        bands,
                        bandCount: B,
                        kinds: args.kinds?.map((k) => {
                            const v = KIND_NAMES[k];
                            if (v === undefined) throw new Error(`unknown shape kind ${k} (ellipse, rect, triangle)`);
                            return v;
                        }),
                        alphas: args.alphas,
                        glow: args.glow,
                        maxSize: MAX_PIECE / u,
                        seed: args.seed ?? 1,
                        iterations: args.iterations,
                    });
                    const [zn, zf] = args.zRange ?? [1.15, Math.min(cfg.zFar, 10)];
                    const bandZ = (b: number) => {
                        if (B === 1) return args.z ?? 1;
                        const t = b / (B - 1);
                        return 1 / (1 / zf + (1 / zn - 1 / zf) * t);
                    };
                    const bandAt = (s: Shape) => {
                        if (s.band >= 0) return s.band;
                        const px = Math.min(img.w - 1, Math.max(0, Math.floor(s.x)));
                        const py = Math.min(img.h - 1, Math.max(0, Math.floor(s.y)));
                        return bands[py * img.w + px]!;
                    };
                    const left = cx - width / 2 - padLeft * u;
                    const top = cy + (img.h * u) / 2;
                    const pieces: DesignPiece[] = [];
                    if (args.backdrop ?? true) {
                        const tile = MAX_PIECE * 0.9;
                        const nx = Math.ceil((img.w * u) / tile);
                        const ny = Math.ceil((img.h * u) / tile);
                        const bg: RGB = [painted.background[0] * 255, painted.background[1] * 255, painted.background[2] * 255];
                        for (let j = 0; j < ny; j++)
                            for (let i = 0; i < nx; i++)
                                pieces.push({ k: RECT, x: left + ((i + 0.5) * img.w * u) / nx, y: top - ((j + 0.5) * img.h * u) / ny, z: bandZ(0), w: (img.w * u) / nx + 2, h: (img.h * u) / ny + 2, a: 0, rgb: bg, alpha: 1, blend: false });
                    }
                    for (const s of painted.shapes) {
                        pieces.push({ k: s.k, x: left + s.x * u, y: top - s.y * u, z: bandZ(bandAt(s)), w: s.w * u, h: s.h * u, a: s.a, rgb: [s.c[0] * 255, s.c[1] * 255, s.c[2] * 255], alpha: quantAlpha(s.alpha), blend: s.blend });
                    }
                    // preview: source | painted | camera 1/2 screen left | 1/2 screen right
                    const shift = (dxWorld: number) => (band: number) => [-dxWorld / (bandZ(band) * u), 0] as [number, number];
                    const remapped = painted.shapes.map((s) => ({ ...s, band: bandAt(s) }));
                    const frames = [img.d, painted.canvas, render(remapped, img.w, img.h, painted.background, shift(-300)), render(remapped, img.w, img.h, painted.background, shift(300))];
                    const png = strip(frames, img.w, img.h);
                    if (args.previewPath) await writeFile(args.previewPath, png);
                    const info: Record<string, unknown> = {
                        shapes: painted.shapes.length,
                        rms: round3(painted.rms),
                        paintMs: Date.now() - t0,
                        picture: { left: round2(left), top: round2(top), width: round2(img.w * u), height: round2(img.h * u), viewX, extend: ext },
                        bands: Array.from({ length: B }, (_, b) => round3(bandZ(b))),
                        preview: "source | painted | camera 300 left | camera 300 right",
                    };
                    if (dry || !scene) return imageResult(png, { ...info, dryRun: true });
                    info.placed = await placePieces(ctx, cfg, scene.uid, pieces, viewX, args.label);
                    return imageResult(png, info);
                }
                case "add": {
                    if (!args.objects?.length) throw new Error("add needs 'objects'");
                    const { uid, cfg } = await loadScene(ctx, args.scene);
                    const space = args.space ?? "world";
                    const viewX = args.viewX ?? cfg.anchorX + cfg.lag;
                    const pieces = args.objects.map((o) => {
                        const p: Piece3 = { k: KIND_NAMES[o.shape]!, x: o.x, y: o.y, z: o.z, w: o.w, h: o.h, a: o.rotation ?? 0, rgb: parseRgb(o.color), alpha: o.alpha ?? 1, blend: o.glow ?? false, emissive: o.emissive };
                        if (space === "world") return fromWorld(cfg, p, args.applyFog ?? true);
                        return { ...p, rgb: p.rgb } as DesignPiece;
                    });
                    return textResult(await placePieces(ctx, cfg, uid, pieces, space === "world" ? cfg.anchorX + cfg.lag : viewX, args.label));
                }
                case "generate": {
                    const { uid, cfg } = await loadScene(ctx, args.scene);
                    if (args.from === undefined || args.to === undefined) throw new Error("generate needs from/to (camera x range)");
                    const kinds = (args.kinds?.length ? args.kinds : ["hills", "ground", "forest", "ferns", "mushrooms", "rays", "mist", "fireflies"]) as string[];
                    const palette = args.palette ? Object.fromEntries(Object.entries(args.palette).map(([k, v]) => [k, parseRgb(v)])) : undefined;
                    const counts: Record<string, number> = {};
                    const pieces: DesignPiece[] = [];
                    for (const kind of kinds) {
                        if (!(GENERATOR_KINDS as readonly string[]).includes(kind)) throw new Error(`unknown generator ${kind} (${GENERATOR_KINDS.join(", ")})`);
                        const out = generate(kind as (typeof GENERATOR_KINDS)[number], {
                            from: args.from,
                            to: args.to,
                            zMin: args.zMin ?? 1.6,
                            zMax: args.zMax ?? Math.min(cfg.zFar, 12),
                            density: args.density,
                            rows: args.rows,
                            seed: args.seed,
                            palette,
                            groundY: args.groundY ?? 0,
                            size: args.size,
                        });
                        counts[kind] = out.length;
                        for (const p of out) pieces.push(fromWorld(cfg, p, args.applyFog ?? true));
                    }
                    if (args.dryRun) return textResult({ dryRun: true, pieces: pieces.length, byKind: counts, slices: collect(cfg, pieces).slices.size });
                    return textResult({ byKind: counts, ...(await placePieces(ctx, cfg, uid, pieces, cfg.anchorX + cfg.lag, args.label)) });
                }
                case "preview": {
                    const { cfg } = await loadScene(ctx, args.scene);
                    const xs = args.cameraX === undefined ? [cfg.anchorX + 300] : Array.isArray(args.cameraX) ? args.cameraX : [args.cameraX];
                    const cams = xs.map((x) => ({ x, y: args.cameraY ?? cfg.anchorY }));
                    const viewW = args.width ?? 600;
                    const viewH = args.height ?? 340;
                    const ppu = args.scale ?? 1;
                    const { frames, W, H, objects } = await renderRuntime(ctx, cfg, cams, viewW, viewH, ppu);
                    // frames stacked vertically
                    const rgb = new Float32Array(W * H * frames.length * 3);
                    frames.forEach((f, n) => rgb.set(f, n * W * H * 3));
                    const png = encodePng(W, H * frames.length, toRgba(rgb));
                    if (args.path) await writeFile(args.path, png);
                    return imageResult(png, { objects, cameras: cams, view: { width: viewW, height: viewH }, note: "runtime parallax positions; shaders, pulses and the player are not drawn" });
                }
                case "clear": {
                    const { uid, cfg } = await loadScene(ctx, args.scene);
                    if (args.label) {
                        const g = cfg.labels[args.label];
                        if (g === undefined) throw new Error(`no label "${args.label}" (have: ${Object.keys(cfg.labels).join(", ") || "none"})`);
                        const res = await ctx.bridge.call("objects.delete", { groups: [g] });
                        delete cfg.labels[args.label];
                        await saveScene(ctx, cfg, uid);
                        return textResult({ label: args.label, result: res });
                    }
                    const res = await ctx.bridge.call("objects.delete", { groups: [cfg.tag] });
                    return textResult({ scene: cfg.name, removed: res, note: "objects, slice triggers and the scene marker are gone; color channels are kept" });
                }
            }
        },
    );
}

function pick<T extends object, K extends keyof T>(obj: T, keys: readonly K[]): Partial<Pick<T, K>> {
    const out: Partial<Pick<T, K>> = {};
    for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
    return out;
}

function summary(cfg: StoredScene) {
    return {
        name: cfg.name,
        anchor: [cfg.anchorX, cfg.anchorY],
        depth: [cfg.zNear, cfg.zFar],
        slices: cfg.slices,
        slicesUsed: Object.keys(cfg.groups).length,
        lockY: cfg.lockY,
        horizonY: cfg.horizonY,
        fog: cfg.fog,
        lag: cfg.lag,
        tagGroup: cfg.tag,
        channels: cfg.channels,
        labels: cfg.labels,
        layers: { background: [cfg.bgLayer, cfg.bgGlowLayer], foreground: [cfg.fgLayer, cfg.fgGlowLayer], editor: cfg.editorLayer },
    };
}

