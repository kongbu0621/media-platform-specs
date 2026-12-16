import { createHash } from 'node:crypto'
import { isProxy } from 'node:util/types'

// Only plain JSON data can be replayed. Do not read a getter here and then
// evaluate a different value, or drop hidden properties from the digest.
function canonical(x: unknown, ancestors = new Set<object>()): string {
  if (typeof x === 'string' && !x.isWellFormed()) throw TypeError('INVALID_UNICODE')
  if (typeof x === 'number' && !Number.isSafeInteger(x)) throw TypeError('UNSAFE_NUMBER')
  if (x === null || ['boolean', 'string', 'number'].includes(typeof x)) return JSON.stringify(x)
  if (typeof x !== 'object') throw TypeError('NON_JSON_VALUE')
  if (isProxy(x)) throw TypeError('JSON_DATA_REQUIRED')
  const array = Array.isArray(x)
  // A dictionary with no prototype has exactly the same JSON encoding.
  // Custom prototypes, non-data properties and sparse arrays remain invalid.
  const proto = Object.getPrototypeOf(x)
  if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
    throw TypeError('JSON_OBJECT_REQUIRED')
  if (ancestors.has(x)) throw TypeError('CYCLIC_DATA')
  ancestors.add(x)
  const keys = Reflect.ownKeys(x)
  const value = (key: string) => {
    const d = Object.getOwnPropertyDescriptor(x, key)
    if (!d?.enumerable || !Object.hasOwn(d, 'value')) throw TypeError('JSON_DATA_REQUIRED')
    return canonical(d.value, ancestors)
  }
  let result: string
  if (array) {
    // "length" is the sole non-element key of a plain dense array.
    if (keys.length !== x.length + 1) throw TypeError('JSON_ARRAY_REQUIRED')
    result = '[' + Array.from({ length: x.length }, (_, i) => value(String(i))).join(',') + ']'
  } else {
    if (keys.some((k) => typeof k !== 'string')) throw TypeError('JSON_KEY_REQUIRED')
    result =
      '{' +
      (keys as string[])
        .sort()
        .map((k) => canonical(k, ancestors) + ':' + value(k))
        .join(',') +
      '}'
  }
  ancestors.delete(x)
  return result
}
export const digest = (x: unknown) => createHash('sha256').update(canonical(x)).digest('hex')

function freeze<T>(value: T): Readonly<T> {
  if (value && typeof value === 'object') for (const v of Object.values(value)) freeze(v)
  return Object.freeze(value)
}

export function snapshot<T>(value: T): Readonly<T> {
  // Materialize the very same JSON value that is hashed, including -0 as 0.
  return freeze(JSON.parse(canonical(value)) as T)
}
