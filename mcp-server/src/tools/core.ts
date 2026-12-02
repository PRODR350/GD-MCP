// Core tools: connection, reference data, objects CRUD, level/colors/camera/screenshot, level strings, raw RPC.
import { readFile, writeFile } from "node:fs/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { placeObjectStrings, resolveAll, summarizeUids, textResult, type Ctx } from "../context.js";
import {
    colorChannel,
    enumValue,
    gdData,
    keyInfo,
    objectInfo,
    resolveObjectId,
    searchObjects,
} from "../gd/data.js";
import { decodeLevelString, headerToSettings, parseColorString, parseHeader, splitLevelString } from "../gd/levelstring.js";
import {
    addGroupsToObjectString,
    buildProps,
    commonProps,
    enumForKey,
    offsetObjectString,
    parseObjectString,
    serializeProps,
    type ObjectSpec,
} from "../gd/objects.js";
import { resolveSymbols, SymbolTable } from "../gd/placeholders.js";
import { encodePng } from "../png.js";
import { defineTool } from "./define.js";
import { filterShape, groupsSchema, objectSpecSchema, pickFilter, colorRef, objectSpecShape } from "./schemas.js";

const RO = { readOnlyHint: true, openWorldHint: false } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: false } as const;

function filterParams(ctx: Ctx, args: Record<string, unknown>): Record<string, unknown> {
    return resolveSymbols(pickFilter(args), ctx.symbols);
}

function hasFilter(f: Record<string, unknown>): boolean {
    return Object.keys(f).length > 0;
}

/** Friendly partial spec -> objects.edit "set" map (values are strings, null removes the key). */
function editSet(spec: Partial<ObjectSpec>, id: number | undefined): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const [k, v] of commonProps(spec as ObjectSpec, id)) out[k] = v;
    delete out["1"];
    return out;
}

