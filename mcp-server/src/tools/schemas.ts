import { z } from "zod";

export const scalarSchema = z.union([z.string(), z.number(), z.boolean()]);
export const colorRef = z.union([z.number().int(), z.string()]).describe("Color channel 1-999 or BG, G1, G2, LINE, 3DL, OBJ, P1, P2, LBG, MG, MG2, BLACK, WHITE");

export const hsvSchema = z
    .object({
        h: z.number().min(-180).max(180).optional().describe("hue shift in degrees"),
        s: z.number().optional().describe("saturation multiplier 0-2 (or -1..1 when sAdd)"),
        v: z.number().optional().describe("brightness multiplier 0-2 (or -1..1 when vAdd)"),
        sAdd: z.boolean().optional(),
        vAdd: z.boolean().optional(),
    })
    .strict();

/** "$name" group symbols get a free id on first use and keep it for the session. */
export const groupRef = z.union([z.number().int().min(1).max(9999), z.string().regex(/^\$[A-Za-z_][\w.-]*$/)]);
export const groupsSchema = z.array(groupRef).max(10).describe("group ids or $symbols (e.g. ['$door', 12])");

export const objectSpecShape = {
    id: z.number().int().positive().optional().describe("object id (see gd_reference topic objects)"),
    object: z.string().optional().describe("object name instead of id, e.g. 'Move Trigger'"),
    x: z.number().optional().describe("center x in GD units (30 = 1 block, cell centers at 15 + 30*n)"),
    y: z.number().optional().describe("center y in GD units (ground row center = 15)"),
    rotation: z.number().optional().describe("degrees, clockwise positive"),
    scale: z.number().optional(),
    scaleX: z.number().optional(),
    scaleY: z.number().optional(),
    flipX: z.boolean().optional(),
    flipY: z.boolean().optional(),
    warpX: z.number().optional().describe("X warp/skew angle (key 132)"),
    warpY: z.number().optional().describe("Y warp/skew angle (key 131)"),
    groups: groupsSchema.optional(),
    parentGroups: groupsSchema.optional(),
    groupParent: z.boolean().optional(),
    linkedGroup: groupRef.optional(),
    color1: colorRef.optional().describe("main/base color channel"),
    color2: colorRef.optional().describe("secondary/detail color channel"),
    hsv1: hsvSchema.optional(),
    hsv2: hsvSchema.optional(),
    zLayer: z.union([z.number().int(), z.string()]).optional().describe("B5,B4,B3,B2,B1,Default,T1,T2,T3,T4"),
    zOrder: z.number().int().optional(),
    editorLayer: z.number().int().min(0).optional(),
    editorLayer2: z.number().int().min(0).optional(),
    text: z.string().optional().describe("text of a Text object (id 914)"),
    dontFade: z.boolean().optional(),
    dontEnter: z.boolean().optional(),
    noGlow: z.boolean().optional(),
    highDetail: z.boolean().optional(),
    noTouch: z.boolean().optional(),
    hidden: z.boolean().optional(),
    passable: z.boolean().optional(),
    noEffects: z.boolean().optional(),
    noParticles: z.boolean().optional(),
    touchTriggered: z.boolean().optional(),
    spawnTriggered: z.boolean().optional(),
    multiTriggered: z.boolean().optional(),
    fields: z
        .record(z.union([scalarSchema, z.array(z.union([z.number(), z.string()]))]))
        .optional()
        .describe("named fields of this object type, e.g. {target_group: '$door', move_x: 60, duration: 1, easing: 'EaseInOut'} (gd_reference topic fields). Values may be symbols: $group, @item, %color, &block"),
    props: z.record(z.union([scalarSchema, z.null()])).optional().describe("raw object-string keys {\"51\": 5}"),
};

export const objectSpecSchema = z.object(objectSpecShape).strict();

export const filterShape = {
    uids: z.array(z.number().int()).optional().describe("exact object uids"),
    selected: z.boolean().optional().describe("the current editor selection"),
    ids: z.array(z.number().int()).optional().describe("object ids"),
    groups: z.array(groupRef).optional().describe("objects in any of these groups (ids or known $symbols)"),
    colors: z.array(z.number().int()).optional().describe("objects using any of these color channels"),
    types: z.array(z.number().int()).optional().describe("GameObjectType values"),
    rect: z
        .union([
            z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).strict(),
            z.object({ x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() }).strict(),
        ])
        .optional()
        .describe("world rectangle (x,y = bottom-left)"),
    editorLayer: z.number().int().optional(),
    triggers: z.boolean().optional().describe("true = only triggers, false = no triggers"),
};

export type FilterArgs = { [K in keyof typeof filterShape]?: z.infer<(typeof filterShape)[K]> };

export function pickFilter(args: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(filterShape)) if (args[key] !== undefined) out[key] = args[key];
    return out;
}

export const point2 = z.tuple([z.number(), z.number()]);
export const point3 = z.tuple([z.number(), z.number(), z.number()]);
