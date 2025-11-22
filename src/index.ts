import { parse } from "./parse.ts";
import type { Module as ASTModule } from "./ast.ts"
import { blocktype, instr, waferStringToJS, type Bytes } from './wasm.ts';
import { unknown, expected } from "./error.ts";
import { TYPES } from "./type.ts";
import type { Type, Handler } from "./type.ts";
import { memoryUtils, ModuleAsm } from "./asm.ts";
import { compileModule } from "./compile.ts";

export function compile(src: string | ASTModule): Record<string, any> {
    const $state = {} as any
    try {
        const ast = typeof src === "string" ? parse(src) : src
        const imports = getImports($state)
        const allLogBytes: Array<number | string>[] = []
        $state.print = () => {
            for (const b of allLogBytes) {
                console.log(b.filter(t => typeof t === 'string').join(' ').replace(/;/g, ';\n'))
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

type IModule = {
    handlers: Map<string, Handler>
}

type Import = { module: string, selector: string, paramTypes: Type[], returnType: Type, fn: any }

class Module {
    state = new ModuleAsm();
    modules = new Map<string, IModule>([
        ['native', { handlers: new Map() }],
        ['memory', { handlers: new Map() }],
    ]);
    handlers: Map<string, Handler> = new Map([
        ["assert:", {
            tag: 'primitive', selector: 'assert:', paramTypes: [TYPES.bool], returnType: TYPES.void,
            bytes: [instr.if, blocktype.empty, instr.else, instr.unreachable, instr.end],
            sync: true,
        }]
    ]);
    defineHandler(selector: string, paramTypes: Type[], returnType: Type) {
        const { funcidx } = this.state.defineHandler(selector, paramTypes, returnType)
        this.handlers.set(selector, { tag: 'func', selector, paramTypes, returnType, funcidx })
    }
}

function build(ast: ASTModule, imports: Import[]): { bytes: Bytes, logBytes: Array<number | string> } {
    const module = new Module();

    const name = ast.name.tag === 'identifier' ? ast.name.value : expected('identifier', ast.name.tag);
    module.modules.set(name, module);
    for (const i of imports) {
        const { funcidx } = module.state.loadImport(i)
        const m = module.modules.get(i.module) ?? unknown('module', i.module)
        m.handlers.set(i.selector, {
            tag: 'func', selector: i.selector, funcidx,
            paramTypes: i.paramTypes, returnType: i.returnType,
        })
    }
    for (const ref of Object.values(memoryUtils)) {
        const { funcidx } = module.state.loadUtil(ref)
        ref.funcidx = funcidx;
        if ('selector' in ref) {
            module.modules.get('memory')!.handlers.set(ref.selector, { tag: 'func', ...ref })
        }
    }
    const logBytes: Array<number | string>[] = [];
    for (const [selector, graph] of compileModule(module, ast)) {
        const ls = module.state.compileHandler(graph)
        logBytes.push(['func', selector, '{\n', ...ls, '\n}']);
    };
    return { bytes: module.state.compile(), logBytes: logBytes.flat() }
}
