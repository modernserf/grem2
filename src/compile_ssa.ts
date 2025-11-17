import { parse, type Module as ASTModule, type Decl, type Expr, type Param, type Stmt } from "./parse.ts";
import {
    blocktype, code, codesec, data, datasec, export_, exportdesc, exportsec, f64, func, funcidx, funcsec, functype, global, globalidx,
    globalsec, globaltype, i32, import_, importdesc, importsec, instr, labelidx, limits, localidx, locals as locals_, mem, memarg, memidx, memsec, memtype, module, mut,
    stringLiteralBytes,
    typeidx, typesec, valtype,
    waferStringToJS,
} from "./wasm.ts"
import type { Bytes } from './wasm.ts';

function unreachable(): never {
    throw new Error('unreachable');
}
function todo(message?: string): never {
    throw new Error(message ? `todo: ${message}` : 'todo');
}
function unknown(type: string, name: string | number): never {
    throw new Error(`Unknown ${type} ${name}`)
}
function expected(expected: string, received: string): never {
    throw new Error(`Expected: ${expected} received: ${received}`)
}
function expectedType(expected: Type, received: Type): never {
    throw new Error(`Expected type: ${typeName(expected)} received: ${typeName(received)}`)
}

type Type =
    | { tag: 'primitive', name: string, handlers: Map<string, Handler>, valtype?: number }
    | { tag: 'ref', type: Type, handlers: Map<string, Handler>, valtype: number }

