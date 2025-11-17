import { parse, type Module as ASTModule, type Decl, type Expr, type Param, type Stmt } from "./parse.ts";
import {
    blocktype, code, codesec, data, datasec, export_, exportdesc, exportsec, f64, func, funcidx, funcsec, functype,
    global, globalidx, globalsec, globaltype, i32, import_, importdesc, importsec, instr, labelidx, limits, localidx,
    locals as locals_, mem, memarg, memidx, memsec, memtype, module, mut, stringLiteralBytes, typeidx, typesec, valtype,
    waferStringToJS,
} from "./wasm.ts"
import type { Bytes } from './wasm.ts';
import { todo, unknown, unreachable, expected } from "./error.ts";
import { refInstr, RefType, TupleType, TYPES } from "./type.ts";
import type { Type, Handler } from "./type.ts";
import { assignMemory, IR, printIR2 } from './ir.ts'

type ModuleType =
    | { tag: 'func', paramTypes: Type[], returnType: Type }
type ModuleExport = { name: string } & (
    | { tag: 'func', funcidx: number }
    | { tag: 'global', globalidx: number }
    | { tag: 'memory', memidx: number }
)

type Import = { module: string, selector: string, paramTypes: Type[], returnType: Type, fn: any }

export function compile(src: string | ASTModule): Record<string, any> {
    const ast = typeof src === "string" ? parse(src) : src
    const $state = {} as any
    const imports = [
        {
            module: 'native', selector: 'panic', paramTypes: [], returnType: TYPES.void,
            fn: () => { throw new Error('panic') },
        },
        {
            module: 'native', selector: 'log int:', paramTypes: [TYPES.int], returnType: TYPES.void,
            fn: (t: number) => console.log(t)
        },
        {
            module: 'native', selector: 'log:', paramTypes: [TYPES.string], returnType: TYPES.void,
            fn: (ptr: number) => console.log(waferStringToJS($state.instance.exports.$memory, ptr))
        }
    ]
    try {
        const mc = new ModuleCompiler()
        $state.print = () => {
            for (const b of mc.logBytes) {
                console.log(b.filter(t => typeof t === 'string').join(' ').replace(/;/g, ';\n'))
            }
        }
        const mod = mc.compile(ast, imports);
        const instance = new WebAssembly.Instance(
            new WebAssembly.Module(Uint8Array.from(mod)),
            importTree(imports)
        )
        $state.instance = instance;

        return { $state, ...instance.exports }
    } catch (e) {
        $state.print()
        throw e
    }
}

export function importTree(imports: Import[]): Record<string, Record<string, any>> {
    const tree: Record<string, Record<string, any>> = {}
    for (const i of imports) {
        tree[i.module] ??= {}
        tree[i.module][i.selector] = i.fn
    }
    return tree
}

type IModule = {
    handlers: Map<string, Handler>
}

const STACK_BASE = 1024;

