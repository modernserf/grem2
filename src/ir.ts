import { RefType, TupleType, TYPES } from './type.ts'
import { valtype } from './wasm.ts'
import type { Type, Handler } from './type.ts'
type VarIndex = number;

export type IR = { type: Type } & (
    | { tag: 'const', value: number }
    | { tag: 'tuple', items: IR[] }
    | { tag: 'get', index: VarIndex }
    | { tag: 'load', index: VarIndex }
    | { tag: 'ref', index: VarIndex }
    | { tag: 'let', index: VarIndex, value: IR }
    | { tag: 'store', index: VarIndex, value: IR }
    | { tag: 'drop', value: IR }
    | { tag: 'field', field: number, value: IR }
    | { tag: 'call', handler: Handler, args: IR[] }
    | { tag: 'do', body: IR[] }
    | { tag: 'if', cond: IR, then: IR[], else: IR[] }
    | { tag: 'while', cond: IR, body: IR[] }
)

function blockType(block: IR[]): Type {
    return (block.at(-1)?.type) ?? TYPES.void
}

export const IR = {
    void: { tag: 'const', value: 0, type: TYPES.void } as const,
    const: (type: Type, value: number): IR => ({ tag: 'const', type, value }),
    tuple: (...items: IR[]): IR => ({ tag: 'tuple', items, type: new TupleType(items.map(x => x.type)) }),
    get: (type: Type, index: VarIndex): IR => ({ tag: 'get', type, index }),
    load: (type: Type, index: VarIndex): IR => ({ tag: 'load', type, index }),
    ref: (type: Type, index: VarIndex): IR => ({ tag: 'ref', type: new RefType(type), index }),
    let: (index: VarIndex, value: IR): IR => ({ tag: 'let', index, value, type: TYPES.void }),
    store: (index: VarIndex, value: IR): IR => ({ tag: 'store', index, value, type: TYPES.void }),
    drop: (value: IR): IR => ({ tag: 'drop', value, type: TYPES.void }),
    field: (type: Type, field: number, value: IR): IR => ({ tag: 'field', type, field, value }),
    call: (handler: Handler, ...args: IR[]): IR => ({ tag: 'call', handler, args, type: handler.returnType }),
    do: (...body: IR[]): IR => ({ tag: 'do', body, type: blockType(body) }),
    if: (cond: IR, t: IR[], e: IR[]): IR => ({ tag: 'if', cond, then: t, else: e, type: blockType(e) }),
    while: (cond: IR, body: IR[]): IR => ({ tag: 'while', cond, body, type: TYPES.void }),
}

function printIR2Block(block: IR[]): string {
    return `{\n${block.map(n => printIR2(n) + ";\n").join("")}}`
}

export function printIR2(node: IR): string {
    switch (node.tag) {
        case 'const':
            return `${node.value} : ${node.type.name()}`
        case 'tuple':
            return `(${node.items.map(n => printIR2(n)).join(", ")})`
        case 'get':
            return `%${node.index}`
        case 'ref':
            return `ref ${printIR2}`
        case 'load':
            return `load %${node.index}`
        case 'let':
            return `%${node.index} = ${printIR2(node.value)}`
        case 'store':
            return `store %${node.index} = ${printIR2(node.value)}`
        case 'drop':
            return `drop ${printIR2(node.value)}`
        case 'field':
            return `field ${node.field} ${printIR2(node.value)}`
        case 'call':
            return `call ${node.handler.selector ?? `<fn>`} (${node.args.map(n => printIR2(n)).join(", ")})`
        case 'do':
            return printIR2Block(node.body)
        case 'if':
            return `if ${printIR2(node.cond)} ${printIR2Block(node.then)} else ${printIR2Block(node.else)}`
        case 'while':
            return `while ${printIR2(node.cond)} ${printIR2Block(node.body)}`
    }
}


type CollectFn<State> = (pre: State, post: () => State, node: IR) => State
export function collect<State>(node: IR, state: State, fn: CollectFn<State>): State {
    switch (node.tag) {
        case 'const':
        case 'get':
        case 'load':
        case 'ref':
            return fn(state, () => state, node)
        case 'let':
        case 'store':
        case 'drop':
        case 'field':
            return fn(state, () => collect(node.value, state, fn), node)
        case 'call':
            return fn(state, () => collectArr(node.args, state, fn), node)
        case 'tuple':
            return fn(state, () => collectArr(node.items, state, fn), node)
        case 'do':
            return fn(state, () => collectArr(node.body, state, fn), node)
        case 'if':
            return fn(state, () => {
                const c = collect(node.cond, state, fn)
                const t = collectArr(node.then, c, fn)
                const e = collectArr(node.else, t, fn)
                return e
            }, node)
        case 'while':
            return fn(state, () => {
                const c = collect(node.cond, state, fn)
                const b = collectArr(node.body, c, fn)
                return b
            }, node)
    }
}
function collectArr<State>(nodes: IR[], state: State, fn: CollectFn<State>): State {
    return nodes.reduce((prev, n) => collect(n, prev, fn), state)
}

