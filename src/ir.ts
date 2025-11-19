import { err, todo, unreachable } from "./error.ts"
import { refInstr, RefType, TupleType, TYPES } from "./type.ts"
import type { Type, Handler } from "./type.ts"
import { func, funcidx, globalidx, i32, instr, localidx, memarg, locals as locals_, valtype, } from "./wasm.ts"

type Bytes = number[]
type LogBytes = Array<number | string>;

type Id = number
type BlockId = number
type IRValueOf<T> = { type: Type } & (
    | { tag: 'const', value: number }
    | { tag: 'param' }
    | { tag: 'tuple', items: T[] }
    | { tag: 'extract', target: T, field: number }
    | { tag: 'call', handler: Handler, args: T[] }
    | { tag: 'alloca', valueType: Type }
    | { tag: 'load', ptr: T }
    | { tag: 'store', ptr: T, value: T }
    | { tag: 'do', block: BlockId }
    | { tag: 'if', cond: T, then: BlockId, else: BlockId }
    | { tag: 'while', cond: T, block: BlockId }
    | { tag: 'swap' }
)

type IRValue = IRValueOf<Id>
type IRBlock = Id[];

type VarChange = { prev: Id, next: Id }
type ScopeFrame = { block: BlockId, vars: Map<string, Id>, changes: Map<string, VarChange> }

export class IRGraph {
    values: IRValue[] = [];
    blocks: IRBlock[] = [];
    stack: ScopeFrame[] = [];
    value(node: IRValue): number {
        const idx = this.values.length;
        this.values.push(node);
        return idx
    }
    typeof(id: Id): Type {
        return this.values[id].type
    }
    const(value: number, type: Type) {
        return this.value({ tag: 'const', value, type })
    }
    tuple(items: Id[]) {
        return this.value({ tag: 'tuple', items, type: new TupleType(items.map(x => this.values[x].type)) })
    }
    ref(value: Id, binding?: string) {
        const node = this.values[value]
        // if this is a load, value is already a pointer
        if (node.tag === 'load') return node.ptr
        // make a pointer
        const ptr = this.value({ tag: 'alloca', valueType: node.type, type: new RefType(node.type) })
        const store = this.value({ tag: 'store', ptr, value, type: TYPES.void })
        this.currentBlock().push(ptr, store);
        if (binding) {
            const load = this.value({ tag: 'load', ptr, type: node.type })
            this.update(binding, load);
        }
        return ptr
    }
    extract(target: Id, field: number, type: Type) {
        return this.value({ tag: 'extract', target, field, type })
    }
    call(handler: Handler, args: Id[]) {
        for (const [i, paramType] of handler.paramTypes.entries()) {
            paramType.check(this.typeof(args[i]))
        }
        return this.value({ tag: 'call', handler, args, type: handler.returnType })
    }
    if(cond: Id, then: BlockId, else_: BlockId, type: Type) {
        return this.value({ tag: 'if', cond, then, else: else_, type })
    }

