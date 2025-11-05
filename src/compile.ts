import type { Module, Expr, Stmt, Param } from "./parse.ts";
import { code, func, funcidx, i32, instr, localidx, locals, valtype, module, typesec, funcsec, exportsec, codesec, functype, typeidx, exportdesc, export_ } from './wasm.ts';
import type { Bytes } from './wasm.ts'

function expected(expected: string, received: string): never {
    throw new Error(`expected ${expected} received ${received}`);
}

function unknownType(name: string) {
    throw new Error(`Unknown type ${name}`)
}

function unknownHandler(name: string) {
    throw new Error(`Unknown handler ${name}`)
}

function identifierExn(expr: Expr): string {
    if (expr.tag === 'identifier') return expr.value;
    expected('identifier', expr.tag);
}
function unknownVar(name: string) {
    throw new Error(`Unknown var ${name}`)
}

function checkTypes(left: TypeInfo, right: TypeInfo) {
    if (left.name !== right.name) expected(left.name, right.name);
}

type TypeRep =
    | { tag: 'void' }
    | { tag: 'valtype', valtype: number }

type TypeInfo =
    | { name: string; ops: Record<string, PrimitiveOp>; rep: TypeRep }
type HandlerInfo =
    | { selector: string, returnType: TypeInfo, paramTypes: TypeInfo[]; funcIndex: number, typeIndex: number }
type ModuleInfo = { handlers: Map<string, HandlerInfo> }

type ScopeLocation = 'param' | 'local' | 'stack';

type ScopeInfo =
    | { name: string, type: TypeInfo, location: ScopeLocation, localIndex: number };

type PrimitiveOp =
    | { returnType: TypeInfo, paramTypes: TypeInfo[], bytes: Bytes }

type IRExpr = { type: TypeInfo, bytes: Bytes } & (
    | { tag: 'number', value: number }
    | { tag: 'identifier', info: ScopeInfo }
    | { tag: 'call', args: IRExpr[], handler: HandlerInfo }
    | { tag: 'op', args: IRExpr[], op: PrimitiveOp }
)
type IRStmt = { bytes: Bytes, returnType: TypeInfo } & (
    | { tag: 'let', info: ScopeInfo, expr: IRExpr }
    | { tag: 'expr', expr: IRExpr }
)
type IRDecl =
    | { tag: 'on', handler: HandlerInfo, code: Bytes, body: IRStmt[] }



function initTypes(): Record<string, TypeInfo> {
    const types: Record<string, TypeInfo> = {
        void: { name: 'void', ops: {}, rep: { tag: 'void' } },
        int: { name: 'int', ops: {}, rep: { tag: 'valtype', valtype: valtype.i32 } },
    };
    types.int.ops = {
        "+:": { returnType: types.int, paramTypes: [types.int], bytes: [instr.i32.add] }
    }
    return types
}

export function compile(module: Module) {
    return Uint8Array.from(new ModuleCompiler().module(module).bytes)
}

export class ModuleCompiler {
    types: Record<string, TypeInfo> = initTypes();
    name = "";
    handlers = new Map<string, HandlerInfo>();
    typesec: Bytes[] = [];
    funcsec: Bytes[] = [];
    module({ name, body }: Module): { bytes: Bytes } {
        this.name = this.moduleIdentifier(name);
        const exports = []
        // first pass: read all top level decls, get types and handlers
        for (const decl of body) {
            const paramTypes = []
            for (const param of decl.params) {
                paramTypes.push(this.typeExpr(param.type));
            }
            const returnType = decl.returnType ? this.typeExpr(decl.returnType) : this.types.void;
            const res = this.addHandler(decl.selector, paramTypes, returnType)
            exports.push(export_(decl.selector, exportdesc.func(res.funcIndex)))
        }

        // second pass: compile handlers
        const codes = []
        for (const decl of body) {
            const info = this.handlers.get(decl.selector)!;
            const res = new HandlerCompiler(this, info).handler(decl.params, decl.body);
            codes.push(res.code);
        }

        const bytes = module([
            typesec(this.typesec),
            funcsec(this.funcsec),
            exportsec(exports),
            codesec(codes),
        ])
        return { bytes }
    }
    addHandler(selector: string, paramTypes: TypeInfo[], returnType: TypeInfo) {
        if (this.handlers.has(selector)) throw new Error(`duplicate selector ${selector}`);
        const funcIndex = this.funcsec.length;
        const typeIndex = this.typesec.length;
        const rec = { selector, paramTypes, returnType, funcIndex, typeIndex }
        this.handlers.set(selector, rec)
        this.typesec.push(functype(
            paramTypes.flatMap(p => p.rep.tag === 'valtype' ? [p.rep.valtype] : []),
            returnType.rep.tag === 'valtype' ? [returnType.rep.valtype] : []
        ))
        this.funcsec.push(typeidx(rec.typeIndex));

        return rec;
    }
    moduleIdentifier(name: Expr): string {
        return identifierExn(name)
    }
    typeExpr(type: Expr): TypeInfo {
        const typeName = identifierExn(type);
        return this.types[typeName] ?? unknownType(typeName)!
    }
    getModule(name: string): ModuleInfo | null {
        if (name === this.name) return this;
        return null;
    }
}

