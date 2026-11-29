// HTTP client for the "GD MCP Bridge" Geode mod running inside Geometry Dash.

export interface BridgeConfig {
    host: string;
    port: number;
    token: string;
    timeoutMs: number;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
    const port = Number(env.GD_MCP_PORT ?? 47821);
    const timeoutMs = Number(env.GD_MCP_TIMEOUT_MS ?? 120000);
    return {
        host: env.GD_MCP_HOST || "127.0.0.1",
        port: Number.isFinite(port) && port > 0 ? port : 47821,
        token: env.GD_MCP_TOKEN ?? "",
        timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 120000,
    };
}

export type BridgeErrorKind = "offline" | "timeout" | "auth" | "protocol" | "command";

export class BridgeError extends Error {
    constructor(message: string, readonly kind: BridgeErrorKind) {
        super(message);
        this.name = "BridgeError";
    }
}

export interface BatchCall {
    method: string;
    params?: Record<string, unknown>;
}

export interface BatchItemResult {
    ok: boolean;
    result?: unknown;
    error?: string;
}

export interface Transport {
    call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
    batch(calls: BatchCall[], stopOnError?: boolean): Promise<BatchItemResult[]>;
}

export class Bridge implements Transport {
    constructor(readonly config: BridgeConfig) {}

    get url(): string {
        return `http://${this.config.host}:${this.config.port}`;
    }

    private headers(): Record<string, string> {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (this.config.token) headers.Authorization = `Bearer ${this.config.token}`;
        return headers;
    }

    private async request(path: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; text: string }> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await fetch(`${this.url}${path}`, { ...init, signal: controller.signal });
            return { status: res.status, text: await res.text() };
        } catch (err) {
            if (controller.signal.aborted) {
                throw new BridgeError(`The game did not answer within ${Math.round(timeoutMs / 1000)}s (${path}).`, "timeout");
            }
            const cause = err instanceof Error ? ((err.cause as Error | undefined)?.message ?? err.message) : String(err);
            throw new BridgeError(
                `Cannot reach the GD MCP Bridge at ${this.url} (${cause}). Start Geometry Dash with Geode and make sure the ` +
                    `"GD MCP Bridge" mod is installed and enabled (its port setting must match GD_MCP_PORT).`,
                "offline",
            );
        } finally {
            clearTimeout(timer);
        }
    }

    private async rpc(body: unknown): Promise<unknown> {
        const { status, text } = await this.request(
            "/rpc",
            { method: "POST", headers: this.headers(), body: JSON.stringify(body) },
            this.config.timeoutMs,
        );
        let payload: { ok?: boolean; result?: unknown; error?: string };
        try {
            payload = JSON.parse(text);
        } catch {
            throw new BridgeError(`Unexpected answer from the bridge (HTTP ${status}): ${text.slice(0, 300)}`, "protocol");
        }
        if (status === 401) throw new BridgeError(payload.error ?? "Unauthorized: GD_MCP_TOKEN does not match the mod's auth token.", "auth");
        if (!payload.ok) throw new BridgeError(payload.error ?? `HTTP ${status}`, status === 504 ? "timeout" : "command");
        return payload.result;
    }

    async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
        return (await this.rpc({ method, params })) as T;
    }

    /** Runs every call in the same game frame (atomic for the editor). */
    async batch(calls: BatchCall[], stopOnError = true): Promise<BatchItemResult[]> {
        if (calls.length === 0) return [];
        return (await this.rpc({ batch: calls.map((c) => ({ method: c.method, params: c.params ?? {} })), stopOnError })) as BatchItemResult[];
    }

    /** Cheap liveness probe answered by the mod's HTTP thread (works even while the game is busy). */
    async health(): Promise<{ name: string; protocol: number } | null> {
        try {
            const { status, text } = await this.request("/health", { method: "GET", headers: this.headers() }, 3000);
            if (status !== 200) return null;
            return JSON.parse(text);
        } catch {
            return null;
        }
    }
}
