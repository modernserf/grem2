import { err } from "./error.ts"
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
)

type MapIR<T, U> = (pre: IRValueOf<T>, post: IRValueOf<U>, index: Id) => U

type IRValue = IRValueOf<Id>
type IRBlock = Id[];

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
    stack: ScopeFrame[] = [];
    value(node: IRValue): number {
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
    tuple(items: Id[]) {
        return this.value({ tag: 'tuple', items, type: new TupleType(items.map(x => this.values[x].type)) })
    }
    extract(target: Id, field: number, type: Type) {
        return this.value({ tag: 'extract', target, field, type })
    }
    if(cond: Id, then: BlockId, else_: BlockId, type: Type) {
        return this.value({ tag: 'if', cond, then, else: else_, type })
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
            this.top().vars.set(binding, { tag: 'memory', pointer: ptr })
        }
        return ptr
    }
    stmt(idx: number) {
        this.currentBlock().push(idx)
    }
    define(name: string, index: Id): Id {
        this.top().vars.set(name, { tag: 'local', index })
        return index
    }
    update(name: string, next: Id): Id {
        const frame = this.getFrame(name) ?? err(`unknown var ${name}`)
        const prev = frame.vars.get(name)!;
        switch (prev.tag) {
            case 'local':
                this.typeof(prev.index).check(this.typeof(next))
                if (frame !== this.top()) this.top().changes.set(name, { prev: prev.index, next })
                this.top().vars.set(name, { tag: 'local', index: next })
                break
            case 'memory':
                this.typeof(prev.pointer).check(new RefType(this.typeof(next)))
                this.stmt(
                    this.value({ tag: 'store', ptr: prev.pointer, value: next, type: TYPES.void })
                )
                break
        }
        return next
    }
    identifier(name: string): number {
        const frame = this.getFrame(name) ?? err(`unknown var ${name}`)
        const val = frame.vars.get(name)!
        switch (val.tag) {
            case 'local':
                return val.index
            case 'memory':
                return this.value({
                    tag: 'load', ptr: val.pointer, type: RefType.unwrap(this.typeof(val.pointer))
                })
        }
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