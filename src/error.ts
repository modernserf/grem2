export function err(message: string): never {
    throw new Error(message);
}
export function unreachable(): never {
    throw new Error('unreachable');
}
export function todo(message?: string): never {
    throw new Error(message ? `todo: ${message}` : 'todo');
}
export function unknown(type: string, name: string | number): never {
    throw new Error(`Unknown ${type} ${name}`)
}
export function expected(expected: string, received: string): never {
    throw new Error(`Expected: ${expected} received: ${received}`)
}
