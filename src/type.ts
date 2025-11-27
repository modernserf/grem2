import { todo, expected, unreachable } from "./error.ts";
import { instr, valtype } from "./wasm.ts"

export const refInstr = instr.i32;

export type Type = (
    | { tag: 'primitive', id: string, valtype: number }
    | { tag: 'aggregate', items: Type[], id?: string }
    | { tag: 'ref', type: Type }
    | { tag: 'funcref', paramTypes: Type[], returnType: Type }
)
// TODO: recursive types

export const TYPES = {
    void: { tag: 'aggregate', items: [] } as Type,
    int: { tag: 'primitive', id: `int`, valtype: valtype.i32 } as Type,
    bool: { tag: 'primitive', id: `bool`, valtype: valtype.i32 } as Type,
    float: { tag: 'primitive', id: `float`, valtype: valtype.f64 } as Type,
    // for now string is an opaque pointer
    string: { tag: 'primitive', id: `string`, valtype: valtype.i32 } as Type,
    tuple: (items: Type[]): Type => ({ tag: 'aggregate', items }),
    ref: (type: Type): Type => ({ tag: 'ref', type }),
    funcref: (paramTypes: Type[], returnType: Type): Type => ({ tag: 'funcref', paramTypes, returnType })
}

export function defineStruct(id: string, fields: { name: string, type: Type }[]) {
    const type: Type = { tag: 'aggregate', id, items: fields.map(f => f.type) }
    // TODO: use field names to generate handlers
    return { type }
}

export function valtypes(t: Type): number[] {
    switch (t.tag) {
        case 'primitive':
            // TODO: void is empty aggregate instead of primitive
            if (!t.valtype) return []
            return [t.valtype]
        case 'ref':
        case 'funcref':
            return [valtype.i32]
        case 'aggregate':
            return t.items.flatMap(valtypes)
    }
}

export function sizeof(t: Type): number {
    switch (t.tag) {
        case 'primitive':
            switch (t.valtype) {
                case valtype.i32:
                case valtype.f32:
                    return 4
                case valtype.f64:
                case valtype.i64:
                    return 8
                default:
                    unreachable()
            }
        case 'funcref':
        case 'ref':
            return 4
        case 'aggregate':
            return t.items.reduce((sum, t) => sum + sizeof(t), 0)
    }
}

export function typeLabel(t: Type): string {
    switch (t.tag) {
        case 'primitive':
            return t.id
        case 'funcref':
            return `func (${t.paramTypes.map(typeLabel).join(',')}) -> ${typeLabel(t.returnType)}`
        case 'ref':
            return `ref ${typeLabel(t.type)}`
        case 'aggregate':
            return `(${t.items.map(typeLabel).join(', ')})`
    }
}

function expectedType_(e: Type, r: Type): never {
    expected(typeLabel(e), typeLabel(r))
}
export function check(l: Type, r: Type) {
    switch (l.tag) {
        case 'primitive':
            if (l.tag !== r.tag || l.valtype !== r.valtype) expectedType_(l, r)
            return
        case "aggregate":
            if (l.tag !== r.tag || l.id !== r.id || l.items.length !== r.items.length) expectedType_(l, r)
            l.items.forEach((ll, i) => check(ll, r.items[i]))
            return
        case "ref":
            if (l.tag !== r.tag) expectedType_(l, r)
            check(l.type, r.type)
            return
        case "funcref":
            if (l.tag !== r.tag || l.paramTypes.length !== r.paramTypes.length) expectedType_(l, r)
            l.paramTypes.forEach((ll, i) => check(ll, r.paramTypes[i]))
            check(l.returnType, r.returnType)
            return
    }
}
