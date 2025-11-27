import { todo } from "./error.ts"
import { refInstr, RefType, TupleType, type Type } from "./type.ts"
import {
    func, funcidx, globalidx, i32, instr, localidx, locals, valtype,
    code, codesec, data, datasec, export_, exportdesc, exportsec, funcsec, functype,
    global, globalsec, globaltype, import_, importdesc, importsec, limits,
    mem, memidx, memsec, memtype, module, mut, stringLiteralBytes, typeidx, typesec,
    blocktype,
    labelidx,
    tableidx,
    tablesec,
    table,
    tabletype,
    elemtype,
    elemsec,
    elem,
} from "./wasm.ts"
import type { IRGraphReader, IRHandler } from "./ir.ts";

type Id = number;
type BlockId = number;
type Bytes = number[];
type LogBytes = Array<number | string>;

const STACK_BASE = 1024;

type ModuleType =
    | { tag: 'func', paramTypes: Type[], returnType: Type }
type ModuleExport = { name: string } & (
    | { tag: 'func', funcidx: number }
    | { tag: 'global', globalidx: number }
    | { tag: 'memory', memidx: number }
)
type Import = { module: string, selector: string, paramTypes: Type[], returnType: Type, fn: any }
type TableItem =
    | { tag: 'funcref', funcidx: number }
export type BuiltInFunc = {
    module: string, selector: string,
    paramTypes: Type[], returnType: Type,
    code: (asm: ModuleAsm) => Bytes
};


