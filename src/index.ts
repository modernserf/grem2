import { parse } from "./parse.ts";
import { type Module as ASTModule } from "./ast.ts"
import { blocktype, instr, waferStringToJS, type Bytes, func, memarg, i32 } from './wasm.ts';
import { unknown, expected } from "./error.ts";
import { RefType, TupleType, TYPES, type Type } from "./type.ts";
import { ModuleAsm } from "./asm.ts";
import { ModuleCompiler } from "./compile.ts";

export function compile(src: string | ASTModule): Record<string, any> {
    const $state = {} as any
    const ast = typeof src === "string" ? parse(src) : src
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
        const { bytes, logBytes } = build(ast, imports);
        allLogBytes.push(logBytes)
        const instance = new WebAssembly.Instance(
            new WebAssembly.Module(Uint8Array.from(bytes)),
            importTree(imports)
        )
        $state.instance = instance;

        return { $state, ...instance.exports }
    } catch (e) {
        $state.print()
        throw e
    }
}

// load /store utility fns for getting things on/off stack, one word at a time 
const ptrType = new RefType(TYPES.void);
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
            returnType: new TupleType([TYPES.int, ptrType]),
            code: () => func([], [
                instr.local.get, 0, instr.i32.load, ...memarg(0, 0),
                instr.local.get, 0, instr.i32.const, 4, instr.i32.add, instr.end,
            ])
        },
        "load f64:": {
            paramTypes: [ptrType],
            returnType: new TupleType([TYPES.float, ptrType]),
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

function build(ast: ASTModule, imports: Import[]): { bytes: Bytes, logBytes: Array<number | string> } {
    const name = ast.name.tag === 'identifier' ? ast.name.value : expected('identifier', ast.name.tag);
    const module = new ModuleCompiler(name);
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
    const logBytes: Array<number | string>[] = [];
    const xs = module.compile(ast)
    for (const [selector] of xs) {
        const { paramTypes, returnType } = module.handlers.get(selector)!
        asm.defineHandler(name, selector, paramTypes, returnType)
    }
    for (const [selector, graph] of xs) {
        const ls = asm.compileHandler(graph.toReader())
        logBytes.push(['func', selector, '{\n', ...ls, '\n}\n']);
    };
    return { bytes: asm.compile(), logBytes: logBytes.flat() }
}
