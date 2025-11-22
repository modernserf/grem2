import { todo } from "./error.ts"
import { refInstr, RefType, TupleType, TYPES, type Type } from "./type.ts"
import {
    func, funcidx, globalidx, i32, instr, localidx, memarg, locals, valtype,
    code, codesec, data, datasec, export_, exportdesc, exportsec, funcsec, functype,
    global, globalsec, globaltype, import_, importdesc, importsec, limits,
    mem, memidx, memsec, memtype, module, mut, stringLiteralBytes, typeidx, typesec,
} from "./wasm.ts"
import type { IRGraph } from "./ir.ts";

type Id = number;
type BlockId = number;
type Bytes = number[];
type LogBytes = Array<number | string>;

// load /store utility fns for getting things on/off stack, one word at a time 
const ptrType = new RefType(TYPES.void);
export const memoryUtils = {
    load_i32: {
        funcidx: -1,
        paramTypes: [ptrType],
        returnType: new TupleType([TYPES.int, ptrType]),
        code: func([], [
            instr.local.get, 0, instr.i32.load, ...memarg(0, 0),
            instr.local.get, 0, instr.i32.const, 4, instr.i32.add, instr.end,
        ])
    },
    load_f64: {
        funcidx: -1,
        paramTypes: [ptrType],
        returnType: new TupleType([TYPES.float, ptrType]),
        code: func([], [
            instr.local.get, 0, instr.f64.load, ...memarg(0, 0),
            instr.local.get, 0, instr.i32.const, 8, instr.i32.add, instr.end,
        ])
    },
    store_i32_end: {
        funcidx: -1,
        paramTypes: [TYPES.int, ptrType],
        returnType: ptrType,
        code: func([], [
            instr.local.get, 1, instr.i32.const, 4, instr.i32.sub, instr.local.tee, 1,
            instr.local.get, 0, instr.i32.store, ...memarg(0, 0),
            instr.local.get, 1, instr.end,
        ])
    },
    store_f64_end: {
        funcidx: -1,
        paramTypes: [TYPES.float, ptrType],
        returnType: ptrType,
        code: func([], [
            instr.local.get, 1, instr.i32.const, 8, instr.i32.sub, instr.local.tee, 1,
            instr.local.get, 0, instr.f64.store, ...memarg(0, 0),
            instr.local.get, 1, instr.end,
        ])
    },
    malloc: {
        selector: 'malloc:',
        funcidx: -1,
        paramTypes: [TYPES.int],
        returnType: ptrType,
        code: func([], [
            instr.global.get, 1,
            instr.global.get, 1, instr.local.get, 0, instr.i32.add,
            instr.global.set, 1,
            instr.end,
        ])
    }
}

const STACK_BASE = 1024;

type ModuleType =
    | { tag: 'func', paramTypes: Type[], returnType: Type }
type ModuleExport = { name: string } & (
    | { tag: 'func', funcidx: number }
    | { tag: 'global', globalidx: number }
    | { tag: 'memory', memidx: number }
)
type Import = { module: string, selector: string, paramTypes: Type[], returnType: Type, fn: any }
export class ModuleAsm {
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
    stringData: number[] = []
    STRING_BASE = 0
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
        return { typeidx, funcidx }
    }
    loadUtil(ref: { paramTypes: Type[], returnType: Type, code: Bytes }) {
        const { returnType, paramTypes } = ref;
        const typeidx = this.types.length;
        const funcidx = this.funcs.length + this.imports.length;
        this.types.push({ tag: 'func', returnType, paramTypes })
        this.funcs.push({ typeidx });
        this.codes.push(ref.code);
        return { typeidx, funcidx }
    }
    defineHandler(selector: string, paramTypes: Type[], returnType: Type) {
        const typeidx = this.types.length;
        this.types.push({ tag: 'func', paramTypes, returnType })

        const funcidx = this.imports.length + this.funcs.length;
        this.funcs.push({ typeidx })

        this.exports.push({ tag: 'func', funcidx, name: selector })
        return { typeidx, funcidx }
    }
    compileHandler(graph: IRGraph) {
        const { locals, localCounts } = graph.allocateLocals();
        const { offsets, stackOffset } = graph.allocateStackMemory();
        const ctx = new Asm(this, graph, locals, offsets)
        const { bytes, logBytes } = ctx.wasmFunc(localCounts, stackOffset)
        this.codes.push(bytes);
        return logBytes
    }
    compile(): Bytes {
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
}