export class ModuleAsm {
    types: ModuleType[] = [];
    funcs: { typeidx: number }[] = [];
    imports: { module: string, selector: string, typeidx: number }[] = [];
    exports: ModuleExport[] = [
        { tag: 'global', name: '$sp', globalidx: 0 },
        { tag: 'memory', name: '$memory', memidx: 0 },
    ];
    table: TableItem[] = []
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
    stringData: number[] = []
    STRING_BASE = 0
    funcidxs: Map<string, Map<string, number>> = new Map();
    addFunc(module: string, selector: string, funcidx: number) {
        const m = this.funcidxs.get(module) ?? new Map()
        m.set(selector, funcidx)
        this.funcidxs.set(module, m)
    }
    internString(s: string): number {
        const ptr = this.stringData.length + this.STRING_BASE;
        this.stringData.push(...stringLiteralBytes(s))
        return ptr
    }
    loadImport(i: Import) {
        const typeidx = this.types.length;
        const funcidx = this.funcs.length + this.imports.length;
        this.types.push({ tag: 'func', returnType: i.returnType, paramTypes: i.paramTypes })
        this.imports.push({ module: i.module, selector: i.selector, typeidx })
        this.addFunc(i.module, i.selector, funcidx)
    }
    loadUtil(ref: BuiltInFunc) {
        const { returnType, paramTypes } = ref;
        const typeidx = this.types.length;
        const funcidx = this.funcs.length + this.imports.length;
        this.types.push({ tag: 'func', returnType, paramTypes })
        this.funcs.push({ typeidx });
        this.codes.push(ref.code(this));
        this.addFunc(ref.module, ref.selector, funcidx)
    }
    defineHandler(module: string, selector: string, paramTypes: Type[], returnType: Type) {
        const typeidx = this.types.length;
        this.types.push({ tag: 'func', paramTypes, returnType })

        const funcidx = this.imports.length + this.funcs.length;
        this.funcs.push({ typeidx })

        this.exports.push({ tag: 'func', funcidx, name: selector })
        this.addFunc(module, selector, funcidx)
    }
    compileHandler(graph: IRGraphReader) {
        const { locals, localCounts } = graph.allocateLocals();
        const { offsets, stackOffset } = graph.allocateStackMemory();
        const ctx = new Asm(this, graph, locals, offsets)
        const { bytes, logBytes } = ctx.func(localCounts, stackOffset)
        this.codes.push(bytes);
        return logBytes
    }
    funcidx(module: string, selector: string): Bytes {
        return funcidx(this.funcidxs.get(module)!.get(selector)!)
    }
    compile(xs: IRHandler[]): { bytes: Bytes, logBytes: LogBytes } {
        const logBytes: Array<number | string>[] = [];
        for (const { module, selector, handler } of xs) {
            this.defineHandler(module, selector, handler.paramTypes, handler.returnType)
        }
        for (const { selector, graph } of xs) {
            const ls = this.compileHandler(graph)
            logBytes.push(['func', selector, '{\n', ...ls, '\n}\n']);
        };
        const bytes = module([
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
            tablesec(
                [table(tabletype(elemtype.funcref, limits.min(64)))]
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
            elemsec(
                this.table.map((e, i) =>
                    elem(tableidx(0), [instr.i32.const, ...i32(i), instr.end], [funcidx(e.funcidx)]))
            ),
            codesec(
                this.codes.map(bytes => code(bytes))
            ),
            datasec([
                data(memidx(0), [instr.i32.const, this.STRING_BASE, instr.end], this.stringData)
            ])
        ])
        return { bytes, logBytes: logBytes.flat() }
    }
}

class Asm {
    visited = new Set<Id>();
    _locals: Map<Id, number[]>;
    _offsets: Map<Id, number>;
    _graph: IRGraphReader;
    _module: ModuleAsm;
    constructor(module: ModuleAsm, graph: IRGraphReader, locals: Map<Id, number[]>, offsets: Map<Id, number>) {
        this._module = module;
        this._graph = graph;
        this._locals = locals;
        this._offsets = offsets;
    }
    sp(): LogBytes {
        return [instr.global.get, ...globalidx(this._module.globals.sp.index)]
    }
    spSet(): LogBytes {
        return [instr.global.set, ...globalidx(this._module.globals.sp.index)]
    }
    drop(index: Id): LogBytes {
        return this._graph.typeof(index).valtype().map(_ => instr.drop)
    }
    get(index: Id): LogBytes {
        return this._locals.get(index)!.flatMap(idx => [instr.local.get, ...localidx(idx)])
    }
    set(index: Id): LogBytes {
        return this._locals.get(index)!.toReversed().flatMap(idx => [instr.local.set, ...localidx(idx)])
    }
    extract(target: Id, idx: Id, field: number): LogBytes {
        const fields = TupleType.unpackFields(this._graph.typeof(target))
        return [
            ...[...fields.entries()].toReversed()
                .flatMap(([i, _]) => i === field ? this.set(idx) : this.drop(idx)),
            ...this.get(idx),
        ]
    }
    load(index: Id) {
        const fns = new Map([
            [valtype.i32, this._module.funcidx('memory', 'load i32:')],
            [valtype.f64, this._module.funcidx('memory', 'load f64:')],
        ])
        const out = []
        for (const word of this._graph.typeof(index).words()) {
            out.push(instr.call, ...fns.get(word.valtype()[0])!)
        }
        out.push(instr.drop)
        return out;
    }
    store(valueIndex: Id) {
        const fns = new Map([
            [valtype.i32, this._module.funcidx('memory', 'store i32:before:')],
            [valtype.f64, this._module.funcidx('memory', 'store f64:before:')],
        ])
        const t = this._graph.typeof(valueIndex);
        const out = [
            // move pointer to end of struct
            instr.i32.const, ...i32(t.sizeof()), instr.i32.add,
        ]
        for (const word of t.words()) {
            out.push(instr.call, ...(fns.get(word.valtype()[0])!))
        }
        out.push(instr.drop)
        return out;
    }
    funcIndirect(module: string, selector: string): Bytes {
        const t = this._module.table.length
        this._module.table.push({ tag: 'funcref', funcidx: this._module.funcidxs.get(module)!.get(selector)! })
        return [instr.i32.const, ...i32(t)]
    }
    callIndirect(paramTypes: Type[], returnType: Type): Bytes {
        const t = this._module.types.length;
        this._module.types.push({ tag: 'func', paramTypes, returnType })
        return [instr.call_indirect, ...typeidx(t), ...tableidx(0)]
    }
    offset(index: Id): LogBytes {
        return i32(this._offsets.get(index)!)
    }
    visit(index: Id): boolean {
        if (this.visited.has(index)) return false
        this.visited.add(index)
        return true
    }
    nodeArray(idxs: Id[]): LogBytes {
        return idxs.flatMap(idx => this.node(idx))
    }
    node(idx: Id): LogBytes {
        const node = this._graph.getValue(idx);
        if (this.visited.has(idx)) return [`%${idx}`, ...this.get(idx)];
        switch (node.tag) {
            case "tuple":
                return [`(`, ...this.nodeArray(node.items), `)`]
            case "param":
            case "phi":
                return [`%${idx}`, ...this.get(idx)];
            case "const":
                return [
                    `${node.value}`,
                    node.type.instr().const, ...node.type.bytes(node.value)
                ]
            case "string":
                return [
                    `"${node.value}"`,
                    instr.i32.const, ...i32(this._module.internString(node.value)),
                ]
            case "alloca":
                return [
                    `alloca ${node.valueType.name()}`,
                    ...this.sp(), refInstr.const, ...this.offset(idx), refInstr.add,
                ]
            case 'op':
                return [
                    `${node.selector} (`, ...this.nodeArray(node.args), `)`,
                    ...node.instr,
                ]
            case "call":
                return [
                    `call ${node.selector} (`, ...this.nodeArray(node.args), `)`,
                    instr.call, ...this._module.funcidx(node.module, node.selector)
                ]
            case 'funcRef':
                return [`ref ${node.selector}`, ...this.funcIndirect(node.module, node.selector)]
            case 'callRef':
                return [
                    `call ${node.target} (`, ...this.nodeArray(node.args), `)`,
                    ...this.node(node.target), ...this.callIndirect(node.paramTypes, node.type),
                ]
            case "load":
                return [`load`, ...this.node(node.ptr), ...this.load(idx)]
            case "store":
                return [
                    `store`, ...this.node(node.value), '->',
                    ...this.node(node.ptr), ...this.store(node.value)]
            case 'focus': {
                const t = RefType.unwrap(this._graph.typeof(node.ptr)) as TupleType
                return [`focus`, ...this.node(node.ptr), `[${node.field}]`,
                    instr.i32.const, ...i32(t.offsetAt(node.field)), instr.i32.add]
            }
            case "do":
                return [`{`, ...this.block(node.block), `}`]
            case "extract":
                return [
                    `extract`, ...this.node(node.target), `[${node.field}]`,
                    ...this.extract(node.target, idx, node.field),
                ]
            case "if":
                return [
                    `if`, ...this.node(node.cond), instr.if, node.type.blocktype(), `{\n`,
                    ...this.block(node.then), `} else {\n`, instr.else,
                    ...this.block(node.else), `}`, instr.end,
                ]
            case "while":
                return [
                    `while`, instr.loop, blocktype.empty, ...this.block(node.cond),
                    instr.if, blocktype.empty, `{\n`, ...this.block(node.body), `}`,
                    instr.br, ...labelidx(1), instr.end, instr.end,
                ]
            case "phiResolve":
                return [`ϕ %${node.phi} =`, ...this.node(node.value), ...this.set(node.phi)]

        }
    }
    block(idx: BlockId): LogBytes {
        const block = this._graph.getBlock(idx)
        const out = []
        for (const { tag, value } of block) {
            const nodeType = this._graph.typeof(value)
            const wasm = this.node(value)
            if (nodeType.sizeof() === 0) {
                out.push([...wasm, ';'])
            } else {
                switch (tag) {
                    case 'let':
                        if (this.visit(value)) {
                            out.push([`%${value} : ${nodeType.name()} =`, ...wasm, `;`, ...this.set(value)])
                        }
                        break
                    case 'drop':
                        out.push([...wasm, `;`, ...this.drop(value)])
                        break
                    case "push":
                        out.push([...wasm, ';'])
                }
            }
        }
        return out.flat()
    }
    func(localCounts: Map<number, number>, stackOffset: number): { bytes: Bytes, logBytes: LogBytes } {
        const logBytes = [
            ...(stackOffset ? [
                ...this.sp(), refInstr.const, ...i32(stackOffset), refInstr.sub,
                ...this.spSet()
            ] : []),
            ...this.block(0),
            ...(stackOffset ? [
                ...this.sp(), refInstr.const, ...i32(stackOffset), refInstr.add,
                ...this.spSet(),
            ] : []),
            instr.end,
        ]
        const bytes = func(
            [...localCounts]
                .filter(([_, count]) => count > 0)
                .map(([valtype, count]) => locals(count, valtype)),
            logBytes.filter(b => typeof b === 'number')
        )
        return { bytes, logBytes }
    }
}