import test from "node:test";
import assert from "assert/strict";
import {Lexer} from './parse.ts';

test("smoke test", () => {
    assert(true);
})

test("lexer", () => {
    assert.deepEqual(Lexer.lex(""), [{tag:'eof'}], "empty string")
    assert.deepEqual(Lexer.lex("123"), [{tag: 'number', value: 123}, {tag:'eof'}], "number")

    assert.deepEqual(Lexer.lex(`
        123 // a commment
    `), [{tag: 'indent'}, {tag: 'number', value: 123}, {tag: 'dedent'}, {tag:'eof'}], "indented number")


    assert.deepEqual(Lexer.lex(`
        123
            456
                    // indented comment
            789
        1011
    `), [
        {tag: 'indent'}, 
        {tag: 'number', value: 123}, 
        {tag: 'indent'}, 
        {tag: 'number', value: 456},
        {tag: 'newline'}, 
        {tag: 'number', value: 789},
        {tag: 'dedent'}, 
        {tag: 'number', value: 1011}, 
        {tag: 'dedent'}, 
        {tag:'eof'},
    ], "indented number")

    assert.throws(() => {
        Lexer.lex(`
        123
            456
            789
          1011
    `)
    })
})
