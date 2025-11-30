import { err, expected, todo, unreachable } from "./error.ts"
import { check, TYPES } from "./type.ts"
import type { Type } from "./type.ts"

// TODO: IRDecl = Handler | InterfaceImpl | (other things needing static allocation)
export type IRHandler =
    | { tag: 'handler', module: string, selector: string, paramTypes: Type[], returnType: Type, graph: IRGraphReader }
    | { tag: 'impl', key: string, items: { module: string, selector: string }[] }

type Id = number
type BlockId = number
type Bytes = number[]
type IRValueOf<T> = { type: Type } & (
    // value: [] -> [value]
    | { tag: 'const', value: number }
    // string: [] -> [ref string]
    | { tag: 'string', value: string }
    // : [] -> [param]
    | { tag: 'param' }
    // [x y z] -> [(x y z)]
    | { tag: 'tuple', items: T[] }
    // 1: [foo bar baz] ->  [bar]
    | { tag: 'extract', target: T, field: number }

    | { tag: 'call', module: string, selector: string, args: T[] }
    | { tag: 'op', selector?: string, args: T[], instr: Bytes }
    | { tag: 'funcRef', module: string, selector: string }
    | { tag: 'callRef', target: T, args: T[], paramTypes: Type[] }
    // Foo.Interface: [] -> [ref Foo.Interface]
    | { tag: 'impl', key: string }
    // int: [] -> [ref int]
    | { tag: 'alloca', valueType: Type }
    // : [ref int] -> [int]
    | { tag: 'load', ptr: T }
    // : [ref int 3] -> []
    | { tag: 'store', ptr: T, value: T }
    // 1: [ref (int, float)] -> [ref float]
    | { tag: 'focus', ptr: T, field: number }
    // : [ref [int; 4] 2] -> [ref int] 
    | { tag: 'index', ptr: T, index: T }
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
    values: IRValue[] = [];
    blocks: IRBlock[] = [];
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
            case 'impl':
                return fn(node, node, idx)
            case "tuple":
                return fn(node, { ...node, items: node.items.map(idx => this.mapIR(idx, fn)) }, idx)
            case "extract":
                return fn(node, { ...node, target: this.mapIR(node.target, fn) }, idx)
            case 'index':
                return fn(node, { ...node, ptr: this.mapIR(node.ptr, fn), index: this.mapIR(node.index, fn) }, idx)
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
            tag: 'handler', module, selector, graph: ir.toReader(),
            paramTypes, returnType,
        }
    }
    toReader() {
        return new IRGraphReader(this.values, this.blocks);
    }
    const(value: number, type: Type) {
        return this.value({ tag: 'const', value, type })
    }
    int(number: number) {
        return this.const(number, TYPES.int)
    }
    string(value: string) {
        return this.value({ tag: 'string', value, type: TYPES.string })
    }
    param(type: Type) {
        return this.value({ tag: 'param', type })
    }
    tuple(items: Id[], t?: Type) {
        const type = t ?? TYPES.tuple(items.map(x => this.values[x].type))
        return this.value({ tag: 'tuple', items, type })
    }
    extract(target: Id, field: number, type: Type) {
        return this.value({ tag: 'extract', target, field, type })
    }
    focus(ptr: Id, field: number, type: Type) {
        return this.value({ tag: 'focus', ptr, field, type })
    }
    loadFocus(ptr: Id, field: number, type: Type) {
        return this.load(this.focus(ptr, field, TYPES.ref(type)), type)
    }
    index(ptr: Id, index: Id, type: Type) {
        return this.value({ tag: 'index', ptr, index, type })
    }
    call(module: string, selector: string, args: Id[], type: Type) {
        return this.value({ tag: 'call', module, selector, args, type })
    }
    funcRef(module: string, selector: string, paramTypes: Type[], returnType: Type) {
        return this.value({ tag: 'funcRef', module, selector, type: TYPES.funcref(paramTypes, returnType) })
    }
    callRef([target, ...args]: Id[], paramTypes: Type[], returnType: Type) {
        return this.value({ tag: 'callRef', target, args, paramTypes, type: returnType })
    }
    impl(key: string, type: Type) {
        return this.value({ tag: 'impl', key, type })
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
            case 'impl':
                return node
            case "tuple":
                return { ...node, items: node.items.map(change) }
            case "extract":
                return { ...node, target: change(node.target) }
            case "index":
                return { ...node, ptr: change(node.ptr), index: change(node.index) }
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
    load(ptr: Id, type: Type) {
        return this.value({ tag: 'load', type, ptr })
    }
    store(ptr: Id, value: Id) {
        return this.value({ tag: 'store', ptr, value, type: TYPES.void })
    }
    alloca(valueType: Type) {
        return this.value({ tag: 'alloca', valueType, type: TYPES.ref(valueType) })
    }
    phi(type: Type) {
        return this.value({ tag: 'phi', type })
    }
    phiResolve(phi: Id, block: BlockId, value: Id) {
        const node = this.values[phi]
        if (node.tag !== 'phi') expected('phi', node.tag)
        // node.type.check(this.typeof(value))
        return this.value({ tag: 'phiResolve', phi, block, value, type: TYPES.void })
    }
    let(idx: number) {
        // if (sizeof(this.typeof(idx).sizeof() === 0) todo('void lets')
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
    withScope(fn: (ir: IRGraphWriter) => Id | undefined): ScopeFrame & { type: Type } {
        this.beginScope()
        const ret = fn(this)
        return this.endScope(ret)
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
                check(this.typeof(prev.index), this.typeof(next))
                if (!this.top().vars.has(name)) this.top().changes.set(name, { prev: prev.index, next })
                this.top().vars.set(name, { tag: 'local', index: next })
                break
            case 'memory':
                check(this.typeof(prev.pointer), TYPES.ref(this.typeof(next)))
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
            case 'memory': {
                const pt = this.typeof(val.pointer)
                if (pt.tag !== 'ref') unreachable()
                return this.value({
                    tag: 'load', ptr: val.pointer, type: pt.type,
                })
            }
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
}