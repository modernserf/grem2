import { err, expected, todo, unknown, unreachable } from "./error.ts"
import { FuncRefType, RefType, TupleType, TYPES } from "./type.ts"
import type { Type, Handler } from "./type.ts"
import { valtype, } from "./wasm.ts"

export type IRHandler = { module: string, selector: string, handler: Handler, graph: IRGraphReader }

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
    | { tag: 'funcRef', module: string, selector: string }
    | { tag: 'callRef', target: T, args: T[], paramTypes: Type[] }
    | { tag: 'alloca', valueType: Type }
    | { tag: 'load', ptr: T }
    | { tag: 'store', ptr: T, value: T }
    | { tag: 'focus', ptr: T, field: number }
    | { tag: 'do', block: BlockId }
    | { tag: 'if', cond: T, then: BlockId, else: BlockId }
    | { tag: 'while', cond: BlockId, body: BlockId }
    | { tag: 'phi' }
    | { tag: 'phiResolve', phi: T, value: T, block: BlockId }
)

type MapIR<T, U> = (pre: IRValueOf<T>, post: IRValueOf<U>, index: Id) => U

type IRValue = IRValueOf<Id>
type IRStmt = { value: Id } & ({ tag: 'let' } | { tag: 'drop' } | { tag: 'push' })
type IRBlock = IRStmt[];

type Var = { tag: 'local', index: Id } | { tag: 'memory', pointer: Id }
type VarChange = { prev: Id, next: Id }
type ScopeFrame = { block: BlockId, vars: Map<string, Var>, changes: Map<string, VarChange> }

export class IRGraph {
    protected values: IRValue[] = [];
    protected blocks: IRBlock[] = [];
    typeof(id: Id): Type {
        return this.values[id].type
    }
    mapIR<T>(idx: Id, fn: MapIR<Id, T>): T {
        const node = this.values[idx]
        switch (node.tag) {
            case "const":
            case "string":
            case "alloca":
            case "param":
            case "do":
            case "phi":
            case "while":
            case "funcRef":
                return fn(node, node, idx)
            case "tuple":
                return fn(node, { ...node, items: node.items.map(idx => this.mapIR(idx, fn)) }, idx)
            case "extract":
                return fn(node, { ...node, target: this.mapIR(node.target, fn) }, idx)
            case "call":
            case "op":
                return fn(node, { ...node, args: node.args.map(idx => this.mapIR(idx, fn)) }, idx)
            case "callRef":
                return fn(node, {
                    ...node, target: this.mapIR(node.target, fn), args: node.args.map(idx => this.mapIR(idx, fn))
                }, idx)
            case "load":
                return fn(node, { ...node, ptr: this.mapIR(node.ptr, fn) }, idx)
            case "store":
                return fn(node, { ...node, ptr: this.mapIR(node.ptr, fn), value: this.mapIR(node.value, fn) }, idx)
            case 'focus':
                return fn(node, { ...node, ptr: this.mapIR(node.ptr, fn) }, idx)
            case "if":
                return fn(node, { ...node, cond: this.mapIR(node.cond, fn) }, idx)
            case 'phiResolve':
                return fn(node, { ...node, phi: this.mapIR(node.phi, fn), value: this.mapIR(node.value, fn) }, idx)
        }
    }
}

