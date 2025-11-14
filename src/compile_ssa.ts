import type { Module as ASTModule, Decl, Expr, Param, Stmt } from "./parse.ts";
import { blocktype, code, codesec, export_, exportdesc, exportsec, func, funcidx, funcsec, functype, global, globalidx, globalsec, globaltype, i32, instr, limits, localidx, locals, mem, memarg, memsec, memtype, module, mut, typeidx, typesec, valtype } from "./wasm.ts"
import type { Bytes } from './wasm.ts';

function unreachable(): never {
    throw new Error('unreachable');
}
function todo(message?: string): never {
    throw new Error(message ? `todo: ${message}` : 'todo');
}
function unknown(type: string, name: string): never {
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

const STACK_BASE = 64;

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

                    this.handlers.set(decl.selector, { tag: 'func', paramTypes, returnType, funcidx })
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
    compiledHandlers: HandlerCompiler[] = [];
    logBytes: LogBytes[] = [];
    compileHandlers(body: Decl[]) {
        for (const decl of body) {
            switch (decl.tag) {
                case 'on': {
                    const c = new HandlerCompiler(this);
                    c.handler(this.handlers.get(decl.selector)!, decl.params, decl.body);
                    const res = c.compile();
                    this.codes.push(res.bytes);
                    this.compiledHandlers.push(c);
                    this.logBytes.push(res.logBytes);
                }
            }
        }
    }
};

type IRNode = {
    type: Type,
    sync?: boolean,
    storage?: Storage,
} & (
        | { tag: 'const', value: number }
        | { tag: 'ref', ref: number }
        | { tag: 'call', selector: string, handler: Handler, args: number[] }
        | { tag: 'param' }
        | { tag: 'void' }
        | { tag: 'if', cond: number, then: number, else: number }
        // | { tag: 'phi', left: number, right: number }
    )
type Storage =
    | { tag: 'const', value: number }
    | { tag: 'local', localidx: number }
    | { tag: 'param', localidx: number }
    | { tag: 'memory', offset: number }

type Var = { index: number; type: Type }

type LogBytes = Array<number | string>;

