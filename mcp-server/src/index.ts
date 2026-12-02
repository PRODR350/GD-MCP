#!/usr/bin/env node
// MCP server for the Geometry Dash editor (stdio). Talks to the GD MCP Bridge Geode mod over local HTTP.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Bridge, configFromEnv } from "./bridge.js";
import type { Ctx } from "./context.js";
import { SymbolTable } from "./gd/placeholders.js";
import { registerBuildTools } from "./tools/build.js";
import { registerCoreTools } from "./tools/core.js";
import { registerLibraryTools } from "./tools/library.js";
import { registerSceneTools } from "./tools/scene.js";

export const VERSION = "1.0.0";

const INSTRUCTIONS = `Geometry Dash level editor, live. The level open in the game's editor is edited directly.

Coordinates: GD units, 1 block = 30. Object x/y is its CENTER. Grid cell centers are 15 + 30*n; the ground row is y = 15
(objects resting on the ground have y = 15 for a full block). x grows to the right (level direction), y grows up.
Object rotation is clockwise in degrees; gd_draw/gd_build_3d shape angles are counter-clockwise (math convention).

Workflow:
1. gd_status (is the game + editor ready?), gd_level info to see the level, gd_get_objects stats for what exists.
2. gd_reference to look up object ids, trigger fields, enums and colors before placing anything unusual.
3. Build: gd_add_objects (any objects/triggers with named fields), gd_draw (precise 2D vector art), gd_build_3d (real 3D
   scenes, optionally animated), gd_trigger_system (animation/spawn loops), gd_colors (color channels), gd_level (settings).
4. gd_screenshot to look at the result, then iterate with gd_edit_objects / gd_transform_objects / gd_delete_objects.
5. gd_editor save when done. Every placement is one undo step (gd_editor undo).

Symbols: write "$name" for a group, "@name" for an item counter, "%name" for a color channel, "&name" for a collision block
anywhere an id is expected. Each new symbol gets a free id on first use and keeps it for the whole session
(gd_free_ids action list shows them). This makes multi-step trigger systems easy: create objects in group "$door",
then a Move trigger with fields {target_group: "$door", move_y: 90, duration: 0.5}.

Beauty tips: use color channels (not raw colors) so the palette can be tuned later; layer with zLayer (B4..T3) and zOrder;
add depth with glow (dontFade/noGlow flags), HSV shades of one channel, gradients (gd_draw gradient) and 3D lighting.
Keep large decoration on separate editor layers and set dryRun:true first for very big builds.`;

async function main(): Promise<void> {
    const bridge = new Bridge(configFromEnv());
    const ctx: Ctx = { bridge, symbols: new SymbolTable() };
    const server = new McpServer({ name: "geometry-dash", version: VERSION }, { instructions: INSTRUCTIONS });
    registerCoreTools(server, ctx);
    registerBuildTools(server, ctx);
    registerLibraryTools(server, ctx);
    registerSceneTools(server, ctx);
    await server.connect(new StdioServerTransport());
    process.stderr.write(`gd-mcp ${VERSION} ready (bridge ${bridge.url})\n`);
}

main().catch((err) => {
    process.stderr.write(`gd-mcp fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    process.exit(1);
});
