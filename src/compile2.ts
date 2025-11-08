import { Expr } from "./parse";
import { Bytes, funcidx, globalidx, i32, instr, localidx, memarg } from "./wasm";

interface IRExpr {
    type(): Type
    wasm(): Bytes
}

interface Handler {
    paramTypes: Type[]
    returnType: Type
    wasm(): Bytes
}

class PrimitiveHandler implements Handler {
    instr: number;
    paramTypes: Type[]
    returnType: Type
    constructor(instr: number, paramTypes: Type[], returnType: Type) {
        this.instr = instr;
        this.paramTypes = paramTypes;
        this.returnType = returnType;
    }
    wasm() {
        return [this.instr];
    }
}

class FuncHandler implements Handler {
    index: number;
    paramTypes: Type[];
    returnType: Type;
    constructor(index: number, paramTypes: Type[], returnType: Type) {
        this.index = index;
        this.paramTypes = paramTypes;
        this.returnType = returnType;
    }
    wasm() {
        return [instr.call, ...funcidx(this.index)];
    }
}

type Type =
    | { tag: 'primitive', size: number, instr: Record<string, number>, toBytes: (n: number) => Bytes, handlers: Map<string, Handler> }

const TYPES: Record<string, Type> = {
    int: { tag: 'primitive', size: 4, instr: instr.i32, toBytes: i32, handlers: new Map() },
    bool: { tag: 'primitive', size: 4, instr: instr.i32, toBytes: i32, handlers: new Map() },
}
TYPES.int.handlers = new Map([
    ["+:", new PrimitiveHandler(instr.i32.add, [TYPES.int, TYPES.int], TYPES.int)],
    ["-:", new PrimitiveHandler(instr.i32.sub, [TYPES.int, TYPES.int], TYPES.int)],
    ["*:", new PrimitiveHandler(instr.i32.mul, [TYPES.int, TYPES.int], TYPES.int)],
    ["/:", new PrimitiveHandler(instr.i32.div_s, [TYPES.int, TYPES.int], TYPES.int)],
    ["==:", new PrimitiveHandler(instr.i32.eq, [TYPES.int, TYPES.int], TYPES.bool)],
    ["!=:", new PrimitiveHandler(instr.i32.ne, [TYPES.int, TYPES.int], TYPES.bool)],
    ["<:", new PrimitiveHandler(instr.i32.lt_s, [TYPES.int, TYPES.int], TYPES.bool)],
    ["<=:", new PrimitiveHandler(instr.i32.le_s, [TYPES.int, TYPES.int], TYPES.bool)],
    [">:", new PrimitiveHandler(instr.i32.gt_s, [TYPES.int, TYPES.int], TYPES.bool)],
    [">=:", new PrimitiveHandler(instr.i32.ge_s, [TYPES.int, TYPES.int], TYPES.bool)],
])

const GLOBALS = {
    sp: 0
};

type ScopeRec = { type: Type; id: number }
type ScopeLocation =
    | { tag: 'memory', offset: number }
    | { tag: 'local', index: number }

class Scope {
    names = new Map<string, ScopeRec>();
    locs: ScopeLocation[] = []

    constructor() {

    }
    get(name: string): ScopeRec | null {
        return this.get(name) ?? null
    }
    getExn(name: string): ScopeRec {
        const rec = this.get(name)
        if (!rec) throw new Error(`unknown var ${name}`)
        return rec
    }
    locationOf(rec: ScopeRec) {
        return this.locs[rec.id];
    }
    parseExpr(expr: Expr): IRExpr {
        switch (expr.tag) {
            case 'boolean':
                return IRConst.bool(expr.value)
            case 'number':
                return IRConst.number(expr.value)
            case 'identifier':
                return IRIdent.parse(this, expr.value);
            case 'call':
                return IRCall.parse(this, expr.target, expr.selector, expr.args)
            case 'string':
                throw 'todo'
        }
    }

}

class IRConst implements IRExpr {
    value: number;
    type_: Type;
    static number(value: number) {
        return new IRConst(value, TYPES.int);
    }
    static bool(value: boolean) {
        return new IRConst(value ? 1 : 0, TYPES.bool);
    }
    constructor(value: number, type: Type) {
        this.value = value;
        this.type_ = type;
    }
    type() {
        return this.type_;
    }
    wasm(): Bytes {
        return [this.type_.instr.const, ...this.type_.toBytes(this.value)];
    }
}

class IRIdent implements IRExpr {
    scope: Scope;
    rec: ScopeRec;
    static parse(scope: Scope, name: string) {
        const rec = scope.getExn(name)
        return new IRIdent(scope, rec)
    }
    constructor(scope: Scope, rec: ScopeRec) {
        this.scope = scope;
        this.rec = rec;
    }
    type() {
        return this.rec.type
    }
    wasm() {
        const loc = this.scope.locationOf(this.rec)
        switch (loc.tag) {
            case 'memory':
                return [
                    instr.global.get,
                    ...globalidx(GLOBALS.sp),
                    instr.i32.load,
                    ...memarg(0, loc.offset),
                ]
            case 'local':
                return [instr.local.get, ...localidx(loc.index)]
        }
    }
}

class IRCall implements IRExpr {
    handler: Handler;
    args: IRExpr[];
    static parse(scope: Scope, target: Expr, selector: string, args: Expr[]): IRExpr {
        const irArgs = args.map(arg => scope.parseExpr(arg));

        const mod = scope.moduleTarget(target);
        if (mod) {
            const handler = mod.handlerExn(selector);
            return new IRCall(handler, irArgs)
        }

        const irTarget = scope.parseExpr(target);
        const handler = irTarget.type().handlers.get(selector);
        if (!handler) throw new Error('unknown handler');
        irArgs.unshift(irTarget);
        return new IRCall(handler, irArgs)
    }
    constructor(handler: Handler, args: IRExpr[]) {
        this.handler = handler
        this.args = args
    }
    type() {
        return this.handler.returnType
    }
    wasm() {
        return [
            ...this.args.flatMap(arg => arg.wasm()),
            ...this.handler.wasm()
        ]
    }
}