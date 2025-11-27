import { todo, expected, unreachable, unknown } from "./error.ts";
import { instr, valtype, i32, f64, blocktype } from "./wasm.ts"
import type { Bytes } from './wasm.ts';

function expectedType(e: Type, r: Type): never {
    expected(e.name(), r.name())
}

export type Handler = { paramTypes: Type[], returnType: Type } & (
    | { tag: 'primitive', bytes: Bytes, selector: string }
    | { tag: 'func', module: string, selector: string }
    | { tag: 'ref', name: string }
    | { tag: 'load' }
    | { tag: 'store' }
    | { tag: 'extract', index: number }
    | { tag: 'focus', index: number }
    | { tag: 'funcRef' }
)

export interface Type {
    getHandler(selector: string): Handler | undefined;
    check(other: Type): void;
    name(): string;
    valtype(): number[]; // -- locals, fn params
    instr(): Record<string, number>; // -- const, load, store
    sizeof(): number; // -- memory size, is void
    blocktype(): number; // -- if exprs
    bytes(value: any): Bytes; // -- const
    words(): Type[]
}

type PrimitiveTypeConfig = {
    name: string,
    valtype: number,
    blocktype: number,
    instr: Record<string, number>,
    sizeof: number,
    bytes: (n: number) => Bytes
}

class PrimitiveType implements Type {
    config: PrimitiveTypeConfig;
    handlers = new Map<string, Handler>()
    constructor(config: PrimitiveTypeConfig) {
        this.config = config;
    }
    getHandler(selector: string) {
        return this.handlers.get(selector)
    }
    check(t: Type) {
        if (t !== this) expectedType(this, t)
    }
    name(): string {
        return this.config.name;
    }
    valtype(): number[] {
        if (!this.config.valtype) return []
        return [this.config.valtype];
    }
    blocktype(): number {
        return this.config.blocktype;
    }
    instr() { return this.config.instr }
    sizeof(): number {
        return this.config.sizeof
    }
    bytes(value: number) {
        return this.config.bytes(value)
    }
    words() {
        return [this]
    }
}

export const TYPES: Record<string, PrimitiveType> = {
    void: new PrimitiveType({ name: 'void', valtype: 0, blocktype: 0, sizeof: 0, instr: instr.i32, bytes: i32 }),
    int: new PrimitiveType({ name: 'int', valtype: valtype.i32, blocktype: blocktype.i32, sizeof: 4, instr: instr.i32, bytes: i32 }),
    bool: new PrimitiveType({ name: 'bool', valtype: valtype.i32, blocktype: blocktype.i32, sizeof: 4, instr: instr.i32, bytes: i32 }),
    float: new PrimitiveType({ name: 'float', valtype: valtype.f64, blocktype: blocktype.f64, sizeof: 8, instr: instr.f64, bytes: f64 }),
    // for now string is an opaque pointer
    string: new PrimitiveType({ name: 'string', valtype: valtype.i32, blocktype: blocktype.i32, sizeof: 4, instr: instr.i32, bytes: i32 }),
}

