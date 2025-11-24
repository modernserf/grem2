import type { Param, Expr, Stmt, Module } from "./ast.ts"
import { todo, unknown, unreachable } from "./error.ts";
import { RefType, TupleType, TYPES } from "./type.ts";
import type { Type, Handler } from "./type.ts";
import { IRGraphWriter } from './ir.ts'

type IModule = {
    handlers: Map<string, Handler>
}

export class ModuleCompiler {
    name: string;
    constructor(name: string) {
        this.name = name;
        this.modules.set(this.name, this);
    }
    modules = new Map<string, IModule>([
        ['native', { handlers: new Map() }],
        ['memory', { handlers: new Map() }],
        ['test', { handlers: new Map() }],
    ]);
    handlers: Map<string, Handler> = new Map();
    defineHandler(selector: string, paramTypes: Type[], returnType: Type) {
        this.handlers.set(selector, { tag: 'func', selector, paramTypes, returnType, module: this.name })
    }
    compile(module: Module): [string, IRGraphWriter][] {
        for (const decl of module.body) {
            switch (decl.tag) {
                case 'on': {
                    const paramTypes = decl.params.map(param => this.typeExpr(param.type))
                    const returnType = decl.returnType ? this.typeExpr(decl.returnType) : TYPES.void;
                    this.defineHandler(decl.selector, paramTypes, returnType)
                    break
                }
            }
        }
        const out: [string, IRGraphWriter][] = []
        for (const decl of module.body) {
            switch (decl.tag) {
                case 'on': {
                    const handler = this.handlers.get(decl.selector)!
                    const graph = HandlerCompiler.compile(this, handler, decl.params, decl.body);
                    out.push([decl.selector, graph])
                }
            }
        }
        return out;
    }
    typeExpr(expr: Expr): Type {
        switch (expr.tag) {
            case 'identifier':
                // TODO: lookup from module scope
                return TYPES[expr.value] ?? unknown('type', expr.value)
            case 'tuple':
                return new TupleType(expr.items.map(t => this.typeExpr(t)))
            case 'call':
                if (expr.selector === "ref") return new RefType(this.typeExpr(expr.target))
                unknown('type', expr.selector)
            default:
                todo('type expr')
        }
    }
}

class HandlerCompiler {
    module: ModuleCompiler;
    handler: Handler;
    graph = new IRGraphWriter()
    constructor(module: ModuleCompiler, handler: Handler) {
        this.module = module;
        this.handler = handler;
    }
    static compile(module: ModuleCompiler, handler: Handler, params: Param[], body: Stmt[]) {
        const c = new HandlerCompiler(module, handler)
        const rootBlock = c.block(body, params);
        handler.returnType.check(rootBlock.type);
        return c.graph;
    }
    param(type: Type) {
        const words = type.words()
        if (words.length > 1) {
            const items = words.map(item => this.graph.param(item))
            return this.graph.tuple(items)
        } else {
            return this.graph.param(type)
        }
    }

    callTarget(target: Expr) {
        if (target.tag === 'identifier') {
            const m = this.module.modules.get(target.value);
            if (m) return { tag: 'module', moduleName: target.value, module: m } as const
        }
        const res = this.expr(target);
        const type = this.graph.typeof(res)
        return { tag: 'expr', expr: res, moduleName: type.name(), type } as const
    }

