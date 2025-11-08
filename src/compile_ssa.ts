import type { Module as ASTModule, Decl, Expr, Param, Stmt } from "./parse.ts";
import { code, codesec, export_, exportdesc, exportsec, func, funcidx, funcsec, functype, i32, instr, localidx, locals, module, typeidx, typesec, valtype } from "./wasm.ts"
import type { Bytes } from './wasm.ts';

function unreachable(): never {
    throw new Error('unreachable');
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
    ["+:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.add] }]
])
function refType(type: Type): Type {
    return { tag: 'ref', type, handlers: new Map(), valtype: valtype.i32 }
}

type Handler = { paramTypes: Type[], returnType: Type } & (
    | { tag: 'primitive', bytes: Bytes }
    | { tag: 'func', funcidx: number }
)
type ModuleType =
    | { tag: 'func', paramTypes: Type[], returnType: Type }
type ModuleExport = { name: string } & (
    | { tag: 'func', funcidx: number }
)
class ModuleCompiler {
    modules = new Map();
    handlers: Map<string, Handler> = new Map();
    types: ModuleType[] = [];
    funcs: { typeidx: number }[] = [];
    exports: ModuleExport[] = [];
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
            exportsec(
                this.exports.map(e => export_(e.name, exportdesc.func(e.funcidx)))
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
                throw new Error('todo')
        }
    }
    compileHandlers(body: Decl[]) {
        for (const decl of body) {
            switch (decl.tag) {
                case 'on': {
                    const c = new HandlerCompiler(this);
                    c.handler(this.handlers.get(decl.selector)!, decl.params, decl.body);
                    this.codes.push(c.compile())
                }
            }
        }
    }
};

type IRNode = { type: Type, info: NodeInfo } & (
    | { tag: 'const', value: number }
    | { tag: 'ref', ref: number }
    | { tag: 'refAssign', ref: number, value: number }
    | { tag: 'call', handler: Handler, args: number[] }
    | { tag: 'param' }
)
type Storage =
    | { tag: 'local', localidx: number }
    | { tag: 'memory', offset: number }
type NodeInfo = {
    usedBy: number[],
    visited?: boolean,
    addressTaken?: boolean,
    storage?: Storage,
}

type Var = { index: number; type: Type }

class HandlerCompiler {
    nodes: IRNode[] = []
    vars: Map<string, Var> = new Map();
    module: ModuleCompiler;
    constructor(module: ModuleCompiler) {
        this.module = module;
    }
    push(node: Partial<IRNode>): number {
        const index = this.nodes.length;
        this.nodes.push({ info: { usedBy: [] }, ...node, } as IRNode)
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
    updateRef(name: string, expr: number) {
        const v = this.getVar(name);
        this.module.checkType(v.type, refType(this.nodes[expr].type))
        v.index = this.push({ tag: 'refAssign', ref: v.index, value: expr, type: v.type })
    }
    handler(handler: Handler, params: Param[], body: Stmt[]) {
        for (const [i, param] of params.entries()) {
            const type = handler.paramTypes[i];
            const binding = this.binding(param.binding);
            const id = this.push({ tag: 'param', type })
            this.initVar(binding, id);
        }

        for (const stmt of body) {
            this.stmt(stmt)
        }
    }
    stmt(stmt: Stmt) {
        switch (stmt.tag) {
            case 'expr':
                this.expr(stmt.expr)
                return
            case 'let': {
                const expr = this.expr(stmt.expr);
                const binding = this.binding(stmt.binding)
                this.initVar(binding, expr)
                return
            }
            case 'assign': {
                const expr = this.expr(stmt.expr);
                if (stmt.target.tag === 'call' && stmt.target.selector === 'ref') {
                    const binding = this.binding(stmt.target.target)
                    this.updateRef(binding, expr)
                }
                const binding = this.binding(stmt.target)
                this.updateVar(binding, expr)
                return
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
                throw "todo"
            case 'identifier':
                return this.getVar(expr.value).index
            case 'call':
                return this.callExpr(expr.selector, expr.target, expr.args);
        }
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
        return this.push({ tag: 'call', handler, args: argIds, type: handler.returnType })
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
    compile(): Bytes {
        const returnId = this.nodes.length - 1;
        this.checkUsage(returnId);
        this.buildLocals();
        const bytes = this.wasm(returnId)
        return func(
            [locals(this.locals.length, valtype.i32)],
            [...bytes.flat(), instr.end]
        )
    }
    checkUsage(start: number) {
        const queue = [start];
        while (queue.length) {
            const idx = queue.shift()!;
            const node = this.nodes[idx];
            if (node.info.visited) continue
            node.info.visited = true
            switch (node.tag) {
                case 'const':
                    break
                case 'ref':
                    this.nodes[node.ref].info.addressTaken = true;
                    this.nodes[node.ref].info.usedBy.push(idx);
                    queue.push(node.ref);
                    break
                case 'refAssign':
                    this.nodes[node.ref].info.addressTaken = true;
                    this.nodes[node.ref].info.usedBy.push(idx);
                    this.nodes[node.value].info.usedBy.push(idx);
                    queue.push(node.ref, node.value);
                    break
                case 'call':
                    for (const arg of node.args) {
                        this.nodes[arg].info.usedBy.push(idx);
                        queue.push(arg)
                    }
                    break
            }
        }
    }
    locals: { initialized: boolean }[] = [];
    buildLocals() {
        for (const node of this.nodes) {
            if (node.tag === 'param') {
                const localidx = this.locals.length;
                this.locals.push({ initialized: true })
                node.info.storage = { tag: 'local', localidx }
            } else if (node.info.usedBy.length > 1 && node.tag !== 'const') {
                const localidx = this.locals.length;
                this.locals.push({ initialized: false })
                node.info.storage = { tag: 'local', localidx }
            }
        }
    }
    wasm(idx: number): Bytes {
        const node = this.nodes[idx]
        if (node.info.storage?.tag === 'local' && this.locals[node.info.storage.localidx].initialized) {
            return [instr.local.get, ...localidx(node.info.storage.localidx)]
        }

        let bytes: Bytes;
        switch (node.tag) {
            case 'param':
                unreachable();
            case 'const': {
                bytes = [instr.i32.const, ...i32(node.value)]
                break
            }
            case 'call':
                bytes = node.args.flatMap(arg => this.wasm(arg))
                switch (node.handler.tag) {
                    case 'primitive':
                        bytes.push(...node.handler.bytes);
                        break
                    case 'func':
                        bytes.push(instr.call, ...funcidx(node.handler.funcidx))
                        break
                }
                break
            case 'ref':
            case 'refAssign':
                throw new Error('todo')
        }
        if (node.info.storage?.tag === 'local') {
            bytes.push(instr.local.tee, ...localidx(node.info.storage.localidx))
            this.locals[node.info.storage.localidx].initialized = true
        }
        return bytes
    }
}

export function compile(module: ASTModule) {
    return Uint8Array.from(new ModuleCompiler().compile(module))
}