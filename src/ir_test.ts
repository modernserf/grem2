import test from "node:test";
import assert from "assert/strict";
import { TupleType, TYPES } from './type.ts'
import { IR, preferLocals } from './ir.ts';

const int = (n: number) => IR.const(TYPES.int, n)

test('preferLocals', () => {
    const node = IR.do(
        IR.store(0, int(1)),
        IR.store(1, IR.tuple(int(2), int(3))),
        IR.store(2, int(3)),
        IR.tuple(IR.load(TYPES.int, 0), IR.ref(TYPES.int, 2), IR.load(new TupleType([TYPES.int, TYPES.int]), 1))
    )
    assert.deepEqual(preferLocals(node), IR.do(
        IR.let(0, int(1)),
        IR.store(1, IR.tuple(int(2), int(3))),
        IR.store(2, int(3)),
        IR.tuple(IR.get(TYPES.int, 0), IR.ref(TYPES.int, 2), IR.load(new TupleType([TYPES.int, TYPES.int]), 1))
    ))
})