const TYPES: Record<string, Type & { tag: 'primitive' }> = {
    void: { tag: 'primitive', name: 'void', handlers: new Map() },
    int: { tag: 'primitive', name: 'int', handlers: new Map(), valtype: valtype.i32 },
    bool: { tag: 'primitive', name: 'bool', handlers: new Map(), valtype: valtype.i32 },
    float: { tag: 'primitive', name: 'float', handlers: new Map(), valtype: valtype.f64 },
    // for now string is an opaque pointer
    string: { tag: 'primitive', name: 'string', handlers: new Map(), valtype: valtype.i32 },
}
TYPES.int.handlers = new Map([
    ["+:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.add] }],
    ["-:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.sub] },],
    ["*:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.mul] },],
    ["/:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.div_s] },],
    ["==:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.eq] },],
    ["!=:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.ne] },],
    ["<:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.lt_s] },],
    ["<=:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.le_s] },],
    [">:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.gt_s] },],
    [">=:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.ge_s] },],
])
TYPES.bool.handlers = new Map([
    ['!', { tag: 'primitive', paramTypes: [TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.eq_z] }],
    ['&&:', { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.and] }],
    ['||:', { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.or] }],
    ['^^:', { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.xor] }],
    ["==:", { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.eq] },],
    ["!=:", { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.ne] },],
])
TYPES.float.handlers = new Map([
    ["+:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.float, bytes: [instr.f64.add] }],
    ["-:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.float, bytes: [instr.f64.sub] },],
    ["*:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.float, bytes: [instr.f64.mul] },],
    ["/:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.float, bytes: [instr.f64.div] },],
    ["==:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.eq] },],
    ["!=:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.ne] },],
    ["<:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.lt] },],
    ["<=:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.le] },],
    [">:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.gt] },],
    [">=:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.ge] },],
])
for (const [selector, h] of [...TYPES.int.handlers.entries(), ...TYPES.bool.handlers.entries(), ...TYPES.float.handlers]) {
    h.selector = selector
}
function refType(type: Type): Type {
    const self: Type = { tag: 'ref', type, handlers: new Map([]), valtype: valtype.i32 }
    self.handlers.set("deref", {
        tag: 'primitive', paramTypes: [self], returnType: type,
        bytes: [instr.i32.load, ...memarg(0, 0)], selector: "deref",
    })
    self.handlers.set("deref:", {
        tag: 'primitive', paramTypes: [self, type], returnType: TYPES.void,
        bytes: [instr.i32.store, ...memarg(0, 0)], selector: "deref:",
        sync: true,
    })
    return self
}
const refInstr = instr.i32;
function typeSize(type: Type): number {
    return { [valtype.i32]: 4, [valtype.f64]: 8 }[type.valtype!] ?? 0
}
function blocktypeOf(type: Type): number {
    return type.valtype ?? blocktype.empty
}
function instrForType(type: Type) {
    switch (type.valtype) {
        case valtype.i32:
            return instr.i32
        case valtype.f64:
            return instr.f64
        default:
            console.log(type)
            todo()
    }
}
function toBytes(type: Type, value: number): Bytes {
    switch (type.valtype) {
        case valtype.i32:
            return i32(value)
        case valtype.f64:
            return f64(value)
        default:
            todo()
    }
}


type Handler = { paramTypes: Type[], returnType: Type, selector?: string } & (
    | { tag: 'primitive', bytes: Bytes, sync?: boolean }
    | { tag: 'func', funcidx: number }
)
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
    checkType(expected: Type, received: Type) {
        switch (expected.tag) {
            case 'primitive':
                if (received !== expected) expectedType(expected, received)
                return
            case 'ref':
                if (received.tag !== 'ref') expectedType(expected, received)
                this.checkType(expected.type, received.type)
        }
    }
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
                        t.paramTypes.map(tt => tt.valtype!),
                        t.returnType.valtype ? [t.returnType.valtype] : []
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
            default:
                todo('type expr')
        }
    }
    compiledHandlers: IR2[] = [];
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


export type LogBytes = Array<number | string>;

type BlockIndex = number
type BlockOf<T> = { type: Type, block: T[], index: BlockIndex }

type IR2Of<T> = { type: Type } & (
    | { tag: 'const', value: number }
    | { tag: 'get', index: VarIndex }
    | { tag: 'param', index: VarIndex }
    | { tag: 'ref', index: VarIndex }
    | { tag: 'load', index: VarIndex }
    | { tag: 'let', index: VarIndex, value: T }
    | { tag: 'store', index: VarIndex, value: T }
    | { tag: 'drop', value: T }
    | { tag: 'call', handler: Handler, args: T[] }
    | { tag: 'do', body: BlockOf<T> }
    | { tag: 'if', cond: T, then: BlockOf<T>, else: BlockOf<T> }
    | { tag: 'while', cond: BlockOf<T>, body: BlockOf<T> }
)

export type IR2 = IR2Of<{ fix: IR2 }>
type Block = BlockOf<{ fix: IR2 }>
const fix = <T>(n: T) => ({ fix: n })

function typeName(t: Type): string {
    switch (t.tag) {
        case 'primitive':
            return t.name
        case 'ref':
            return `ref ${typeName(t.type)}`
    }
}

function printIR2Block(block: Block): string {
    return `{\n${block.block.map(n => printIR2(n.fix) + ";\n").join("")}}`
}

export function printIR2(node: IR2): string {
    switch (node.tag) {
        case 'const':
            return `${node.value} : ${typeName(node.type)}`
        case 'get':
        case 'param':
            return `%${node.index}`
        case 'ref':
            return `ref ${printIR2}`
        case 'load':
            return `load %${node.index}`
        case 'let':
            return `%${node.index} = ${printIR2(node.value.fix)}`
        case 'store':
            return `store %${node.index} = ${printIR2(node.value.fix)}`
        case 'drop':
            return `drop ${printIR2(node)}`
        case 'call':
            return `call ${node.handler.selector ?? `<fn>`} (${node.args.map(n => printIR2(n.fix)).join(", ")})`
        case 'do':
            return printIR2Block(node.body)
        case 'if':
            return `if ${printIR2(node.cond.fix)} ${printIR2Block(node.then)} else ${printIR2Block(node.else)}`
        case 'while':
            return `while ${printIR2Block(node.cond)} ${printIR2Block(node.body)}`
    }
}

type VarIndex = number;
type Var = { index: VarIndex; type: Type, block: BlockIndex }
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
    let(name: string, index: VarIndex, type: Type) {
        const v = { type, index, block: this.top().block }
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
        const next = this.let(name, index, prev.type)
        if (prev.block !== next.block) {
            this.top().changes.set(name, { prev, next })
        }
        return next
    }
    top(): ScopeFrame {
        return this.frames.at(-1) ?? unreachable()
    }
}

function ir2Builder(module: ModuleCompiler, handler: Handler, params: Param[], body: Stmt[]): IR2 {
    const load = (idx: number, type: Type) => ({ tag: 'load', index: idx, type }) as const
    const scope = new Scope();
    scope.push();

    let currentBlock: IR2[] = []
    let counter = params.length;
    const store = (value: IR2) => {
        const index = counter++;
        currentBlock.push({ tag: 'store', index, value: fix(value), type: TYPES.void })
        return index
    }
    function block(nodes: Stmt[], params: Param[] = []): Block & { changes: Map<string, VarChange> } {
        const parentBlock = currentBlock;
        scope.push();
        currentBlock = [];
        for (const [i, param] of params.entries()) {
            const type = handler.paramTypes[i];
            const index = store({ tag: 'param', index: i, type })
            scope.let(binding(param.binding), index, type)
        }
        let res = null
        for (const node of nodes) {
            res = stmt(node)
        }
        if (res) currentBlock.push(load(res.index, res.type))
        const s = scope.pop();
        const resultBlock = currentBlock;
        currentBlock = parentBlock;
        return { block: resultBlock.map(fix), type: res?.type ?? TYPES.void, index: s.block, changes: s.changes }
    }
    const tee = (value: IR2) => load(store(value), value.type)

    const rootBlock = block(body, params);
    module.checkType(handler.returnType, rootBlock.type);
    return { tag: 'do', body: rootBlock, type: rootBlock.type };

    function callTarget(target: Expr) {
        if (target.tag === 'identifier') {
            const m = module.modules.get(target.value);
            if (m) return { tag: 'module', module: m } as const
        }
        const res = expr(target);
        return { tag: 'expr', expr: res } as const
    }

    function expr(node: Expr): IR2 & { tag: 'load' } {
        switch (node.tag) {
            case 'int':
                return tee({ tag: "const", value: node.value, type: TYPES.int })
            case 'float':
                return tee({ tag: "const", value: node.value, type: TYPES.float })
            case 'string':
                return tee({ tag: "const", value: module.internString(node.value), type: TYPES.string })
            case 'boolean':
                return tee({ tag: "const", value: node.value ? 1 : 0, type: TYPES.bool })
            case 'identifier': {
                const v = scope.get(node.value)
                return load(v.index, v.type)
            }
            case 'call': {
                if (node.selector === 'ref') {
                    const ref = expr(node.target);
                    const type = refType(ref.type);
                    return tee({ tag: 'ref', index: ref.index, type })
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
                        handler = tgt.expr.type.handlers.get(node.selector) ?? unknown('handler', node.selector)
                        break
                }
                for (const [i, paramType] of handler.paramTypes.entries()) {
                    module.checkType(paramType, args[i].type)
                }
                return tee({ tag: 'call', handler, args: args.map(fix), type: handler.returnType })
            }
            case 'do': {
                const res = block(node.block)
                for (const [name, { next }] of res.changes) {
                    scope.assign(name, next.index)
                }
                return tee({ tag: 'do', type: res.type, body: res })
            }
            case 'if': {
                if (node.conds.length > 1) todo('else if')
                const c = expr(node.conds[0].cond)
                module.checkType(TYPES.bool, c.type)
                const t = block(node.conds[0].then)
                const e = block(node.else)
                module.checkType(t.type, e.type)
                const changeKeys = new Set([...t.changes.keys(), ...e.changes.keys()])

                for (const k of changeKeys) {
                    const left = t.changes.get(k)?.next! ?? scope.get(k)
                    const right = e.changes.get(k)?.next! ?? scope.get(k)
                    const next = counter++
                    t.block.push(fix({
                        tag: 'store', type: TYPES.void, index: next,
                        value: fix({ tag: 'load', type: left.type, index: left.index })
                    }))
                    e.block.push(fix({
                        tag: 'store', type: TYPES.void, index: next,
                        value: fix({ tag: 'load', type: right.type, index: right.index })
                    }))
                    scope.assign(k, next)
                }
                return tee({ tag: 'if', cond: fix(c), then: t, else: e, type: t.type })
            }

        }
    }

    function binding(node: Expr) {
        if (node.tag !== 'identifier') todo('binding')
        return node.value
    }

    function stmt(node: Stmt): IR2 & { tag: 'load' } | null {
        switch (node.tag) {
            case 'expr':
                return expr(node.expr)
            case 'let': {
                const { index, type } = expr(node.expr)
                scope.let(binding(node.binding), index, type)
                return null;
            }
            case "assign":
                if (node.target.tag === 'call' && node.target.args.length === 0) {
                    expr({ tag: 'call', selector: `${node.target.selector}:`, target: node.target.target, args: [node.expr] })
                    return null
                } else {
                    const { index, type } = expr(node.expr)
                    const res = scope.assign(binding(node.target), index)
                    module.checkType(res.type, type)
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
                    body2.block.push(fix({
                        tag: 'store', type: TYPES.void, index: v.prev.index,
                        value: fix({ tag: 'load', type: v.next.type, index: v.next.index })
                    }))
                }

                const cond = block([{ tag: 'expr', expr: node.cond }])

                currentBlock.push({ tag: 'while', type: TYPES.void, cond, body: body2 })
                return null
            }

        }
    }
}

function traverse(node: IR2, fn: (before: IR2, after: IR2) => IR2): IR2 {
    switch (node.tag) {
        case 'const':
        case 'get':
        case 'param':
        case 'load':
        case 'ref':
            return fn(node, node)
        case 'let':
        case 'store':
        case 'drop':
            return fn(node, { ...node, value: fix(traverse(node.value.fix, fn)) })
        case 'call':
            return fn(node, { ...node, args: traverseArr(node.args, fn) })
        case 'do':
            return fn(node, { ...node, body: traverseBlock(node.body, fn) })
        case 'if':
            return fn(node, {
                tag: 'if', type: node.type, cond: fix(traverse(node.cond.fix, fn)),
                then: traverseBlock(node.then, fn), else: traverseBlock(node.else, fn),
            })
        case 'while':
            return fn(node, { ...node, cond: traverseBlock(node.cond, fn), body: traverseBlock(node.body, fn) })
    }
}
const traverseBlock = (block: Block, fn: (before: IR2, after: IR2) => IR2): Block => {
    return { ...block, block: block.block.map(n => fix(traverse(n.fix, fn))) }
}
const traverseArr = (arr: { fix: IR2 }[], fn: (before: IR2, after: IR2) => IR2) =>
    arr.map((n) => fix(traverse(n.fix, fn)))

function countRefs(node: IR2): Set<number> {
    const refs = new Set<number>()
    traverse(node, (n) => {
        if (n.tag === 'ref') refs.add(n.index)
        return n
    })
    return refs
}

function preferLocals(node: IR2) {
    const refTaken = countRefs(node);
    return traverse(node, (_, node) => {
        switch (node.tag) {
            case 'load':
                if (refTaken.has(node.index)) return node
                return { tag: 'get', index: node.index, type: node.type, }
            case 'store':
                if (refTaken.has(node.index)) return node
                // if (node.value.fix.tag === 'param') return { tag: 'void', type: TYPES.void, }
                return { tag: 'let', index: node.index, value: node.value, type: TYPES.void, }
            default:
                return node
        }
    })
}

function indexLets(node: IR2) {
    const letIndex = new Map<number, IR2 | { tag: 'phi' }>()
    traverse(node, (node) => {
        if (node.tag !== 'let') return node
        if (letIndex.has(node.index)) {
            letIndex.set(node.index, { tag: 'phi' })
        } else {
            letIndex.set(node.index, node.value.fix);
        }
        return node
    })
    return letIndex;
}

function inlineGets(node: IR2) {
    const letIndex = indexLets(node);
    return traverse(node, (_, node) => {
        if (node.tag !== 'get') return node;
        const src = letIndex.get(node.index);
        if (!src) return node;
        switch (src.tag) {
            case 'const':
            case 'param':
            case 'ref':
            case 'get':
                return src
            default:
                return node
        }
    })
}

function countGets(node: IR2) {
    const getCounts = new Map<number, number>()
    traverse(node, (node) => {
        if (node.tag === 'get') {
            getCounts.set(node.index, ((getCounts.get(node.index) ?? 0) + 1))
        }
        return node
    })
    return getCounts;
}

function pruneUnusedLets(node: IR2) {
    const getCounts = countGets(node)
    return traverse(node, (_, node) => {
        if (node.tag !== 'let') return node
        // TODO: handle single uses, tee
        if (getCounts.has(node.index)) return node
        switch (node.value.fix.tag) {
            case 'let':
            case 'store':
            case 'drop':
                return node.value.fix
            case 'call':
            case 'if':
            case 'do':
                if (typeSize(node.type) === 0) return node.value.fix;
                return { tag: 'drop', value: node.value, type: TYPES.void, }
            default:
                return { tag: 'const', value: 0, type: TYPES.void }
        }
    })
}

function assignMemory(node: IR2, paramCount: number) {
    const usedMemory = new Map()
    const usedLocals = new Map()
    traverse(node, (node) => {
        switch (node.tag) {
            case 'store':
                usedMemory.set(node.index, node.value.fix.type)
                break
            case 'let':
                usedLocals.set(node.index, node.value.fix.type)
                break
        }
        return node
    })

    const locals = new Map();
    for (let i = 0; i < paramCount; i++) {
        locals.set(i, i);
    }
    let nextLocal = paramCount;
    const byValtype = Map.groupBy(usedLocals, ([_, type]) => type.valtype)

    const localCounts = new Map()
    for (const [valtype, items] of byValtype) {
        if (!valtype) continue
        localCounts.set(valtype, items.length);
        for (const [idx, _] of items) {
            locals.set(idx, nextLocal++);
        }
    }
    const offsets = new Map();
    let stackOffset = 0;
    for (const [idx, type] of usedMemory) {
        offsets.set(idx, stackOffset);
        stackOffset += typeSize(type);
    }
    return { localCounts, locals, offsets, stackOffset }
}

function pipe<T>(init: T, ...fns: ((t: T) => T)[]): T {
    return fns.reduce((prev, fn) => fn(prev), init)
}

function compile2(
    module: ModuleCompiler,
    handler: Handler,
    initNode: IR2,
): { bytes: Bytes, logBytes: LogBytes } {
    const node = pipe(
        initNode,
        preferLocals,
        inlineGets,
        pruneUnusedLets,
    )

    const paramCount = handler.paramTypes.length;
    const { locals, offsets, localCounts, stackOffset } = assignMemory(node, paramCount);

    const SP = [instr.global.get, ...globalidx(module.globals.sp.index)]

    function wasm(node: IR2): LogBytes {
        switch (node.tag) {
            case 'const':
                if (typeSize(node.type) === 0) { return [] }
                return [`${node.value}`, instrForType(node.type).const, ...toBytes(node.type, node.value)]
            case 'get':
            case 'param':
                if (typeSize(node.type) === 0) { return [] }
                return [`%${node.index}`, instr.local.get, ...localidx(locals.get(node.index))]
            case 'ref':
                return [`ref %${node.index}`, ...SP, refInstr.const, ...i32(offsets.get(node.index)), refInstr.add]
            case 'load':
                if (typeSize(node.type) === 0) { return [] }
                return [`load %${node.index}`, ...SP, instrForType(node.type).load, ...memarg(0, offsets.get(node.index))]
            case 'let':
                if (typeSize(node.value.fix.type) === 0) { return [...wasm(node.value.fix), ';'] }
                return [
                    `%${node.index} = `, ...wasm(node.value.fix), ";",
                    instr.local.set, ...localidx(locals.get(node.index))
                ]
            case 'store':
                if (typeSize(node.value.fix.type) === 0) { return [...wasm(node.value.fix), ';'] }
                return [
                    `store %${node.index}`, ...SP, "=", ...wasm(node.value.fix), ";",
                    instrForType(node.value.fix.type).store, ...memarg(0, offsets.get(node.index)),
                ]
            case 'drop':
                return [`drop {`, ...wasm(node.value.fix), "}", instr.drop]
            case 'call':
                return [
                    `call ${node.handler.selector} (`, ...node.args.flatMap(n => wasm(n.fix)), ')',
                    ...(node.handler.tag === 'primitive'
                        ? node.handler.bytes
                        : [instr.call, ...funcidx(node.handler.funcidx)])
                ]
            case 'do':
                return ['{', ...wasmBlock(node.body), '}']
            case 'if':
                return [
                    `if`, ...wasm(node.cond.fix), instr.if, blocktypeOf(node.type), '{',
                    ...wasmBlock(node.then),
                    `} else`, instr.else, `{`,
                    ...wasmBlock(node.else),
                    `}`, instr.end,
                ]
            case 'while':
                return [
                    `while`, instr.loop, blocktype.empty,
                    `(`, ...wasmBlock(node.cond), `)`,
                    instr.if, blocktype.empty, `{`,
                    ...wasmBlock(node.body),
                    `}`, instr.br, ...labelidx(1),
                    instr.end,
                    instr.end,
                ]
        }

        function wasmBlock(block: Block): LogBytes {
            return block.block.flatMap(n => wasm(n.fix))
        }
    }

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
}
