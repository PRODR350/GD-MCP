#!/usr/bin/env node
// Calls any gd_* tool from the command line, with the same handlers and schemas as the MCP server:
//   node dist/cli.js <tool> '<json args>'      e.g.  node dist/cli.js gd_mechanisms '{"action":"list"}'
//   node dist/cli.js --list
// Symbols ($group, @item...) and placed mechanism instances persist between calls in GD_MCP_STATE
// (default: <tmp>/gd-mcp-cli-state.json), so multi-step builds work across invocations.
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { Bridge, configFromEnv } from "./bridge.js";
import type { Ctx } from "./context.js";
import { SymbolTable } from "./gd/placeholders.js";
import { registerBuildTools } from "./tools/build.js";
import { registerCoreTools } from "./tools/core.js";
import { registerLibraryTools, sessionState } from "./tools/library.js";
import { registerSceneTools } from "./tools/scene.js";

type Handler = (args: unknown) => Promise<{ content: Array<{ type: string; text?: string }>; isError?: boolean }>;
const tools = new Map<string, { schema: z.ZodRawShape; cb: Handler }>();
const fakeServer = {
    registerTool(name: string, config: { inputSchema: z.ZodRawShape }, cb: Handler) {
        tools.set(name, { schema: config.inputSchema, cb });
    },
};

const statePath = process.env.GD_MCP_STATE ?? join(tmpdir(), "gd-mcp-cli-state.json");

async function main(): Promise<void> {
    const ctx: Ctx = { bridge: new Bridge(configFromEnv()), symbols: new SymbolTable() };
    let state: { symbols?: Array<[string, number]>; library?: unknown } = {};
    try {
        state = JSON.parse(readFileSync(statePath, "utf8"));
    } catch {
        /* first run */
    }
    for (const [k, v] of state.symbols ?? []) ctx.symbols.set(k, v);
    if (state.library) sessionState.restore(state.library);

    const server = fakeServer as unknown as Parameters<typeof registerCoreTools>[0];
    registerCoreTools(server, ctx);
    registerBuildTools(server, ctx);
    registerLibraryTools(server, ctx);
    registerSceneTools(server, ctx);

    const [name, json] = process.argv.slice(2);
    if (!name || name === "--list") {
        process.stdout.write([...tools.keys()].join("\n") + "\n");
        return;
    }
    if (name === "--reset") {
        writeFileSync(statePath, "{}");
        return;
    }
    const tool = tools.get(name);
    if (!tool) throw new Error(`unknown tool ${name}`);
    const args = z.object(tool.schema).strict().parse(json ? JSON.parse(json) : {});
    const res = await tool.cb(args);
    for (const c of res.content) if (c.type === "text") process.stdout.write(c.text + "\n");
    writeFileSync(statePath, JSON.stringify({ symbols: ctx.symbols.entries(), library: sessionState.dump() }));
    if (res.isError) process.exitCode = 1;
}

main().catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
});
