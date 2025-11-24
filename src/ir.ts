import { err, expected, todo, unknown } from "./error.ts"
import { RefType, TupleType, TYPES } from "./type.ts"
import type { Type } from "./type.ts"
import { valtype, } from "./wasm.ts"

type Id = number
type BlockId = number
type Bytes = number[]
type IRValueOf<T> = { type: Type } & (
    | { tag: 'const', value: number }
    | { tag: 'string', value: string }
    | { tag: 'param' }
    | { tag: 'tuple', items: T[] }
    | { tag: 'extract', target: T, field: number }
    | { tag: 'call', module: string, selector: string, args: T[] }
    | { tag: 'op', selector?: string, args: T[], instr: Bytes }
    | { tag: 'alloca', valueType: Type }
    | { tag: 'load', ptr: T }
    | { tag: 'store', ptr: T, value: T }
    | { tag: 'focus', ptr: T, field: number }
    | { tag: 'do', block: BlockId }
    | { tag: 'if', cond: T, then: BlockId, else: BlockId }
    | { tag: 'while', cond: T, block: BlockId }
    | { tag: 'phi' }
    | { tag: 'phiResolve', phi: T, value: T, block: BlockId }
)

type MapIR<T, U> = (pre: IRValueOf<T>, post: IRValueOf<U>, index: Id) => U
``
type IRValue = IRValueOf<Id>
type IRStmt = { value: Id } & ({ tag: 'let' } | { tag: 'drop' } | { tag: 'push' })
type IRBlock = IRStmt[];

type Var = { tag: 'local', index: Id } | { tag: 'memory', pointer: Id }
type VarChange = { prev: Id, next: Id }
type ScopeFrame = { block: BlockId, vars: Map<string, Var>, changes: Map<string, VarChange> }

export class IRGraph {
    values: IRValue[] = [];
    blocks: IRBlock[] = [];
    typeof(id: Id): Type {
        return this.values[id].type
    }
}