    tryCommit(idx: number) {
        if (this.shouldCommit(idx)) this.currentBlock().push(idx)
    }
    define(name: string, index: Id): Id {
        this.top().vars.set(name, index)
        return index
    }
    update(name: string, next: Id): Id {
        const frame = this.getFrame(name) ?? err(`unknown var ${name}`)
        const prev = frame.vars.get(name)!;
        if (frame !== this.top()) this.top().changes.set(name, { prev, next })
        this.typeof(prev).check(this.typeof(next))
        this.top().vars.set(name, next)
        return next
    }
    get(name: string): Id {
        const frame = this.getFrame(name) ?? err(`unknown var ${name}`)
        return frame.vars.get(name)!
    }
    getFrame(name: string): ScopeFrame | null {
        for (let i = this.stack.length - 1; i >= 0; i--) {
            const frame = this.stack[i]
            if (frame.vars.has(name)) return frame
        }
        return null
    }
    beginScope() {
        const block = this.blocks.length;
        this.blocks.push([])
        this.stack.push({ block, vars: new Map(), changes: new Map() })
    }
    endScope(returnValue?: Id): ScopeFrame & { type: Type } {
        let type: Type = TYPES.void;
        if (returnValue !== undefined) {
            this.currentBlock().push(returnValue)
            type = this.values[returnValue].type
        }
        return { ...(this.stack.pop() ?? err('stack underflow')), type }
    }
    top(): ScopeFrame {
        return this.stack.at(-1) ?? err('stack underflow')
    }
    currentBlock(): IRBlock {
        return this.blocks[this.top().block] ?? err('missing current block')
    }
    mapIR<T>(idx: Id, fn: MapIR<Id, T>): T {
        const node = this.values[idx]
        switch (node.tag) {
            case "const":
            case "alloca":
            case "param":
            case "swap":
            case "do":
                return fn(node, node, idx)
            case "tuple":
                return fn(node, { ...node, items: node.items.map(idx => this.mapIR(idx, fn)) }, idx)
            case "extract":
                return fn(node, { ...node, target: this.mapIR(node.target, fn) }, idx)
            case "call":
                return fn(node, { ...node, args: node.args.map(idx => this.mapIR(idx, fn)) }, idx)
            case "load":
                return fn(node, { ...node, ptr: this.mapIR(node.ptr, fn) }, idx)
            case "store":
                return fn(node, { ...node, ptr: this.mapIR(node.ptr, fn), value: this.mapIR(node.value, fn) }, idx)
            case "if":
            case "while":
                return fn(node, { ...node, cond: this.mapIR(node.cond, fn) }, idx)
        }
    }
    // This should be done as an optimization pass instead of inline
    shouldCommit(idx: Id): boolean {
        return true
        // return this.mapIR(idx, (_, node) => {
        //     switch (node.tag) {
        //         case 'const':
        //         case "param":
        //         case 'load':
        //         case 'local':
        //             return false;
        //         // case 'field':
        //         //     return node.target;
        //         case "tuple":
        //             return node.items.some(Boolean)
        //         case 'call':
        //             return !node.handler.pure || node.args.some(Boolean)
        //         default:
        //             return true
        //     }
        // })
    }
    allocateLocals(): { locals: Map<Id, number[]>, localCounts: Map<number, number> } {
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

        const usesLocals = new Set([
            // each statement in block allocates locals except last, which leaves result on stack
            ...this.blocks.flatMap(block => block.slice(0, -1)),
            // params have the first block of locals assigned to them,
            // fields always need a local allocated as swap space
            ...this.values.flatMap((node, idx) =>
                ['param', 'extract'].includes(node.tag) ? [idx] : [])
        ])

        for (const id of usesLocals) {
            const node = this.values[id]
            for (const t of node.type.words()) {
                if (node.tag === 'param') {
                    pushLocal(id, 'params')
                } else {
                    switch (t.valtype()[0]) {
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

        return {
            locals: new Map([...rawLocals.entries()]
                .map(([id, rs]) => [id, rs.map(r => {
                    switch (r.offsetType) {
                        case 'params':
                            return r.index
                        case 'i32':
                            return nextIdx.params + r.index
                        case 'f64':
                            return nextIdx.params + nextIdx.i32 + r.index
                    }
                })])),
            localCounts: new Map([
                [valtype.i32, nextIdx.i32],
                [valtype.f64, nextIdx.f64]
            ])
        }
    }
    allocateStackMemory() {
        let stackOffset = 0
        const offsets = new Map<Id, number>
        for (const [i, node] of this.values.entries()) {
            if (node.tag === 'alloca') {
                offsets.set(i, stackOffset);
                stackOffset += node.valueType.sizeof()
            }
        }
        return { offsets, stackOffset }
    }
    wasmFunc(sp: number): { bytes: Bytes, logBytes: LogBytes } {
        const { locals, localCounts } = this.allocateLocals();
        const { offsets, stackOffset } = this.allocateStackMemory();
        const ctx = new CompileCtx(sp, locals, offsets)

        // console.log({ locals, localCounts, offsets, stackOffset })

        const logBytes = [
            ...(stackOffset ? [
                ...ctx.wSP(), refInstr.const, ...i32(stackOffset), refInstr.sub,
                instr.global.set, ...globalidx(sp),
            ] : []),
            ...this.wasmBlock(0, ctx),
            ...(stackOffset ? [
                ...ctx.wSP(), refInstr.const, ...i32(stackOffset), refInstr.add,
                instr.global.set, ...globalidx(sp),
            ] : []),
            instr.end,
        ]

        const bytes = func(
            [...localCounts]
                .filter(([_, count]) => count > 0)
                .map(([valtype, count]) => locals_(count, valtype)),
            logBytes.filter(b => typeof b === 'number')
        )

        return { bytes, logBytes }
    }
    wasmNode(idx: Id, ctx: CompileCtx): LogBytes {
        return this.mapIR(idx, (before, node, idx): LogBytes => {
            if (ctx.hasVisited(idx)) return [`%${idx}`, ...ctx.wGet(idx)];

            switch (node.tag) {
                case "const":
                    return [
                        `${node.value} : ${node.type.name()}`,
                        node.type.instr().const, ...node.type.bytes(node.value)
                    ]
                case "alloca":
                    return [
                        `alloca ${node.valueType.name()}`, ...ctx.wSP(),
                        refInstr.const, ...ctx.wOffset(idx), refInstr.add]
                case "call":
                    return [
                        `call ${node.handler.selector} (`, ...node.args.flat(), `)`,
                        ...({
                            primitive: () => (node.handler as any).bytes,
                            func: () => [instr.call, ...funcidx((node.handler as any).funcidx)],
                            field: () => unreachable()
                        }[node.handler.tag]())
                    ];
                case "tuple":
                    return [`(`, ...node.items.flat(), `)`]
                case "load":
                    return [`load`, ...node.ptr, node.type.instr().load, ...memarg(0, 0)]
                case "param":
                case "swap":
                    return [`%${idx}`, ...ctx.wGet(idx)];
                case "store":
                    return [
                        `store`, ...node.ptr, '=', ...node.value,
                        this.typeof((before as any).value).instr().store, ...memarg(0, 0),
                    ]
                case "do":
                    return [`{`, ...this.wasmBlock(node.block, ctx), `}`]
                case "extract": {
                    const t = this.typeof((before as any).target)
                    if (!(t instanceof TupleType)) unreachable();
                    return [
                        `extract ${node.field}`, ...node.target,
                        ...[...t.items.entries()].toReversed().flatMap(([i, _]) => i === node.field
                            ? ctx.wSet(idx)
                            : [instr.drop]),
                        ...ctx.wGet(idx),
                    ]
                }
                case "if":
                case "while":
                    todo()
            }
        })
    }
    wasmBlock(idx: BlockId, ctx: CompileCtx): LogBytes {
        const block = this.blocks[idx]
        if (block.length === 0) return []
        const out = []
        for (const id of block.slice(0, -1)) {
            const node = this.values[id]
            const valtype = node.type.valtype()
            const wasm = this.wasmNode(id, ctx)
            if (valtype.length) {
                if (ctx.visit(id)) {
                    out.push([`%${id} =`, ...wasm, `;`, ...ctx.wSet(id)])
                }
            } else {
                out.push([...wasm, ';'])
            }
        }
        out.push(this.wasmNode(block.at(-1)!, ctx))
        return out.flat()
    }
}

class CompileCtx {
    _visited = new Set<Id>();
    _sp: number;
    _locals: Map<Id, number[]>;
    _offsets: Map<Id, number>;
    constructor(sp: number, locals: Map<Id, number[]>, offsets: Map<Id, number>) {
        this._sp = sp;
        this._locals = locals;
        this._offsets = offsets;
    }
    wSP(): LogBytes {
        return [instr.global.get, ...globalidx(this._sp)]
    }
    wGet(index: Id): LogBytes {
        return this._locals.get(index)!.flatMap(idx => [instr.local.get, ...localidx(idx)])
    }
    wSet(index: Id): LogBytes {
        return this._locals.get(index)!.toReversed().flatMap(idx => [instr.local.set, ...localidx(idx)])
    }
    wOffset(index: Id): LogBytes {
        return i32(this._offsets.get(index)!)
    }
    visit(index: Id): boolean {
        if (this._visited.has(index)) return false
        this._visited.add(index)
        return true
    }
    hasVisited(index: Id): boolean {
        return this._visited.has(index)
    }
}

type MapIR<T, U> = (pre: IRValueOf<T>, post: IRValueOf<U>, index: Id) => U