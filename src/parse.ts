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
    | { tag: 'error', error: string }
)
const keywords = new Set([
    "on"
])

export class Lexer {
    indents: number[] = [0];
    re = /(?<whitespace>[ ]+)|(?<comment>\/\/[^\n]*)|(?<newline>\n)|(?<number>-?\d+(\.\d+)?)|"(?<string>(\\"|[^"])*)"|(?<identifier>[a-zA-Z][a-zA-Z_0-9]*)|_(?<identUnderscore>(\\_|[^_])*)_|(?<operator>[-~!@$%^&*+|<>.,/=]+)|(?<punctuation>:=|[\[\]\(\)\{\}:;?])(?<error>(.))/y;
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
        } else if (res.operator || res.punctuation) {
            yield { tag: 'keyword', value: res.operator || res.punctuation }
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


type Program = void

export function parse(str: string): Program { } 