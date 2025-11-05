// TODO: add string position to tokens
type TokenInfo = {}
type Token = TokenInfo & (
    | { tag: 'eof' }
    | { tag: 'indent' }
    | { tag: 'dedent' }
    | { tag: 'newline' }
    | { tag: 'number', value: number }
    | { tag: 'string', value: string }
    | { tag: 'identifier', value: string }
    | { tag: 'keyword', value: string }
    | { tag: 'punctuation', value: string }
    | { tag: 'error', error: string }
)
type TokenOf<T extends Token["tag"]> = Token & { tag: T }

const keywords = new Set(["let"])

export class Lexer {
    indents: number[] = [0];
    re = /(?<whitespace>[ ]+)|(?<comment>\/\/[^\n]*)|(?<newline>\n)|(?<number>-?\d+(\.\d+)?)|"(?<string>(\\"|[^"])*)"|(?<identifier>[a-zA-Z][a-zA-Z_0-9]*)|_(?<identUnderscore>(\\_|[^_\n])*)_|(?<operator>[-~!@$%^&*+|<>.,/=]+)|(?<punctuation>:=|[\[\]\(\)\{\}:;?])|(?<error>(.))/y;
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

        if (res.newline) {
            yield* this.newline()
        } else if (res.number) {
            yield { tag: 'number', value: parseFloat(res.number) }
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
    //  figure out if this is indent / dedent / newline
    * newline(): Iterable<Token> {
        let lastIndex = this.re.lastIndex;
        let lastNewline = this.re.lastIndex;

        // clear additional whitespace / newlines
        while (true) {
            const res = this.exec();
            if (!res) {
                while (this.indents.pop() !== 0) {
                    yield { tag: 'dedent' }
                }
                yield { tag: 'eof' }
                return
            }
            if (res.whitespace || res.comment) {
                lastIndex = this.re.lastIndex;
                continue;
            }
            if (res.newline) {
                lastIndex = this.re.lastIndex;
                lastNewline = this.re.lastIndex;
                continue
            }
            break
        }

        const lastIndent = this.indents.pop()!;
        const indent = lastIndex - lastNewline
        this.re.lastIndex = lastIndex; // back up to before token

        if (indent === lastIndent) {
            this.indents.push(lastIndent)
            yield { tag: 'newline' }
        } else if (indent > lastIndent) {
            this.indents.push(lastIndent, indent)
            yield { tag: 'indent' }
        } else {
            while (true) {
                yield { tag: 'dedent' }
                const lastIndent = this.indents.pop();
                if (!lastIndent || lastIndent < indent) throw new Error('invalid dedent')
                if (lastIndent === indent) {
                    this.indents.push(lastIndent)
                    return
                }
            }
        }
    }
}
type Stmt = 
    | {tag: 'expr', expr: Expr}
    | {tag: 'let', binding: Expr, expr: Expr }

type Expr =
    | { tag: 'number', value: number }
    | { tag: 'string', value: string }
    | { tag: 'identifier', value: string }
    | { tag: 'call', target: Expr, selector: string, args: Expr[] }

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
    nl(): Token | null {
        return this.tok('newline')
    }
    nlExn() {
        this.tok('newline') ?? this.expected("newline")!
    }
    endExn() {
        this.tok('eof') ?? this.expected('end of input');
    }
    parenExpr(): Expr | null {
        if (!this.kw("(")) return null
        const expr = this.exprExn()
        this.kwExn(")")
        return expr
    }
    numExpr(): Expr | null {
        const tok = this.tok('number')
        if (!tok) return null
        return { tag: 'number', value: tok.value }
    }
    stringExpr(): Expr | null {
        const tok = this.tok('string')
        if (!tok) return null
        return { tag: 'string', value: tok.value }
    }
    identifierExpr(): Expr | null {
        const tok = this.tok('identifier')
        if (!tok) return null
        return { tag: 'identifier', value: tok.value }
    }
    baseExpr(): Expr | null {
        return this.parenExpr()
            ?? this.numExpr()
            ?? this.stringExpr()
            ?? this.identifierExpr()
            ?? null
    }
    selectorPart(): string {
        const parts = []
        while (true) {
            const part = this.tok('identifier')?.value
                ?? this.tok('keyword')?.value
                ?? this.tok('number')?.value.toString();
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
            left = {tag: 'call', target: left, selector: `${op}:`, args: [right]}
        }
        return left
    }
    expr(): Expr | null {
        return this.opExpr();
    }
    exprExn(): Expr {
        return this.expr() ?? this.expected("expr")!;
    }
    exprStmt(): Stmt | null {
        const expr = this.expr()
        if (!expr) return null
        return {tag: 'expr', expr}
    }
    letStmt(): Stmt | null {
        if (!this.kw("let"))return null
        const binding = this.exprExn();
        this.kwExn(":=")
        const expr = this.exprExn();
        return {tag: 'let', binding, expr}
    }
    stmt(): Stmt | null {
        return this.letStmt()
            ?? this.exprStmt();
    }
    stmtExn(): Stmt {
        return this.stmt() ?? this.expected("stmt")!
    }
    blockBody(): Stmt[] {
        const stmt = this.stmt();
        if (!stmt) return []
        const stmts = [stmt]
        while (this.nl()) {
            stmts.push(this.stmtExn())
        }
        return stmts;
    }
    block(): Stmt[] {
        this.tok('indent') ?? this.expected('indent')!;
        const block = this.blockBody();
        this.tok('dedent') ?? this.expected('dedent')!;
        return block
    }
}