export function traverse(node: IR, fn: (before: IR, after: IR) => IR): IR {
    switch (node.tag) {
        case 'const':
        case 'get':
        case 'load':
        case 'ref':
            return fn(node, node)
        case 'let':
        case 'store':
        case 'drop':
        case 'field':
            return fn(node, { ...node, value: traverse(node.value, fn) })
        case 'call':
            return fn(node, { ...node, args: traverseArr(node.args, fn) })
        case 'tuple':
            return fn(node, { ...node, items: traverseArr(node.items, fn) })
        case 'do':
            return fn(node, { ...node, body: traverseBlock(node.body, fn) })
        case 'if':
            return fn(node, {
                tag: 'if', type: node.type, cond: traverse(node.cond, fn),
                then: traverseBlock(node.then, fn), else: traverseBlock(node.else, fn),
            })
        case 'while':
            return fn(node, { ...node, cond: traverse(node.cond, fn), body: traverseBlock(node.body, fn) })
    }
}
const traverseBlock = (block: IR[], fn: (before: IR, after: IR) => IR): IR[] => {
    return block.map(n => traverse(n, fn))
}
const traverseArr = (arr: IR[], fn: (before: IR, after: IR) => IR) =>
    arr.map((n) => traverse(n, fn))

export function preferLocals(node: IR) {
    const refTaken = new Set(collect<number[]>(node, [], (_, state, node) => {
        if (node.tag === 'ref') return [...state(), node.index]
        return state()
    }))

    return traverse(node, (_, node) => {
        switch (node.tag) {
            case 'load':
                if (node.type.valtype().length > 1) return node
                if (refTaken.has(node.index)) return node
                return IR.get(node.type, node.index)
            case 'store':
                if (node.value.type.valtype().length > 1) return node
                if (refTaken.has(node.index)) return node
                return IR.let(node.index, node.value)
            default:
                return node
        }
    })
}

export function indexLets(node: IR) {
    const letIndex = new Map<number, IR | { tag: 'phi' }>()
    traverse(node, (node) => {
        if (node.tag !== 'let') return node
        if (letIndex.has(node.index)) {
            letIndex.set(node.index, { tag: 'phi' })
        } else {
            letIndex.set(node.index, node.value);
        }
        return node
    })
    return letIndex;
}

export function inlineGets(node: IR) {
    const letIndex = indexLets(node);
    return traverse(node, (_, node) => {
        if (node.tag !== 'get') return node;
        const src = letIndex.get(node.index);
        if (!src) return node;
        switch (src.tag) {
            case 'const':
            case 'tuple':
            case 'ref':
            case 'get':
                return src
            default:
                return node
        }
    })
}

function countGets(node: IR) {
    const getCounts = new Map<number, number>()
    traverse(node, (node) => {
        if (node.tag === 'get') {
            getCounts.set(node.index, ((getCounts.get(node.index) ?? 0) + 1))
        }
        return node
    })
    return getCounts;
}

export function pruneUnusedLets(node: IR) {
    const getCounts = countGets(node)
    const pruned = traverse(node, (_, node) => {
        if (node.tag !== 'let') return node
        // TODO: handle single uses, tee
        if (getCounts.has(node.index)) return node
        switch (node.value.tag) {
            case 'let':
            case 'store':
            case 'drop':
                return node.value
            case 'call':
            case 'if':
            case 'do':
                if (node.type.sizeof() === 0) return node.value;
                return IR.drop(node.value)
            default:
                return IR.void
        }
    })
    return traverse(pruned, (_, node) => {
        switch (node.tag) {
            case 'get':
            case 'load':
                if (!node.type.valtype().length) return IR.void
                return node
            case 'let':
            case 'store':
                if (!node.value.type.valtype().length) return node.value
                return node
            default:
                return node
        }
    })
}


export function assignMemory(node: IR, paramCount: number) {
    const usedMemory = new Map<number, Type>()
    const usedLocals = new Map<number, Type>()
    traverse(node, (node) => {
        switch (node.tag) {
            case 'store':
                usedMemory.set(node.index, node.value.type)
                break
            case 'let':
                usedLocals.set(node.index, node.value.type)
                break
        }
        return node
    })

    const locals = new Map<number, number>();
    for (let i = 0; i < paramCount; i++) {
        locals.set(i, i);
    }
    let nextLocal = paramCount;
    const byValtype = Map.groupBy(usedLocals, ([_, type]) => {
        const v = type.valtype()
        if (!v.length) return null
        if (v.length !== 1) return null
        return v[0]
    })

    const localCounts = new Map<number, number>()
    for (const [valtype, items] of byValtype) {
        if (!valtype) continue
        localCounts.set(valtype, items.length);
        for (const [idx, _] of items) {
            locals.set(idx, nextLocal++);
        }
    }
    const swapIdx = nextLocal++;
    localCounts.set(valtype.i32, (localCounts.get(valtype.i32) ?? 0) + 1)

    const offsets = new Map();
    let stackOffset = 0;
    for (const [idx, type] of usedMemory) {
        offsets.set(idx, stackOffset);
        stackOffset += type.sizeof();
    }
    return { localCounts, locals, offsets, stackOffset, swapIdx }
}