export class HandlerCompiler {
    module: ModuleCompiler;
    info: HandlerInfo;
    vars = new Map<string, ScopeInfo>([]);
    constructor(module: ModuleCompiler, info: HandlerInfo) {
        this.module = module;
        this.info = info;
    }
    handler(params: Param[], body: Stmt[]): IRDecl {
        this.params(params);
        const last = body.pop();
        const bytes: Bytes[] = []
        const stmts = []
        for (const stmt of body) {
            const res = this.stmt(stmt);
            stmts.push(res);
            bytes.push(res.bytes)
            if (res.returnType.rep.tag === 'valtype') {
                bytes.push([instr.drop])
            }
        }
        if (last) {
            const res = this.stmt(last);
            checkTypes(this.info.returnType, res.returnType);
            bytes.push(res.bytes)
        } else {
            checkTypes(this.info.returnType, this.module.types.void);
        }
        const codeBytes = code(func(
            this.localsAlloc(),
            [...bytes.flat(), instr.end]
        ))
        return { tag: 'on', handler: this.info, code: codeBytes, body: stmts }
    }
    binding(expr: Expr): string {
        return identifierExn(expr);
    }
    addVar(name: string, type: TypeInfo, location: ScopeLocation) {
        if (this.vars.has(name) || this.module.name === name) throw new Error(`duplicate name ${name}`);
        const localIndex = this.vars.size;
        const info = { name, type, location, localIndex }
        this.vars.set(name, info);
        return info;
    }
    getVar(name: string): ScopeInfo | null {
        return this.vars.get(name) ?? null
    }
    localsAlloc(): Bytes[] {
        const counts = new Map<number, number>();
        for (const { type: { rep } } of this.vars.values()) {
            if (rep.tag === 'valtype') {
                const count = counts.get(rep.valtype) ?? 0;
                counts.set(rep.valtype, count + 1);
            }
        }

        return [...counts.entries()].map(([valtype, count]) => locals(count, valtype))
    }
    params(params: Param[]) {
        for (const [i, param] of params.entries()) {
            const type = this.info.paramTypes[i];
            const name = this.binding(param.binding);
            this.addVar(name, type, 'param');
        }
    }
    stmt(stmt: Stmt): IRStmt {
        switch (stmt.tag) {
            case 'let':
                return this.letStmt(stmt.binding, stmt.expr)
            case 'expr': {
                const expr = this.expr(stmt.expr)
                return { tag: 'expr', returnType: expr.type, bytes: expr.bytes, expr }
            }
        }
    }
    letStmt(binding: Expr, expr: Expr): IRStmt {
        const name = this.binding(binding);
        const irExpr = this.expr(expr);
        const info = this.addVar(name, irExpr.type, 'local')
        const bytes = [
            ...irExpr.bytes,
            instr.local.set,
            ...localidx(info.localIndex)
        ]
        return { tag: 'let', returnType: this.module.types.void, bytes, info, expr: irExpr }
    }
    expr(expr: Expr): IRExpr {
        switch (expr.tag) {
            case 'number':
                return this.numberExpr(expr.value)
            case 'identifier':
                return this.identExpr(expr.value);
            case 'call':
                return this.callExpr(expr.target, expr.selector, expr.args);
            case 'string':
                throw new Error('not implemented')
        }
    }
    numberExpr(value: number): IRExpr {
        return { tag: 'number', value, type: this.module.types.int, bytes: [instr.i32.const, ...i32(value)] }
    }
    identExpr(name: string): IRExpr {
        const info = this.getVar(name) ?? unknownVar(name)!;
        return { tag: 'identifier', info, type: info.type, bytes: [instr.local.get, ...localidx(info.localIndex)] }
    }
    callArgs(paramTypes: TypeInfo[], args: Expr[]): IRExpr[] {
        const argsIR = []
        for (const [i, arg] of args.entries()) {
            const param = paramTypes[i];
            const argIR = this.expr(arg);
            checkTypes(param, argIR.type);
            argsIR.push(argIR);
        }
        return argsIR
    }
    callExpr(target: Expr, selector: string, args: Expr[]): IRExpr {
        const mod = this.moduleTarget(target);
        if (mod) {
            const handler = mod.handlers.get(selector) ?? unknownHandler(selector)!;
            const argsIR = this.callArgs(handler.paramTypes, args);
            const bytes = [
                ...argsIR.flatMap(arg => arg.bytes),
                instr.call,
                ...funcidx(handler.funcIndex)
            ]
            return { tag: 'call', type: handler.returnType, handler, args: argsIR, bytes }
        }

        const targetIR = this.expr(target);
        const op = targetIR.type.ops[selector] ?? unknownHandler(selector)!;
        const argsIR = this.callArgs(op.paramTypes, args);
        const bytes = [
            ...targetIR.bytes,
            ...argsIR.flatMap(arg => arg.bytes),
            ...op.bytes,
        ]
        return { tag: 'op', type: op.returnType, op, args: argsIR, bytes }
    }
    moduleTarget(target: Expr): ModuleInfo | null {
        if (target.tag === 'identifier') return this.module.getModule(target.value);
        return null
    }

}