export function registerCoreTools(server: McpServer, ctx: Ctx): void {
    const call = <T = unknown>(method: string, params: Record<string, unknown> = {}) => ctx.bridge.call<T>(method, params);

    // ---------------------------------------------------------------- status / reference
    defineTool(
        server,
        "gd_status",
        {
            title: "Geometry Dash connection status",
            description:
                "Checks that Geometry Dash is running with the GD MCP Bridge mod, and reports game/Geode versions, the current scene " +
                "(menu/editor/playing), the open level, object count and the bridge's RPC methods. Call this first.",
            inputSchema: {},
            annotations: RO,
        },
        async () => {
            const health = ctx.bridge.health ? await ctx.bridge.health() : { name: "?", protocol: 0 };
            if (!health) {
                return textResult({
                    connected: false,
                    hint:
                        "Geometry Dash is not reachable. Start the game (with Geode) and enable the 'GD MCP Bridge' mod. " +
                        "Default address http://127.0.0.1:47821 (env GD_MCP_HOST / GD_MCP_PORT / GD_MCP_TOKEN).",
                });
            }
            const [ping, status] = await Promise.all([call("ping"), call("status")]);
            return textResult({ connected: true, bridge: health, ...(ping as object), status, symbols: Object.fromEntries(ctx.symbols.entries()) });
        },
    );

    defineTool(
        server,
        "gd_reference",
        {
            title: "Geometry Dash reference data",
            description:
                "Offline GD 2.2 reference (1045 objects, 545 object-string keys, per-trigger field names, enums, color channels, units). " +
                "topic=objects: search objects by words/category (block, slope, hazard, deco, trigger, collectible, portal, orb, pad, special, text, startpos). " +
                "topic=object: everything about one id/name incl. named fields + defaults (+ live size/type from the game if connected). " +
                "topic=fields: named fields of a trigger/object type (what gd_add_objects 'fields' accepts). " +
                "topic=keys: search raw object-string keys. topic=enums: enum values (easing, zLayer, speed, gamemode, pulseMode...). " +
                "topic=colors: special color channels. topic=units: grid, speeds (units/s), conventions. topic=header: level header keys. " +
                "topic=catalog: live list of every object id/sprite in the running game.",
            inputSchema: {
                topic: z.enum(["objects", "object", "fields", "keys", "enums", "colors", "units", "header", "catalog"]),
                query: z.string().optional().describe("search words, object name, key number or enum name"),
                id: z.number().int().optional(),
                category: z.string().optional(),
                limit: z.number().int().min(1).max(500).optional(),
            },
            annotations: RO,
        },
        async ({ topic, query, id, category, limit }) => {
            const d = gdData();
            switch (topic) {
                case "objects": {
                    const res = searchObjects(query ?? "", category, limit ?? 60);
                    return textResult({
                        count: res.length,
                        objects: res.map((o) => ({ id: o.id, name: o.name, category: o.category, ...(o.notes ? { notes: o.notes } : {}), ...(o.placeOffset ? { placeOffset: o.placeOffset } : {}) })),
                    });
                }
                case "object":
                case "fields": {
                    const oid = id ?? resolveObjectId(query ?? "");
                    const info = objectInfo(oid);
                    const fields = Object.entries(d.objectFields[String(oid)] ?? {}).map(([key, name]) => {
                        const k = keyInfo(key);
                        const en = enumForKey(key);
                        return {
                            field: name,
                            key,
                            type: k?.type,
                            ...(k?.desc ? { desc: k.desc } : {}),
                            ...(en ? { enum: d.enums[en]?.values } : {}),
                            ...(k?.note ? { note: k.note } : {}),
                        };
                    });
                    if (topic === "fields") return textResult({ id: oid, name: info?.name, fields });
                    let live: unknown = undefined;
                    try {
                        live = await call("object.info", { id: oid });
                    } catch {
                        live = "game not connected";
                    }
                    return textResult({ ...(info ?? { id: oid, name: "unknown in reference data" }), fields, live });
                }
                case "keys": {
                    const q = (query ?? "").toLowerCase();
                    const out = Object.entries(d.keys)
                        .filter(([k, v]) => !q || k === q || `${v.name} ${v.desc ?? ""} ${v.note ?? ""}`.toLowerCase().includes(q))
                        .slice(0, limit ?? 80)
                        .map(([k, v]) => ({ key: k, ...v }));
                    return textResult({ count: out.length, keys: out });
                }
                case "enums": {
                    if (!query) return textResult({ enums: Object.keys(d.enums) });
                    const e = d.enums[query] ?? Object.entries(d.enums).find(([n]) => n.toLowerCase() === query.toLowerCase())?.[1];
                    if (!e) throw new Error(`unknown enum ${query}. Known: ${Object.keys(d.enums).join(", ")}`);
                    return textResult(e);
                }
                case "colors":
                    return textResult({ specialChannels: d.colorChannels, userChannels: "1-999", colorStringKeys: d.colorStringKeys });
                case "units":
                    return textResult({ units: d.units, speeds: d.speeds });
                case "header":
                    return textResult(d.levelHeaderKeys);
                case "catalog":
                    return textResult(await call("catalog.list", query ? { search: query } : {}));
            }
        },
    );

    // ---------------------------------------------------------------- objects
    defineTool(
        server,
        "gd_add_objects",
        {
            title: "Add objects to the open level",
            description:
                "Places objects in the level open in the editor (one undo step per 4000 objects). Each object: id or object name, x/y " +
                "(center, GD units: 1 block = 30, cell centers at 15+30n, ground row y=15), rotation (clockwise deg), scaleX/scaleY, " +
                "groups, color1/color2 channels, hsv1/hsv2, zLayer (B5..T4), zOrder, editorLayer, flags, named 'fields' for triggers " +
                "(gd_reference topic fields) and raw 'props'. Triggers get the game's default keys automatically. " +
                "Symbols: write '$name' for a group, '@name' item/counter, '%name' color channel, '&name' collision block — a free id " +
                "is allocated on first use and reused for the whole session, so you can wire systems by name. " +
                "objectString accepts raw GD object strings ('1,1,2,15,3,15;...').",
            inputSchema: {
                objects: z.array(objectSpecSchema).optional(),
                objectString: z.string().optional(),
                offset: z.object({ x: z.number(), y: z.number() }).strict().optional().describe("added to every position"),
                groups: groupsSchema.optional().describe("extra groups added to every object"),
                select: z.boolean().optional(),
                defaults: z.boolean().optional().describe("start from the game's default keys for each id (default true)"),
                dryRun: z.boolean().optional().describe("return the object string without placing it"),
            },
            annotations: WRITE,
        },
        async (args) => {
            const { value, allocated } = await resolveAll(ctx, { objects: args.objects ?? [], groups: args.groups ?? [] }, args.dryRun);
            const specs = value.objects as ObjectSpec[];
            const extraGroups = value.groups as number[];
            const dx = args.offset?.x ?? 0, dy = args.offset?.y ?? 0;
            let strings = specs.map((s) => serializeProps(buildProps({ ...s, x: (s.x ?? 0) + dx, y: (s.y ?? 0) + dy }, { defaults: args.defaults })));
            if (args.objectString) strings.push(...parseObjectString(offsetObjectString(args.objectString, dx, dy)).map(serializeProps));
            if (extraGroups.length) strings = strings.map((s) => addGroupsToObjectString(s, extraGroups));
            if (!strings.length) throw new Error("nothing to add: give 'objects' or 'objectString'");
            if (args.dryRun) return textResult({ dryRun: true, count: strings.length, symbols: allocated, objectString: strings.join(";") });
            const res = await placeObjectStrings(ctx, strings, { select: args.select });
            return textResult({ created: res.created, uids: summarizeUids(res.uids), ...(Object.keys(allocated).length ? { symbols: allocated } : {}) });
        },
    );

    defineTool(
        server,
        "gd_get_objects",
        {
            title: "Query objects",
            description:
                "Reads objects of the open level. Filters (combined with AND): uids | selected | ids, groups, colors, types, rect, " +
                "editorLayer, triggers. No filter = every object. Returns uid, id, x, y, rotation, scaleX/Y, flips, groups, z layer/order, " +
                "colors, type; props=true adds every object-string key. stats=true returns only counts per id, groups used and bounds.",
            inputSchema: {
                ...filterShape,
                props: z.boolean().optional(),
                stats: z.boolean().optional(),
                limit: z.number().int().min(0).max(20000).optional(),
                offset: z.number().int().min(0).optional(),
            },
            annotations: RO,
        },
        async (args) => {
            const filter = filterParams(ctx, args);
            if (args.stats) return textResult(await call("objects.stats", filter));
            return textResult(await call("objects.get", { ...filter, props: args.props ?? false, limit: args.limit ?? 500, offset: args.offset ?? 0 }));
        },
    );

    const editShape = {
        set: z.object(objectSpecShape).partial().strict().optional().describe("properties to set (same names as gd_add_objects; 'id' only helps resolve named fields)"),
        remove: z.array(z.string()).optional().describe("raw keys to remove"),
        setGroups: groupsSchema.optional(),
        addGroups: groupsSchema.optional(),
        removeGroups: groupsSchema.optional(),
    };

    defineTool(
        server,
        "gd_edit_objects",
        {
            title: "Edit objects",
            description:
                "Changes properties of existing objects (any key, including trigger fields, colors, HSV, z layer/order, groups). " +
                "Target with a filter (uids, selected, ids, groups, rect...) or give per-object 'edits'. Objects are re-created, so " +
                "the result maps old uid -> new uid. To move/rotate/scale geometrically prefer gd_transform_objects.",
            inputSchema: {
                ...filterShape,
                ...editShape,
                edits: z
                    .array(z.object({ uid: z.number().int(), ...editShape }).strict())
                    .optional()
                    .describe("per-object edits"),
            },
            annotations: WRITE,
        },
        async (args) => {
            const { value: resolved } = await resolveAll(ctx, { set: args.set, setGroups: args.setGroups, addGroups: args.addGroups, removeGroups: args.removeGroups, edits: args.edits });
            const toEdit = (e: { set?: Partial<ObjectSpec>; remove?: string[]; setGroups?: unknown; addGroups?: unknown; removeGroups?: unknown }, id?: number) => ({
                ...(e.set ? { set: editSet(e.set, id ?? (e.set.id ?? (e.set.object ? resolveObjectId(e.set.object) : undefined))) } : {}),
                ...(e.remove ? { remove: e.remove } : {}),
                ...(e.setGroups ? { setGroups: e.setGroups } : {}),
                ...(e.addGroups ? { addGroups: e.addGroups } : {}),
                ...(e.removeGroups ? { removeGroups: e.removeGroups } : {}),
            });
            const needsIds = (e: { set?: Partial<ObjectSpec> }) => !!e.set?.fields && e.set.id === undefined && e.set.object === undefined;

            let edits: Array<Record<string, unknown>> | undefined;
            const filter = filterParams(ctx, args);
            if (resolved.edits) {
                const list = resolved.edits as Array<{ uid: number; set?: Partial<ObjectSpec> }>;
                let idOf = new Map<number, number>();
                if (list.some(needsIds)) {
                    const got = await call<{ objects: Array<{ uid: number; id: number }> }>("objects.get", { uids: list.map((e) => e.uid), limit: list.length });
                    idOf = new Map(got.objects.map((o) => [o.uid, o.id]));
                }
                edits = list.map((e) => ({ uid: e.uid, ...toEdit(e, idOf.get(e.uid)) }));
            } else {
                if (!hasFilter(filter)) throw new Error("give a filter (uids, selected, ids, groups, rect...) or 'edits'");
                const common = { set: resolved.set as Partial<ObjectSpec> | undefined, remove: args.remove, setGroups: resolved.setGroups, addGroups: resolved.addGroups, removeGroups: resolved.removeGroups };
                if (needsIds(common)) {
                    const got = await call<{ objects: Array<{ uid: number; id: number }> }>("objects.get", { ...filter, limit: 100000 });
                    edits = got.objects.map((o) => ({ uid: o.uid, ...toEdit(common, o.id) }));
                } else {
                    const res = await call<{ edited: number; uids: number[]; map: unknown[] }>("objects.edit", { ...filter, ...toEdit(common) });
                    return textResult({ edited: res.edited, uids: summarizeUids(res.uids), map: res.map.length <= 300 ? res.map : `${res.map.length} pairs` });
                }
            }
            const res = await call<{ edited: number; uids: number[]; map: unknown[] }>("objects.edit", { edits });
            return textResult({ edited: res.edited, uids: summarizeUids(res.uids), map: res.map.length <= 300 ? res.map : `${res.map.length} pairs` });
        },
    );

    defineTool(
        server,
        "gd_delete_objects",
        {
            title: "Delete objects",
            description: "Deletes the objects matching the filter (undoable). all=true deletes every object of the level.",
            inputSchema: { ...filterShape, all: z.boolean().optional() },
            annotations: DESTRUCTIVE,
        },
        async (args) => {
            const filter = filterParams(ctx, args);
            if (!hasFilter(filter) && !args.all) throw new Error("give a filter, or all=true to clear the level");
            return textResult(await call("objects.delete", { ...filter, ...(args.all ? { all: true } : {}) }));
        },
    );

    const pivot = z
        .union([z.literal("center"), z.literal("each"), z.object({ x: z.number(), y: z.number() }).strict()])
        .optional()
        .describe("'center' of the selection bounds (default), 'each' object's own center, or a world point");

    defineTool(
        server,
        "gd_transform_objects",
        {
            title: "Move / rotate / scale objects",
            description:
                "Geometric transforms applied in one frame, in this order: move (dx,dy), rotate (clockwise degrees around pivot), " +
                "scale (factor or factorX/factorY around pivot; moveObjects=false scales in place). Or 'moves' = per-uid absolute x/y or dx/dy.",
            inputSchema: {
                ...filterShape,
                move: z.object({ dx: z.number(), dy: z.number() }).strict().optional(),
                moves: z.array(z.object({ uid: z.number().int(), x: z.number().optional(), y: z.number().optional(), dx: z.number().optional(), dy: z.number().optional() }).strict()).optional(),
                rotate: z.object({ angle: z.number(), pivot, lockRotation: z.boolean().optional() }).strict().optional(),
                scale: z
                    .object({ factor: z.number().optional(), factorX: z.number().optional(), factorY: z.number().optional(), pivot, moveObjects: z.boolean().optional() })
                    .strict()
                    .optional(),
            },
            annotations: WRITE,
        },
        async (args) => {
            const filter = filterParams(ctx, args);
            const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
            if (args.moves) calls.push({ method: "objects.move", params: { moves: args.moves } });
            if (!hasFilter(filter) && (args.move || args.rotate || args.scale)) throw new Error("move/rotate/scale need a filter");
            if (args.move) calls.push({ method: "objects.move", params: { ...filter, dx: args.move.dx, dy: args.move.dy } });
            if (args.rotate) calls.push({ method: "objects.rotate", params: { ...filter, ...args.rotate } });
            if (args.scale) calls.push({ method: "objects.scale", params: { ...filter, ...args.scale } });
            if (!calls.length) throw new Error("nothing to do: give move, moves, rotate or scale");
            const res = await ctx.bridge.batch(calls);
            const failed = res.find((r) => !r.ok);
            if (failed) throw new Error(failed.error ?? "transform failed");
            return textResult(res.map((r, i) => ({ [calls[i]!.method]: r.result })));
        },
    );

    defineTool(
        server,
        "gd_selection",
        {
            title: "Editor selection",
            description: "get: the objects currently selected in the editor (what the user points at). set/add: select by filter. clear: deselect.",
            inputSchema: { action: z.enum(["get", "set", "add", "clear"]), ...filterShape, props: z.boolean().optional() },
            annotations: WRITE,
        },
        async (args) => {
            if (args.action === "get") return textResult(await call("selection.get", { props: args.props ?? false }));
            if (args.action === "clear") return textResult(await call("objects.select", { clear: true }));
            const filter = filterParams(ctx, args);
            if (!hasFilter(filter)) throw new Error("give a filter to select");
            const res = await call<{ selected: number; uids: number[] }>("objects.select", { ...filter, add: args.action === "add" });
            return textResult({ selected: res.selected, uids: summarizeUids(res.uids) });
        },
    );

    // ---------------------------------------------------------------- level
    const settingsSchema = z
        .object({
            gamemode: z.union([z.number().int(), z.string()]).optional().describe("cube ship ball ufo wave robot spider swing"),
            speed: z.union([z.number().int(), z.string()]).optional().describe("Slow Normal Fast Faster Fastest (or 0-4: 0 normal, 1 slow)"),
            mini: z.boolean().optional(),
            dual: z.boolean().optional(),
            twoPlayer: z.boolean().optional(),
            platformer: z.boolean().optional(),
            mirror: z.boolean().optional(),
            rotateGameplay: z.boolean().optional(),
            reverseGameplay: z.boolean().optional(),
            flipGravity: z.boolean().optional(),
            songOffset: z.number().optional(),
            fadeIn: z.boolean().optional(),
            fadeOut: z.boolean().optional(),
            background: z.number().int().optional(),
            ground: z.number().int().optional(),
            middleground: z.number().int().optional(),
            groundLine: z.number().int().optional(),
            font: z.number().int().optional(),
            songId: z.number().int().optional().describe("Newgrounds/custom song id"),
            audioTrack: z.number().int().optional().describe("official song index"),
            name: z.string().optional(),
            description: z.string().optional(),
        })
        .strict();

    defineTool(
        server,
        "gd_level",
        {
            title: "Level info, settings, open/create",
            description:
                "info: name, object count, settings, camera. settings: read start settings. set_settings: change start gamemode/speed/" +
                "mini/dual/platformer/mirror/background/ground/font/song... list: local (created) levels. open: open a level in the editor " +
                "by name or index (from the main menu/level browser). create: create a new level and open it.",
            inputSchema: {
                action: z.enum(["info", "settings", "set_settings", "list", "open", "create"]),
                settings: settingsSchema.optional(),
                name: z.string().optional(),
                index: z.number().int().min(0).optional(),
            },
            annotations: WRITE,
        },
        async (args) => {
            switch (args.action) {
                case "info":
                    return textResult(await call("level.info"));
                case "settings":
                    return textResult(await call("level.settings.get"));
                case "set_settings": {
                    if (!args.settings) throw new Error("give 'settings'");
                    const s: Record<string, unknown> = { ...args.settings };
                    if (s.gamemode !== undefined) s.gamemode = enumValue("gamemode", s.gamemode as string | number);
                    if (s.speed !== undefined) s.speed = enumValue("speed", s.speed as string | number);
                    return textResult(await call("level.settings.set", s));
                }
                case "list":
                    return textResult(await call("level.list"));
                case "open":
                    return textResult(await call("editor.open", { ...(args.name !== undefined ? { name: args.name } : {}), ...(args.index !== undefined ? { index: args.index } : {}) }));
                case "create":
                    return textResult(await call("editor.open", { create: true, ...(args.name ? { name: args.name } : {}) }));
            }
        },
    );

    const colorSchema = z
        .object({
            id: colorRef,
            hex: z.string().optional().describe("#RRGGBB"),
            r: z.number().int().min(0).max(255).optional(),
            g: z.number().int().min(0).max(255).optional(),
            b: z.number().int().min(0).max(255).optional(),
            opacity: z.number().min(0).max(1).optional(),
            blending: z.boolean().optional().describe("additive glow blending"),
            playerColor: z.number().int().min(0).max(2).optional().describe("0 none, 1 = P1, 2 = P2"),
            copyId: colorRef.optional().describe("copy another channel"),
            copyOpacity: z.boolean().optional(),
            hsv: z
                .object({ h: z.number(), s: z.number(), v: z.number(), sAbsolute: z.boolean().optional(), vAbsolute: z.boolean().optional() })
                .strict()
                .optional()
                .describe("HSV applied to the copied color"),
        })
        .strict();

    defineTool(
        server,
        "gd_colors",
        {
            title: "Level color channels",
            description:
                "get: color channels used/defined in the level (or 'ids'). set: define channels (1-999, BG, G1, G2, LINE, MG, MG2, 3DL...) " +
                "with hex or r/g/b, opacity, blending, player color, copy+HSV. A good palette makes deco beautiful: keep blocks, " +
                "outlines, glow (blending) and background on separate channels. '%name' symbols allocate free channels.",
            inputSchema: { action: z.enum(["get", "set"]), ids: z.array(colorRef).optional(), colors: z.array(colorSchema).optional() },
            annotations: WRITE,
        },
        async (args) => {
            if (args.action === "get") {
                const ids = args.ids ? (await resolveAll(ctx, args.ids)).value.map((c) => colorChannel(c)) : undefined;
                return textResult(await call("colors.get", ids ? { ids } : {}));
            }
            if (!args.colors?.length) throw new Error("give 'colors'");
            const { value, allocated } = await resolveAll(ctx, args.colors);
            const colors = value.map((c) => ({
                ...c,
                id: colorChannel(c.id),
                ...(c.copyId !== undefined ? { copyId: colorChannel(c.copyId) } : {}),
            }));
            const res = await call("colors.set", { colors });
            return textResult(Object.keys(allocated).length ? { result: res, symbols: allocated } : res);
        },
    );

    defineTool(
        server,
        "gd_free_ids",
        {
            title: "Free ids and symbols",
            description:
                "Next unused group/item/block/color ids in the level. 'names' binds symbols ($group, @item, %color, &block) to free ids " +
                "now; 'bind' attaches symbols to existing ids ({\"%rim\": 1}), e.g. to reuse a level's palette in a new session; " +
                "'forget' drops symbols; list=true shows every symbol of the session.",
            inputSchema: {
                type: z.enum(["group", "item", "block", "color"]).optional(),
                count: z.number().int().min(1).max(1000).optional(),
                names: z.array(z.string()).optional(),
                forget: z.array(z.string()).optional(),
                bind: z.record(z.number().int().min(1).max(9999)).optional(),
                list: z.boolean().optional(),
            },
            annotations: RO,
        },
        async (args) => {
            const out: Record<string, unknown> = {};
            if (args.forget) for (const n of args.forget) ctx.symbols.delete(n);
            for (const [name, id] of Object.entries(args.bind ?? {})) {
                if (!SymbolTable.parse(name)) throw new Error(`'${name}' is not a symbol ($group, @item, %color, &block)`);
                ctx.symbols.set(name, id);
            }
            if (args.bind) out.bound = args.bind;
            if (args.names?.length) out.allocated = (await resolveAll(ctx, args.names)).allocated;
            if (args.type) out.free = (await call<{ ids: number[] }>("ids.free", { type: args.type, count: args.count ?? 1, exclude: ctx.symbols.used(args.type) })).ids;
            if (args.list || !Object.keys(out).length) out.symbols = Object.fromEntries(ctx.symbols.entries());
            return textResult(out);
        },
    );

    // ---------------------------------------------------------------- editor
    defineTool(
        server,
        "gd_editor",
        {
            title: "Editor actions",
            description: "undo / redo (count), save (toDisk default true), playtest (start an editor playtest) / stop.",
            inputSchema: {
                action: z.enum(["undo", "redo", "save", "playtest", "stop"]),
                count: z.number().int().min(1).max(1000).optional(),
                toDisk: z.boolean().optional(),
            },
            annotations: WRITE,
        },
        async (args) => {
            switch (args.action) {
                case "undo":
                    return textResult(await call("editor.undo", { count: args.count ?? 1 }));
                case "redo":
                    return textResult(await call("editor.redo", { count: args.count ?? 1 }));
                case "save":
                    return textResult(await call("editor.save", { toDisk: args.toDisk ?? true }));
                case "playtest":
                    return textResult(await call("editor.playtest", { action: "start" }));
                case "stop":
                    return textResult(await call("editor.playtest", { action: "stop" }));
            }
        },
    );

    defineTool(
        server,
        "gd_camera",
        {
            title: "Editor camera",
            description:
                "get: center, zoom and visible world rectangle. set: center x/y (GD units) and/or zoom (0.1-4). " +
                "fit: frame the objects matching the filter (margin in GD units).",
            inputSchema: {
                action: z.enum(["get", "set", "fit"]),
                x: z.number().optional(),
                y: z.number().optional(),
                zoom: z.number().optional(),
                margin: z.number().optional(),
                ...filterShape,
            },
            annotations: WRITE,
        },
        async (args) => {
            if (args.action === "get") return textResult(await call("camera.get"));
            if (args.action === "set") return textResult(await call("camera.set", { x: args.x, y: args.y, zoom: args.zoom }));
            const target = await fitCamera(ctx, filterParams(ctx, args), args.margin ?? 60);
            return textResult(await call("camera.set", target));
        },
    );

    defineTool(
        server,
        "gd_screenshot",
        {
            title: "Screenshot of the editor",
            description:
                "Renders the editor view and returns a PNG so you can SEE the result and iterate on the visuals. Framing (temporary " +
                "camera): rect alone frames exactly that world rectangle (plus margin, default 0); fit=true frames the objects matching " +
                "the filter (margin default 60); explicit x/y/zoom override the computed framing. hideUI (default true), hideGrid.",
            inputSchema: {
                width: z.number().int().min(64).max(4096).optional().describe("pixels (default 1280)"),
                x: z.number().optional(),
                y: z.number().optional(),
                zoom: z.number().optional(),
                fit: z.boolean().optional(),
                margin: z.number().optional(),
                hideUI: z.boolean().optional(),
                hideGrid: z.boolean().optional(),
                ...filterShape,
            },
            annotations: RO,
        },
        async (args) => {
            let cam: { x?: number; y?: number; zoom?: number } = {};
            if (args.fit) cam = await fitCamera(ctx, filterParams(ctx, args), args.margin ?? 60);
            else if (args.rect) cam = frameRect(normalizeRect(args.rect), await screenSize(ctx), args.margin ?? 0);
            if (args.x !== undefined) cam.x = args.x;
            if (args.y !== undefined) cam.y = args.y;
            if (args.zoom !== undefined) cam.zoom = args.zoom;
            const shot = await call<{ width: number; height: number; data: string; view: unknown }>("editor.screenshot", {
                width: args.width ?? 1280,
                hideUI: args.hideUI ?? true,
                hideGrid: args.hideGrid ?? false,
                ...cam,
            });
            const png = encodePng(shot.width, shot.height, Buffer.from(shot.data, "base64"));
            return {
                content: [
                    { type: "image", data: png.toString("base64"), mimeType: "image/png" },
                    { type: "text", text: JSON.stringify({ width: shot.width, height: shot.height, camera: cam, view: shot.view }) },
                ],
            };
        },
    );

    // ---------------------------------------------------------------- level strings
    defineTool(
        server,
        "gd_level_string",
        {
            title: "Export / import level strings",
            description:
                "export: the full level string (header;objects) of the open level, to 'path' (recommended) or inline. " +
                "import: load a level string (raw, or compressed H4sI.../eJ... from .gmd/CCLocalLevels) from 'levelString' or 'path' into " +
                "the open level: objects are added (offset optional), clear=true deletes existing objects first, colors=true applies the " +
                "header colors, settings=true applies gamemode/speed/background... from the header.",
            inputSchema: {
                action: z.enum(["export", "import"]),
                path: z.string().optional(),
                levelString: z.string().optional(),
                headerOnly: z.boolean().optional(),
                clear: z.boolean().optional(),
                colors: z.boolean().optional(),
                settings: z.boolean().optional(),
                offset: z.object({ x: z.number(), y: z.number() }).strict().optional(),
            },
            annotations: WRITE,
        },
        async (args) => {
            if (args.action === "export") {
                const res = await call<{ levelString?: string; header?: string; length?: number }>("level.string.get", { headerOnly: args.headerOnly ?? false });
                const text = res.levelString ?? res.header ?? "";
                if (args.path) {
                    await writeFile(args.path, text, "utf8");
                    return textResult({ written: args.path, length: text.length });
                }
                if (text.length > 200000) return textResult({ length: text.length, note: "too long to show inline; pass 'path' to save it", preview: text.slice(0, 2000) });
                return textResult(text);
            }
            const raw = args.levelString ?? (args.path ? await readFile(args.path, "utf8") : undefined);
            if (!raw) throw new Error("give 'levelString' or 'path'");
            const { header, objects } = splitLevelString(decodeLevelString(raw));
            const report: Record<string, unknown> = {};
            if (args.clear) report.cleared = await call("objects.delete", { all: true });
            const h = parseHeader(header);
            if (args.colors !== false && h.has("kS38")) {
                const colors = parseColorString(h.get("kS38")!);
                if (colors.length) report.colors = await call("colors.set", { colors });
            }
            if (args.settings && header) report.settings = await call("level.settings.set", headerToSettings(h));
            const list = parseObjectString(offsetObjectString(objects, args.offset?.x ?? 0, args.offset?.y ?? 0)).map(serializeProps);
            const placed = list.length ? await placeObjectStrings(ctx, list) : { created: 0, uids: [] };
            report.created = placed.created;
            return textResult(report);
        },
    );

    // ---------------------------------------------------------------- raw access
    defineTool(
        server,
        "gd_batch",
        {
            title: "Atomic batch of bridge calls",
            description:
                "Runs several bridge RPC methods in ONE game frame (atomic for the editor), e.g. objects.add + colors.set + camera.set. " +
                "Methods are listed by gd_status. Async methods (editor.screenshot) are not allowed in a batch.",
            inputSchema: {
                calls: z.array(z.object({ method: z.string(), params: z.record(z.unknown()).optional() }).strict()).min(1),
                stopOnError: z.boolean().optional(),
            },
            annotations: WRITE,
        },
        async (args) => textResult(await ctx.bridge.batch(args.calls, args.stopOnError ?? true)),
    );

    defineTool(
        server,
        "gd_rpc",
        {
            title: "Raw bridge call",
            description: "Calls one bridge RPC method directly with raw params (escape hatch; see gd_status for the method list).",
            inputSchema: { method: z.string(), params: z.record(z.unknown()).optional() },
            annotations: WRITE,
        },
        async (args) => textResult(await call(args.method, args.params ?? {})),
    );
}

