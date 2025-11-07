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