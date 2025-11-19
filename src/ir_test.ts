import test from "node:test";
import assert from "assert/strict";
import { TupleType, TYPES } from './type.ts'
import { IRGraph } from './ir.ts';

const int = (n: number) => IR.const(TYPES.int, n)

// test('preferLocals', () => {
//     const node = IR.do(
//         IR.store(0, int(1)),
//         IR.store(1, IR.tuple(int(2), int(3))),
//         IR.store(2, int(3)),
//         IR.tuple(IR.load(TYPES.int, 0), IR.ref(TYPES.int, 2), IR.load(new TupleType([TYPES.int, TYPES.int]), 1))
//     )
//     const index = IRIndex.build(node);
//     assert.deepEqual(index.get(0).location, 'memory')

//     const updated = preferLocals(node, index)
//     assert.deepEqual(updated, IR.do(
//         IR.let(0, int(1)),
//         IR.store(1, IR.tuple(int(2), int(3))),
//         IR.store(2, int(3)),
//         IR.tuple(IR.get(TYPES.int, 0), IR.ref(TYPES.int, 2), IR.load(new TupleType([TYPES.int, TYPES.int]), 1))
//     ))
//     assert.deepEqual(index.get(0).location, 'locals')
// })

// test('inlineGets', () => {
//     const node = IR.do(
//         IR.let(0, int(1)),
//         IR.let(1, IR.get(TYPES.int, 0)),
//         IR.tuple(IR.get(TYPES.int, 0), IR.get(TYPES.int, 1))
//     )
//     const index = IRIndex.build(node);
//     assert.deepEqual(index.get(0).loads, 2);
//     assert.deepEqual(inlineGets(node, index), IR.do(
//         IR.let(0, int(1)),
//         IR.let(1, int(1)),
//         IR.tuple(int(1), int(1))
//     ))
//     assert.deepEqual(index.get(0).loads, 0);
// })