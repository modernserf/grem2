export type Bytes = number[];

export function stringToBytes(s: string): Bytes {
    const bytes = new TextEncoder().encode(s)
    return Array.from(bytes)
}

export function magic(): Bytes {
    return stringToBytes('\0asm')
}

export function version(): Bytes {
    return [0x01, 0x00, 0x00, 0x00]
}

export const CONTINUATION_BIT = 0b10000000;
export const SEVEN_BIT_MASK_BIG_INT = 0b01111111n;

export function leb128(v: number): Bytes {
    let val = BigInt(v);
    let more = true;
    const r = [];

    while (more) {
        const b = Number(val & SEVEN_BIT_MASK_BIG_INT);
        val = val >> 7n;
        more = val !== 0n;
        if (more) {
            r.push(b | CONTINUATION_BIT);
        } else {
            r.push(b);
        }
    }

    return r;
}

export const MIN_U32 = 0;
export const MAX_U32 = 2 ** 32 - 1;

export function u32(v: number): Bytes {
    if (v < MIN_U32 || v > MAX_U32) {
        throw Error(`Value out of range for u32: ${v}`);
    }

    return leb128(v);
}

export function sleb128(v: number): Bytes {
    let val = BigInt(v);
    let more = true;
    const r = [];

    while (more) {
        const b = Number(val & SEVEN_BIT_MASK_BIG_INT);
        const signBitSet = !!(b & 0x40);

        val = val >> 7n;

        if ((val === 0n && !signBitSet) || (val === -1n && signBitSet)) {
            more = false;
            r.push(b);
        } else {
            r.push(b | CONTINUATION_BIT);
        }
    }

    return r;
}

export const MIN_I32 = -(2 ** 32 / 2);
export const MAX_I32 = 2 ** 32 / 2 - 1;
export const I32_NEG_OFFSET = 2 ** 32;

export function i32(v: number): Bytes {
    if (v < MIN_I32 || v > MAX_U32) {
        throw Error(`Value out of range for i32: ${v}`);
    }

    if (v > MAX_I32) {
        return sleb128(v - I32_NEG_OFFSET);
    }

    return sleb128(v);
}

export function f64(v: number): Bytes {
    const buf = new ArrayBuffer(8)
    const view = new DataView(buf)
    view.setFloat64(0, v, true)
    return [...new Uint8Array(buf)]
}

export function section(id: number, contents: Bytes): Bytes {
    const sizeInBytes = contents.length
    return [id, ...u32(sizeInBytes), ...contents]
}

export function vec(elements: Bytes | Bytes[]): Bytes {
    return [...u32(elements.length), ...elements.flat(Infinity) as Bytes]
}

export const SECTION_ID_TYPE = 1

export function functype(paramTypes: Bytes, resultTypes: Bytes): Bytes {
    return [0x60, ...vec(paramTypes), ...vec(resultTypes)]
}

export function typesec(functypes: Bytes[]): Bytes {
    return section(SECTION_ID_TYPE, vec(functypes))
}

export const SECTION_ID_IMPORT = 2;

export function import_(mod: string, nm: string, d: Bytes): Bytes {
    return [...name(mod), ...name(nm), ...d];
}

export function importsec(ims: Bytes[]): Bytes {
    return section(SECTION_ID_IMPORT, vec(ims));
}

export const importdesc = {
    func(x: number) {
        return [0x00, ...typeidx(x)];
    },
};

export const SECTION_ID_FUNCTION = 3

export const typeidx = (x: number) => u32(x)

export function funcsec(typeidxs: Bytes[]): Bytes {
    return section(SECTION_ID_FUNCTION, vec(typeidxs))
}

export const SECTION_ID_TABLE = 4;

export const elemtype = { funcref: 0x70 };

// et:elemtype  lim:limits
export function tabletype(et: number, lim: Bytes): Bytes {
    return [et, ...lim];
}

// tt:tabletype
export function table(tt: Bytes): Bytes {
    return tt;
}

export function tablesec(tables: Bytes[]): Bytes {
    return section(SECTION_ID_TABLE, vec(tables));
}

export const tableidx = u32;

export const SECTION_ID_MEMORY = 5;

export function memsec(mems: Bytes[]): Bytes {
    return section(SECTION_ID_MEMORY, vec(mems));
}

export function mem(memtype: Bytes): Bytes {
    return memtype;
}

export function memtype(limits: Bytes): Bytes {
    return limits;
}

export const memidx = u32;

// align:u32, offset:u32
export function memarg(align: number, offset: number): Bytes {
    return [...u32(align), ...u32(offset)];
}

export const limits = {
    // n:u32
    min(n: number): Bytes {
        return [0x00, ...u32(n)];
    },
    // n:u32, m:u32
    minmax(n: number, m: number): Bytes {
        return [0x01, ...u32(n), ...u32(m)];
    },
};

const SECTION_ID_GLOBAL = 6;

export const globalidx = (x: number) => u32(x);

export const mut = {
    const: 0x00,
    var: 0x01,
};

// t:valtype  m:mut
export function globaltype(t: number, m: number): Bytes {
    return [t, m];
}

// gt:globaltype  e:expr
export function global(gt: Bytes, e: Bytes): Bytes {
    return [...gt, ...e];
}

