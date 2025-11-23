import type { Param, Expr, Stmt, Module } from "./ast.ts"
import { todo, unknown } from "./error.ts";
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
                    const paramTypes = decl.params.map(param => typeExpr(this, param.type))
                    const returnType = decl.returnType ? typeExpr(this, decl.returnType) : TYPES.void;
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
                    const graph = ir2Builder(this, handler, decl.params, decl.body);
                    out.push([decl.selector, graph])
                }
            }
        }
        return out;
    }
}

export function typeExpr(m: ModuleCompiler, expr: Expr): Type {
    switch (expr.tag) {
        case 'identifier':
            // TODO: lookup from module scope
            return TYPES[expr.value] ?? unknown('type', expr.value)
        case 'tuple':
            return new TupleType(expr.items.map(t => typeExpr(m, t)))
        case 'call':
            if (expr.selector === "ref") return new RefType(typeExpr(m, expr.target))
            unknown('type', expr.selector)
        default:
            todo('type expr')
    }
}

export function ir2Builder(module: ModuleCompiler, handler: Handler, params: Param[], body: Stmt[]): IRGraphWriter {
    const graph = new IRGraphWriter()
    const rootBlock = block(body, params);
    handler.returnType.check(rootBlock.type);
    return graph;

    function param(type: Type) {
        const words = type.words()
        if (words.length > 1) {
            const items = words.map(item => graph.value({ tag: 'param', type: item }))
            return graph.value({ tag: 'tuple', items, type })
        } else {
            return graph.value({ tag: 'param', type })
        }
    }

    function block(nodes: Stmt[], params: Param[] = []) {
        graph.beginScope();

        for (const [i, p] of params.entries()) {
            const type = handler.paramTypes[i];
            graph.define(binding(p.binding), param(type))
        }

        if (nodes.length === 0) return graph.endScope();

        let res = 0;
        for (const node of nodes) {
            res = stmt(node)
            graph.stmt(res)
        }
        return graph.endScope(res)
    }


    function callTarget(target: Expr) {
        if (target.tag === 'identifier') {
            const m = module.modules.get(target.value);
            if (m) return { tag: 'module', moduleName: target.value, module: m } as const
        }
        const res = expr(target);
        const type = graph.values[res].type
        return { tag: 'expr', expr: res, moduleName: type.name(), type } as const
    }

    function expr(node: Expr): number {
        switch (node.tag) {
            case 'int':
                return graph.const(node.value, TYPES.int)
            case 'float':
                return graph.const(node.value, TYPES.float)
            case 'string':
                return graph.value({ tag: 'string', type: TYPES.string, value: node.value })
            case 'boolean':
                return graph.const(node.value ? 1 : 0, TYPES.bool)
            case 'identifier':
                return graph.identifier(node.value)
            case 'tuple':
                return graph.tuple(node.items.map(expr))
            case 'call': {
                // TODO: maybe these should be custom syntax instead of calls
                if (node.selector === 'ref') {
                    const binding = node.target.tag === 'identifier' ? node.target.value : undefined
                    return graph.ref(expr(node.target), binding);
                }
                if (node.selector === 'deref') {
                    const ptr = expr(node.target);
                    const type = RefType.unwrap(graph.typeof(ptr))
                    return graph.value({ tag: 'load', type, ptr })
                }
                if (node.selector === 'deref:') {
                    const ptr = expr(node.target);
                    const value = expr(node.args[0]);
                    return graph.value({ tag: 'store', type: TYPES.void, ptr, value })
                }
                if (node.selector === 'new') {
                    const target = expr(node.target);
                    const type = graph.typeof(target)
                    const size = graph.const(type.sizeof(), TYPES.int)
                    const ptr = graph.value({
                        tag: 'call', type: new RefType(type), module: "memory", selector: 'malloc:',
                        args: [size],
                    })
                    graph.currentBlock().push(ptr);
                    const store = graph.value({ tag: 'store', type: TYPES.void, ptr, value: target })
                    graph.currentBlock().push(store);
                    return ptr
                }
                if (node.selector === 'as:') {
                    const e = expr(node.target);
                    const et = graph.typeof(e);
                    const t = typeExpr(module, node.args[0])

                    if (et.sizeof() !== t.sizeof()) todo('size mismatch')
                    // a no-op function that just changes the type
                    return graph.value({ tag: 'op', args: [e], type: t, instr: [], selector: `as ${t.name()}` })
                }

                const tgt = callTarget(node.target)
                const args = node.args.map(expr);

                if (tgt.tag === 'expr' && (tgt.type instanceof TupleType)) {
                    const field = Number(node.selector)
                    if (Number.isNaN(field)) todo()
                    const fieldType = tgt.type.items[field] ?? todo()
                    return graph.extract(tgt.expr, field, fieldType)
                }
                if (tgt.tag === 'expr' &&
                    (tgt.type instanceof RefType) &&
                    (tgt.type.refType instanceof TupleType)) {

                    const field = Number(node.selector)
                    if (Number.isNaN(field)) todo()
                    const fieldType = tgt.type.refType.items[field] ?? todo()
                    return graph.value({ tag: 'focus', field, ptr: tgt.expr, type: new RefType(fieldType) })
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
                    paramType.check(graph.typeof(args[i]))
                }
                switch (handler.tag) {
                    case 'primitive':
                        return graph.value({
                            tag: 'op', selector: handler.selector, instr: handler.bytes,
                            args, type: handler.returnType
                        })
                    case 'func':
                        return graph.value({
                            tag: 'call', module: tgt.moduleName, selector: handler.selector!,
                            args, type: handler.returnType
                        })
                }
            }
            case 'do': {
                const res = block(node.block)
                for (const [name, { next }] of res.changes) {
                    graph.update(name, next)
                }
                return graph.value({ tag: 'do', type: res.type, block: res.block })
            }
            case 'if': {
                if (node.conds.length > 1) todo('else if')
                const c = expr(node.conds[0].cond)
                TYPES.bool.check(graph.typeof(c))
                const t = block(node.conds[0].then)
                const e = block(node.else)
                t.type.check(e.type)
                const changeKeys = new Set([...t.changes.keys(), ...e.changes.keys()])

                for (const k of changeKeys) {
                    todo()
                    // const left = t.changes.get(k)?.next! ?? graph.get(k)
                    // const right = e.changes.get(k)?.next! ?? graph.get(k)
                    // graph.blocks[t.block].push()

                    // t.block.push(IR.let(next, IR.get(left.type, left.index)))
                    // e.block.push(IR.let(next, IR.get(right.type, right.index)))
                    // graph.update(k, next)
                }
                return graph.if(c, t.block, e.block, e.type)
            }

        }
    }

    function binding(node: Expr) {
        if (node.tag !== 'identifier') todo('binding')
        return node.value
    }

    function stmt(node: Stmt): number {
        switch (node.tag) {
            case 'expr':
                return expr(node.expr)
            case 'let':
                return graph.define(binding(node.binding), expr(node.expr))
            case "assign":
                if (node.target.tag === 'call' && node.target.args.length === 0) {
                    return expr({
                        tag: 'call', selector: `${node.target.selector}:`,
                        target: node.target.target, args: [node.expr]
                    })
                } else {
                    return graph.update(binding(node.target), expr(node.expr));
                }
            case 'while': {
                todo()
                // // do a first pass of the loop block
                // const body1 = block(node.body)
                // // add changes to parent block
                // for (const [key, v] of body1.changes) {
                //     const idx = store(IR.get(v.prev.type, v.prev.index))
                //     scope.assign(key, idx)
                // }
                // // do a second pass of loop block, which will now reference changed vars
                // const body2 = block(node.body)
                // // add changes to loop block
                // for (const [_, v] of body2.changes) {
                //     body2.block.push(IR.let(v.prev.index, IR.get(v.next.type, v.next.index)))
                // }

                // const cond = block([{ tag: 'expr', expr: node.cond }]).block[0]
                // currentBlock.push(IR.while(cond, body2.block))
                // return null
            }

        }
    }
}