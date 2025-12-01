import { TYPES } from './type.ts';
import { instr } from './wasm.ts'

const addSelector = ([selector, handler]: any): [string, any] => [selector, { ...handler, selector, pure: true }];
export const intHandlers = new Map([
    ["+:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.add] }],
    ["-:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.sub] },],
    ["*:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.mul] },],
    ["/:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.div_s] },],
    ["rem:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.int, bytes: [instr.i32.rem_s] }],
    ["==:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.eq] },],
    ["!=:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.ne] },],
    ["<:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.lt_s] },],
    ["<=:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.le_s] },],
    [">:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.gt_s] },],
    [">=:", { tag: 'primitive', paramTypes: [TYPES.int, TYPES.int], returnType: TYPES.bool, bytes: [instr.i32.ge_s] },],
].map(addSelector))
export const boolHandlers = new Map([
    ['!', { tag: 'primitive', paramTypes: [TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.eq_z] }],
    ['&&:', { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.and] }],
    ['||:', { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.or] }],
    ['^^:', { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.xor] }],
    ["==:", { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.eq] },],
    ["!=:", { tag: 'primitive', paramTypes: [TYPES.bool, TYPES.bool], returnType: TYPES.bool, bytes: [instr.i32.ne] },],
].map(addSelector))
export const floatHandlers = new Map([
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
