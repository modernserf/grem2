import test from "node:test";
import assert from "assert/strict";
import { parse } from './parse.ts'
import { compile, ModuleCompiler } from './compile_ssa.ts';

function loadMod(src: string) {
    const mod = new WebAssembly.Module(compile(parse((src))));
    const importObj: WebAssembly.Imports = {}
    return new WebAssembly.Instance(mod, importObj).exports as any;
}

test('HandlerCompiler', () => {
    const loadCompiler = (src: string) => {
        const ast = parse(src);
        const mc = new ModuleCompiler()
        mc.compile(ast);
        return [mc.compiledHandlers, mc.logBytes] as const
    }
    const [mod, logBytes] = loadCompiler(`
        module main:
        
        on {inc: n int} int:
            n + 1

    `);
    // console.dir(
    //     mod.map(m => ({...m, type: undefined, body: m.body.map(b => b.fix).map(b => ({ ...b, type: undefined})) })), 
    //     { depth: 5});
    // console.log(logBytes)
    console.log(logBytes.map(b => b.filter(t => typeof t === 'string').join(' ').replace(/;/g, ';\n')));
    // console.dir(mod[0].nodes.map(node => ({ ...node, type: undefined })), { depth: 4 })
})


test('constants', () => {
    const mod = loadMod(`
        module main:
        
        on {main} int:
            42

        on {two} int: 
            let x := 42
            let y := 69
            x

    `);
    assert.deepEqual(mod.main(), 42, "constants")
    assert.deepEqual(mod.two(), 42, "ignore other stmts")
})

test('add', () => {
    const mod = loadMod(`
        module main:
        
        on {add} int:
            let a := 1
            let b := a + 2
            let c := b + 3
            c
    `)
    assert.deepEqual(mod.add(), 6, 'add')
})

test('call', () => {
    const mod = loadMod(`
        module main:
        
        on {a} int:
            3

        on {b} int:
            4

        on {void}:

        on {main} int:
            let a := main{a}
            let b := a + main{b}
            main{void}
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

test('pointers', () => {
    const mod = loadMod(`
        module main:
        
        on {pointer} int:
            let a := 1
            let b := a{ref}
        
            b{deref}

        on {change} int:
            let a := 1
            let b := a{ref}
            b{deref} := 2

            a

        on {deref method} int:
            let a := 1
            let b := a{ref}
            b{deref: 3}

            a
    `)
    assert.deepEqual(mod.pointer(), 1, 'pointers')
    assert.deepEqual(mod.change(), 2, 'pointer assign')
    assert.deepEqual(mod["deref method"](), 3, 'deref method')
})

test('bools', () => {
    const mod = loadMod(`
        module main:    

        on {ok}:
            main{assert: 1 == 1}
            main{assert: true}
            main{assert: false{!}}
            main{assert: 1 < 2}
            main{assert: (1 > 2) || (1 < 2)}
            main{assert: (true && false) == false}

        on {throws}:
            main{assert: 1 == 0}
            main{assert: 1 == 1}
    `)

    assert.doesNotThrow(() => { mod.ok() })
    assert.throws(() => { mod.throws() })
})

test.skip('blocks', () => {
    const mod = loadMod(`
        module main:
        
        on {main} int:
            let x := 1
            let y := do:
                x + 1
            end
            y

        on {modify} int:
            let x := 1
            do:
                x := 3
            end
            x
    `)
    assert.deepEqual(mod.main(), 2)
    assert.deepEqual(mod.modify(), 3)
})

test.skip('cond', () => {
    const mod = loadMod(`
        module main:
        
        on {cond} int:
            let a := 3
            
            if a > 2:
                10
            else:
                5
            end
    `)
    assert.deepEqual(mod.cond(), 10, 'cond')
})