const addSelector = ([selector, handler]: any): [string, Handler] => [selector, { ...handler, selector, pure: true }];
TYPES.int.handlers = new Map([
    ["+:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.add] }],
    ["-:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.sub] },],
    ["*:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.mul] },],
    ["/:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.div_s] },],
    ["==:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.eq] },],
    ["!=:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.ne] },],
    ["<:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.lt_s] },],
    ["<=:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.le_s] },],
    [">:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.gt_s] },],
    [">=:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.ge_s] },],
].map(addSelector))
TYPES.bool.handlers = new Map([
    ['!', { tag: 'primitive', paramTypes: [TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.eq_z] }],
    ['&&:', { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.and] }],
    ['||:', { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.or] }],
    ['^^:', { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.xor] }],
    ["==:", { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.eq] },],
    ["!=:", { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.ne] },],
].map(addSelector))
TYPES.float.handlers = new Map([
    ["+:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.float, bytes: [instr.f64.add] }],
    ["-:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.float, bytes: [instr.f64.sub] },],
    ["*:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.float, bytes: [instr.f64.mul] },],
    ["/:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.float, bytes: [instr.f64.div] },],
    ["==:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.eq] },],
    ["!=:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.ne] },],
    ["<:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.lt] },],
    ["<=:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.le] },],
    [">:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.gt] },],
    [">=:", { tag: 'primitive', paramTypes: [TYPES.float, TYPES.float], returnType: TYPES.bool, bytes: [instr.f64.ge] },],
].map(addSelector))

function parseField(number: string): number | undefined {
    const n = Number(number)
    if (Number.isNaN(n)) return undefined
    return n
}

export const refInstr = instr.i32;
export class RefType implements Type {
    refType: Type;
    static unwrap(t: Type) {
        if (t instanceof RefType) return t.refType;
        expected('ref', t.name())
    }
    constructor(refType: Type) {
        this.refType = refType
    }
    getHandler(selector: string): Handler | undefined {
        if (selector === 'deref') return { tag: 'load', paramTypes: [this], returnType: this.refType }
        if (selector === 'deref:') return { tag: 'store', paramTypes: [this, this.refType], returnType: TYPES.void }
        const refHandler = this.refType.getHandler(selector)
        if (refHandler?.tag === 'extract') {
            return { tag: 'focus', index: refHandler.index, paramTypes: [this], returnType: new RefType(refHandler.returnType) }
        }
        return undefined
    }
    check(t: Type) {
        if (t instanceof RefType) return this.refType.check(t.refType)
        expectedType(this, t)
    }
    name(): string {
        return `ref ${this.refType.name()}`;
    }
    valtype(): number[] {
        return [valtype.i32];
    }
    blocktype(): number {
        return blocktype.i32;
    }
    instr() { return instr.i32 }
    sizeof(): number {
        return 4
    }
    bytes(value: number) {
        return i32(value)
    }
    words() {
        return [this]
    }
}

export class TupleType implements Type {
    items: Type[]
    static unpackFields(t: Type): Type[] {
        if (t instanceof TupleType) return t.items
        expected('tuple', t.name())
    }
    constructor(items: Type[]) {
        this.items = items;
    }
    getHandler(selector: string): Handler | undefined {
        const index = parseField(selector) ?? todo('invalid field')
        if (!this.items[index]) todo('invalid field')
        return { tag: 'extract', index, paramTypes: [this], returnType: this.items[index] }
    }
    check(t: Type) {
        if (t instanceof TupleType && t.items.length === this.items.length) {
            for (const [i, item] of t.items.entries()) {
                this.items[i].check(item)
            }
        } else {
            expectedType(this, t)
        }
    }
    name() {
        return `(${this.items.map(t => t.name()).join(',')})`
    }
    valtype(): number[] {
        return this.items.flatMap(t => t.valtype())
    }
    blocktype(): number {
        // I think used tuples need to be registered as functypes, like
        // (1, 2) has functype [] -> [valtype.i32, valtype.i32]
        // https://webassembly.github.io/spec/core/bikeshed/#block-types
        todo('tuple block type')
    }
    instr(): any { todo() }
    sizeof(): number {
        return this.items.reduce((a, b) => a + b.sizeof(), 0)
    }
    bytes(values: number[]): Bytes {
        return values.map((val, i) => this.items[i].bytes(val)).flat()
    }
    words() {
        return this.items.flatMap(t => t.words())
    }
    offsetAt(index: number) {
        let offset = 0
        for (const [i, field] of this.items.entries()) {
            if (i === index) return offset
            offset += field.sizeof()
        }
        unreachable()
    }
}

export class FuncRefType implements Type {
    paramTypes: Type[];
    returnType: Type;
    constructor(paramTypes: Type[], returnType: Type) {
        this.paramTypes = paramTypes;
        this.returnType = returnType
    }
    getHandler(selector: string): Handler | undefined {
        // TODO: handle multiple args
        if (selector !== 'call') return
        return { tag: 'funcRef', paramTypes: this.paramTypes, returnType: this.returnType }
    }
    check(other: Type): void {
        return
        // TODO: if (other !== this) expectedType(this, other)
    }
    valtype(): number[] {
        return [valtype.i32]
    }
    name(): string {
        return "funcref"
    }
    instr(): Record<string, number> {
        return instr.i32
    }
    sizeof(): number {
        return 4
    }
    bytes(value: number) {
        return i32(value)
    }
    words() {
        return [this]
    }
    blocktype(): number {
        todo()
    }
}