    expr(node: Expr): number {
        switch (node.tag) {
            case 'int':
                return this.graph.const(node.value, TYPES.int)
            case 'float':
                return this.graph.const(node.value, TYPES.float)
            case 'string':
                return this.graph.string(node.value)
            case 'boolean':
                return this.graph.const(node.value ? 1 : 0, TYPES.bool)
            case 'identifier':
                return this.graph.identifier(node.value)
            case 'tuple':
                return this.graph.tuple(node.items.map((item) => this.expr(item)))
            case 'call': {
                // TODO: maybe these should be custom syntax instead of calls
                if (node.selector === 'ref') {
                    const binding = node.target.tag === 'identifier' ? node.target.value : todo('inline ref')
                    return this.graph.ref(binding);
                }
                if (node.selector === 'deref') {
                    const ptr = this.expr(node.target);
                    return this.graph.load(ptr)
                }
                if (node.selector === 'deref:') {
                    const ptr = this.expr(node.target);
                    const value = this.expr(node.args[0]);
                    return this.graph.store(ptr, value)
                }
                if (node.selector === 'new') {
                    const target = this.expr(node.target);
                    const type = this.graph.typeof(target)
                    const size = this.graph.const(type.sizeof(), TYPES.int)
                    const ptr = this.graph.call("memory", "malloc:", [size], new RefType(type))
                    this.graph.let(ptr);
                    const store = this.graph.store(ptr, target)
                    this.graph.drop(store);
                    return ptr
                }
                if (node.selector === 'as:') {
                    const e = this.expr(node.target);
                    const et = this.graph.typeof(e);
                    const t = this.module.typeExpr(node.args[0])

                    if (et.sizeof() !== t.sizeof()) todo('size mismatch')
                    // a no-op function that just changes the type
                    return this.graph.op(`as ${t.name()}`, [e], t, [])
                }

                const tgt = this.callTarget(node.target)
                const args = node.args.map((n) => this.expr(n));

                if (tgt.tag === 'expr' && (tgt.type instanceof TupleType)) {
                    const field = Number(node.selector)
                    if (Number.isNaN(field)) todo()
                    return this.graph.extract(tgt.expr, field)
                }
                if (tgt.tag === 'expr' &&
                    (tgt.type instanceof RefType) &&
                    (tgt.type.refType instanceof TupleType)) {

                    const field = Number(node.selector)
                    if (Number.isNaN(field)) todo()
                    return this.graph.focus(tgt.expr, field)
                }

                let handler: Handler
                switch (tgt.tag) {
                    case 'module':
                        handler = tgt.module.handlers.get(node.selector) ?? unknown('handler', node.selector)
                        break
                    case 'expr':
                        args.unshift(tgt.expr)
                        handler = tgt.type.getHandler(node.selector) ?? unknown('handler', node.selector)
                        break
                }
                for (const [i, paramType] of handler.paramTypes.entries()) {
                    paramType.check(this.graph.typeof(args[i]))
                }
                switch (handler.tag) {
                    case 'primitive':
                        return this.graph.op(handler.selector ?? "", args, handler.returnType, handler.bytes)
                    case 'func':
                        return this.graph.call(tgt.moduleName, handler.selector!, args, handler.returnType)
                }
            }
            case 'do': {
                const res = this.block(node.block)
                for (const [name, { next }] of res.changes) {
                    this.graph.update(name, next)
                }
                return this.graph.do(res.block, res.type)
            }
            case 'if': {
                if (node.conds.length > 1) todo('else if')
                const c = this.expr(node.conds[0].cond)
                TYPES.bool.check(this.graph.typeof(c))
                const t = this.block(node.conds[0].then)
                const e = this.block(node.else)
                t.type.check(e.type)
                const changeKeys = new Set([...t.changes.keys(), ...e.changes.keys()])
                const i = this.graph.if(c, t.block, e.block, e.type)
                if (!changeKeys.size) return i
                for (const k of changeKeys) {
                    const prev = this.graph.getVar(k)
                    if (prev.tag === 'memory') unreachable()
                    const left = t.changes.get(k)?.next! ?? prev.index;
                    const right = e.changes.get(k)?.next! ?? prev.index;
                    const phi = this.graph.phi(this.graph.typeof(left))
                    this.graph.blocks[t.block].push({
                        tag: 'push', value: this.graph.phiResolve(phi, t.block, left)
                    })
                    this.graph.blocks[e.block].push({
                        tag: 'push', value: this.graph.phiResolve(phi, e.block, right)
                    })
                    this.graph.update(k, phi);
                }
                return i
            }
        }
    }

    binding(node: Expr) {
        if (node.tag !== 'identifier') todo('binding')
        return node.value
    }

    block(nodes: Stmt[], params: Param[] = []) {
        this.graph.beginScope();

        for (const [i, p] of params.entries()) {
            const type = this.handler.paramTypes[i];
            this.graph.define(this.binding(p.binding), this.param(type))
        }

        if (nodes.length === 0) return this.graph.endScope();

        for (const node of nodes.slice(0, -1)) {
            this.stmt(node, false)
        }
        const lastNode = nodes.at(-1)!
        const res = this.stmt(lastNode, true)
        return this.graph.endScope(lastNode.tag === 'expr' ? res : undefined)
    }

    stmt(node: Stmt, isResult: boolean): number {
        switch (node.tag) {
            case 'expr':
                if (isResult) {
                    return this.graph.push(this.expr(node.expr))
                } else {
                    return this.graph.drop(this.expr(node.expr))
                }
            case 'let':
                return this.graph.let(this.graph.define(this.binding(node.binding), this.expr(node.expr)))
            case "assign":
                if (node.target.tag === 'call' && node.target.args.length === 0) {
                    return this.graph.drop(this.expr({
                        tag: 'call', selector: `${node.target.selector}:`,
                        target: node.target.target, args: [node.expr]
                    }))
                } else {
                    return this.graph.let(this.graph.update(this.binding(node.target), this.expr(node.expr)));
                }
            case 'while': {
                // do a first pass of the loop block
                const body1 = this.block(node.body)
                // add changes to parent block
                const phis = new Map()
                for (const [key, _] of body1.changes) {
                    const prev = this.graph.getVar(key)
                    if (prev.tag === 'memory') unreachable()
                    const phi = this.graph.phi(this.graph.typeof(prev.index))
                    phis.set(key, phi)
                    this.graph.push(this.graph.phiResolve(phi, this.graph.top().block, prev.index))
                    this.graph.update(key, phi)
                }
                // do a second pass of loop block, which will now reference changed vars
                const body2 = this.block(node.body)
                // add changes to loop block
                for (const [key, v] of body2.changes) {
                    const phi = phis.get(key)
                    this.graph.blocks[body2.block].push({
                        tag: 'push', value: this.graph.phiResolve(phi, this.graph.top().block, v.next)
                    })
                }
                const cond = this.expr(node.cond)
                return this.graph.push(this.graph.while(cond, body2.block))
            }

        }
    }
}
