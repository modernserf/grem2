import { parse } from "./parse.ts";
import { type Module as ASTModule } from "./ast.ts"
import { blocktype, instr, waferStringToJS, type Bytes, func, memarg, i32, locals, valtype, labelidx } from './wasm.ts';
import { unknown } from "./error.ts";
import { TYPES, type Type } from "./type.ts";
import { ModuleAsm } from "./asm.ts";
import { ModuleCompiler } from "./sema.ts";
import { type IRHandler } from "./ir.ts";

export function compile(src: string | ASTModule | IRHandler[]): Record<string, any> {
    const $state = { inputBuffer: "" } as any
    const imports = getImports($state)
    const allLogBytes: Array<number | string>[] = []
    try {
        $state.print = () => {
            for (const b of allLogBytes) {
                console.log(b.filter(t => typeof t === 'string').join(' ').replace(/;/g, ';\n'))
            }
        }
        $state.printAll = () => {
            for (const b of allLogBytes) {
                console.log(b)
            }
        }
        let bytes: Bytes
        let logBytes: (number | string)[]
        const { module, asm } = moduleInit(imports);
        if (Array.isArray(src)) {
            ({ bytes, logBytes } = asm.compile(src))
        } else if (typeof src === "string") {
            const ast = parse(src)
            const xs = module.compile(ast);
            ({ bytes, logBytes } = asm.compile(xs))
        } else {
            const xs = module.compile(src);
            ({ bytes, logBytes } = asm.compile(xs))
        }
        allLogBytes.push(logBytes)
        const instance = new WebAssembly.Instance(
            new WebAssembly.Module(Uint8Array.from(bytes)),
            importTree(imports)
        )
        $state.instance = instance;
        $state.write = (str: string) => {
            $state.inputBuffer += str
        }

        return { $state, ...instance.exports }
    } catch (e) {
        $state.print()
        throw e
    }
}

// load /store utility fns for getting things on/off stack, one word at a time 
const ptrType = TYPES.ref(TYPES.void);
const utils: Record<string, Record<string, { paramTypes: Type[], returnType: Type, code: (asm: ModuleAsm) => Bytes }>> = {
    test: {
        "assert:": {
            paramTypes: [TYPES.bool],
            returnType: TYPES.void,
            code: (asm: ModuleAsm) => func([], [
                instr.local.get, 0,
                instr.if, blocktype.empty, instr.else, instr.call, ...asm.funcidx('native', 'panic'), instr.end,
                instr.end,
            ])
        }
    },
    memory: {
        "load i32:": {
            paramTypes: [ptrType],
            returnType: TYPES.tuple([TYPES.int, ptrType]),
            code: () => func([], [
                instr.local.get, 0, instr.i32.load, ...memarg(0, 0),
                instr.local.get, 0, instr.i32.const, 4, instr.i32.add, instr.end,
            ])
        },
        "load f64:": {
            paramTypes: [ptrType],
            returnType: TYPES.tuple([TYPES.float, ptrType]),
            code: () => func([], [
                instr.local.get, 0, instr.f64.load, ...memarg(0, 0),
                instr.local.get, 0, instr.i32.const, 8, instr.i32.add, instr.end,
            ])
        },
        "store i32:before:": {
            paramTypes: [TYPES.int, ptrType],
            returnType: ptrType,
            code: () => func([], [
                instr.local.get, 1, instr.i32.const, 4, instr.i32.sub, instr.local.tee, 1,
                instr.local.get, 0, instr.i32.store, ...memarg(0, 0),
                instr.local.get, 1, instr.end,
            ])
        },
        "store f64:before:": {
            paramTypes: [TYPES.float, ptrType],
            returnType: ptrType,
            code: () => func([], [
                instr.local.get, 1, instr.i32.const, 8, instr.i32.sub, instr.local.tee, 1,
                instr.local.get, 0, instr.f64.store, ...memarg(0, 0),
                instr.local.get, 1, instr.end,
            ])
        },
        "malloc:": {
            paramTypes: [TYPES.int],
            returnType: ptrType,
            code: (asm: ModuleAsm) => {
                const heap = i32(asm.globals.heap.index);
                return func([], [
                    instr.global.get, ...heap,
                    instr.global.get, ...heap, instr.local.get, 0, instr.i32.add,
                    instr.global.set, ...heap,
                    instr.end,
                ])
            }
        }
    },
    string: {
        "==:": {
            paramTypes: [TYPES.string, TYPES.string],
            returnType: TYPES.bool,
            code: () => {
                const l = [instr.local.get, 0]
                const r = [instr.local.get, 1]
                const i = [instr.local.get, 2]
                const length = [instr.local.get, 3]
                const t = [instr.i32.const, 1]
                const f = [instr.i32.const, 0]

                return func([locals(2, valtype.i32)], [
                    // check reference equality
                    ...l, ...r,
                    instr.i32.eq, instr.if, blocktype.empty, ...t, instr.return, instr.end,
                    // init index & length (in bytes)
                    instr.i32.const, 0, instr.local.set, i[1],
                    ...l, instr.i32.load, ...memarg(0, 0), instr.i32.const, 2, instr.i32.shl, instr.local.set, length[1],
                    // loop over strings (starting with length)
                    instr.loop, blocktype.empty,
                        // compare chars
                    /**/...l, ...i, instr.i32.add, instr.i32.load, ...memarg(0, 0),
                    /**/...r, ...i, instr.i32.add, instr.i32.load, ...memarg(0, 0),
                    /**/instr.i32.sub, instr.if, blocktype.empty, ...f, instr.return, instr.end,
                        // check end of strings
                    /**/...i, ...length,
                    /**/instr.i32.eq, instr.if, blocktype.empty, ...t, instr.return, instr.end,
                        // increment index
                    /**/...i, instr.i32.const, 4, instr.i32.add, instr.local.set, i[1],
                    instr.br, ...labelidx(0),
                    instr.end,
                    instr.unreachable,
                    instr.end,
                ])
            }
        },
        "!=:": {
            paramTypes: [TYPES.string, TYPES.string],
            returnType: TYPES.bool,
            code: (asm: ModuleAsm) => {
                return func([], [
                    instr.local.get, 0, instr.local.get, 1,
                    instr.call, ...asm.funcidx('string', '==:'), instr.i32.eq_z,
                    instr.end
                ])
            }
        },
        hash: {
            paramTypes: [TYPES.string],
            returnType: TYPES.int,
            code: () => {
                const str = [instr.local.get, 0]
                const hash = [instr.local.get, 1]
                const i = [instr.local.get, 2]
                const length = [instr.local.get, 3]
                return func([locals(3, valtype.i32)], [
                    // TODO: does this need to be u32?
                    instr.i32.const, ...i32(-2128831035), instr.local.set, hash[1],
                    instr.i32.const, 0, instr.local.set, i[1],
                    ...str, instr.i32.load, ...memarg(0, 0), instr.i32.const, 2, instr.i32.shl, instr.local.set, length[1],
                    instr.loop, blocktype.empty,
                    // update hash
                    ...hash,
                    ...str, ...i, instr.i32.add, instr.i32.load, ...memarg(0, 0), instr.i32.xor,
                    instr.i32.const, ...i32(16777619), instr.i32.mul,
                    instr.local.set, hash[1],
                    // check end
                    ...i, ...length, instr.i32.eq, instr.if, blocktype.empty, instr.br, ...labelidx(1), instr.end,
                    // update counter
                    ...i, instr.i32.const, 4, instr.i32.add, instr.local.set, i[1],
                    instr.br, ...labelidx(0),
                    instr.end,
                    ...hash,
                    instr.end,
                ])
            }
        }
    },
    reflect: {
        'module:selector:': {
            paramTypes: [TYPES.string, TYPES.string],
            returnType: TYPES.funcref([], TYPES.void),
            code: (asm: ModuleAsm) => {
                const mod = [instr.local.get, 0]
                const sel = [instr.local.get, 1]
                const ptr = [instr.local.get, 2]
                const end = [instr.local.get, 3]
                return func([locals(2, valtype.i32)], [
                    instr.global.get, ...i32(asm.globals.funcsBase.index), instr.local.set, ptr[1],
                    instr.global.get, ...i32(asm.globals.implsBase.index), instr.local.set, end[1],
                    instr.loop, blocktype.empty,
                        // compare mod & selector at ptr
                /**/    ...mod, ...ptr, instr.i32.load, ...memarg(0, 0),
                /**/    instr.call, ...asm.funcidx('string', '==:'), instr.if, blocktype.empty,
                /**/        ...sel, ...ptr, instr.i32.load, ...memarg(0, 4),
                /**/        instr.call, ...asm.funcidx('string', '==:'), instr.if, blocktype.empty,
                /**/            ...ptr, instr.i32.load, ...memarg(0, 8), instr.return,
                /**/        instr.end,
                /**/    instr.end,
                        // advance ptr
                /**/    ...ptr, instr.i32.const, ...i32(16), instr.i32.add, instr.local.tee, ptr[1],
                /**/    ...end, instr.i32.lt_s, instr.if, blocktype.empty, instr.br, ...labelidx(1), instr.end,
                    instr.end,
                    instr.call, ...asm.funcidx('native', 'panic'), instr.unreachable,
                    instr.end,
                ])
            }
        }
    }
};

