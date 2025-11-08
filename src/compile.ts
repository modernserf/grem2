import type { Module, Expr, Stmt, Param } from "./parse.ts";
import { code, func, funcidx, i32, instr, localidx, locals, valtype, module, typesec, funcsec, exportsec, codesec, functype, typeidx, exportdesc, export_, memsec, mem, memtype, limits, global, globaltype, mut, memarg, globalidx, globalsec, memidx } from './wasm.ts';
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
    switch (left.tag) {
        case "primitive":
            if (right.tag !== 'primitive') expected(left.tag, right.tag);
            if (left.name !== right.name) expected(left.name, right.name);
            return
        case "ref":
            if (right.tag !== 'ref') expected(left.tag, right.tag);
            checkTypes(left.type, right.type)
            return
    }
}

type TypeRep =
    | { tag: 'void' }
    | { tag: 'valtype', valtype: number }


type TypeInfo =
    | { tag: 'primitive', name: string; ops: Record<string, PrimitiveOp>; size: number; rep: TypeRep }
    | { tag: 'ref', type: TypeInfo; size: number; rep: TypeRep }

function ref(type: TypeInfo): TypeInfo {
    return { tag: 'ref', type, size: 4, rep: { tag: 'valtype', valtype: valtype.i32 } }
}

type HandlerInfo =
    | { selector: string, returnType: TypeInfo, paramTypes: TypeInfo[]; funcIndex: number, typeIndex: number }
type ModuleInfo = { handlers: Map<string, HandlerInfo> }

// TODO: indexes and offsets should be computed at _end_ of typecheck pass
type ScopeInfo = {
    name: string, type: TypeInfo,
} & (
        | { location: 'local', localIndex: number }
        | { location: 'memory', offset: number })
type ScopeLocation = ScopeInfo["location"];

type PrimitiveOp =
    | { returnType: TypeInfo, paramTypes: TypeInfo[], bytes: Bytes }

type IRExpr = { type: TypeInfo } & (
    | { tag: 'boolean', value: boolean }
    | { tag: 'number', value: number }
    | { tag: 'identifier', info: ScopeInfo }
    | { tag: 'call', args: IRExpr[], handler: HandlerInfo }
    | { tag: 'op', target: IRExpr, args: IRExpr[], op: PrimitiveOp }
    | { tag: 'ref', info: ScopeInfo; offset: number }
    | { tag: 'deref', expr: IRExpr }
)
type IRStmt = { returnType: TypeInfo } & (
    | { tag: 'let', info: ScopeInfo, expr: IRExpr }
    | { tag: 'assign', target: ScopeInfo, expr: IRExpr }
    | { tag: 'assignRef', target: IRExpr, expr: IRExpr }
    | { tag: 'expr', expr: IRExpr }
)
type IRDecl =
    | { tag: 'on', handler: HandlerInfo, code: Bytes, body: IRStmt[] }



