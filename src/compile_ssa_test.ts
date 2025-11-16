import test from "node:test";
import assert from "assert/strict";
import { parse } from './parse.ts'
import { ModuleCompiler, printIR2, defaultImports, importTree } from './compile_ssa.ts';
import type { IR2, LogBytes } from './compile_ssa.ts'

function loadMod(src: string) {
    const ast = parse(src);
    const mc = new ModuleCompiler()
    const mod = mc.compile(ast, defaultImports);

    const print = () => {
        // printCompiledHandlers(mc.compiledHandlers)
        printLogBytes(mc.logBytes)
    }

    try {
        const instance = new WebAssembly.Instance(
            new WebAssembly.Module(Uint8Array.from(mod)),
            importTree(defaultImports)
        ).exports as any;
        return { ...instance, __print: print }
    } catch (e) {
        print()
        throw e
    }
}

function printLogBytes(logBytes: LogBytes[]) {
    for (const b of logBytes) {
        console.log(b.filter(t => typeof t === 'string').join(' ').replace(/;/g, ';\n'))
    }
}

function printCompiledHandlers(compiledHandlers: IR2[]) {
    for (const h of compiledHandlers) {
        console.log(printIR2(h))
    }
}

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

test('blocks', () => {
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

test('cond', () => {
    const mod = loadMod(`
        module main:
        
        on {cond} int:
            let a := 3
            
            if a > 2:
                10
            else:
                5
            end

        on {phi: a int} int:
            let b := 2
            let c := 3
            if a > 2:
                b := 4
            else:
                b := 5
                c := 6
            end
            b + c

    `)
    assert.deepEqual(mod.cond(), 10, 'cond')
    assert.deepEqual(mod["phi:"](1), 11, 'phi if')
    assert.deepEqual(mod["phi:"](10), 7, 'phi else')
})

test('while', () => {
    const mod = loadMod(`
        module main:
        
        on {factorial: n int} int:
            let count := 1
            let product := 1
            while count <= n:
                product := product * count
                count := count + 1
            end
            product

        on {factorial recursive: n int} int:
            if n == 1:
                n
            else:
                n * main{factorial recursive: n - 1}
            end
    `)
    assert.deepEqual(mod["factorial:"](2), 2)
    assert.deepEqual(mod["factorial:"](3), 6)
    assert.deepEqual(mod["factorial:"](4), 24)
    assert.deepEqual(mod["factorial:"](5), 120)

    assert.deepEqual(mod["factorial recursive:"](5), 120)
})

test('imports', () => {
    const mod = loadMod(`
        module main: 
        
        on {panics} int:
            native{panic}
            3
    `)
    assert.throws(() => { mod.panics() })
})