class Asm {
    visited = new Set<Id>();
    _locals: Map<Id, number[]>;
    _offsets: Map<Id, number>;
    _graph: IRGraph;
    _module: ModuleAsm;
    constructor(module: ModuleAsm, graph: IRGraph, locals: Map<Id, number[]>, offsets: Map<Id, number>) {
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
        return this._locals.get(index)!.map(_ => instr.drop)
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
            [valtype.i32, memoryUtils.load_i32.funcidx],
            [valtype.f64, memoryUtils.load_f64.funcidx],
        ])
        const out = []
        for (const word of this._graph.typeof(index).words()) {
            out.push(instr.call, ...funcidx(fns.get(word.valtype()[0])!))
        }
        out.push(instr.drop)
        return out;
    }
    store(valueIndex: Id) {
        const fns = new Map([
            [valtype.i32, memoryUtils.store_i32_end.funcidx],
            [valtype.f64, memoryUtils.store_f64_end.funcidx],
        ])
        const t = this._graph.typeof(valueIndex);
        const out = [
            // move pointer to end of struct
            instr.i32.const, ...i32(t.sizeof()), instr.i32.add,
        ]
        for (const word of t.words()) {
            out.push(instr.call, ...funcidx(fns.get(word.valtype()[0])!))
        }
        out.push(instr.drop)
        return out;
    }
    offset(index: Id): LogBytes {
        return i32(this._offsets.get(index)!)
    }
    visit(index: Id): boolean {
        if (this.visited.has(index)) return false
        this.visited.add(index)
        return true
    }
    wasmNode(idx: Id): LogBytes {
        return this._graph.mapIR(idx, (before, node, idx): LogBytes => {
            if (this.visited.has(idx)) return [`%${idx}`, ...this.get(idx)];

            switch (node.tag) {
                case "tuple":
                    return [`(`, ...node.items.flat(), `)`]
                case "param":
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
                        `${node.selector} (`, ...node.args.flat(), `)`,
                        ...node.instr,
                    ]
                case "call":
                    return [
                        `call ${node.selector} (`, ...node.args.flat(), `)`,
                        instr.call, ...funcidx(node.funcidx)
                    ]
                case "load":
                    return [`load`, ...node.ptr, ...this.load(idx)]
                case "store":
                    return [`store`, ...node.value, '->', ...node.ptr, ...this.store((before as any).value)]
                case 'focus': {
                    const t = RefType.unwrap(this._graph.typeof((before as any).ptr)) as TupleType
                    return [`focus`, ...node.ptr, `[${node.field}]`,
                        instr.i32.const, ...i32(t.offsetAt(node.field)), instr.i32.add]
                }
                case "do":
                    return [`{`, ...this.wasmBlock(node.block), `}`]
                case "extract":
                    return [
                        `extract`, ...node.target, `[${node.field}]`,
                        ...this.extract((before as any).target, idx, node.field),
                    ]
                case "if":
                case "while":
                    todo()
            }
        })
    }
    wasmBlock(idx: BlockId): LogBytes {
        const block = this._graph.blocks[idx]
        if (block.length === 0) return []
        const out = []
        for (const id of block.slice(0, -1)) {
            const node = this._graph.values[id]
            const wasm = this.wasmNode(id)
            if (node.type.sizeof() > 0) {
                if (this.visit(id)) {
                    out.push([`%${id} : ${node.type.name()} =`, ...wasm, `;`, ...this.set(id)])
                }
            } else {
                out.push([...wasm, ';'])
            }
        }
        out.push(this.wasmNode(block.at(-1)!))
        return out.flat()
    }
    wasmFunc(localCounts: Map<number, number>, stackOffset: number): { bytes: Bytes, logBytes: LogBytes } {
        const logBytes = [
            ...(stackOffset ? [
                ...this.sp(), refInstr.const, ...i32(stackOffset), refInstr.sub,
                ...this.spSet()
            ] : []),
            ...this.wasmBlock(0),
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