import type { Module as ASTModule, Decl, Expr, Param, Stmt } from "./parse.ts";
import { blocktype, code, codesec, export_, exportdesc, exportsec, func, funcidx, funcsec, functype, global, globalidx, globalsec, globaltype, i32, instr, limits, localidx, locals as locals_, mem, memarg, memsec, memtype, module, mut, typeidx, typesec, valtype } from "./wasm.ts"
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

type Type =
    | { tag: 'primitive', handlers: Map<string, Handler>, valtype?: number }
    | { tag: 'ref', type: Type, handlers: Map<string, Handler>, valtype: number }

const TYPES: Record<string, Type & { tag: 'primitive' }> = {
    void: { tag: 'primitive', handlers: new Map() },
    int: { tag: 'primitive', handlers: new Map(), valtype: valtype.i32 },
    bool: { tag: 'primitive', handlers: new Map(), valtype: valtype.i32 },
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
for (const [selector, h] of [...TYPES.int.handlers.entries(), ...TYPES.bool.handlers.entries()]) {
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
function typeSize(type: Type): number {
    return { [valtype.i32]: 4 }[type.valtype!] ?? 0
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

const STACK_BASE = 128;

export class ModuleCompiler {
    modules = new Map();
    handlers: Map<string, Handler> = new Map([
        ["panic", { tag: 'primitive', paramTypes: [], returnType: TYPES.void, bytes: [instr.unreachable], sync: true }],
        ["assert:", {
            tag: 'primitive', paramTypes: [TYPES.bool], returnType: TYPES.void,
            bytes: [instr.if, blocktype.empty, instr.else, instr.unreachable, instr.end],
            sync: true,
        }]
    ]);
    types: ModuleType[] = [];
    funcs: { typeidx: number }[] = [];
    exports: ModuleExport[] = [
        { tag: 'global', name: '$sp', globalidx: 0 },
        { tag: 'memory', name: '$memory', memidx: 0 },
    ];
    globals = {
        sp: {
            index: 0, valtype: valtype.i32, init: [
                instr.i32.const, ...i32(STACK_BASE), instr.end,
            ]
        },
    }
    codes: Bytes[] = [];
    checkType(expected: Type, received: Type) {
        switch (expected.tag) {
            case 'primitive':
                if (received !== expected) throw new Error(`type error`)
                return
            case 'ref':
                if (received.tag !== 'ref') throw new Error(`type error`)
                this.checkType(expected.type, received.type)
        }
    }
    compile(m: ASTModule): Bytes {
        const name = m.name.tag === 'identifier' ? m.name.value : expected('identifier', m.name.tag);
        this.modules.set(name, this);
        this.checkDecls(m.body);
        this.compileHandlers(m.body);

        return module([
            typesec(
                this.types.map(t => functype(
                    t.paramTypes.map(tt => tt.valtype!),
                    t.returnType.valtype ? [t.returnType.valtype] : []
                )),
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

                    const funcidx = this.funcs.length;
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

type Var = { index: number; type: Type }

type LogBytes = Array<number | string>;

type IR2Of<T> = { type: Type } & (
    | { tag: 'void' }
    | { tag: 'const', value: number }
    | { tag: 'get', index: number }
    | { tag: 'param', index: number }
    | { tag: 'ref', index: number }
    | { tag: 'load', index: number }
    | { tag: 'let', index: number, value: T }
    | { tag: 'store', index: number, value: T }
    | { tag: 'drop', value: T }
    | { tag: 'call', handler: Handler, args: T[] }
    | { tag: 'do', body: T[] }
    | { tag: 'if', cond: T, then: T[], else: T[] }
)

type IR2 = IR2Of<{ fix: IR2 }>
const fix = <T>(n: T) => ({ fix: n })

function ir2Builder(module: ModuleCompiler, handler: Handler, params: Param[], body: Stmt[]) {
    const load = (idx: number, type: Type) => ({ tag: 'load', index: idx, type }) as const
    const vars = new Map<string, Var>()

    let currentBlock: IR2[] = []
    let counter = params.length;
    const store = (value: IR2) => {
        const index = counter++;
        currentBlock.push({ tag: 'store', index, value: fix(value), type: TYPES.void })
        return index
    }
    function block(nodes: Stmt[]): IR2 & { tag: 'do' } {
        const parentBlock = currentBlock;
        currentBlock = [];
        let res = null
        for (const node of nodes) {
            res = stmt(node)
        }
        if (res) currentBlock.push(load(res.index, res.type))
        const resultBlock = currentBlock;
        currentBlock = parentBlock;
        return { tag: 'do', body: resultBlock.map(fix), type: res?.type ?? TYPES.void }
    }
    const tee = (value: IR2) => load(store(value), value.type)

    for (const [i, param] of params.entries()) {
        const type = handler.paramTypes[i];
        const index = store({ tag: 'param', index: i, type })
        vars.set(binding(param.binding), { index, type })
        console.log('set param', index)
    }
    const paramBlock = currentBlock;

    const rootBlock = block(body);
    rootBlock.body = [...paramBlock, ...rootBlock.body.map(b => b.fix)].map(fix)
    module.checkType(handler.returnType, rootBlock.type);
    return rootBlock;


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
            case 'number':
                return tee({ tag: "const", value: node.value, type: TYPES.int })
            case 'string':
                todo();
            case 'boolean':
                return tee({ tag: "const", value: node.value ? 1 : 0, type: TYPES.bool })
            case 'identifier': {
                const v = vars.get(node.value) ?? unknown('var', node.value);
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
            case 'do':
            case 'if':
                todo()
        }
    }

    function binding(node: Expr) {
        if (node.tag !== 'identifier') todo('binding')
        return node.value
    }

    function stmt(node: Stmt) {
        switch (node.tag) {
            case 'expr':
                return expr(node.expr)
            case 'let': {
                const { index, type } = expr(node.expr)
                vars.set(binding(node.binding), { index, type })
                return null;
            }
            case "assign":
                if (node.target.tag === 'call' && node.target.args.length === 0) {
                    expr({ tag: 'call', selector: `${node.target.selector}:`, target: node.target.target, args: [node.expr] })
                    return null
                } else {
                    const { index, type } = expr(node.expr)
                    vars.set(binding(node.target), { index, type })
                    return null
                }
        }
    }
}

function traverse(node: IR2, fn: (before: IR2, after: IR2) => IR2): IR2 {
    switch (node.tag) {
        case 'void':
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
            return fn(node, { ...node, body: traverseArr(node.body, fn) })
        case 'if':
            return fn(node, {
                tag: 'if', type: node.type, cond: fix(traverse(node.cond.fix, fn)),
                then: traverseArr(node.then, fn), else: traverseArr(node.else, fn)
            })
    }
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
    const letIndex = new Map<number, IR2>()
    traverse(node, (node) => {
        if (node.tag === 'let') letIndex.set(node.index, node.value.fix);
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
            case 'void':
            case 'get':
                return src
            default:
                // getCounts.set(node.index, ((getCounts.get(node.index) ?? 0) + 1))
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
                return { tag: 'void', type: TYPES.void, }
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
    for (const [idx, _] of usedLocals) {
        locals.set(idx, nextLocal++);
    }
    const localsCount = nextLocal - paramCount;
    const offsets = new Map();
    let stackOffset = 0;
    for (const [idx, type] of usedMemory) {
        offsets.set(idx, stackOffset);
        stackOffset += typeSize(type);
    }
    // console.log({ locals, offsets, localsCount, stackOffset })
    return { locals, offsets, localsCount, stackOffset }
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
    const { locals, offsets, localsCount, stackOffset } = assignMemory(node, paramCount);

    const SP = [instr.global.get, ...globalidx(module.globals.sp.index)]

    function wasm(node: IR2): LogBytes {
        switch (node.tag) {
            case 'void':
                return []
            case 'const':
                return [`${node.value}`, instr.i32.const, ...i32(node.value)]
            case 'get':
            case 'param':
                if (typeSize(node.type) === 0) { return [] }
                return [`%${node.index}`, instr.local.get, ...localidx(locals.get(node.index))]
            case 'ref':
                return [`ref %${node.index}`, ...SP, instr.i32.const, ...i32(offsets.get(node.index)), instr.i32.add]
            case 'load':
                if (typeSize(node.type) === 0) { return [] }
                return [`load %${node.index}`, ...SP, instr.i32.load, ...memarg(0, offsets.get(node.index))]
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
                    instr.i32.store, ...memarg(0, offsets.get(node.index)),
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
                return ['{', ...node.body.flatMap(n => wasm(n.fix)), '}']
            case 'if':
                return [
                    `if`, ...wasm(node.cond.fix), '{',
                    ...node.then.flatMap(n => wasm(n.fix)),
                    `} else`, instr.else, `{`,
                    ...node.else.flatMap(n => wasm(n.fix)),
                    `}`, instr.end,
                ]
        }
    }

    const bytes = [
        ...(stackOffset ? [
            ...SP, instr.i32.const, ...i32(stackOffset), instr.i32.sub,
            instr.global.set, ...globalidx(module.globals.sp.index),
        ] : []),
        ...wasm(node),
        ...(stackOffset ? [
            ...SP, instr.i32.const, ...i32(stackOffset), instr.i32.add,
            instr.global.set, ...globalidx(module.globals.sp.index),
        ] : []),
        instr.end,
    ]

    return {
        logBytes: bytes,
        bytes: func(
            [locals_(localsCount, valtype.i32)],
            bytes.filter(b => typeof b === 'number')
        )
    }
}


export function compile(module: ASTModule) {
    return Uint8Array.from(new ModuleCompiler().compile(module))
}