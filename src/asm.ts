import { type Type, refInstr, sizeof, typeLabel, valtypes } from "./type.ts"
import {
    func, funcidx, globalidx, i32, instr, localidx, locals, valtype,
    code, codesec, data, datasec, export_, exportdesc, exportsec, funcsec, functype,
    global, globalsec, globaltype, import_, importdesc, importsec, limits,
    mem, memidx, memsec, memtype, module, mut, stringLiteralBytes, typeidx, typesec,
    blocktype, labelidx, tableidx, tablesec, table, tabletype, elemtype, elemsec, elem,
    f64,
    int32ToBytes,
} from "./wasm.ts"
import type { IRGraphReader, IRHandler } from "./ir.ts";
import { todo, unreachable } from "./error.ts";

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
                refInstr.const, ...i32(this.heapBase()), instr.end,
            ]
        },
        funcsBase: {
            index: 2, valtype: valtype.i32, init: () => [
                refInstr.const, ...i32(this.funcsBase()), instr.end,
            ]
        },
        implsBase: {
            index: 3, valtype: valtype.i32, init: () => [
                refInstr.const, ...i32(this.implsBase()), instr.end,
            ]
        }
    }
    codes: Bytes[] = [];
    stringData: number[] = []
    STRING_BASE = 4
    funcData: Bytes = []
    funcidxs: Map<string, Map<string, number>> = new Map();
    addFunc(module: string, selector: string, funcidx: number) {
        const m = this.funcidxs.get(module) ?? new Map()
        m.set(selector, funcidx)
        this.funcidxs.set(module, m)
        // add func 
        const mod = this.internString(module)
        const sel = this.internString(selector)
        const fp = this.table.length;
        this.table.push({ tag: 'funcref', funcidx })
        this.funcData.push(...int32ToBytes(mod), ...int32ToBytes(sel), ...int32ToBytes(fp), 0, 0, 0, 0)
    }
    funcsBase() {
        return this.STRING_BASE + this.stringData.length
    }
    implsBase() {
        return this.funcsBase() + this.funcData.length
    }
    heapBase() {
        return this.implsBase() + this.implsData.length
    }
    impls = new Map<string, number>
    implsData: Bytes = [];
    addImpl(key: string, fns: { module: string, selector: string }[]) {
        this.impls.set(key, this.implsData.length)
        for (const fn of fns) {
            const ptr = this.table.length;
            this.table.push({ tag: 'funcref', funcidx: this.funcidxs.get(fn.module)!.get(fn.selector)! })
            this.implsData.push(...int32ToBytes(ptr))
        }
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
        // TODO
        if (module === 'main') {
            this.exports.push({ tag: 'func', funcidx, name: selector })
        }
        this.addFunc(module, selector, funcidx)
    }
    compileHandler(graph: IRGraphReader) {
        const { bytes, logBytes } = Asm.func(this, graph)
        this.codes.push(bytes);
        return logBytes
    }
    funcidx(module: string, selector: string): Bytes {
        return funcidx(this.funcidxs.get(module)!.get(selector)!)
    }
    compile(xs: IRHandler[]): { bytes: Bytes, logBytes: LogBytes } {
        const logBytes: Array<number | string>[] = [];
        for (const x of xs) {
            switch (x.tag) {
                case 'handler':
                    this.defineHandler(x.module, x.selector, x.paramTypes, x.returnType)
                    break
                case 'impl':
                    this.addImpl(x.key, x.items)
                    break
            }
        }
        for (const x of xs) {
            if (x.tag === 'handler') {
                const ls = this.compileHandler(x.graph)
                logBytes.push([`func ${x.module}.${x.selector} {\n`, ...ls, '\n}\n']);
            }
        };

        const bytes = module([
            typesec(
                this.types.map(t => {
                    return functype(
                        t.paramTypes.flatMap(tt => valtypes(tt)),
                        valtypes(t.returnType)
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
            memsec([mem(memtype(limits.min(64)))]),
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
                data(memidx(0), [instr.i32.const, ...i32(this.STRING_BASE), instr.end], this.stringData),
                data(memidx(0), [instr.i32.const, ...i32(this.funcsBase()), instr.end], this.funcData),
                data(memidx(0), [instr.i32.const, ...i32(this.implsBase()), instr.end], this.implsData),
            ])
        ])
        return { bytes, logBytes: logBytes.flat() }
    }
}

class Asm {
    visited = new Set<Id>();
    _locals: Map<Id, number[]> = new Map()
    _offsets: Map<Id, number> = new Map();
    _graph: IRGraphReader;
    _module: ModuleAsm;
    constructor(module: ModuleAsm, graph: IRGraphReader) {
        this._module = module;
        this._graph = graph;
    }
    static func(module: ModuleAsm, graph: IRGraphReader) {
        const asm = new Asm(module, graph)
        return asm._func()
    }
    allocateStackMemory() {
        let stackOffset = 0
        for (const [i, node] of this._graph.values.entries()) {
            if (node.tag === 'alloca') {
                this._offsets.set(i, stackOffset);
                stackOffset += sizeof(node.valueType)
            }
        }
        return stackOffset
    }
    allocateLocals() {
        // locals are numbered -- first params, then locals grouped by valtype.
        const nextIdx = { params: 0, i32: 0, f64: 0 };
        type OffsetType = keyof typeof nextIdx
        type RawLocal = { index: number, offsetType: OffsetType }
        const rawLocals = new Map<Id, RawLocal[]>();
        const pushLocal = (id: Id, ot: OffsetType) => {
            const next = { index: nextIdx[ot], offsetType: ot }
            nextIdx[ot]++
            rawLocals.set(id, (rawLocals.get(id) ?? []).concat([next]))
        }

        const usesLocals = new Set<Id>([
            ...this._graph.blocks.flatMap(block => block.filter(n => n.tag === 'let').map(n => n.value)),
            // params have the first block of locals assigned to them,
            // fields always need a local allocated as swap space
            ...this._graph.values.flatMap((node, idx) =>
                ['param', 'extract', 'phi'].includes(node.tag) ? [idx] : [])
        ])

        for (const id of usesLocals) {
            const node = this._graph.values[id]
            for (const vt of valtypes(node.type)) {
                if (node.tag === 'param') {
                    pushLocal(id, 'params')
                } else {
                    switch (vt) {
                        case valtype.i32:
                            pushLocal(id, 'i32')
                            break
                        case valtype.f64:
                            pushLocal(id, 'f64')
                            break
                    }
                }
            }
        }

        this._locals = new Map([...rawLocals.entries()]
            .map(([id, rs]) => [id, rs.map(r => {
                switch (r.offsetType) {
                    case 'params':
                        return r.index
                    case 'i32':
                        return nextIdx.params + r.index
                    case 'f64':
                        return nextIdx.params + nextIdx.i32 + r.index
                }
            })]))

        return new Map([
            [valtype.i32, nextIdx.i32],
            [valtype.f64, nextIdx.f64]
        ])
    }
    sp(): LogBytes {
        return [instr.global.get, ...globalidx(this._module.globals.sp.index)]
    }
    spSet(): LogBytes {
        return [instr.global.set, ...globalidx(this._module.globals.sp.index)]
    }
    drop(index: Id): LogBytes {
        return valtypes(this._graph.typeof(index)).map(_ => instr.drop)
    }
    get(index: Id): LogBytes {
        return this._locals.get(index)!.flatMap(idx => [instr.local.get, ...localidx(idx)])
    }
    set(index: Id): LogBytes {
        return this._locals.get(index)!.toReversed().flatMap(idx => [instr.local.set, ...localidx(idx)])
    }
    extract(target: Id, idx: Id, field: number): LogBytes {
        const type = this._graph.typeof(target)
        if (type.tag !== 'aggregate') todo()
        return [
            ...[...type.items.entries()].toReversed()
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
        for (const vt of valtypes(this._graph.typeof(index))) {
            out.push(instr.call, ...fns.get(vt)!)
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
            instr.i32.const, ...i32(sizeof(t)), instr.i32.add,
        ]
        for (const vt of valtypes(t)) {
            out.push(instr.call, ...(fns.get(vt)!))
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
    impl(key: string) {
        return [instr.i32.const, ...i32(this._module.implsBase() + this._module.impls.get(key)!)]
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
    blocktype(type: Type): number {
        switch (type.tag) {
            case 'primitive':
                return type.valtype;
            case 'funcref':
            case 'ref':
                return valtype.i32;
            case 'aggregate':
                if (type.items.length === 0) return blocktype.empty;

                // I think used tuples need to be registered as functypes, like
                // (1, 2) has functype [] -> [valtype.i32, valtype.i32]
                // https://webassembly.github.io/spec/core/bikeshed/#block-types
                todo('tuple blocktype')
            case 'array':
                todo('array blocktype')
        }
    }
    const(type: Type, value: number): Bytes {
        if (type.tag !== 'primitive') todo('non-primitive const')
        switch (type.valtype) {
            case valtype.i32:
                return [instr.i32.const, ...i32(value)];
            case valtype.f64:
                return [instr.f64.const, ...f64(value)];
            default:
                unreachable()
        }
    }
    focus(type: Type, index: number): number {
        if (type.tag !== 'ref' || type.type.tag !== 'aggregate') todo()
        let offset = 0
        for (const [i, field] of type.type.items.entries()) {
            if (i === index) return offset
            offset += sizeof(field)
        }
        todo(`invalid index ${index} for type ${typeLabel(type)}`)
    }
    index(type: Type): Bytes {
        if (type.tag !== 'ref') todo()
        return [instr.i32.const, ...i32(sizeof(type.type)), instr.i32.mul, instr.i32.add]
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
                return [`${node.value}`, ...this.const(node.type, node.value)]
            case "string":
                return [
                    `"${node.value}"`,
                    instr.i32.const, ...i32(this._module.internString(node.value)),
                ]
            case "alloca":
                return [
                    `alloca ${typeLabel(node.valueType)}`,
                    ...this.sp(), refInstr.const, ...this.offset(idx), refInstr.add,
                ]
            case 'op':
                return [
                    `${node.selector} (`, ...this.nodeArray(node.args), `)`,
                    ...node.instr,
                ]
            case "call":
                return [
                    `call ${node.module}.${node.selector} (`, ...this.nodeArray(node.args), `)`,
                    instr.call, ...this._module.funcidx(node.module, node.selector)
                ]
            case 'funcRef':
                return [`func ${node.module}.${node.selector}`, ...this.funcIndirect(node.module, node.selector)]
            case 'impl':
                return [`impl ${node.key}`, ...this.impl(node.key)]
            case 'callRef':
                return [
                    `call ref (`, ...this.nodeArray(node.args), `)`,
                    ...this.node(node.target), ...this.callIndirect(node.paramTypes, node.type),
                ]
            case "load":
                return [`load`, ...this.node(node.ptr), ...this.load(idx)]
            case "store":
                return [
                    `store`, ...this.node(node.value), '->',
                    ...this.node(node.ptr), ...this.store(node.value)]
            case 'focus':
                return [`focus`, ...this.node(node.ptr), `[${node.field}]`,
                    instr.i32.const, ...i32(this.focus(this._graph.typeof(node.ptr), node.field)), instr.i32.add]
            case 'index':
                return [
                    `index`, ...this.node(node.ptr), `[`, ...this.node(node.index), `]`,
                    ...this.index(node.type),
                ]
            case "do":
                return [`{`, ...this.block(node.block), `}`]
            case "extract":
                return [
                    `extract`, ...this.node(node.target), `[${node.field}]`,
                    ...this.extract(node.target, idx, node.field),
                ]
            case "if":
                return [
                    `if`, ...this.node(node.cond), instr.if, this.blocktype(node.type), `{\n`,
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
            if (sizeof(nodeType) === 0) {
                out.push([...wasm, ';'])
            } else {
                switch (tag) {
                    case 'let':
                        if (this.visit(value)) {
                            out.push([`%${value} : ${typeLabel(nodeType)} =`, ...wasm, `;`, ...this.set(value)])
                        }
                        break
                    case 'drop':
                        out.push([`drop`, ...wasm, `;`, ...this.drop(value)])
                        break
                    case "push":
                        out.push([...wasm, ';'])
                }
            }
        }
        return out.flat()
    }
    prologue(stackOffset: number): LogBytes {
        return stackOffset ? [
            ...this.sp(), refInstr.const, ...i32(stackOffset), refInstr.sub,
            ...this.spSet()
        ] : []
    }
    epilogue(stackOffset: number): LogBytes {
        return stackOffset ? [
            ...this.sp(), refInstr.const, ...i32(stackOffset), refInstr.add,
            ...this.spSet(),
        ] : []
    }
    _func(): { bytes: Bytes, logBytes: LogBytes } {
        const localCounts = this.allocateLocals()
        const stackOffset = this.allocateStackMemory()
        const logBytes = [
            ...this.prologue(stackOffset),
            ...this.block(0),
            ...this.epilogue(stackOffset),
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