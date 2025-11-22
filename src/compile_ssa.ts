import { parse, type Module as ASTModule, type Decl, type Expr, type Param, type Stmt } from "./parse.ts";
import {
    blocktype, code, codesec, data, datasec, export_, exportdesc, exportsec, funcsec, functype,
    global, globalidx, globalsec, globaltype, i32, import_, importdesc, importsec, instr, limits,
    mem, memidx, memsec, memtype, module, mut, stringLiteralBytes, typeidx, typesec, valtype,
    waferStringToJS,
} from "./wasm.ts"
import type { Bytes } from './wasm.ts';
import { todo, unknown, expected } from "./error.ts";
import { refInstr, RefType, TupleType, TYPES } from "./type.ts";
import type { Type, Handler } from "./type.ts";
import { IRGraph } from './ir.ts'
import { Asm, memoryUtils } from "./asm.ts";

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
        ['native', { handlers: new Map() }],
        ['memory', { handlers: new Map() }],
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
            index: 0, valtype: valtype.i32, init: () => [
                refInstr.const, ...i32(STACK_BASE), instr.end,
            ]
        },
        heap: {
            index: 1, valtype: valtype.i32, init: () => [
                refInstr.const, ...i32(this.STRING_BASE), instr.end,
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
    loadUtils() {
        for (const ref of Object.values(memoryUtils)) {
            const { returnType, paramTypes } = ref;
            const typeidx = this.types.length;
            ref.funcidx = this.funcs.length + this.imports.length;
            this.types.push({ tag: 'func', returnType, paramTypes })
            this.funcs.push({ typeidx });
            this.codes.push(ref.code);
            if ('selector' in ref) {
                this.modules.get('memory')!.handlers.set(ref.selector, { tag: 'func', ...ref })
            }
        }
    }
    compile(m: ASTModule, imports: Import[]): Bytes {
        const name = m.name.tag === 'identifier' ? m.name.value : expected('identifier', m.name.tag);
        this.modules.set(name, this);
        this.loadImports(imports);
        this.loadUtils();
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
                    global(globaltype(g.valtype, mut.var), g.init())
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
    logBytes: Array<number | string>[] = [];
    compileHandlers(body: Decl[]) {
        for (const decl of body) {
            switch (decl.tag) {
                case 'on': {
                    const handler = this.handlers.get(decl.selector)!
                    const graph = ir2Builder(this, handler, decl.params, decl.body);
                    const { bytes, logBytes } = Asm.assemble(graph, this.globals.sp.index)
                    this.codes.push(bytes);
                    this.logBytes.push(['func', decl.selector, '{\n', ...logBytes, '\n}']);
                }
            }
        }
    }
};

function ir2Builder(module: ModuleCompiler, handler: Handler, params: Param[], body: Stmt[]): IRGraph {
    const graph = new IRGraph()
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
            if (m) return { tag: 'module', module: m } as const
        }
        const res = expr(target);
        return { tag: 'expr', expr: res, type: graph.values[res].type } as const
    }

    function expr(node: Expr): number {
        switch (node.tag) {
            case 'int':
                return graph.const(node.value, TYPES.int)
            case 'float':
                return graph.const(node.value, TYPES.float)
            case 'string':
                return graph.const(module.internString(node.value), TYPES.string)
            case 'boolean':
                return graph.const(node.value ? 1 : 0, TYPES.bool)
            case 'identifier':
                return graph.get(node.value)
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
                        tag: 'call', type: new RefType(type), selector: 'malloc:',
                        args: [size], funcidx: memoryUtils.malloc.funcidx
                    })
                    graph.currentBlock().push(ptr);
                    const store = graph.value({ tag: 'store', type: TYPES.void, ptr, value: target })
                    graph.currentBlock().push(store);
                    return ptr
                }
                if (node.selector === 'as:') {
                    const e = expr(node.target);
                    const et = graph.typeof(e);
                    const t = module.typeExpr(node.args[0])

                    if (et.sizeof() !== t.sizeof()) todo('size mismatch')
                    // a no-op function that just changes the type
                    return graph.value({ tag: 'op', args: [e], type: t, instr: [] })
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
                            tag: 'call', selector: handler.selector, funcidx: handler.funcidx,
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
