import test from "node:test";
import assert from "assert/strict";
import { parse } from './parse.ts'
import { compile } from './compile_ssa.ts';

function loadMod(src: string) {
    const mod = new WebAssembly.Module(compile(parse((src))));
    const importObj: WebAssembly.Imports = {}
    return new WebAssembly.Instance(mod, importObj).exports as any;
}

test('constants', () => {
    const mod = loadMod(`
        module main:
        
        on {main} int:
            42

        on {two} int: 
            let x := 42
            69

    `);
    assert.deepEqual(mod.main(), 42, "constants")
    assert.deepEqual(mod.two(), 69, "ignore other stmts")
})

test('add', () => {
    const mod = loadMod(`
        module main:
        
        on {add} int:
            let a := 1
            let b := a + 2
            let c := a + 3
            c
    `)
    assert.deepEqual(mod.add(), 4, 'add')
})

test('call', () => {
    const mod = loadMod(`
        module main:
        
        on {a} int:
            3

        on {b} int:
            4

        on {main} int:
            let a := main{a}
            let b := a + main{b}
            b + b
    `)
    assert.deepEqual(mod.main(), 14, 'call')
})

test('args', () => {
    const mod = loadMod(`
        module main:
        
        on {zero} int:
            0

        on {inc: n int} int:
            n + 1

        on {add: l int to: r int} int:
            l + r

        on {double: n int} int:
            main{add: n to: n}
        
        on {main} int:
            let a := main{inc: main{zero}}
            let b := main{add: a to: main{inc: a}} 
            main{double: b}
    `)
    assert.deepEqual(mod.main(), 6, 'args')
})