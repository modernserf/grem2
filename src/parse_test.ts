import test from "node:test";
import assert from "assert/strict";
import { Lexer, Parser, parse } from './parse.ts';

test("smoke test", () => {
    assert(true);
})

test("lexer", () => {
    assert.deepEqual(Lexer.lex(""), [{ tag: 'eof' }], "empty string")
    assert.deepEqual(Lexer.lex("123"), [{ tag: 'int', value: 123 }, { tag: 'eof' }], "number")

    assert.deepEqual(Lexer.lex(`
        123 // a commment
    `), [{ tag: 'int', value: 123 }, { tag: 'eof' }], "indented number")


    assert.deepEqual(Lexer.lex(`
        123
            456
                    // indented comment
            789
        1011
    `), [
        { tag: 'int', value: 123 },
        { tag: 'int', value: 456 },
        { tag: 'int', value: 789 },
        { tag: 'int', value: 1011 },
        { tag: 'eof' },
    ], "indented number")
})

test("parseExpr", () => {
    function parse(str: string) {
        const p = new Parser(Lexer.lex(str))
        const expr = p.exprExn();
        p.endExn()
        return expr
    }

    assert.deepEqual(parse("123"), { tag: 'int', value: 123 }, 'numbers')
    assert.deepEqual(parse(` "a string" `), { tag: 'string', value: "a string" }, 'strings')
    assert.deepEqual(parse(`identifier`), { tag: 'identifier', value: 'identifier' }, 'identifiers')
    assert.deepEqual(parse(` _a quoted identifier_`), { tag: 'identifier', value: 'a quoted identifier' }, 'quoted identifiers')
    assert.deepEqual(parse("( ( 123  ))"), { tag: 'int', value: 123 }, 'parens')

    assert.deepEqual(parse(`foo{bar}`), { tag: 'call', target: { tag: 'identifier', value: "foo" }, selector: "bar", args: [] }, "0 arity call")
    assert.deepEqual(parse(`foo{bar: 123}`), { tag: 'call', target: { tag: 'identifier', value: "foo" }, selector: "bar:", args: [{ tag: 'int', value: 123 }] }, "1 arity call")
    assert.deepEqual(parse(`foo{bar: 123 baz    quux: 456 }`), {
        tag: 'call',
        target: { tag: 'identifier', value: "foo" },
        selector: "bar:baz quux:",
        args: [{ tag: 'int', value: 123 }, { tag: 'int', value: 456 }]
    }, "2 arity call")
})

test("parseBlock", () => {
    function parse(str: string) {
        const p = new Parser(Lexer.lex(str))
        const block = p.block();
        p.endExn()
        return block
    }

    assert.deepEqual(parse(`123`), [
        { tag: 'expr', expr: { tag: 'int', value: 123 } }
    ], "expr one line")

    assert.deepEqual(parse(`
        123
    `), [
        { tag: 'expr', expr: { tag: 'int', value: 123 } }
    ], "expr block")

    assert.deepEqual(parse(`
        let x := 123
    `), [
        { tag: 'let', binding: { tag: 'identifier', value: 'x' }, expr: { tag: 'int', value: 123 } }
    ], "let block")

    assert.deepEqual(parse(`
        let x := 123
        let y := "hello"
        // comment
        y{foo: x}
    `), [
        { tag: 'let', binding: { tag: 'identifier', value: 'x' }, expr: { tag: 'int', value: 123 } },
        { tag: 'let', binding: { tag: 'identifier', value: 'y' }, expr: { tag: 'string', value: "hello" } },
        { tag: 'expr', expr: { tag: 'call', target: { tag: 'identifier', value: 'y' }, selector: "foo:", args: [{ tag: 'identifier', value: 'x' }] } }
    ], "multi lines")
})

test('parseModule', () => {
    assert.deepEqual(parse(`
        module main:

        on {foo}:
            123{bar}
    `), {
        tag: "module", name: { tag: 'identifier', value: 'main' }, body: [
            {
                tag: 'on', returnType: null, selector: "foo", params: [], body: [
                    {
                        tag: 'expr', expr: {
                            tag: 'call', target: { tag: 'int', value: 123 }, selector: 'bar', args: []
                        }
                    }
                ]
            }
        ]
    })
});