function initTypes(): Record<string, TypeInfo> {
    const types: Record<string, TypeInfo & { tag: 'primitive' }> = {
        void: { tag: 'primitive', name: 'void', ops: {}, size: 0, rep: { tag: 'void' } },
        int: { tag: 'primitive', name: 'int', ops: {}, size: 4, rep: { tag: 'valtype', valtype: valtype.i32 } },
        bool: { tag: 'primitive', name: 'bool', ops: {}, size: 4, rep: { tag: 'valtype', valtype: valtype.i32 } },
    };
    types.int.ops = {
        "+:": { returnType: types.int, paramTypes: [types.int], bytes: [instr.i32.add] },
        "-:": { returnType: types.int, paramTypes: [types.int], bytes: [instr.i32.sub] },
        "*:": { returnType: types.int, paramTypes: [types.int], bytes: [instr.i32.mul] },
        "/:": { returnType: types.int, paramTypes: [types.int], bytes: [instr.i32.div_s] },
        "==:": { returnType: types.int, paramTypes: [types.int], bytes: [instr.i32.eq] },
        "!=:": { returnType: types.int, paramTypes: [types.int], bytes: [instr.i32.ne] },
        "<:": { returnType: types.int, paramTypes: [types.int], bytes: [instr.i32.lt_s] },
        "<=:": { returnType: types.int, paramTypes: [types.int], bytes: [instr.i32.le_s] },
        ">:": { returnType: types.int, paramTypes: [types.int], bytes: [instr.i32.gt_s] },
        ">=:": { returnType: types.int, paramTypes: [types.int], bytes: [instr.i32.ge_s] },
    }
    types.bool.ops = {
        "!": { returnType: types.bool, paramTypes: [], bytes: [instr.i32.eq_z] },
        "&&:": { returnType: types.bool, paramTypes: [types.bool], bytes: [instr.i32.and] },
        "||:": { returnType: types.bool, paramTypes: [types.bool], bytes: [instr.i32.or] },
    };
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
    globals = {
        sp: { index: 0, valtype: valtype.i32 },
    }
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
        exports.push(export_("$memory", exportdesc.mem(0)));

        const globals: Bytes[] = []
        const STACK_BASE = 64;
        for (const [name, g] of Object.entries(this.globals)) {
            exports.push(export_("$" + name, exportdesc.global(globals.length)));
            globals.push(
                global(globaltype(g.valtype, mut.var), [
                    instr.i32.const, ...i32(STACK_BASE), instr.end,
                ]),
            )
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
            memsec([mem(memtype(limits.min(1)))]),
            globalsec(globals),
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
        if (type.tag === 'call' && type.selector === 'ref') {
            return ref(this.typeExpr(type.target))
        }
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
        const stmts = []
        // first pass: get vars, typecheck
        for (const stmt of body) {
            const res = this.stmt(stmt);
            stmts.push(res);
        }
        let lastStmt: IRStmt | null = null;
        if (last) {
            lastStmt = this.stmt(last);
            checkTypes(this.info.returnType, lastStmt.returnType);
        } else {
            checkTypes(this.info.returnType, this.module.types.void);
        }

        // second pass: bytes
        const stackSize = this.nextStackOffset();

        const bytes: Bytes[] = [];
        if (stackSize > 0) {
            bytes.push([
                instr.global.get,
                ...globalidx(this.module.globals.sp.index),
                instr.i32.const,
                ...i32(stackSize),
                instr.i32.sub,
                instr.global.set,
                ...globalidx(this.module.globals.sp.index),
            ])
        }

        for (const stmt of stmts) {
            bytes.push(this.compileStmt(stmt))
            if (stmt.returnType.rep.tag === 'valtype') {
                bytes.push([instr.drop])
            }
        }
        if (lastStmt) bytes.push(this.compileStmt(lastStmt))

        if (stackSize > 0) {
            bytes.push([
                instr.global.get,
                ...globalidx(this.module.globals.sp.index),
                instr.i32.const,
                ...i32(stackSize),
                instr.i32.add,
                instr.global.set,
                ...globalidx(this.module.globals.sp.index),
            ])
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
    nextLocal() {
        return [...this.vars.values()].filter(v => v.location !== 'memory').length;
    }
    nextStackOffset() {
        let offset = 0
        for (const v of this.vars.values()) {
            if (v.location === 'memory') offset += v.type.size
        }
        return offset
    }
    addVar(name: string, type: TypeInfo, location: ScopeLocation): ScopeInfo {
        if (this.vars.has(name) || this.module.name === name) throw new Error(`duplicate name ${name}`);

        switch (location) {
            case 'local': {
                const info = { name, type, location, localIndex: this.nextLocal() }
                this.vars.set(name, info);
                return info;
            }
            case 'memory': {
                const info = { name, type, location, offset: this.nextStackOffset() }
                this.vars.set(name, info);
                return info;
            }
        }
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
            this.addVar(name, type, 'local');
        }
    }
    stmt(stmt: Stmt): IRStmt {
        switch (stmt.tag) {
            case 'let':
                return this.letStmt(stmt.binding, stmt.expr)
            case 'assign':
                return this.assignStmt(stmt.target, stmt.expr);
            case 'expr': {
                const expr = this.expr(stmt.expr)
                return { tag: 'expr', returnType: expr.type, expr }
            }
        }
    }
    letStmt(binding: Expr, expr: Expr): IRStmt {
        const name = this.binding(binding);
        const irExpr = this.expr(expr);
        const info = this.addVar(name, irExpr.type, 'memory')
        return { tag: 'let', returnType: this.module.types.void, info, expr: irExpr }
    }
    assignStmt(target: Expr, expr: Expr): IRStmt {
        if (target.tag === 'call' && target.selector === 'deref') {
            const targetIR = this.expr(target.target);
            const irExpr = this.expr(expr);
            return { tag: 'assignRef', target: targetIR, expr: irExpr, returnType: this.module.types.void }
        }
        const name = this.binding(target);
        const irExpr = this.expr(expr);
        const info = this.getVar(name) ?? unknownVar(name)!;
        return { tag: 'assign', target: info, expr: irExpr, returnType: this.module.types.void }
    }
    compileStmt(stmt: IRStmt): Bytes {
        switch (stmt.tag) {
            case 'let':
                if (stmt.info.location === 'memory') {
                    const offset = stmt.info.offset;
                    return this.compileMemoryExpr(stmt.expr).flatMap(({ store, bytes, size }, i) => [
                        instr.global.get,
                        ...globalidx(this.module.globals.sp.index),
                        ...bytes,
                        store,
                        ...memarg(0, offset + (i * size)),
                    ])
                } else {
                    return [
                        ...this.compileExpr(stmt.expr),
                        instr.local.set,
                        ...localidx(stmt.info.localIndex)
                    ]
                }
            case 'assign':
                switch (stmt.target.location) {
                    case 'local':
                        return [
                            ...this.compileExpr(stmt.expr),
                            instr.local.set,
                            ...localidx(stmt.target.localIndex),
                        ]
                    case 'memory': {
                        const offset = stmt.target.offset;
                        return this.compileMemoryExpr(stmt.expr).flatMap(({ store, bytes, size }, i) => [
                            instr.global.get,
                            ...globalidx(this.module.globals.sp.index),
                            ...bytes,
                            store,
                            ...memarg(0, offset + (i * size)),
                        ])
                    }
                }
            case 'assignRef':
                return this.compileMemoryExpr(stmt.expr).flatMap(({ store, bytes, size }, i) => [
                    // TODO: handle complex exprs here
                    ...this.compileExpr(stmt.target),
                    ...bytes,
                    store,
                    ...memarg(0, i * size),
                ])
            case 'expr':
                return this.compileExpr(stmt.expr)
        }
    }
    expr(expr: Expr): IRExpr {
        switch (expr.tag) {
            case 'boolean':
                return { tag: 'boolean', value: expr.value, type: this.module.types.bool }
            case 'number':
                return { tag: 'number', value: expr.value, type: this.module.types.int }
            case 'string':
                throw new Error('not implemented')
            case 'identifier': {
                const info = this.getVar(expr.value) ?? unknownVar(expr.value)!;
                return { tag: 'identifier', info, type: info.type }
            }
            case 'call':
                return this.callExpr(expr.target, expr.selector, expr.args);
        }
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
    moduleTarget(target: Expr): ModuleInfo | null {
        if (target.tag === 'identifier') return this.module.getModule(target.value);
        return null
    }
    refExpr(target: Expr): IRExpr {
        const binding = this.binding(target);
        const info = this.getVar(binding) ?? unknownVar(binding)!;
        if (info.location !== 'memory') throw new Error('must be on shadow stack')
        const type = ref(info.type)
        return { tag: 'ref', type, info, offset: info.offset }
    }
    callExpr(target: Expr, selector: string, args: Expr[]): IRExpr {
        const mod = this.moduleTarget(target);
        if (mod) {
            const handler = mod.handlers.get(selector) ?? unknownHandler(selector)!;
            const argsIR = this.callArgs(handler.paramTypes, args);
            return { tag: 'call', type: handler.returnType, handler, args: argsIR }
        }
        if (selector === "ref") return this.refExpr(target)

        const targetIR = this.expr(target);
        switch (targetIR.type.tag) {
            case 'primitive': {
                const op = targetIR.type.ops[selector] ?? unknownHandler(selector)!;
                const argsIR = this.callArgs(op.paramTypes, args);
                return { tag: 'op', type: op.returnType, op, target: targetIR, args: argsIR }
            }
            case 'ref':
                if (selector === "deref") return { tag: 'deref', type: targetIR.type.type, expr: targetIR }

                throw new Error("todo")
        }
    }
    // 
    compileMemoryExpr(expr: IRExpr): { store: number, load: number, bytes: Bytes, size: number }[] {
        return [{ bytes: this.compileExpr(expr), store: instr.i32.store, load: instr.i32.load, size: 4 }]
    }
    compileExpr(expr: IRExpr): Bytes {
        switch (expr.tag) {
            case 'boolean':
                return [instr.i32.const, ...i32(expr.value ? 1 : 0)]
            case 'number':
                return [instr.i32.const, ...i32(expr.value)];
            case 'identifier':
                switch (expr.info.location) {
                    case 'memory':
                        return [
                            instr.global.get,
                            ...globalidx(this.module.globals.sp.index),
                            instr.i32.load,
                            ...memarg(0, expr.info.offset),
                        ]
                    case 'local':
                        return [instr.local.get, ...localidx(expr.info.localIndex)]
                }
            case 'call':
                return [
                    ...expr.args.flatMap(arg => this.compileExpr(arg)),
                    instr.call,
                    ...funcidx(expr.handler.funcIndex)
                ]
            case 'op':
                return [
                    ...this.compileExpr(expr.target),
                    ...expr.args.flatMap(arg => this.compileExpr(arg)),
                    ...expr.op.bytes,
                ]
            case 'ref':
                return [
                    instr.global.get,
                    ...globalidx(this.module.globals.sp.index),
                    instr.i32.const,
                    ...i32(expr.offset),
                    instr.i32.add,
                ]
            case 'deref':
                return this.compileMemoryExpr(expr.expr).flatMap(({ bytes, load, size }, i) => [
                    ...bytes,
                    load,
                    ...memarg(0, size * i)
                ])
        }
    }
}