export type WorldRect = { x1: number; y1: number; x2: number; y2: number };

/** Either rect form of the filter schema ({x,y,w,h} with x,y = bottom-left, or two corners) as ordered corners. */
export function normalizeRect(r: WorldRect | { x: number; y: number; w: number; h: number }): WorldRect {
    const [ax, ay, bx, by] = "w" in r ? [r.x, r.y, r.x + r.w, r.y + r.h] : [r.x1, r.y1, r.x2, r.y2];
    return { x1: Math.min(ax, bx), y1: Math.min(ay, by), x2: Math.max(ax, bx), y2: Math.max(ay, by) };
}

/** Editor window size in screen points (the visible world size at zoom 1). */
export async function screenSize(ctx: Ctx): Promise<{ width: number; height: number }> {
    const cam = await ctx.bridge.call<{ zoom: number; view: WorldRect }>("camera.get");
    return { width: (cam.view.x2 - cam.view.x1) * cam.zoom, height: (cam.view.y2 - cam.view.y1) * cam.zoom };
}

/** Camera center/zoom that shows the whole rect (plus margin) on the screen; zoom is clamped to the editor's 0.1-4. */
export function frameRect(r: WorldRect, screen: { width: number; height: number }, margin: number): { x: number; y: number; zoom: number } {
    const w = Math.max(1, r.x2 - r.x1 + 2 * margin), h = Math.max(1, r.y2 - r.y1 + 2 * margin);
    const zoom = Math.min(4, Math.max(0.1, Math.min(screen.width / w, screen.height / h)));
    return { x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2, zoom };
}

/** Camera center/zoom that frames the bounds of the filtered objects. */
export async function fitCamera(ctx: Ctx, filter: Record<string, unknown>, margin: number): Promise<{ x: number; y: number; zoom: number }> {
    const stats = await ctx.bridge.call<{ count: number; bounds?: WorldRect | null }>("objects.stats", filter);
    if (!stats.count || !stats.bounds) throw new Error("no objects match the filter");
    return frameRect(stats.bounds, await screenSize(ctx), margin);
}