export class IRGraphWriter extends IRGraph {
    private stack: ScopeFrame[] = [];
    private value(node: IRValue): number {
        const idx = this.values.length;
        this.values.push(node);
        return idx
    }
    static handler(
        module: string, selector: string, paramTypes: Type[], returnType: Type,
        builder: (x: IRGraphWriter) => void): IRHandler {
        const ir = new IRGraphWriter()
        ir.beginScope()
        builder(ir);
        ir.endScope()
        return {
            module, selector, graph: ir.toReader(),
            handler: { tag: 'func', module, selector, paramTypes, returnType },
        }
    }
    toReader() {
        return new IRGraphReader(this.values, this.blocks);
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
    tuple(items: Id[]) {
        const type = new TupleType(items.map(x => this.values[x].type))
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
    funcRef(module: string, selector: string, paramTypes: Type[], returnType: Type) {
        return this.value({ tag: 'funcRef', module, selector, type: new FuncRefType(paramTypes, returnType) })
    }
    callRef([target, ...args]: Id[], paramTypes: Type[], returnType: Type) {
        return this.value({ tag: 'callRef', target, args, paramTypes, type: returnType })
    }
    op(selector: string, args: Id[], type: Type, instr: Bytes) {
        return this.value({ tag: 'op', selector, args, type, instr })
    }
    do(block: BlockId, type: Type) {
        return this.value({ tag: 'do', block, type })
    }
    if(cond: Id, t: ScopeFrame, e: ScopeFrame, type: Type) {
        const i = this.value({ tag: 'if', cond, then: t.block, else: e.block, type })
        const changeKeys = new Set([...t.changes.keys(), ...e.changes.keys()])
        for (const k of changeKeys) {
            const prev = this.getVar(k)
            if (prev.tag === 'memory') unreachable()
            const left = t.changes.get(k)?.next! ?? prev.index;
            const right = e.changes.get(k)?.next! ?? prev.index;
            const phi = this.phi(this.typeof(left))
            this.blocks[t.block].push({
                tag: 'push', value: this.phiResolve(phi, t.block, left)
            })
            this.blocks[e.block].push({
                tag: 'push', value: this.phiResolve(phi, e.block, right)
            })
            this.update(k, phi);
        }
        return i
    }
    beforeWhile() {
        return this.values.length;
    }
    while(firstValue: Id, cond: ScopeFrame, body: ScopeFrame) {
        if (cond.changes.size > 0) todo('cond changes')
        for (const [key, v] of body.changes) {
            const prev = this.getVar(key)
            if (prev.tag === 'memory') unreachable()
            const phi = this.phi(this.typeof(prev.index))
            this.update(key, phi)

            for (let i = firstValue; i < this.values.length; i++) {
                this.values[i] = this.updateReference(i, prev.index, phi)
            }

            this.push(this.phiResolve(phi, this.top().block, prev.index))
            this.blocks[body.block].push({
                tag: 'push', value: this.phiResolve(phi, body.block, v.next)
            })
        }
        return this.value({ tag: 'while', cond: cond.block, body: body.block, type: TYPES.void })
    }
    private updateReference(idx: Id, from: Id, to: Id) {
        const node = this.values[idx]
        const change = (value: Id) => value === from ? to : value;
        switch (node.tag) {
            case "const":
            case "string":
            case "alloca":
            case "param":
            case "do":
            case "phi":
            case "while":
            case "funcRef":
                return node
            case "tuple":
                return { ...node, items: node.items.map(change) }
            case "extract":
                return { ...node, target: change(node.target) }
            case "call":
            case "op":
                return { ...node, args: node.args.map(change) }
            case 'callRef':
                return { ...node, target: change(node.target), args: node.args.map(change) }
            case "load":
                return { ...node, ptr: change(node.ptr) }
            case "store":
                return { ...node, ptr: change(node.ptr), value: change(node.value) }
            case 'focus':
                return { ...node, ptr: change(node.ptr) }
            case "if":
                return { ...node, cond: change(node.cond) }
            case 'phiResolve':
                return { ...node, phi: change(node.phi), value: change(node.value) }
        }
    }
    prepareWhile(body1: ScopeFrame) {
        const phis = new Map()
        for (const [key, _] of body1.changes) {
            const prev = this.getVar(key)
            if (prev.tag === 'memory') unreachable()
            const phi = this.phi(this.typeof(prev.index))
            phis.set(key, phi)
            this.push(this.phiResolve(phi, this.top().block, prev.index))
            this.update(key, phi)
        }
        return phis;
    }
    endWhile(phis: Map<string, Id>, body2: ScopeFrame) {
        // add changes to loop block
        for (const [key, v] of body2.changes) {
            this.blocks[body2.block].push({
                tag: 'push', value: this.phiResolve(phis.get(key)!, this.top().block, v.next)
            })
        }
    }
    load(ptr: Id) {
        const type = RefType.unwrap(this.typeof(ptr))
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
    beginScope() {
        const block = this.blocks.length;
        this.blocks.push([])
        this.stack.push({ block, vars: new Map(), changes: new Map() })
    }
    endScope(returnValue?: Id): ScopeFrame & { type: Type } {
        const type = returnValue === undefined ? TYPES.void : this.values[returnValue].type
        return { ...(this.stack.pop() ?? err('stack underflow')), type }
    }
    define(name: string, index: Id): Id {
        this.top().vars.set(name, { tag: 'local', index })
        return index
    }
    getVar(name: string): Var {
        const frame = this.getFrame(name) ?? err(`unknown var ${name}`)
        return frame.vars.get(name)!
    }
    hasVar(name: string): boolean {
        return !!this.getFrame(name)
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
    private top(): ScopeFrame {
        return this.stack.at(-1) ?? err('stack underflow')
    }
    private currentBlock(): IRBlock {
        return this.blocks[this.top().block] ?? err('missing current block')
    }
}

export class IRGraphReader extends IRGraph {
    constructor(values: IRValue[], blocks: IRBlock[]) {
        super();
        this.values = values;
        this.blocks = blocks;
    }
    getValue(idx: Id) {
        return this.values[idx]
    }
    getBlock(blockId: BlockId) {
        return this.blocks[blockId]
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