/**
 * A copy whose strings hold their own text. V8 keeps a whole text alive for each part
 * cut from it, so what is kept in memory for long is copied first.
 *
 * @param value Plain data: a string, or objects and arrays of them.
 * @returns The same data.
 */
export function ownCopy<T>(value: T): T {
  return structuredClone(value);
}