// glob*:vec(global)
export function globalsec(globs: Bytes[]): Bytes {
    return section(SECTION_ID_GLOBAL, vec(globs));
}

export const SECTION_ID_EXPORT = 7

export function name(s: string): Bytes {
    return vec(stringToBytes(s))
}

export function export_(nm: string, exportdesc: Bytes): Bytes {
    return [...name(nm), ...exportdesc]
}

export function exportsec(exports: Bytes[]): Bytes {
    return section(SECTION_ID_EXPORT, vec(exports))
}

export const funcidx = (x: number) => u32(x)

export const exportdesc = {
    func(idx: number): Bytes {
        return [0x00, ...funcidx(idx)]
    },
    table(idx: number): Bytes {
        return [0x01, ...tableidx(idx)]
    },
    mem(idx: number): Bytes {
        return [0x02, ...memidx(idx)]
    },
    global(idx: number): Bytes {
        return [0x03, ...globalidx(idx)]
    }
}

export const SECTION_ID_ELEMENT = 9;

// x:tableidx  e:expr  y∗:vec(funcidx)
export function elem(x: Bytes, e: Bytes, ys: Bytes[]): Bytes {
    return [...x, ...e, ...vec(ys)];
}

export function elemsec(segs: Bytes[]): Bytes {
    return section(SECTION_ID_ELEMENT, vec(segs));
}

export const SECTION_ID_CODE = 10

export function code(func: Bytes): Bytes {
    const sizeInBytes = func.length
    return [...u32(sizeInBytes), ...func]
}

export function func(locals: Bytes[], body: Bytes): Bytes {
    return [...vec(locals), ...body]
}

export function codesec(codes: Bytes[]): Bytes {
    return section(SECTION_ID_CODE, vec(codes))
}

export function locals(n: number, type: number): Bytes {
    return [...u32(n), type]
}

export const localidx = (x: number) => u32(x);

const SECTION_ID_DATA = 11;

// x:memidx  e:expr  bs:vec(byte)
export function data(x: Bytes, e: Bytes, bs: Bytes): Bytes {
    return [...x, ...e, ...vec(bs)];
}

export function datasec(segs: Bytes[]): Bytes {
    return section(SECTION_ID_DATA, vec(segs));
}

export function int32ToBytes(v: number): Bytes {
    return [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff];
}

export function stringLiteralBytes(str: string): Bytes {
    const bytes = int32ToBytes(str.length);
    for (let i = 0; i < str.length; i++) {
        bytes.push(...int32ToBytes(str.charCodeAt(i)));
    }
    if (bytes.length !== (str.length + 1) * 4) throw new Error('oops');
    return bytes;
}

export function waferStringToJS(mem: any, waferStr: number): string {
    const int32View = new DataView(mem.buffer);
    const chars = [];
    const len = int32View.getUint32(waferStr, true);
    for (let i = 0; i < len; i++) {
        chars.push(int32View.getUint32(waferStr + (i + 1) * 4, true));
    }
    return String.fromCharCode(...chars);
}

export function module(sections: Bytes[]): Bytes {
    return [...magic(), ...version(), ...sections.flat()]
}

export const labelidx = u32;

export const instr = {
    unreachable: 0x00, nop: 0x01, block: 0x02, loop: 0x03, if: 0x04, else: 0x05,
    end: 0x0b, br: 0x0c, br_if: 0x0d, br_table: 0x0e, return: 0x0f,
    call: 0x10, call_indirect: 0x11,
    drop: 0x1a,
    global: { get: 0x23, set: 0x24 },
    memory: { size: 0x3f, grow: 0x40 },
    i32: {
        load: 0x28, store: 0x36,
        const: 0x41, eq_z: 0x45, eq: 0x46, ne: 0x47,
        lt_s: 0x48, lt_u: 0x49, gt_s: 0x4a, gt_u: 0x4b, le_s: 0x4c, le_u: 0x4d, ge_s: 0x4e, ge_u: 0x4f,
        add: 0x6a, sub: 0x6b, mul: 0x6c, div_s: 0x6d, div_u: 0x6e, rem_s: 0x6f, rem_u: 0x70,
        and: 0x71, or: 0x72, xor: 0x73,
        shl: 0x74, shr_s: 0x75, shr_u: 0x76,
    },
    i64: { 'const': 0x42 },
    f32: { 'const': 0x43 },
    f64: {
        load: 0x2b,
        store: 0x39,
        const: 0x44,
        eq: 0x61,
        ne: 0x62,
        lt: 0x63,
        gt: 0x64,
        le: 0x65,
        ge: 0x66,
        neg: 0x9a,
        ceil: 0x9b,
        floor: 0x9c,
        trunc: 0x9d,
        nearest: 0x9e,
        sqrt: 0x9f,
        add: 0xa0,
        sub: 0xa1,
        mul: 0xa2,
        div: 0xa3,
        min: 0xa4,
        max: 0xa5,
        copysign: 0xa6,
    },
    local: { get: 0x20, set: 0x21, tee: 0x22 },
}

export const valtype = {
    i32: 0x7f,
    i64: 0x7e,
    f32: 0x7d,
    f64: 0x7c,
};

export const blocktype = { empty: 0x40, ...valtype };