function getImports($state: any) {
    return [
        {
            module: 'native', selector: 'panic', paramTypes: [], returnType: TYPES.void,
            fn: () => { throw new Error('panic') },
        },
        {
            module: 'native', selector: 'log int:', paramTypes: [TYPES.int], returnType: TYPES.void,
            fn: (t: number) => console.log(t)
        },
        {
            module: 'native', selector: 'log:', paramTypes: [TYPES.string], returnType: TYPES.void,
            fn: (ptr: number) => console.log(waferStringToJS($state.instance.exports.$memory, ptr))
        },
        {
            module: 'native', selector: 'get char', paramTypes: [], returnType: TYPES.int,
            fn: () => {
                if ($state.inputBuffer.length === 0) return 0
                const ch = $state.inputBuffer.charCodeAt(0)
                $state.inputBuffer = $state.inputBuffer.slice(1)
                return ch
            }
        }
    ]
}

function importTree(imports: Import[]): Record<string, Record<string, any>> {
    const tree: Record<string, Record<string, any>> = {}
    for (const i of imports) {
        tree[i.module] ??= {}
        tree[i.module][i.selector] = i.fn
    }
    return tree
}

type Import = { module: string, selector: string, paramTypes: Type[], returnType: Type, fn: any }

function moduleInit(imports: Import[]) {
    const module = new ModuleCompiler();
    const asm = new ModuleAsm();
    for (const i of imports) {
        asm.loadImport(i)
        const m = module.modules.get(i.module) ?? unknown('module', i.module)
        m.handlers.set(i.selector, {
            tag: 'func', selector: i.selector, module: i.module,
            paramTypes: i.paramTypes, returnType: i.returnType,
        })
    }
    for (const [modName, mod] of Object.entries(utils)) {
        for (const [selector, ref] of Object.entries(mod)) {
            asm.loadUtil({ ...ref, selector, module: modName })
            module.modules.get(modName)!.handlers.set(selector, {
                tag: 'func', selector, module: modName, ...ref
            })
        }
    }
    return { module, asm }
}