export class ModuleCompiler {
    modules = new Map<string, IModule>([
        ['native', { handlers: new Map() }]
    ]);
    handlers: Map<string, Handler> = new Map([
        ["assert:", {
            tag: 'primitive', selector: 'assert:', paramTypes: [TYPES.bool], returnType: TYPES.void,
            bytes: [instr.if, blocktype.empty, instr.else, instr.unreachable, instr.end],
            sync: true,
        }]
    ]);
    types: ModuleType[] = [];
    funcs: { typeidx: number }[] = [];
    imports: { module: string, selector: string, typeidx: number }[] = [];
    exports: ModuleExport[] = [
        { tag: 'global', name: '$sp', globalidx: 0 },
        { tag: 'memory', name: '$memory', memidx: 0 },
    ];
    globals = {
        sp: {
            index: 0, valtype: valtype.i32, init: [
                refInstr.const, ...i32(STACK_BASE), instr.end,
            ]
        },
    }
    codes: Bytes[] = [];
    loadImports(imports: Import[]) {
        for (const i of imports) {
            const typeidx = this.types.length;
            const funcidx = this.funcs.length + this.imports.length;
            this.types.push({ tag: 'func', returnType: i.returnType, paramTypes: i.paramTypes })
            this.imports.push({ module: i.module, selector: i.selector, typeidx })
            const m = this.modules.get(i.module) ?? unknown('module', i.module)
            m.handlers.set(i.selector, {
                tag: 'func', selector: i.selector, funcidx,
                paramTypes: i.paramTypes, returnType: i.returnType,
            })
        }
    }
    stringData: number[] = []
    STRING_BASE = 0
    internString(s: string): number {
        const ptr = this.stringData.length + this.STRING_BASE;
        this.stringData.push(...stringLiteralBytes(s))
        return ptr
    }
    tuple(items: Type[]) {
        // TODO: register tuple type so it can be used as blocktype
        return new TupleType(items)
    }
    compile(m: ASTModule, imports: Import[]): Bytes {
        const name = m.name.tag === 'identifier' ? m.name.value : expected('identifier', m.name.tag);
        this.modules.set(name, this);
        this.loadImports(imports);
        this.checkDecls(m.body);
        this.compileHandlers(m.body);

        return module([
            typesec(
                this.types.map(t => {
                    return functype(
                        t.paramTypes.flatMap(tt => tt.valtype()),
                        t.returnType.sizeof() ? t.returnType.valtype() : []
                    )
                }),
            ),
            importsec(
                this.imports.map(i => import_(i.module, i.selector, importdesc.func(i.typeidx)))
            ),
            funcsec(
                this.funcs.map(f => typeidx(f.typeidx)),
            ),
            memsec([mem(memtype(limits.min(1)))]),
            globalsec(
                Object.values(this.globals).map(g =>
                    global(globaltype(g.valtype, mut.var), g.init)
                )
            ),
            exportsec(
                this.exports.map(e => {
                    switch (e.tag) {
                        case 'func':
                            return export_(e.name, exportdesc.func(e.funcidx))
                        case 'global':
                            return export_(e.name, exportdesc.global(e.globalidx))
                        case 'memory':
                            return export_(e.name, exportdesc.mem(e.memidx))
                    }
                })
            ),
            codesec(
                this.codes.map(bytes => code(bytes))
            ),
            datasec([
                data(memidx(0), [instr.i32.const, this.STRING_BASE, instr.end], this.stringData)
            ])
        ])
    }
    checkDecls(body: Decl[]) {
        for (const decl of body) {
            switch (decl.tag) {
                case 'on': {
                    const paramTypes = decl.params.map(param => this.typeExpr(param.type))
                    const returnType = decl.returnType ? this.typeExpr(decl.returnType) : TYPES.void;

                    const typeidx = this.types.length;
                    this.types.push({ tag: 'func', paramTypes, returnType })

                    const funcidx = this.imports.length + this.funcs.length;
                    this.funcs.push({ typeidx })

                    this.exports.push({ tag: 'func', funcidx, name: decl.selector })

                    this.handlers.set(decl.selector,
                        { tag: 'func', selector: decl.selector, paramTypes, returnType, funcidx })
                }
            }
        }
    }
    typeExpr(expr: Expr): Type {
        switch (expr.tag) {
            case 'identifier':
                return TYPES[expr.value] ?? unknown('type', expr.value)
            case 'tuple':
                return this.tuple(expr.items.map(t => this.typeExpr(t)))
            case 'call':
                if (expr.selector === "ref") return new RefType(this.typeExpr(expr.target))
                unknown('type', expr.selector)
            default:
                todo('type expr')
        }
    }
    compiledHandlers: IR[] = [];
    logBytes: LogBytes[] = [];
    compileHandlers(body: Decl[]) {
        for (const decl of body) {
            switch (decl.tag) {
                case 'on': {
                    const handler = this.handlers.get(decl.selector)!
                    const node = ir2Builder(this, handler, decl.params, decl.body);
                    const res = compile2(this, handler, node);
                    this.codes.push(res.bytes);
                    this.compiledHandlers.push(node);
                    this.logBytes.push(res.logBytes);
                }
            }
        }
    }
};

