// Small safe expression language for mechanism templates (no eval):
// numbers, identifiers, + - * / % ** , comparisons, && || !, ternary ?:, and Math-like functions.

export type Scope = Record<string, number>;

const FUNCS: Record<string, (...a: number[]) => number> = {
    abs: Math.abs, min: Math.min, max: Math.max, floor: Math.floor, ceil: Math.ceil, round: Math.round,
    sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: Math.tan, atan2: Math.atan2, pow: Math.pow,
    sign: Math.sign, hypot: Math.hypot, log: Math.log, exp: Math.exp,
    rad: (d) => (d * Math.PI) / 180, deg: (r) => (r * 180) / Math.PI,
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
    lerp: (a, b, t) => a + (b - a) * t,
    snap: (v, step) => Math.round(v / step) * step,
};
const CONSTS: Record<string, number> = { PI: Math.PI, true: 1, false: 0 };

type Tok = { t: "num"; v: number } | { t: "id"; v: string } | { t: "op"; v: string };

function tokenize(src: string): Tok[] {
    const out: Tok[] = [];
    const re = /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+)|([A-Za-z_]\w*)|(\*\*|<=|>=|==|!=|&&|\|\||[-+*/%(),?:<>!]))/y;
    let i = 0;
    while (i < src.length) {
        if (/^\s*$/.test(src.slice(i))) break;
        re.lastIndex = i;
        const m = re.exec(src);
        if (!m) throw new Error(`bad expression near '${src.slice(i, i + 12)}' in "${src}"`);
        if (m[1] !== undefined) out.push({ t: "num", v: parseFloat(m[1]) });
        else if (m[2] !== undefined) out.push({ t: "id", v: m[2] });
        else out.push({ t: "op", v: m[3]! });
        i = re.lastIndex;
    }
    return out;
}

const BIN: Record<string, [number, (a: number, b: number) => number]> = {
    "||": [1, (a, b) => (a || b ? 1 : 0)],
    "&&": [2, (a, b) => (a && b ? 1 : 0)],
    "==": [3, (a, b) => (Math.abs(a - b) < 1e-9 ? 1 : 0)],
    "!=": [3, (a, b) => (Math.abs(a - b) >= 1e-9 ? 1 : 0)],
    "<": [4, (a, b) => (a < b ? 1 : 0)],
    ">": [4, (a, b) => (a > b ? 1 : 0)],
    "<=": [4, (a, b) => (a <= b ? 1 : 0)],
    ">=": [4, (a, b) => (a >= b ? 1 : 0)],
    "+": [5, (a, b) => a + b],
    "-": [5, (a, b) => a - b],
    "*": [6, (a, b) => a * b],
    "/": [6, (a, b) => a / b],
    "%": [6, (a, b) => ((a % b) + b) % b],
    "**": [8, (a, b) => a ** b],
};

/** Evaluates `src` with the variables of `scope`. Unknown identifiers are errors. */
export function evalExpr(src: string, scope: Scope): number {
    const toks = tokenize(src);
    let pos = 0;
    const peek = () => toks[pos];
    const isOp = (v: string) => peek()?.t === "op" && peek()!.v === v;
    const expect = (v: string) => {
        if (!isOp(v)) throw new Error(`expected '${v}' in "${src}"`);
        pos++;
    };

    function primary(): number {
        const tok = toks[pos++];
        if (!tok) throw new Error(`unexpected end of "${src}"`);
        if (tok.t === "num") return tok.v;
        if (tok.t === "op") {
            if (tok.v === "(") {
                const v = ternary();
                expect(")");
                return v;
            }
            if (tok.v === "-") return -unary();
            if (tok.v === "+") return unary();
            if (tok.v === "!") return unary() ? 0 : 1;
            throw new Error(`unexpected '${tok.v}' in "${src}"`);
        }
        if (isOp("(")) {
            pos++;
            const fn = FUNCS[tok.v];
            if (!fn) throw new Error(`unknown function ${tok.v}() in "${src}"`);
            const args: number[] = [];
            if (!isOp(")")) {
                args.push(ternary());
                while (isOp(",")) {
                    pos++;
                    args.push(ternary());
                }
            }
            expect(")");
            return fn(...args);
        }
        if (tok.v in scope) return scope[tok.v]!;
        if (tok.v in CONSTS) return CONSTS[tok.v]!;
        throw new Error(`unknown variable '${tok.v}' in "${src}" (known: ${Object.keys(scope).join(", ") || "none"})`);
    }

    function unary(): number {
        return primary();
    }

    function binary(minPrec: number): number {
        let left = unary();
        for (;;) {
            const tok = peek();
            if (!tok || tok.t !== "op" || !(tok.v in BIN)) break;
            const [prec, fn] = BIN[tok.v]!;
            if (prec < minPrec) break;
            pos++;
            // ** is right-associative.
            const right = binary(tok.v === "**" ? prec : prec + 1);
            left = fn(left, right);
        }
        return left;
    }

    function ternary(): number {
        const cond = binary(1);
        if (!isOp("?")) return cond;
        pos++;
        const a = ternary();
        expect(":");
        const b = ternary();
        return cond ? a : b;
    }

    const v = ternary();
    if (pos < toks.length) throw new Error(`unexpected '${String(toks[pos]!.v)}' in "${src}"`);
    if (!Number.isFinite(v)) throw new Error(`"${src}" is not a finite number`);
    return v;
}

/** Replaces every {expr} inside a string by its value ("$seg{i+1}" -> "$seg3"). */
export function interpolate(text: string, scope: Scope): string {
    return text.replace(/\{([^{}]+)\}/g, (_, e: string) => {
        const v = evalExpr(e, scope);
        return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
    });
}
