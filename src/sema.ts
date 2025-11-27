import type { Param, Expr, Stmt, Module } from "./ast.ts"
import { expected, todo, unknown } from "./error.ts";
import { RefType, TupleType, TYPES } from "./type.ts";
import type { Type, Handler } from "./type.ts";
import { IRGraphReader, IRGraphWriter, type IRHandler } from './ir.ts'

type IModule = {
    handlers: Map<string, Handler>,
    types: Map<string, Type>,
}

export class ModuleCompiler {
    modules = new Map<string, IModule>([
        ['native', { handlers: new Map(), types: new Map() }],
        ['memory', { handlers: new Map(), types: new Map() }],
        ['test', { handlers: new Map(), types: new Map() }],
    ]);
    types = new Map([
        ['void', TYPES.void],
        ['int', TYPES.int],
        ['bool', TYPES.bool],
        ['string', TYPES.string],
        ['float', TYPES.float]
    ])
    defineModule(name: string) {
        this.modules.set(name, { handlers: new Map(), types: new Map() })
    }
    defineHandler(module: string, selector: string, paramTypes: Type[], returnType: Type) {
        const m = this.modules.get(module) ?? unknown('module', module)
        m.handlers.set(selector, { tag: 'func', module, selector, paramTypes, returnType })
    }
    getHandler(module: string, selector: string) {
        const m = this.modules.get(module) ?? unknown('module', module)
        return m.handlers.get(selector) ?? unknown('handler', selector)
    }
    compile(module: Module): IRHandler[] {
        const name = module.name.tag === 'identifier' ?
            module.name.value : expected('module identifier', module.name.tag)
        this.defineModule(name)
        for (const decl of module.body) {
            switch (decl.tag) {
                case 'on': {
                    const paramTypes = decl.params.map(param => this.typeExpr(param.type))
                    const returnType = decl.returnType ? this.typeExpr(decl.returnType) : TYPES.void;
                    this.defineHandler(name, decl.selector, paramTypes, returnType)
                    break
                }
            }
        }
        const out: IRHandler[] = []
        for (const decl of module.body) {
            switch (decl.tag) {
                case 'on': {
                    const handler = this.getHandler(name, decl.selector)
                    const graph = HandlerCompiler.compile(this, handler, decl.params, decl.body)
                    out.push({ module: name, selector: decl.selector, handler, graph })

                }
            }
        }
        return out;
    }
    typeExpr(expr: Expr): Type {
        switch (expr.tag) {
            case 'identifier':
                return this.types.get(expr.value) ?? unknown('type', expr.value)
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

type Id = number
type CallTarget =
    | { tag: 'expr', expr: Id }
    | { tag: 'identifier', name: string, expr: Id }
    | { tag: 'type', type: Type }
    | { tag: 'module', name: string, module: IModule }
type CallHandler =
    | Handler

class HandlerCompiler {
    module: ModuleCompiler;
    handler: Handler;
    graph = new IRGraphWriter()
    constructor(module: ModuleCompiler, handler: Handler) {
        this.module = module;
        this.handler = handler;
    }
    static compile(module: ModuleCompiler, handler: Handler, params: Param[], body: Stmt[]): IRGraphReader {
        const c = new HandlerCompiler(module, handler)
        const rootBlock = c.block(body, params);
        handler.returnType.check(rootBlock.type);
        return c.graph.toReader();
    }
    callTarget(target: Expr): CallTarget {
        if (target.tag === 'identifier') {
            if (this.graph.hasVar(target.value)) {
                return { tag: 'identifier', name: target.value, expr: this.expr(target) }
            }
            const m = this.module.modules.get(target.value);
            if (m) return { tag: 'module', name: target.value, module: m }
        }
        try {
            const type = this.module.typeExpr(target)
            if (type) return { tag: 'type', type }
        } catch (e) { }
        return { tag: 'expr', expr: this.expr(target) }
    }
    callHandler(target: CallTarget, selector: string, args: Id[]): CallHandler {
        switch (target.tag) {
            case "module":
                return target.module.handlers.get(selector) ?? unknown('handler', selector)
            case "identifier":
                if (selector === 'ref') {
                    const type = this.graph.typeof(target.expr)
                    return {
                        tag: 'ref', name: target.name, paramTypes: [type], returnType: new RefType(type)
                    };
                }
            // falltrough
            case "expr":
                return this.graph.typeof(target.expr).getHandler(selector) ?? unknown('handler', selector)
            case "type":
                switch (selector) {
                    case 'cast:': {
                        const et = this.graph.typeof(args[0]);
                        if (et.sizeof() !== target.type.sizeof()) todo('size mismatch')
                        // a no-op function that just changes the type
                        return {
                            tag: 'primitive', selector: `${target.type.name()} cast:`, bytes: [],
                            paramTypes: [et], returnType: target.type,
                        }
                    }
                    case 'ref':
                        todo('ref')
                    default:
                        unknown('type handler', selector)
                }
        }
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
            case 'funcRef':
                todo()
            case 'call': {
                if (node.selector === 'new') {
                    const target = this.expr(node.target);
                    const type = this.graph.typeof(target)
                    const size = this.graph.const(type.sizeof(), TYPES.int)
                    const ptr = this.graph.call("memory", "malloc:", [size], new RefType(type))
                    this.graph.let(ptr);
                    this.graph.push(this.graph.store(ptr, target));
                    return ptr
                }

                const target = this.callTarget(node.target)
                const args = node.args.map((n) => this.expr(n));
                if (target.tag === 'expr' || target.tag === 'identifier') {
                    args.unshift(target.expr)
                }
                const handler = this.callHandler(target, node.selector, args)
                for (const [i, paramType] of handler.paramTypes.entries()) {
                    paramType.check(this.graph.typeof(args[i]))
                }
                switch (handler.tag) {
                    case 'primitive':
                        return this.graph.op(handler.selector ?? "", args, handler.returnType, handler.bytes)
                    case 'func':
                        return this.graph.call(handler.module, handler.selector, args, handler.returnType)
                    case 'ref':
                        return this.graph.ref(handler.name);
                    case 'load':
                        return this.graph.load(args[0])
                    case 'store':
                        return this.graph.store(args[0], args[1])
                    case 'extract':
                        return this.graph.extract(args[0], handler.index)
                    case 'focus':
                        return this.graph.focus(args[0], handler.index)
                    case "funcRef":
                        return this.graph.callRef(args, handler.paramTypes, handler.returnType)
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
                return this.graph.if(c, t, e, e.type)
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
            this.graph.define(this.binding(p.binding), this.graph.param(type))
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
                const v = this.graph.beforeWhile()
                const cond = this.block([{ tag: 'expr', expr: node.cond }])
                const body = this.block(node.body)
                return this.graph.push(this.graph.while(v, cond, body))
            }
        }
    }
}