type Block = { type: Type, block: IR[] }
type BlockIndex = number;
type VarIndex = number;
type Location = 'locals' | 'memory'
type Var = { index: VarIndex; type: Type, block: BlockIndex, location: Location }
type VarChange = { prev: Var, next: Var }
type ScopeFrame = { vars: Map<string, Var>, block: BlockIndex, changes: Map<string, VarChange> }
class Scope {
    frames: ScopeFrame[] = [];
    blockCounter = 0;
    push() {
        this.frames.push({ vars: new Map(), block: this.blockCounter++, changes: new Map() })
    }
    pop(): ScopeFrame {
        return this.frames.pop() ?? unreachable()
    }
    let(name: string, index: VarIndex, type: Type, location: Location) {
        const v = { type, index, block: this.top().block, location }
        this.top().vars.set(name, v)
        return v
    }
    get(name: string): Var {
        for (let i = this.frames.length - 1; i >= 0; i--) {
            const res = this.frames[i].vars.get(name)
            if (res) return res
        }
        unknown('var', name)
    }
    assign(name: string, index: VarIndex) {
        const prev = this.get(name)
        const next = this.let(name, index, prev.type, prev.location)
        if (prev.block !== next.block) {
            this.top().changes.set(name, { prev, next })
        }
        return next
    }
    top(): ScopeFrame {
        return this.frames.at(-1) ?? unreachable()
    }
}

function ir2Builder(module: ModuleCompiler, handler: Handler, params: Param[], body: Stmt[]): IR {
    const scope = new Scope();
    scope.push();

    let currentBlock: IR[] = []
    let counter = handler.paramTypes.flatMap(p => p.valtype()).length
    const store = (value: IR) => {
        const index = counter++;
        currentBlock.push(IR.store(index, value))
        return index
    }
    function block(nodes: Stmt[], params: Param[] = []): Block & { changes: Map<string, VarChange> } {
        const parentBlock = currentBlock;
        scope.push();
        currentBlock = [];
        let paramIndex = 0;
        for (const [i, param] of params.entries()) {
            const type = handler.paramTypes[i];
            const size = type.valtype().length
            if (size > 1) {
                if (!(type instanceof TupleType)) unreachable()
                // todo recursive
                const tupleIndex = counter++;
                currentBlock.push({
                    tag: 'store',
                    index: tupleIndex,
                    type: TYPES.void,
                    value: IR.tuple(...type.items.map((t, i) => IR.get(t, paramIndex + i)))
                })
                scope.let(binding(param.binding), tupleIndex, type, 'memory')
            } else {
                scope.let(binding(param.binding), paramIndex, type, 'locals')
            }
            paramIndex += size;
        }
        let res: IR | null = null
        for (const node of nodes) {
            // TODO: drop unused stack results from previous expr
            res = stmt(node)
        }
        const s = scope.pop();
        const resultBlock = currentBlock;
        currentBlock = parentBlock;
        return { block: resultBlock, type: res?.type ?? TYPES.void, changes: s.changes }
    }

    const rootBlock = block(body, params);
    handler.returnType.check(rootBlock.type);
    return { tag: 'do', body: rootBlock.block, type: rootBlock.type };

    function callTarget(target: Expr) {
        if (target.tag === 'identifier') {
            const m = module.modules.get(target.value);
            if (m) return { tag: 'module', module: m } as const
        }
        const res = expr(target);
        return { tag: 'expr', expr: res } as const
    }

    function expr(node: Expr): IR {
        switch (node.tag) {
            case 'int':
                return IR.const(TYPES.int, node.value)
            case 'float':
                return IR.const(TYPES.float, node.value)
            case 'string':
                return IR.const(TYPES.string, module.internString(node.value))
            case 'boolean':
                return IR.const(TYPES.bool, node.value ? 1 : 0)
            case 'identifier': {
                const v = scope.get(node.value)
                switch (v.location) {
                    case 'locals':
                        return IR.get(v.type, v.index)
                    case 'memory':
                        return IR.load(v.type, v.index)
                }
            }
            case 'tuple':
                return IR.tuple(...node.items.map(expr))
            case 'call': {
                if (node.selector === 'ref') {
                    const e = expr(node.target);
                    const index = e.tag === 'load' ? e.index : store(e);
                    return IR.ref(e.type, index)
                }

                const tgt = callTarget(node.target)
                const args = node.args.map(expr);
                let handler: Handler
                switch (tgt.tag) {
                    case 'module':
                        handler = tgt.module.handlers.get(node.selector) ?? unknown('handler', node.selector)
                        break
                    case 'expr':
                        args.unshift(tgt.expr)
                        handler = tgt.expr.type.getHandler(node.selector) ?? unknown('handler', node.selector)
                        break
                }
                if (handler.tag === 'field') {
                    return { tag: 'field', field: handler.field, type: handler.returnType, value: args[0], }
                }

                for (const [i, paramType] of handler.paramTypes.entries()) {
                    paramType.check(args[i].type)
                }
                return IR.call(handler, ...args)
            }
            case 'do': {
                const res = block(node.block)
                for (const [name, { next }] of res.changes) {
                    scope.assign(name, next.index)
                }
                return IR.do(...res.block)
            }
            case 'if': {
                if (node.conds.length > 1) todo('else if')
                const c = expr(node.conds[0].cond)
                TYPES.bool.check(c.type)
                const t = block(node.conds[0].then)
                const e = block(node.else)
                t.type.check(e.type)
                const changeKeys = new Set([...t.changes.keys(), ...e.changes.keys()])

                for (const k of changeKeys) {
                    const left = t.changes.get(k)?.next! ?? scope.get(k)
                    const right = e.changes.get(k)?.next! ?? scope.get(k)
                    const next = counter++
                    t.block.push({
                        tag: 'store', type: TYPES.void, index: next,
                        value: { tag: 'load', type: left.type, index: left.index }
                    })
                    e.block.push({
                        tag: 'store', type: TYPES.void, index: next,
                        value: { tag: 'load', type: right.type, index: right.index }
                    })
                    scope.assign(k, next)
                }
                return IR.if(c, t.block, e.block)
            }

        }
    }

    function binding(node: Expr) {
        if (node.tag !== 'identifier') todo('binding')
        return node.value
    }

    function stmt(node: Stmt): IR | null {
        switch (node.tag) {
            case 'expr':
                const e = expr(node.expr)
                currentBlock.push(e)
                return e
            case 'let': {
                const e = expr(node.expr)
                const index = store(e)
                scope.let(binding(node.binding), index, e.type, 'memory')
                return null;
            }
            case "assign":
                if (node.target.tag === 'call' && node.target.args.length === 0) {
                    const e = expr({ tag: 'call', selector: `${node.target.selector}:`, target: node.target.target, args: [node.expr] })
                    currentBlock.push(e)
                    return null
                } else {
                    const e = expr(node.expr)
                    const index = store(e)
                    const res = scope.assign(binding(node.target), index)
                    res.type.check(e.type)
                    return null
                }
            case 'while': {
                // do a first pass of the loop block
                const body1 = block(node.body)
                // add changes to parent block
                for (const [key, v] of body1.changes) {
                    const idx = store({ tag: 'load', type: v.prev.type, index: v.prev.index })
                    scope.assign(key, idx)
                }
                // do a second pass of loop block, which will now reference changed vars
                const body2 = block(node.body)
                // add changes to loop block
                for (const [_, v] of body2.changes) {
                    body2.block.push(IR.store(v.prev.index, IR.load(v.next.type, v.next.index)))
                }

                const cond = block([{ tag: 'expr', expr: node.cond }]).block[0]
                currentBlock.push(IR.while(cond, body2.block))
                return null
            }

        }
    }
}

