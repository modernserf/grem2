import { parse } from "./parse.ts";
import type { Module as ASTModule } from "./ast.ts"
import { blocktype, instr, waferStringToJS, type Bytes } from './wasm.ts';
import { unknown, expected } from "./error.ts";
import { TYPES } from "./type.ts";
import type { Type, Handler } from "./type.ts";
import { memoryUtils, ModuleAsm } from "./asm.ts";
import { compileModule } from "./compile.ts";

export function compile(src: string | ASTModule): Record<string, any> {
    const ast = typeof src === "string" ? parse(src) : src
    const $state = {} as any
    const imports = [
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
    try {
        const mc = new ModuleCompiler()
        $state.print = () => {
            for (const b of mc.logBytes) {
                console.log(b.filter(t => typeof t === 'string').join(' ').replace(/;/g, ';\n'))
            }
        }
        const mod = mc.compile(ast, imports);
        const instance = new WebAssembly.Instance(
            new WebAssembly.Module(Uint8Array.from(mod)),
            importTree(imports)
        )
        $state.instance = instance;

        return { $state, ...instance.exports }
    } catch (e) {
        $state.print()
        throw e
    }
}

export function importTree(imports: Import[]): Record<string, Record<string, any>> {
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

export class ModuleCompiler {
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
    logBytes: Array<number | string>[] = [];
    defineHandler(selector: string, paramTypes: Type[], returnType: Type) {
        const { funcidx } = this.state.defineHandler(selector, paramTypes, returnType)
        this.handlers.set(selector, { tag: 'func', selector, paramTypes, returnType, funcidx })
    }
    internString(str: string) {
        return this.state.internString(str)
    }
    compile(m: ASTModule, imports: Import[]): Bytes {
        const name = m.name.tag === 'identifier' ? m.name.value : expected('identifier', m.name.tag);
        this.modules.set(name, this);
        for (const i of imports) {
            const { funcidx } = this.state.loadImport(i)
            const m = this.modules.get(i.module) ?? unknown('module', i.module)
            m.handlers.set(i.selector, {
                tag: 'func', selector: i.selector, funcidx,
                paramTypes: i.paramTypes, returnType: i.returnType,
            })
        }
        for (const ref of Object.values(memoryUtils)) {
            const { funcidx } = this.state.loadUtil(ref)
            ref.funcidx = funcidx;
            if ('selector' in ref) {
                this.modules.get('memory')!.handlers.set(ref.selector, { tag: 'func', ...ref })
            }
        }
        for (const [selector, graph] of compileModule(this, m)) {
            const logBytes = this.state.compileHandler(graph)
            this.logBytes.push(['func', selector, '{\n', ...logBytes, '\n}']);
        };
        return this.state.compile()
    }
};
