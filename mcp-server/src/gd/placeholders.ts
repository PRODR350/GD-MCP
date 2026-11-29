// Symbolic ids: "$name" = group, "@name" = item/counter, "%name" = color channel, "&name" = collision block.
// The same name always maps to the same id for the whole MCP session, so systems can be built across calls.

export type IdKind = "group" | "item" | "color" | "block";
const PREFIX: Record<string, IdKind> = { $: "group", "@": "item", "%": "color", "&": "block" };
const RE = /^([$@%&])([A-Za-z_][\w.-]*)$/;
/** Free-text keys never treated as symbols. */
const SKIP_KEYS = new Set(["text", "name", "description"]);

export class SymbolTable {
    private map = new Map<string, number>();

    static parse(value: unknown): { kind: IdKind; key: string } | null {
        if (typeof value !== "string") return null;
        const m = RE.exec(value.trim());
        if (!m) return null;
        return { kind: PREFIX[m[1]!]!, key: `${m[1]}${m[2]}` };
    }

    get(key: string): number | undefined {
        return this.map.get(key);
    }

    set(key: string, id: number): void {
        this.map.set(key, id);
    }

    delete(key: string): boolean {
        return this.map.delete(key);
    }

    clear(): void {
        this.map.clear();
    }

    entries(): Array<[string, number]> {
        return [...this.map.entries()];
    }

    used(kind: IdKind): number[] {
        const out: number[] = [];
        for (const [k, v] of this.map) if (PREFIX[k[0]!] === kind) out.push(v);
        return out;
    }
}

/** Collects every unresolved symbol found anywhere in `value`. */
export function collectSymbols(value: unknown, table: SymbolTable, out = new Map<string, IdKind>()): Map<string, IdKind> {
    const sym = SymbolTable.parse(value);
    if (sym) {
        if (table.get(sym.key) === undefined) out.set(sym.key, sym.kind);
    } else if (Array.isArray(value)) {
        for (const v of value) collectSymbols(v, table, out);
    } else if (value && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) if (!SKIP_KEYS.has(k)) collectSymbols(v, table, out);
    }
    return out;
}

/** Deep copy of `value` with every symbol replaced by its id. Strings that are not symbols are kept. */
export function resolveSymbols<T>(value: T, table: SymbolTable): T {
    const sym = SymbolTable.parse(value);
    if (sym) {
        const id = table.get(sym.key);
        if (id === undefined) throw new Error(`symbol ${sym.key} has no id yet`);
        return id as unknown as T;
    }
    if (Array.isArray(value)) return value.map((v) => resolveSymbols(v, table)) as unknown as T;
    if (value && typeof value === "object") {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = SKIP_KEYS.has(k) ? v : resolveSymbols(v, table);
        return out as T;
    }
    return value;
}