function pipe<T>(init: T, ...fns: ((t: T) => T)[]): T {
    return fns.reduce((prev, fn) => fn(prev), init)
}

export type LogBytes = Array<number | string>;

function compile2(
    module: ModuleCompiler,
    handler: Handler,
    initNode: IR,
): { bytes: Bytes, logBytes: LogBytes } {
    const node = pipe(
        initNode,
        // preferLocals,
        // inlineGets,
        // pruneUnusedLets,
    )

    const paramCount = handler.paramTypes.flatMap(p => p.valtype()).length;
    const { locals, offsets, localCounts, stackOffset, swapIdx } = assignMemory(node, paramCount);

    const SP = [instr.global.get, ...globalidx(module.globals.sp.index)]

    function wasm(node: IR): LogBytes {
        switch (node.tag) {
            case 'const':
                if (node.type.sizeof() === 0) { return [] }
                return [`${node.value}`, node.type.instr().const, ...node.type.bytes(node.value)]
            case 'tuple':
                return [`(`, ...node.items.flatMap(wasm), `)`]
            case 'get':
                return [`%${node.index}`, instr.local.get, ...localidx(locals.get(node.index)!)]
            case 'ref':
                return [`ref %${node.index}`, ...SP, refInstr.const, ...i32(offsets.get(node.index)), refInstr.add]
            case 'load':
                if (node.type instanceof TupleType) {
                    let offset = offsets.get(node.index)!;
                    const bytes: LogBytes = [`load %${node.index}`]
                    for (const item of node.type.items) {
                        bytes.push(...SP, item.instr().load, ...memarg(0, offset))
                        offset += item.sizeof()
                    }
                    return bytes
                } else {
                    return [`load %${node.index}`, ...SP, node.type.instr().load, ...memarg(0, offsets.get(node.index))]
                }
            case 'let':
                return [
                    `%${node.index} = `, ...wasm(node.value), ";",
                    instr.local.set, ...localidx(locals.get(node.index)!)
                ]
            case 'store':
                if (node.value.type instanceof TupleType) {
                    let offset = offsets.get(node.index)! + node.value.type.sizeof();
                    const bytes: LogBytes = [`store %${node.index} =`, ...wasm(node.value)];

                    for (const item of node.value.type.items.toReversed()) {
                        offset -= item.sizeof()
                        const v = item.valtype()
                        if (v.length !== 1) todo('handle nested tuples')

                        bytes.push(
                            instr.local.set, ...localidx(swapIdx),
                            ...SP, instr.local.get, ...localidx(swapIdx),
                            item.instr().store, ...memarg(0, offset)
                        )
                    }
                    bytes.push(';')
                    return bytes
                } else {
                    return [
                        `store %${node.index}`, ...SP, "=", ...wasm(node.value), ";",
                        node.value.type.instr().store, ...memarg(0, offsets.get(node.index)),
                    ]
                }
            case 'drop':
                return [`drop {`, ...wasm(node.value), "}", instr.drop]
            case 'field':
                if (!(node.value.type instanceof TupleType)) unreachable()
                const v = node.type.valtype()
                if (v.length !== 1) todo('handle nested tuples')

                return [
                    `field ${node.field}`, ...wasm(node.value),
                    ...[...node.value.type.items.entries()].reverse().flatMap(([i, type]) => {
                        if (i === node.field) return [instr.local.set, ...localidx(swapIdx)]
                        return [instr.drop]
                    }),
                    instr.local.get, ...localidx(swapIdx),
                ]

            case 'call': {
                const args = [`call ${node.handler.selector} (`, ...node.args.flatMap(wasm), ')'];
                switch (node.handler.tag) {
                    case 'primitive':
                        return [...args, ...node.handler.bytes]
                    case "func":
                        return [...args, instr.call, ...funcidx(node.handler.funcidx)]
                    case "field": unreachable()
                }
            }
            case 'do':
                return ['{', ...wasmBlock(node.body), '}']
            case 'if':
                return [
                    `if`, ...wasm(node.cond), instr.if, node.type.blocktype(), '{',
                    ...wasmBlock(node.then),
                    `} else`, instr.else, `{`,
                    ...wasmBlock(node.else),
                    `}`, instr.end,
                ]
            case 'while':
                return [
                    `while`, instr.loop, blocktype.empty,
                    `(`, ...wasm(node.cond), `)`,
                    instr.if, blocktype.empty, `{`,
                    ...wasmBlock(node.body),
                    `}`, instr.br, ...labelidx(1),
                    instr.end,
                    instr.end,
                ]
        }

        function wasmBlock(block: IR[]): LogBytes {
            return block.flatMap(wasm)
        }
    }

    try {
        const bytes = [
            ...(stackOffset ? [
                ...SP, refInstr.const, ...i32(stackOffset), refInstr.sub,
                instr.global.set, ...globalidx(module.globals.sp.index),
            ] : []),
            ...wasm(node),
            ...(stackOffset ? [
                ...SP, refInstr.const, ...i32(stackOffset), refInstr.add,
                instr.global.set, ...globalidx(module.globals.sp.index),
            ] : []),
            instr.end,
        ]

        return {
            logBytes: bytes,
            bytes: func(
                [...localCounts].map(([valtype, count]) => locals_(count, valtype)),
                bytes.filter(b => typeof b === 'number')
            )
        }
    } catch (e) {
        console.log(printIR2(node))
        throw e
    }
}
