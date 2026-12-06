/**
 * A sorted copy. Array#toSorted() would do, but it needs Chrome 110 /
 * Safari 16, newer than many phones in use; this works everywhere.
 */
export function sortedCopy<T>(items: readonly T[], compare: (a: T, b: T) => number): T[] {
  const copy = items.slice();
  // oxlint-disable-next-line unicorn/no-array-sort -- sorting a fresh copy
  copy.sort(compare);
  return copy;
}