export class HandlerCompiler {
    nodes: IRNode[] = []
    returnNode = 0;
    vars: Map<string, Var> = new Map();
    module: ModuleCompiler;
    constructor(module: ModuleCompiler) {
        this.module = module;
    }
    push(node: IRNode): number {
        const index = this.nodes.length;
        this.nodes.push(node)
        return index
    }
    getVar(name: string): Var {
        return this.vars.get(name) ?? unknown('var', name)
    }
    initVar(name: string, index: number) {
        if (this.vars.has(name)) throw new Error(`duplicate var ${name}`);
        this.vars.set(name, { index, type: this.nodes[index].type })
    }
    updateVar(name: string, index: number) {
        const v = this.getVar(name)
        this.module.checkType(v.type, this.nodes[index].type)
        v.index = index
    }
    handler(handler: Handler, params: Param[], body: Stmt[]) {
        for (const [i, param] of params.entries()) {
            const type = handler.paramTypes[i];
            const binding = this.binding(param.binding);
            const id = this.push({ tag: 'param', type })
            this.initVar(binding, id);
        }

        const returnValue = this.block(body);
        if (returnValue) {
            this.module.checkType(handler.returnType, this.nodes[returnValue.expr].type);
            this.returnNode = returnValue.expr
        } else {
            this.module.checkType(handler.returnType, TYPES.void);
            this.returnNode = this.push({ tag: 'void', type: TYPES.void, sync: true })
        }
    }
    block(block: Stmt[]): { expr: number } | null {
        let returnValue: { expr: number } | null = null
        for (const stmt of block) {
            returnValue = this.stmt(stmt)
        }
        return returnValue
    }
    stmt(stmt: Stmt): { expr: number } | null {
        switch (stmt.tag) {
            case 'expr': {
                const expr = this.expr(stmt.expr)
                return { expr }
            }
            case 'let': {
                const expr = this.expr(stmt.expr);
                const binding = this.binding(stmt.binding)
                this.initVar(binding, expr)
                return null
            }
            case 'assign': {
                if (stmt.target.tag === 'call' && stmt.target.args.length === 0) {
                    this.callExpr(`${stmt.target.selector}:`, stmt.target.target, [stmt.expr])
                    return null
                }
                const expr = this.expr(stmt.expr);
                const binding = this.binding(stmt.target)
                this.updateVar(binding, expr)
                return null
            }
        }
    }
    expr(expr: Expr): number {
        switch (expr.tag) {
            case 'number':
                return this.push({ tag: 'const', value: expr.value, type: TYPES.int })
            case 'boolean':
                return this.push({ tag: 'const', value: expr.value ? 1 : 0, type: TYPES.bool })
            case 'string':
                todo('strings')
            case 'identifier':
                return this.getVar(expr.value).index
            case 'call':
                return this.callExpr(expr.selector, expr.target, expr.args);
            case 'if':
                return this.ifExpr(expr.conds, expr.else)
        }
    }
    ifExpr(conds: { cond: Expr, then: Stmt[] }[], else_: Stmt[]): number {
        if (conds.length > 1) todo('else if');
        const c = this.expr(conds[0].cond);
        this.module.checkType(TYPES.bool, this.nodes[c].type);

        const t = this.block(conds[0].then)?.expr ?? todo('void then/else')
        const e = this.block(else_)?.expr ?? todo();
        this.module.checkType(this.nodes[t].type, this.nodes[e].type);
        return this.push({ tag: 'if', cond: c, then: t, else: e, type: this.nodes[t].type })
    }
    callExpr(selector: string, target: Expr, args: Expr[]): number {
        if (selector === 'ref') {
            const ref = this.expr(target);
            const type = refType(this.nodes[ref].type);
            return this.push({ tag: 'ref', ref, type })
        }
        const tgt = this.callTarget(target)
        const argIds = args.map(arg => this.expr(arg));
        let handler: Handler
        switch (tgt.tag) {
            case 'module':
                handler = tgt.module.handlers.get(selector) ?? unknown('handler', selector)
                break
            case 'expr':
                argIds.unshift(tgt.idx);
                handler = this.nodes[tgt.idx].type.handlers.get(selector) ?? unknown('handler', selector)
                break
        }
        for (const [i, paramType] of handler.paramTypes.entries()) {
            const argType = this.nodes[argIds[i]].type;
            this.module.checkType(paramType, argType)
        }
        let sync = false
        switch (handler.tag) {
            case 'primitive':
                sync = handler.sync ?? false
                break
            // TODO: pure funcs
            case 'func':
                sync = true
        }
        const res = this.push({ tag: 'call', selector, handler, args: argIds, type: handler.returnType, sync })
        return res
    }
    callTarget(target: Expr) {
        if (target.tag === 'identifier') {
            const module = this.module.modules.get(target.value);
            if (module) return { tag: 'module', module } as const
        }
        const idx = this.expr(target);
        const type = this.nodes[idx].type;
        return { tag: 'expr', idx, type } as const
    }
    binding(binding: Expr): string {
        if (binding.tag !== 'identifier') throw new Error('expected binding')
        return binding.value
    }

