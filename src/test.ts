import test from "node:test";
import assert from "assert/strict";
import './parse_test.ts';
import './ir_test.ts'
import { IRGraphWriter } from "./ir.ts";
import { compile } from './index.ts';
import { defineEnum, defineStruct, sizeof, type Type, TYPES } from "./type.ts";
import { instr } from "./wasm.ts";
import { day1 } from "./aoc1.ts";

test('constants', () => {
    const mod = compile(`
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
    const mod = compile(`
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
    const mod = compile(`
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
    const mod = compile(`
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
    const mod = compile(`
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

        on {wild pointer} int{ref}:
            let a := 1
            a{ref}

        on {change seq} (int, int, int):
            let a := 1
            let b := a{ref}
            let a0 := a
            b{deref} := 2
            let a1 := a
            b{deref} := 3
            let a2 := a
            (a0, a1, a2)

    `)
    assert.deepEqual(mod.pointer(), 1, 'pointers')
    assert.deepEqual(mod.change(), 2, 'pointer assign')
    assert.deepEqual(mod["deref method"](), 3, 'deref method')
    assert.deepEqual(mod["wild pointer"](), 1020)
    assert.deepEqual(mod["change seq"](), [1, 2, 3])
})

test('bools', () => {
    const mod = compile(`
        module main:    

        on {ok}:
            test{assert: 1 == 1}
            test{assert: true}
            test{assert: false{!}}
            test{assert: 1 < 2}
            test{assert: (1 > 2) || (1 < 2)}
            test{assert: (true && false) == false}

        on {throws}:
            test{assert: 1 == 0}
            test{assert: 1 == 1}
    `)
    assert.doesNotThrow(() => { mod.ok() })
    assert.throws(() => { mod.throws() })
})

test('blocks', () => {
    const mod = compile(`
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
    const mod = compile(`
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

        on {mem} int:
            let a := 1
            let b := a{ref}

            b{deref} := 10

            if a > 2:
                a := 3
            end
            a

        on {mem inner} int:
            let a := 1
            if a < 10:
                let b := a{ref}
                a := 3
                b{deref} := 4
            end
            a
    `)

    assert.deepEqual(mod.cond(), 10, 'cond')
    assert.deepEqual(mod["phi:"](1), 11, 'phi if')
    assert.deepEqual(mod["phi:"](10), 7, 'phi else')
    assert.deepEqual(mod.mem(), 3, "memory vars without phi")
    assert.deepEqual(mod["mem inner"](), 4, "mem inner")
})

test('while', () => {
    const mod = compile(`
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
    const mod = compile(`
        module main: 

        on {logs}:
            native{log int: 420}
            native{log: "hello, world!"}

        on {panics} int:
            native{panic}
            3
    `)
    assert.throws(() => { mod.panics() })
    mod.logs();
})

test("floats", () => {
    const mod = compile(`
        module main:

        on {idiv} int:
            3 / 2

        on {fdiv} float:
            3.0 / 2.0 

        end
    `)
    assert.deepEqual(mod.idiv(), 1)
    assert.deepEqual(mod.fdiv(), 1.5)
})

test('tuples', () => {
    const mod = compile(`
        module main:
        
        on {pair} (int, int):
            (1, 2)

        on {field} int:
            (1, 2){1}

        on {left: pair (int, int)} int:
            pair{0}

        on {var} (int, int):
            let a := main{pair}
            let l := a{0}
            let r := a{1}
            (r, l)

        on {nested} ((int, int), int):
            let a := (main{pair}, (20, 40))
            let r := a{1}
            let ll := a{0}{0}
            (r, ll)

        on {ptr} (int, int):
            let a := (10, 20)
            let b := a{ref}

            a

        on {swap: ptr (int, int){ref}}:
            let l := ptr{deref}{0}
            let r := ptr{deref}{1}
            ptr{deref} := (r, l) 

        on {use swap} (int, int):
            let pair := (10, 20)
            main{swap: pair{ref}}
            
            pair

        on {focus} int:
            let pair := (10, 20)
            let ptr := pair{ref}

            ptr{0}{deref} := 30

            pair{0}

    `)
    assert.deepEqual(mod.pair(), [1, 2])
    assert.deepEqual(mod.field(), 2)
    assert.deepEqual(mod["left:"](4, 5), 4)
    assert.deepEqual(mod.var(), [2, 1])
    assert.deepEqual(mod.nested(), [20, 40, 1])
    assert.deepEqual(mod.ptr(), [10, 20])
    assert.deepEqual(mod["use swap"](), [20, 10])

    assert.deepEqual(mod.focus(), 30)
})

test.skip('heap', () => {
    const mod = compile(`
        module main:
        
        on {heap} int:
            let a := (123, 456){new}
            a{1}{deref}

        on {array: arr int{ref} at: idx int} int{ref}: 
            let base := int{cast: arr}
            int{ref}{cast: base + (idx * 4)}

        on {array} int:
            let arr := (123, 456, 789){new}{as: int{ref}}
            let b := main{array: arr at: 2}
            b{deref}
        
        end
    `)
    assert.deepEqual(mod.heap(), 456)
    assert.deepEqual(mod.array(), 789)
})

test.skip('func ref', () => {
    const mod = compile(`
        module main:
        
        on {foo} int:
            123

        on {main} int:
            let a := func "foo"
            a{call} 
    `)
    assert.deepEqual(mod.foo(), 123)
    assert.deepEqual(mod.main(), 123)
})

test('func ref (IR only)', () => {
    const mod = compile([
        IRGraphWriter.handler('main', 'foo', [], TYPES.int, (ir) => {
            ir.push(ir.int(123))
        }),
        IRGraphWriter.handler('main', 'main', [], TYPES.int, (ir) => {
            const a = ir.let(ir.funcRef("main", "foo", [], TYPES.int))
            ir.push(ir.callRef([a], [], TYPES.int))
        }),
    ])
    // mod.$state.print();
    assert.deepEqual(mod.foo(), 123)
    assert.deepEqual(mod.main(), 123)
})

test('closures (IR)', () => {
    const voidPtr = TYPES.ref(TYPES.void)
    const f = TYPES.funcref([voidPtr, TYPES.int], TYPES.int)
    const ct = TYPES.tuple([f, TYPES.int])
    const ctr = TYPES.ref(ct)
    const loadFocus = (ir: IRGraphWriter, ptr: number, field: number, type: Type) =>
        ir.load(ir.focus(ptr, field, TYPES.ref(type)), type)

    const mod = compile([
        IRGraphWriter.handler('main', '{closure}:', [voidPtr, TYPES.int], TYPES.int, (ir) => {
            const arg = ir.param(voidPtr)
            const value = ir.param(TYPES.int)
            const ctx = ir.let(ir.op('cast:', [arg], ctr, []))
            const ctxVal = ir.let(loadFocus(ir, ctx, 1, TYPES.int))
            ir.push(ir.op('+:', [value, ctxVal], TYPES.int, [instr.i32.add]))
        }),
        IRGraphWriter.handler('main', 'apply:', [voidPtr], TYPES.int, (ir) => {
            const closure = ir.param(voidPtr)
            // treat ref to tuple as ref to first item
            const asFp = ir.op('cast:', [closure], TYPES.ref(TYPES.funcref([], TYPES.int)), [])
            const fptr = ir.let(ir.load(asFp, TYPES.funcref([], TYPES.int)))
            const val = ir.int(123)
            ir.push(ir.callRef([fptr, closure, val], [voidPtr, TYPES.int], TYPES.int))
        }),
        IRGraphWriter.handler('main', 'main', [], TYPES.int, (ir) => {
            const ptr = ir.let(ir.alloca(ct))
            ir.push(ir.store(ptr, ir.tuple([
                ir.funcRef('main', '{closure}:', [voidPtr, TYPES.int], TYPES.int),
                ir.int(10)
            ])))
            ir.push(ir.call('main', 'apply:', [ir.op('cast:', [ptr], voidPtr, [])], TYPES.int))
        })
    ])
    // mod.$state.print();
    assert.deepEqual(mod.main(), 133)
})

test('struct (IR)', () => {
    const { type: Point } = defineStruct('Point', [
        { name: 'x', type: TYPES.int },
        { name: 'y', type: TYPES.int },
    ])
    const refP = TYPES.ref(Point);

    const add = (ir: IRGraphWriter, l: number, r: number) => ir.op('+:', [l, r], TYPES.int, [instr.i32.add])
    const sub = (ir: IRGraphWriter, l: number, r: number) => ir.op('-:', [l, r], TYPES.int, [instr.i32.sub])
    const loadFocus = (ir: IRGraphWriter, ptr: number, field: number, type: Type) =>
        ir.load(ir.focus(ptr, field, TYPES.ref(type)), type)

    const mod = compile([
        IRGraphWriter.handler('main', 'abs:', [TYPES.int], TYPES.int, (ir) => {
            const x = ir.param(TYPES.int);
            const zero = ir.int(0)

            ir.push(ir.if(
                ir.op('<:', [x, zero], TYPES.int, [instr.i32.lt_s]),
                ir.withScope((ir) => ir.push(sub(ir, zero, x))),
                ir.withScope((_) => ir.push(x)),
                TYPES.int,
            ))
        }),
        IRGraphWriter.handler('Point', 'manhattan distance:', [refP, refP], TYPES.int, (ir) => {
            const l = ir.param(refP)
            const r = ir.param(refP)
            const xs = ir.let(sub(ir, loadFocus(ir, l, 0, TYPES.int), loadFocus(ir, r, 0, TYPES.int)))
            const ys = ir.let(sub(ir, loadFocus(ir, l, 1, TYPES.int), loadFocus(ir, r, 1, TYPES.int)))
            ir.push(add(ir,
                ir.call('main', 'abs:', [xs], TYPES.int),
                ir.call('main', 'abs:', [ys], TYPES.int),
            ))
        }),
        IRGraphWriter.handler('main', 'main', [TYPES.int, TYPES.int], TYPES.int, (ir) => {
            const x = ir.param(TYPES.int)
            const y = ir.param(TYPES.int)
            const l = ir.let(ir.alloca(Point))
            ir.push(ir.store(l, ir.tuple([ir.int(123), ir.int(456)], Point)))
            const r = ir.let(ir.alloca(Point))
            ir.push(ir.store(r, ir.tuple([x, y], Point)))

            ir.push(ir.call('Point', 'manhattan distance:', [l, r], TYPES.int))
        })
    ])
    // mod.$state.print();
    assert.deepEqual(mod.main(123, 456), 0)
    assert.deepEqual(mod.main(0, 456), 123)
    assert.deepEqual(mod.main(0, 0), 123 + 456)
})

test('interface (IR)', () => {
    const voidPtr = TYPES.ref(TYPES.void)
    const debugFn = TYPES.funcref([voidPtr], TYPES.void)
    const Debug = TYPES.tuple([debugFn]);
    const { type: Foo } = defineStruct('Foo', [
        { name: 'foo', type: TYPES.int },
    ])
    const { type: Bar } = defineStruct('Bar', [
        { name: 'bar', type: TYPES.bool },
        { name: 'baz', type: TYPES.string }
    ])
    const mod = compile([
        IRGraphWriter.handler('Debug', 'log:', [voidPtr, TYPES.ref(Debug)], TYPES.void, (ir) => {
            const value = ir.param(voidPtr)
            const iface = ir.param(TYPES.ref(Debug))
            const fn = ir.loadFocus(iface, 0, debugFn)
            ir.push(ir.callRef([fn, value], [voidPtr], TYPES.void))
        }),
        IRGraphWriter.handler('Foo.Debug', 'log', [voidPtr], TYPES.void, (ir) => {
            const self = ir.param(TYPES.ref(Foo))
            const foo = ir.loadFocus(self, 0, TYPES.int)
            ir.push(ir.call('native', 'log int:', [foo], TYPES.void))
        }),
        { tag: 'impl', key: 'Foo.Debug', items: [{ module: 'Foo.Debug', selector: 'log' }] },
        IRGraphWriter.handler('Bar.Debug', 'log', [voidPtr], TYPES.void, (ir) => {
            const self = ir.param(TYPES.ref(Bar))
            const bar = ir.loadFocus(self, 0, TYPES.bool)
            const baz = ir.loadFocus(self, 1, TYPES.string)
            ir.push(ir.if(bar, ir.withScope((ir) => {
                ir.push(ir.call('native', 'log:', [ir.string("true")], TYPES.void))
                return undefined
            }), ir.withScope(ir => {
                ir.push(ir.call('native', 'log:', [ir.string("false")], TYPES.void))
                return undefined
            }), TYPES.void))
            ir.push(ir.call('native', 'log:', [baz], TYPES.void))
        }),
        { tag: 'impl', key: 'Bar.Debug', items: [{ module: 'Bar.Debug', selector: 'log' }] },
        IRGraphWriter.handler('main', 'main', [], TYPES.void, (ir) => {
            const aFoo = ir.let(ir.alloca(Foo))
            ir.push(ir.store(aFoo, ir.tuple([
                ir.int(123)
            ], Foo)))
            const aBar = ir.let(ir.alloca(Bar))
            ir.push(ir.store(aBar, ir.tuple([
                ir.const(0, TYPES.bool),
                ir.string("hello")
            ], Bar)))

            ir.push(ir.call('Debug', 'log:', [aFoo, ir.impl('Foo.Debug', Debug)], TYPES.void))
            ir.push(ir.call('Debug', 'log:', [aBar, ir.impl('Bar.Debug', Debug)], TYPES.void))
        })
    ])

    mod.main();
})

test('array (IR)', () => {
    const anyIntArr = TYPES.array(TYPES.int, 0)
    const Vec = TYPES.tuple([TYPES.int, TYPES.ref(anyIntArr)])
    const mod = compile([
        IRGraphWriter.handler('main', 'sum:from index:with state:', [Vec, TYPES.int, TYPES.int], TYPES.int, (ir) => {
            const arr = ir.param(Vec)
            const index = ir.param(TYPES.int)
            const state = ir.param(TYPES.int)
            const length = ir.let(ir.extract(arr, 0, TYPES.int))
            const ptr = ir.let(ir.extract(arr, 1, TYPES.ref(anyIntArr)))
            ir.push(ir.if(
                ir.op('==:', [index, length], TYPES.bool, [instr.i32.eq]),
                ir.withScope(ir => {
                    return ir.push(state)
                }), ir.withScope(ir => {
                    const value = ir.load(ir.index(ptr, index, TYPES.ref(TYPES.int)), TYPES.int)
                    return ir.push(ir.call('main', 'sum:from index:with state:', [
                        arr,
                        ir.op('+:', [index, ir.int(1)], TYPES.int, [instr.i32.add]),
                        ir.op('+:', [state, value], TYPES.int, [instr.i32.add]),
                    ], TYPES.int))
                }), TYPES.int))
        }),
        IRGraphWriter.handler('main', 'sum:', [Vec], TYPES.int, (ir) => {
            const arr = ir.param(Vec)
            ir.push(ir.call('main', 'sum:from index:with state:',
                [arr, ir.int(0), ir.int(0)],
                TYPES.int))
        }),
        IRGraphWriter.handler('main', 'sum loop:', [Vec], TYPES.int, (ir) => {
            const arr = ir.param(Vec)
            const length = ir.let(ir.extract(arr, 0, TYPES.int))
            const ptr = ir.let(ir.extract(arr, 1, TYPES.ref(anyIntArr)))
            const sum = ir.phi(TYPES.int)
            const index = ir.phi(TYPES.int)
            ir.push(ir.phiResolve(sum, 0, ir.int(0)));
            ir.push(ir.phiResolve(index, 0, ir.int(0)));
            ir.push(ir.while(ir.beforeWhile(), ir.withScope((ir) => {
                return ir.push(ir.op('<:', [index, length], TYPES.bool, [instr.i32.lt_s]));
            }), ir.withScope((ir) => {
                const value = ir.load(ir.index(ptr, index, TYPES.ref(TYPES.int)), TYPES.int);
                ir.push(ir.phiResolve(sum, 2, ir.op('+:', [sum, value], TYPES.int, [instr.i32.add])));
                ir.push(ir.phiResolve(index, 2, ir.op('+:', [index, ir.int(1)], TYPES.int, [instr.i32.add])));
                return undefined
            })))
            ir.push(sum)
        }),
        IRGraphWriter.handler('main', 'main', [], TYPES.tuple([TYPES.int, TYPES.int]), (ir) => {
            const arr4 = TYPES.array(TYPES.int, 4)
            const arr = ir.let(ir.alloca(arr4))
            ir.push(ir.store(arr, ir.tuple([
                ir.int(10),
                ir.int(20),
                ir.int(30),
                ir.int(40),
            ], arr4)))
            const vec = ir.let(ir.tuple([ir.int(4), arr,]))

            ir.push(ir.tuple([
                ir.call('main', 'sum:', [vec], TYPES.int),
                ir.call('main', 'sum loop:', [vec], TYPES.int),
            ]));
        })
    ])

    // mod.$state.print()
    assert.deepEqual(mod.main(), [100, 100])
})

test('enums (IR)', () => {
    let ptrExpr = TYPES.ref({ tag: 'aggregate', items: [], id: 'Expr' })
    const Expr = defineEnum('Expr', [
        { selector: 'number:', fields: [TYPES.int] },
        { selector: 'add:to:', fields: [ptrExpr, ptrExpr] }
    ])
    ptrExpr = TYPES.ref(Expr.type)
    const mod = compile([
        IRGraphWriter.handler('Expr', 'number:', [TYPES.int], ptrExpr, (ir) => {
            const value = ir.param(TYPES.int);
            const expr = ir.let(ir.call('memory', 'malloc:', [ir.int(sizeof(Expr.type))], ptrExpr))
            ir.push(ir.store(
                ir.focus(expr, 0, TYPES.ref(TYPES.int)),
                ir.int(Expr.tags.get('number:')!),
            ))
            ir.push(ir.store(
                ir.focus(expr, Expr.fields.get('number:')![0], TYPES.ref(TYPES.int)),
                value
            ))
            ir.push(expr)
        }),
        IRGraphWriter.handler('Expr', 'add:to:', [ptrExpr, ptrExpr], ptrExpr, (ir) => {
            const l = ir.param(ptrExpr)
            const r = ir.param(ptrExpr)
            const expr = ir.let(ir.call('memory', 'malloc:', [ir.int(sizeof(Expr.type))], ptrExpr))
            ir.push(ir.store(
                ir.focus(expr, 0, TYPES.ref(TYPES.int)),
                ir.int(Expr.tags.get('add:to:')!),
            ))
            ir.push(ir.store(
                ir.focus(expr, Expr.fields.get('add:to:')![0], TYPES.ref(ptrExpr)),
                l
            ))
            ir.push(ir.store(
                ir.focus(expr, Expr.fields.get('add:to:')![1], TYPES.ref(ptrExpr)),
                r
            ))
            ir.push(expr)
        }),
        IRGraphWriter.handler('Expr', 'eval', [ptrExpr], TYPES.int, (ir) => {
            const expr = ir.param(ptrExpr)
            const tag = ir.loadFocus(expr, 0, TYPES.int)
            ir.push(ir.if(
                ir.op('==:', [tag, ir.int(Expr.tags.get('number:')!)], TYPES.bool, [instr.i32.eq]),
                ir.withScope((ir) => {
                    return ir.push(ir.loadFocus(expr, Expr.fields.get('number:')![0], TYPES.int))
                }),
                ir.withScope((ir) => {
                    const l = ir.loadFocus(expr, Expr.fields.get('add:to:')![0], ptrExpr)
                    const r = ir.loadFocus(expr, Expr.fields.get('add:to:')![1], ptrExpr)
                    return ir.push(ir.op('+:', [
                        ir.call('Expr', 'eval', [l], TYPES.int),
                        ir.call('Expr', 'eval', [r], TYPES.int),
                    ], TYPES.int, [instr.i32.add]))
                }),
                TYPES.int,
            ))
        }),
        IRGraphWriter.handler('main', 'main', [], TYPES.int, (ir) => {
            const expr = ir.let(
                ir.call('Expr', 'add:to:', [
                    ir.call('Expr', 'add:to:', [
                        ir.call('Expr', 'number:', [ir.int(10)], ptrExpr),
                        ir.call('Expr', 'number:', [ir.int(20)], ptrExpr),
                    ], ptrExpr),
                    ir.call('Expr', 'number:', [ir.int(30)], ptrExpr),
                ], ptrExpr)
            )
            ir.push(ir.call('Expr', 'eval', [expr], TYPES.int))
        })
    ])

    // mod.$state.print()
    assert.deepEqual(mod.main(), 60)
})

test('string comparison', () => {
    const mod = compile(`
        module main: 
        
        on {main}:
            let a := "foo" 
            test{assert: a == a}
            test{assert: a == "foo"}
            test{assert: "foo" != "food"}
            test{assert: "foo" != "fo"}
    `)
    mod.main()
})

test('reflection (IR)', () => {
    const mod = compile([
        IRGraphWriter.handler('main', 'foo', [], TYPES.int, (ir) => {
            ir.push(ir.int(123))
        }),
        IRGraphWriter.handler('main', 'main', [], TYPES.int, (ir) => {
            const fn = ir.let(ir.call('reflect', "module:selector:", [
                ir.string('main'),
                ir.string('foo')
            ], TYPES.funcref([], TYPES.int)))

            ir.push(ir.callRef([fn], [], TYPES.int))
        })
    ])
    assert.deepEqual(mod.main(), 123)
})

test('aoc 2025 day 1', () => {
    const eq = (ir: IRGraphWriter, l: number, r: number) => ir.op('==:', [l, r], TYPES.bool, [instr.i32.eq]);
    const lte = (ir: IRGraphWriter, l: number, r: number) => ir.op('<:', [l, r], TYPES.bool, [instr.i32.le_s]);
    const gte = (ir: IRGraphWriter, l: number, r: number) => ir.op('>=:', [l, r], TYPES.bool, [instr.i32.ge_s]);
    const add = (ir: IRGraphWriter, l: number, r: number) => ir.op('+:', [l, r], TYPES.int, [instr.i32.add]);
    const sub = (ir: IRGraphWriter, l: number, r: number) => ir.op('-:', [l, r], TYPES.int, [instr.i32.sub]);
    const mul = (ir: IRGraphWriter, l: number, r: number) => ir.op('*:', [l, r], TYPES.int, [instr.i32.mul]);
    const rem = (ir: IRGraphWriter, l: number, r: number) => ir.op('rem:', [l, r], TYPES.int, [instr.i32.rem_s]);
    const div = (ir: IRGraphWriter, l: number, r: number) => ir.op('/:', [l, r], TYPES.int, [instr.i32.div_s]);

    const mod = compile([
        // L = -1, R = 1, eof = 0
        IRGraphWriter.handler('main', 'direction', [], TYPES.int, (ir) => {
            const ch = ir.let(ir.call('native', 'get char', [], TYPES.int))
            const L = ir.int(76)
            const R = ir.int(82)
            ir.push(ir.if(
                eq(ir, ch, L),
                ir.withScope((ir) => ir.push(ir.int(-1))),
                ir.withScope(ir => ir.push(ir.if(
                    eq(ir, ch, R),
                    ir.withScope((ir) => ir.push(ir.int(1))),
                    ir.withScope((ir) => ir.push(ir.int(0))),
                    TYPES.int,
                ))),
                TYPES.int
            ))
        }),
        IRGraphWriter.handler('main', 'number with state:', [TYPES.int], TYPES.int, (ir) => {
            const sum = ir.param(TYPES.int)
            const digitOffset = ir.int(48)
            const nl = ir.int(10)
            const ch = ir.let(ir.call('native', 'get char', [], TYPES.int))
            ir.push(ir.if(
                eq(ir, ch, nl),
                ir.withScope((ir) => ir.push(sum)),
                ir.withScope((ir) => {
                    const next = add(ir,
                        mul(ir, sum, ir.int(10)),
                        sub(ir, ch, digitOffset)
                    )
                    return ir.push(ir.call('main', 'number with state:', [next], TYPES.int))
                }),
                TYPES.int
            ))
        }),
        IRGraphWriter.handler('main', 'number', [], TYPES.int, (ir) => {
            ir.push(ir.call('main', 'number with state:', [ir.int(0)], TYPES.int))
        }),
        IRGraphWriter.handler('main', 'from:zeroes crossed:', [TYPES.int, TYPES.int], TYPES.int, (ir) => {
            const before = ir.param(TYPES.int)
            const pos = ir.param(TYPES.int)
            const zeroOffset = ir.let(ir.if(
                eq(ir, before, ir.int(0)),
                ir.withScope((ir) => ir.push(ir.int(0))),
                ir.withScope((ir) => ir.push(ir.int(1))),
                TYPES.int
            ));

            ir.push(ir.if(
                lte(ir, pos, ir.int(0)),
                ir.withScope((ir) => ir.push(
                    add(ir, zeroOffset, div(ir, pos, ir.int(-100)))
                )),
                ir.withScope((ir) => ir.push(ir.if(
                    gte(ir, pos, ir.int(100)),
                    ir.withScope(ir => ir.push(div(ir, pos, ir.int(100)))),
                    ir.withScope(ir => ir.push(ir.int(0))),
                    TYPES.int
                ))),
                TYPES.int
            ))
        }),
        IRGraphWriter.handler('main', 'main', [], TYPES.tuple([TYPES.int, TYPES.int]), (ir) => {
            const zeroes = ir.phi(TYPES.int)
            ir.push(ir.phiResolve(zeroes, 0, ir.int(0)))
            const position = ir.phi(TYPES.int)
            ir.push(ir.phiResolve(position, 0, ir.int(50)))
            const direction = ir.phi(TYPES.int)
            ir.push(ir.phiResolve(direction, 0, ir.call('main', 'direction', [], TYPES.int)))
            const zeroesCrossed = ir.phi(TYPES.int)
            ir.push(ir.phiResolve(zeroesCrossed, 0, ir.int(0)))

            ir.push(ir.while(ir.beforeWhile(),
                ir.withScope((ir) => ir.push(direction)), ir.withScope((ir) => {
                    const amount = ir.let(ir.call('main', 'number', [], TYPES.int))
                    const next = ir.let(add(ir, position, mul(ir, amount, direction)))
                    const crossed = ir.let(ir.call('main', 'from:zeroes crossed:', [position, next], TYPES.int))

                    ir.push(ir.phiResolve(zeroesCrossed, 1, add(ir, zeroesCrossed, crossed)))
                    const res = ir.let(rem(ir,
                        add(ir, next, ir.int(100000)),
                        ir.int(100),
                    ))
                    // ir.push(ir.call('native', 'log int:', [direction], TYPES.void))
                    // ir.push(ir.call('native', 'log int:', [amount], TYPES.void))
                    // ir.push(ir.call('native', 'log int:', [next], TYPES.void))
                    // ir.push(ir.call('native', 'log int:', [crossed], TYPES.void))
                    // ir.push(ir.call('native', 'log:', [ir.string('---')], TYPES.void))

                    ir.push(ir.if(
                        eq(ir, res, ir.int(0)),
                        ir.withScope(() => {
                            ir.push(ir.phiResolve(zeroes, 2, add(ir, zeroes, ir.int(1))))
                            return undefined;
                        }),
                        ir.withScope(() => undefined),
                        TYPES.void
                    ))
                    ir.push(ir.phiResolve(position, 1, res))
                    ir.push(ir.phiResolve(direction, 1, ir.call('main', 'direction', [], TYPES.int)))
                    return undefined
                })))
            ir.push(ir.tuple([zeroes, zeroesCrossed]))
        })
    ])

    const test = `L68
L30
R48
L5
R60
L55
L1
L99
R14
L82
`
    mod.$state.print()
    mod.$state.write(`R1000\n`)
    assert.deepEqual(mod.main(), [0, 10], 'R1000')
    mod.$state.write(`L1000\n`)
    assert.deepEqual(mod.main(), [0, 10], 'L1000')
    mod.$state.write(`R50\n`)
    assert.deepEqual(mod.main(), [1, 1], 'R50')
    mod.$state.write(`L50\n`)
    assert.deepEqual(mod.main(), [1, 1], 'L50')
    mod.$state.write(test)
    assert.deepEqual(mod.main(), [3, 6], 'test')
    mod.$state.write(day1)
    assert.deepEqual(mod.main(), [1172, 6932])
})