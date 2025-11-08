import test from "node:test";
import assert from "assert/strict";
import { parse } from './parse.ts'
import { compile } from './compile.ts';

function loadMod(src: string) {
    const mod = new WebAssembly.Module(compile(parse((src))));
    const importObj: WebAssembly.Imports = {}
    return new WebAssembly.Instance(mod, importObj).exports as any;
}

test('compiler', () => {
    const mod = loadMod(`
        module main:
        
        on {the answer} int:
            42
        
        on {inc: n int} int:
            n + 1
    `);
    assert.deepEqual(mod["the answer"](), 42, "0 arity")
    assert.deepEqual(mod["inc:"](1), 2, "1 arity")
})

test('let stmt', () => {
    const mod = loadMod(`
        module main:
        
        on {foo} int:
            let a := 1
            a

        on {bar} int:
            let a := 1
            let b := 2
            let c := a + b
            c + b
    `)
    assert.deepEqual(mod.$sp.value, 64, "stack pointer")
    assert.deepEqual(mod.foo(), 1, "let stmt")
    assert.deepEqual(mod.bar(), 5, "multiple lets")
    assert.deepEqual(mod.$sp.value, 64, "stack pointer returns")
})

test('bools', () => {
    const mod = loadMod(`
        module main:
        
        on {true} bool:
            true
        on {false} bool:
            false

        on {and} bool:
            true && false
        on {or} bool:
            true || false
    `)
    assert.deepEqual(mod.true(), 1)
    assert.deepEqual(mod.false(), 0)
    assert.deepEqual(mod.and(), 0)
    assert.deepEqual(mod.or(), 1)
})

test("assign", () => {
    const mod = loadMod(`
        module main:
        
        on {assign} int:
            let a := 1
            a := 2
            a
    `)

    assert.deepEqual(mod.assign(), 2, 'assign')
})

test("refs", () => {
    const mod = loadMod(`
        module main:
        
        on {deref} int:
            let a := 1
            let b := a{ref}
            b{deref}

        on {assign} int:
            let a := 1
            let b := a{ref}
            
            b{deref} := 2
            a

        on {ptr} int{ref}:
            let a := 1
            let b := a{ref}
            b
    `)

    assert.deepEqual(mod.deref(), 1, 'deref')
    assert.deepEqual(mod.assign(), 2, 'assign ref')
    assert.deepEqual(mod.ptr(), 56, 'ptr')
})