    compile(): { bytes: Bytes, logBytes: LogBytes } {
        // find refs
        const refTaken = new Set<number>();
        for (const node of this.nodes) {
            if (node.tag === 'ref') {
                refTaken.add(node.ref)
            }
        }

        // get storage
        let localsCount = 0;
        let paramsCount = 0;
        let stackOffset = 0;
        for (const [idx, node] of this.nodes.entries()) {
            if (typeSize(node.type) === 0) continue;
            if (node.tag === 'param') {
                const localidx = localsCount++;
                paramsCount++;
                node.storage = { tag: 'param', localidx }
                continue
            }
            if (refTaken.has(idx)) {
                const offset = stackOffset;
                stackOffset += typeSize(node.type);
                node.storage = { tag: 'memory', offset }
                continue
            }
            if (node.tag === 'const') {
                node.storage = { tag: 'const', value: node.value }
                continue;
            }

            const localidx = localsCount++;
            node.storage = { tag: 'local', localidx }
        }

        // write wasm
        const bytes: LogBytes[] = []
        bytes.push(this.wPrologue(stackOffset))

        const get = (nodeIdx: number) => {
            const node = this.nodes[nodeIdx]
            if (!node.storage) return;
            switch (node.storage.tag) {
                case 'const':
                    bytes.push(this.wConst(node.storage.value))
                    break
                case 'local':
                case 'param':
                    bytes.push(this.wGet(node.storage.localidx))
                    break
                case 'memory':
                    bytes.push(this.wMemGet(node.storage.offset))
                    break
            }
        }

        for (const node of this.nodes) {
            if (node.storage?.tag === 'const') continue;
            if (node.storage?.tag === 'memory') {
                bytes.push(this.wSP());
            }
            switch (node.tag) {
                case 'void':
                case 'param':
                    break;
                case 'const':
                    bytes.push(this.wConst(node.value))
                    break
                case 'call':
                    for (const arg of node.args) {
                        get(arg)
                    }
                    bytes.push(this.wCall(node.handler))
                    break
                case 'ref':
                    bytes.push(this.wRef(node.ref))
                    break
                case 'if':
                    bytes.push(["if"])
                    get(node.cond)
                    bytes.push(["{", instr.if, blocktype.i32])
                    get(node.then)
                    bytes.push(["} else {", instr.else])
                    get(node.else)
                    bytes.push([instr.end, "}"])
            }
            if (node.storage?.tag === 'local') {
                bytes.push(this.wSet(node.storage.localidx))
            }
            if (node.storage?.tag === 'memory') {
                bytes.push(this.wMemStore(node.storage.offset))
            }
        }
        get(this.returnNode)
        bytes.push(this.wEpilogue(stackOffset), [instr.end])

        return {
            logBytes: bytes.flat(),
            bytes: func(
                [locals(localsCount - paramsCount, valtype.i32)],
                bytes.flat().filter(b => typeof b === 'number')
            )
        }
    }
    wSP() {
        return ['SP', instr.global.get, ...globalidx(this.module.globals.sp.index)]
    }
    wPrologue(stackOffset: number) {
        if (!stackOffset) return []
        return [
            ...this.wSP(),
            ...this.wConst(stackOffset),
            instr.i32.sub,
            instr.global.set, ...globalidx(this.module.globals.sp.index),
        ]
    }
    wEpilogue(stackOffset: number) {
        if (!stackOffset) return []
        return [
            ...this.wSP(),
            ...this.wConst(stackOffset),
            instr.i32.add,
            instr.global.set, ...globalidx(this.module.globals.sp.index),
        ]
    }
    wConst(value: number) {
        return ['const', instr.i32.const, ...i32(value)]
    }
    wCall(handler: Handler) {
        switch (handler.tag) {
            case 'primitive':
                return [handler.selector ?? '<op>', ...handler.bytes];
            case 'func':
                return [handler.selector ?? '<call>', instr.call, ...funcidx(handler.funcidx)]
        }
    }
    wRef(ref: number) {
        const refNode = this.nodes[ref]
        if (refNode.storage?.tag !== 'memory') unreachable()
        return [
            "ref {",
            ...this.wSP(),
            ...this.wConst(refNode.storage.offset),
            "+:", instr.i32.add,
            "}"
        ]
    }
    wTee(idx: number): LogBytes {
        return ["tee", instr.local.tee, ...localidx(idx)]
    }
    wSet(idx: number): LogBytes {
        return ["set", instr.local.set, ...localidx(idx)]
    }
    wGet(idx: number): LogBytes {
        return ["get", instr.local.get, ...localidx(idx)]
    }
    wMemGet(offset: number): LogBytes {
        return [
            ...this.wSP(),
            "load", instr.i32.load, ...memarg(0, offset)
        ]
    }
    wMemStore(offset: number): LogBytes {
        return ["store", instr.i32.store, ...memarg(0, offset)]
    }
}

export function compile(module: ASTModule) {
    return Uint8Array.from(new ModuleCompiler().compile(module))
}