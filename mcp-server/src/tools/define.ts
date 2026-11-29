import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { errorResult } from "../context.js";

export interface ToolConfig<S extends z.ZodRawShape> {
    title: string;
    description: string;
    inputSchema: S;
    annotations?: ToolAnnotations;
}

/** registerTool with typed args and thrown errors turned into readable tool errors. */
export function defineTool<S extends z.ZodRawShape>(
    server: McpServer,
    name: string,
    config: ToolConfig<S>,
    handler: (args: z.infer<z.ZodObject<S>>) => Promise<CallToolResult>,
): void {
    const cb = async (args: unknown): Promise<CallToolResult> => {
        try {
            return await handler(args as z.infer<z.ZodObject<S>>);
        } catch (err) {
            return errorResult(err);
        }
    };
    // The SDK's generic callback typing is stricter than needed here; args are validated by the schema.
    (server.registerTool as unknown as (n: string, c: ToolConfig<S>, cb: (args: unknown) => Promise<CallToolResult>) => void).call(server, name, config, cb);
}
