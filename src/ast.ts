export type Param = { binding: Expr, type: Expr }
export type Decl =
    | { tag: 'on', selector: string, params: Param[], returnType: Expr | null, body: Stmt[] }

export type Stmt =
    | { tag: 'expr', expr: Expr }
    | { tag: 'let', binding: Expr, expr: Expr }
    | { tag: 'assign', target: Expr, expr: Expr }
    | { tag: 'while', cond: Expr, body: Stmt[] }

export type Expr =
    | { tag: 'int', value: number }
    | { tag: 'float', value: number }
    | { tag: 'string', value: string }
    | { tag: 'boolean', value: boolean }
    | { tag: 'identifier', value: string }
    | { tag: 'call', target: Expr, selector: string, args: Expr[] }
    | { tag: 'if', conds: { cond: Expr, then: Stmt[] }[], else: Stmt[] }
    | { tag: 'do', block: Stmt[] }
    | { tag: 'tuple', items: Expr[] }
    | { tag: 'funcRef', selector: string }
export type Module =
    | { tag: 'module', name: Expr, body: Decl[] }
