import { expected, unreachable } from "./error.ts";
import { instr, valtype } from "./wasm.ts"

export const refInstr = instr.i32;

export type Type = (
    | { tag: 'primitive', id: string, valtype: number }
    | { tag: 'aggregate', items: Type[], id?: string }
    | { tag: 'array', type: Type, size: number }
    | { tag: 'ref', type: Type }
    | { tag: 'funcref', paramTypes: Type[], returnType: Type }
)

export const TYPES = (() => {
    const TYPES = {
        void: { tag: 'aggregate', items: [] } as Type,
        int: { tag: 'primitive', id: `int`, valtype: valtype.i32 } as Type,
        bool: { tag: 'primitive', id: `bool`, valtype: valtype.i32 } as Type,
        float: { tag: 'primitive', id: `float`, valtype: valtype.f64 } as Type,
        tuple: (items: Type[]): Type => ({ tag: 'aggregate', items }),
        ref: (type: Type): Type => ({ tag: 'ref', type }),
        funcref: (paramTypes: Type[], returnType: Type): Type => ({ tag: 'funcref', paramTypes, returnType }),
        array: (type: Type, size: number): Type => ({ tag: 'array', type, size }),
    }
    return {
        ...TYPES,
        string: TYPES.ref({ tag: 'aggregate', items: [TYPES.int, TYPES.array(TYPES.int, 0)], id: 'string' })
    }
})()

export function defineStruct(id: string, fields: { name: string, type: Type }[]) {
    const type: Type = { tag: 'aggregate', id, items: fields.map(f => f.type) }
    // TODO: use field names to generate handlers
    return { type }
}

export function defineEnum(id: string, cases: { selector: string, fields: Type[] }[]) {
    // enum is struct with tag field & fields for all cases
    // enum Real: 
    //      case {numerator: int denominator: int}
    // 	    case {float: float}
    // end
    // {0: tag 1: numerator int 2: denominator int 3: float float}
    // TODO: more compact memory layout when possible

    const items: Type[] = [TYPES.int]
    const fields = new Map<string, number[]>()
    const tags = new Map(cases.map((c, i) => [c.selector, i]))
    for (const c of cases) {
        const baseIndex = items.length
        fields.set(c.selector,
            Array.from({ length: c.fields.length }).fill(0).map((_, i) => baseIndex + i))
        items.push(...c.fields)
    }

    const type: Type = { tag: 'aggregate', id, items }
    return { type, fields, tags }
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
        case 'array':
            return Array.from<number[]>({ length: t.size }).fill(valtypes(t.type)).flat()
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
        case 'array':
            return sizeof(t.type) * t.size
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
        case 'array':
            return `[${typeLabel(t.type)}*${t.size}]`
    }
}

function expectedType_(e: Type, r: Type): never {
    expected(typeLabel(e), typeLabel(r))
}
export function check(l: Type, r: Type) {
    switch (l.tag) {
        case 'primitive':
            if (l.tag !== r.tag || l.id !== r.id) expectedType_(l, r)
            return
        case "aggregate":
            if (l.tag !== r.tag || l.id !== r.id) expectedType_(l, r)
            // skip checking fields for named types, to support recursion
            if (!l.id) {
                if (l.items.length !== r.items.length) expectedType_(l, r)
                l.items.forEach((ll, i) => check(ll, r.items[i]))
            }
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
