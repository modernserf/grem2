// TODO: add string position to tokens
type TokenInfo = {}
type Token = TokenInfo & (
    | { tag: 'eof' }
    | { tag: 'int', value: number }
    | { tag: 'float', value: number }
    | { tag: 'string', value: string }
    | { tag: 'identifier', value: string }
    | { tag: 'keyword', value: string }
    | { tag: 'punctuation', value: string }
    | { tag: 'error', error: string }
)
type TokenOf<T extends Token["tag"]> = Token & { tag: T }

const keywords = new Set(["let", "module", "else", "if", "end", "on", "true", "false", "do", "while"])

export class Lexer {
    indents: number[] = [0];
    re = /(?<whitespace>\s+)|(?<comment>\/\/[^\n]*)|(?<float>-?\d*\.\d+)|(?<int>-?\d+)|"(?<string>(\\"|[^"])*)"|(?<identifier>[a-zA-Z][a-zA-Z_0-9]*)|_(?<identUnderscore>(\\_|[^_\n])*)_|(?<operator>[-~!@$%^&*+|<>.,/=]+)|(?<punctuation>:=|[\[\]\(\)\{\}:;?])|(?<error>(.))/y;
    str: string;
    lastError = '';
    static lex(str: string) {
        return new Lexer(str).run();
    }
    constructor(str: string) {
        this.str = str;
    }
    exec() {
        return this.re.exec(this.str)?.groups;
    }
    expectDone() {
        if (this.re.lastIndex !== 0) throw new Error(`lexer error at ${this.re.lastIndex}`)
    }
    run(): Token[] {
        const out = [];
        while (true) {
            for (const tok of this.next()) {
                out.push(tok)
                if (tok.tag === 'eof') return out
            }
        }
    }
    * next(): Iterable<Token> {
        const res = this.exec();
        if (!res) {
            this.expectDone()
            yield { tag: 'eof' }
            return
        }
        if (res.error) {
            this.lastError += res.error;
        } else if (this.lastError) {
            yield { tag: 'error', error: this.lastError }
            this.lastError = ''
        }
        if (res.float) {
            yield { tag: 'float', value: parseFloat(res.float) }
        } else if (res.int) {
            yield { tag: 'int', value: parseInt(res.int, 10) }
        } else if (res.string) {
            yield { tag: 'string', value: res.string }
        } else if (res.identifier) {
            if (keywords.has(res.identifier)) {
                yield { tag: 'keyword', value: res.identifier }
            } else {
                yield { tag: 'identifier', value: res.identifier }
            }
        } else if (res.identUnderscore) {
            yield { tag: 'identifier', value: res.identUnderscore }
        } else if (res.operator) {
            yield { tag: 'keyword', value: res.operator }
        } else if (res.punctuation) {
            yield { tag: 'punctuation', value: res.punctuation }
        }
    }
}

export type Param = { binding: Expr, type: Expr }
export type Decl =
    | { tag: 'on', selector: string, params: Param[], returnType: Expr | null, body: Stmt[] }

export type Stmt =
    | { tag: 'expr', expr: Expr }
    | { tag: 'let', binding: Expr, expr: Expr }
    | { tag: 'assign', target: Expr, expr: Expr }
    | { tag: 'while', cond: Expr, body: Stmt[] }

export type Expr =
    | { tag: 'int', value: number }
    | { tag: 'float', value: number }
    | { tag: 'string', value: string }
    | { tag: 'boolean', value: boolean }
    | { tag: 'identifier', value: string }
    | { tag: 'call', target: Expr, selector: string, args: Expr[] }
    | { tag: 'if', conds: { cond: Expr, then: Stmt[] }[], else: Stmt[] }
    | { tag: 'do', block: Stmt[] }
    | { tag: 'tuple', items: Expr[] }
export type Module =
    | { tag: 'module', name: Expr, body: Decl[] }

export class Parser {
    private tokens: Token[];
    private index: number;
    constructor(tokens: Token[], index = 0) {
        this.tokens = tokens;
        this.index = index;
    }
    next(): Token {
        return this.tokens[this.index] ?? { tag: 'eof' }
    }
    advance() {
        this.index++;
    }
    expected(message: string) {
        throw new Error(`expected ${message}, got ${JSON.stringify(this.next())}`)
    }
    tok<T extends Token["tag"]>(tag: T, test?: (t: TokenOf<T>) => boolean): TokenOf<T> | null {
        const tok = this.next();
        if (tok.tag !== tag) return null;
        if (test && !test(tok as TokenOf<T>)) return null;
        this.advance();
        return tok as TokenOf<T>
    }
    kw(match: string) {
        return this.tok('keyword', (t) => t.value === match)
            ?? this.tok('punctuation', (t) => t.value === match);
    }
    kwExn(match: string) {
        this.kw(match) ?? this.expected(match);
    }
    endExn() {
        this.tok('eof') ?? this.expected('end of input');
    }
    parenExpr(): Expr | null {
        if (!this.kw("(")) return null
        const expr = this.expr()
        if (!expr) {
            this.kwExn(")")
            return { tag: 'tuple', items: [] }
        }
        if (this.kw(")")) return expr
        const items = [expr]
        while (true) {
            if (!this.kw(",")) break
            const next = this.expr()
            if (!next) break
            items.push(next)
        }
        this.kwExn(")")
        return { tag: 'tuple', items }
    }
    identifierExpr(): Expr | null {
        const tok = this.tok('identifier')
        if (!tok) return null
        return { tag: 'identifier', value: tok.value }
    }
    intExpr(): Expr | null {
        const tok = this.tok('int')
        if (!tok) return null
        return { tag: 'int', value: tok.value }
    }
    floatExpr(): Expr | null {
        const tok = this.tok('float')
        if (!tok) return null
        return { tag: 'float', value: tok.value }
    }
    boolExpr(): Expr | null {
        if (this.kw('true')) return { tag: 'boolean', value: true }
        if (this.kw('false')) return { tag: 'boolean', value: false }
        return null
    }
    stringExpr(): Expr | null {
        const tok = this.tok('string')
        if (!tok) return null
        return { tag: 'string', value: tok.value }
    }
    ifExpr(): Expr | null {
        if (!this.kw('if')) return null
        const cond = this.exprExn();
        this.kwExn(":");
        const then = this.block();
        const conds = [{ cond, then }];
        while (true) {
            if (this.kw('end')) {
                return { tag: 'if', conds, else: [] }
            }
            this.kwExn('else');
            if (this.kw(':')) {
                const else_ = this.block();
                this.kwExn('end');
                return { tag: 'if', conds, else: else_ }
            }
            this.kwExn('if');
            const cond = this.exprExn();
            this.kwExn(":");
            const then = this.block();
            conds.push({ cond, then })
        }
    }
    doExpr(): Expr | null {
        if (!this.kw('do')) return null;
        this.kwExn(":");
        const block = this.block();
        this.kwExn('end');
        return { tag: 'do', block }
    }
    baseExpr(): Expr | null {
        return this.identifierExpr()
            ?? this.intExpr()
            ?? this.floatExpr()
            ?? this.boolExpr()
            ?? this.stringExpr()
            ?? this.parenExpr()
            ?? this.ifExpr()
            ?? this.doExpr()
            ?? null
    }
    selectorPart(): string {
        const parts = []
        while (true) {
            const part = this.tok('identifier')?.value
                ?? this.tok('keyword')?.value
                ?? this.tok('int')?.value.toString()
            if (part === undefined) break
            parts.push(part)
        }
        return parts.join(' ')
    }
    callBody<T>(parseItem: () => T): { selector: string, items: T[] } | null {
        if (!this.kw("{")) return null
        const selectorParts = [this.selectorPart()]
        const items: T[] = []

        while (!this.kw("}")) {
            selectorParts.push(this.selectorPart());
            if (!this.kw(":")) {
                if (items.length) this.expected(":")
                break
            }
            selectorParts.push(":")
            items.push(parseItem())
        }
        return { selector: selectorParts.join(''), items }
    }
    callExpr(): Expr | null {
        let left = this.baseExpr()
        if (!left) return null
        while (true) {
            const call = this.callBody(() => this.exprExn());
            if (!call) break
            left = { tag: 'call', target: left, selector: call.selector, args: call.items }
        }
        return left
    }
    binaryOps = new Set(["+", "-", "*", "/", "==", "!=", "<", ">", "<=", ">=", "&&", "||"]);
    binaryOp(): string | null {
        const op = this.tok('keyword', (tok) => this.binaryOps.has(tok.value))
        if (!op) return null
        return op.value
    }
    opExpr(): Expr | null {
        let left = this.callExpr()
        if (!left) return null
        while (true) {
            const op = this.binaryOp()
            if (!op) break
            const right = this.callExpr() ?? this.expected("call expr")!;
            left = { tag: 'call', target: left, selector: `${op}:`, args: [right] }
        }
        return left
    }
    expr(): Expr | null {
        return this.opExpr();
    }
    exprExn(): Expr {
        return this.expr() ?? this.expected("expr")!;
    }
    exprStmt(): Stmt & { tag: 'expr' } | null {
        const expr = this.expr()
        if (!expr) return null
        return { tag: 'expr', expr }
    }
    letStmt(): Stmt | null {
        if (!this.kw("let")) return null
        const binding = this.opExpr() ?? this.expected('binding')!;
        this.kwExn(":=")
        const expr = this.exprExn();
        return { tag: 'let', binding, expr }
    }
    assignStmt(): Stmt | null {
        let target = this.exprStmt();
        if (!target) return null;
        if (!this.kw(':=')) return target;
        const expr = this.exprExn();
        return { tag: 'assign', target: target.expr, expr }
    }
    whileStmt(): Stmt | null {
        if (!this.kw('while')) return null
        const cond = this.exprExn();
        this.kwExn(":");
        const body = this.block();
        this.kwExn('end');
        return { tag: 'while', cond, body }
    }
    stmt(): Stmt | null {
        return this.letStmt()
            ?? this.whileStmt()
            ?? this.assignStmt();
    }
    stmtExn(): Stmt {
        return this.stmt() ?? this.expected("stmt")!
    }
    block(): Stmt[] {
        const stmts = []
        while (true) {
            const stmt = this.stmt();
            if (!stmt) break
            stmts.push(stmt)
        }
        return stmts
    }
    onDecl(): Decl | null {
        if (!this.kw('on')) return null;
        const { selector, items: params } = this.callBody(() => {
            const binding = this.exprExn()
            const type = this.exprExn()
            return { binding, type }
        }) ?? this.expected('parameters')!;
        const returnType = this.expr();
        this.kwExn(":");
        const body = this.block();
        return { tag: 'on', selector, params, returnType, body }
    }
    decl(): Decl | null {
        return this.onDecl()
            ?? null
    }
    declExn(): Decl {
        return this.decl() ?? this.expected('decl')!;
    }
    module(): Module {
        this.kwExn('module');
        const name = this.exprExn();
        this.kwExn(':');
        const body = []
        while (true) {
            const decl = this.decl();
            if (!decl) break
            body.push(decl)
        }
        this.kw('end') ?? this.endExn();
        return { tag: 'module', name, body }
    }
}

export function parse(str: string) {
    return new Parser(Lexer.lex(str)).module()
}