export class IRGraphWriter extends IRGraph {
    private stack: ScopeFrame[] = [];
    private value(node: IRValue): number {
        const idx = this.values.length;
        this.values.push(node);
        return idx
    }
    toReader() {
        const reader = new IRGraphReader;
        reader.values = this.values;
        reader.blocks = this.blocks;
        return reader;
    }
    const(value: number, type: Type) {
        return this.value({ tag: 'const', value, type })
    }
    string(value: string) {
        return this.value({ tag: 'string', value, type: TYPES.string })
    }
    // step 1: do the param unwinding here instead of in compile
    // step 2: do it in assign locals instead of here
    param(type: Type) {
        return this.value({ tag: 'param', type })
    }
    tuple(items: Id[], checkType?: Type) {
        const type = new TupleType(items.map(x => this.values[x].type))
        if (checkType) checkType.check(type);
        return this.value({ tag: 'tuple', items, type })
    }
    extract(target: Id, field: number) {
        const type = TupleType.unpackFields(this.typeof(target))[field] ?? unknown("field", field)
        return this.value({ tag: 'extract', target, field, type })
    }
    focus(ptr: Id, field: number) {
        const baseType = TupleType.unpackFields(RefType.unwrap(this.typeof(ptr)))[field] ?? unknown("field", field)
        return this.value({ tag: 'focus', ptr, field, type: new RefType(baseType) })
    }
    call(module: string, selector: string, args: Id[], type: Type) {
        return this.value({ tag: 'call', module, selector, args, type })
    }
    op(selector: string, args: Id[], type: Type, instr: Bytes) {
        return this.value({ tag: 'op', selector, args, type, instr })
    }
    do(block: BlockId, type: Type) {
        return this.value({ tag: 'do', block, type })
    }
    if(cond: Id, then: BlockId, else_: BlockId, type: Type) {
        return this.value({ tag: 'if', cond, then, else: else_, type })
    }
    while(cond: Id, block: BlockId) {
        return this.value({ tag: 'while', cond, block, type: TYPES.void })
    }
    load(ptr: Id, checkType?: Type) {
        const type = RefType.unwrap(this.typeof(ptr))
        if (checkType) checkType.check(type);
        return this.value({ tag: 'load', type, ptr })
    }
    store(ptr: Id, value: Id) {
        this.typeof(ptr).check(new RefType(this.typeof(value)))
        return this.value({ tag: 'store', ptr, value, type: TYPES.void })
    }
    alloca(valueType: Type) {
        return this.value({ tag: 'alloca', valueType, type: new RefType(valueType) })
    }
    phi(type: Type) {
        return this.value({ tag: 'phi', type })
    }
    phiResolve(phi: Id, block: BlockId, value: Id) {
        const node = this.values[phi]
        if (node.tag !== 'phi') expected('phi', node.tag)
        node.type.check(this.typeof(value))
        return this.value({ tag: 'phiResolve', phi, block, value, type: TYPES.void })
    }
    phiPlaceholder(value: Id) {
        return this.value({ tag: 'phiResolve', phi: -1, block: this.top().block, value, type: TYPES.void })
    }
    let(idx: number) {
        if (this.typeof(idx).sizeof() === 0) todo('void lets')
        this.currentBlock().push({ tag: 'let', value: idx })
        return idx;
    }
    drop(idx: number) {
        this.currentBlock().push({ tag: 'drop', value: idx })
        return idx;
    }
    push(idx: number) {
        this.currentBlock().push({ tag: 'push', value: idx })
        return idx
    }
    define(name: string, index: Id): Id {
        this.top().vars.set(name, { tag: 'local', index })
        return index
    }
    getVar(name: string): Var {
        const frame = this.getFrame(name) ?? err(`unknown var ${name}`)
        return frame.vars.get(name)!
    }
    update(name: string, next: Id): Id {
        const prev = this.getVar(name)
        switch (prev.tag) {
            case 'local':
                this.typeof(prev.index).check(this.typeof(next))
                if (!this.top().vars.has(name)) this.top().changes.set(name, { prev: prev.index, next })
                this.top().vars.set(name, { tag: 'local', index: next })
                break
            case 'memory':
                this.typeof(prev.pointer).check(new RefType(this.typeof(next)))
                this.push(
                    this.value({ tag: 'store', ptr: prev.pointer, value: next, type: TYPES.void })
                )
                break
        }
        return next
    }
    identifier(name: string): number {
        const val = this.getVar(name)
        switch (val.tag) {
            case 'local':
                return val.index
            case 'memory':
                return this.value({
                    tag: 'load', ptr: val.pointer, type: RefType.unwrap(this.typeof(val.pointer))
                })
        }
    }
    ref(name: string) {
        const val = this.getVar(name)
        switch (val.tag) {
            case 'memory':
                return val.pointer;
            case "local":
                const pointer = this.let(this.alloca(this.typeof(val.index)))
                this.push(this.store(pointer, val.index))
                this.getFrame(name)!.vars.set(name, { tag: 'memory', pointer })
                return pointer
        }
    }
    private getFrame(name: string): ScopeFrame | null {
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
        const type = returnValue === undefined ? TYPES.void : this.values[returnValue].type
        return { ...(this.stack.pop() ?? err('stack underflow')), type }
    }
    top(): ScopeFrame {
        return this.stack.at(-1) ?? err('stack underflow')
    }
    private currentBlock(): IRBlock {
        return this.blocks[this.top().block] ?? err('missing current block')
    }
}

export class IRGraphReader extends IRGraph {
    mapIR<T>(idx: Id, fn: MapIR<Id, T>): T {
        const node = this.values[idx]
        switch (node.tag) {
            case "const":
            case "string":
            case "alloca":
            case "param":
            case "do":
            case "phi":
                return fn(node, node, idx)
            case "tuple":
                return fn(node, { ...node, items: node.items.map(idx => this.mapIR(idx, fn)) }, idx)
            case "extract":
                return fn(node, { ...node, target: this.mapIR(node.target, fn) }, idx)
            case "call":
            case "op":
                return fn(node, { ...node, args: node.args.map(idx => this.mapIR(idx, fn)) }, idx)
            case "load":
                return fn(node, { ...node, ptr: this.mapIR(node.ptr, fn) }, idx)
            case "store":
                return fn(node, { ...node, ptr: this.mapIR(node.ptr, fn), value: this.mapIR(node.value, fn) }, idx)
            case 'focus':
                return fn(node, { ...node, ptr: this.mapIR(node.ptr, fn) }, idx)
            case "if":
            case "while":
                return fn(node, { ...node, cond: this.mapIR(node.cond, fn) }, idx)
            case 'phiResolve':
                return fn(node, { ...node, phi: this.mapIR(node.phi, fn), value: this.mapIR(node.value, fn) }, idx)
        }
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

        const usesLocals = new Set<Id>([
            ...this.blocks.flatMap(block => block.filter(n => n.tag === 'let').map(n => n.value)),
            // params have the first block of locals assigned to them,
            // fields always need a local allocated as swap space
            ...this.values.flatMap((node, idx) =>
                ['param', 'extract', 'phi'].includes(node.tag) ? [idx] : [])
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
    allocateStackMemory(): { offsets: Map<Id, number>, stackOffset: number } {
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
}