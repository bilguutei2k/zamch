/**
 * Recency order of the keys in a bounded cache. The Cache API keeps entries
 * in insertion order and has no access time, so this index mirrors that
 * order in memory (loaded from `cache.keys()` once per worker start) and
 * moves keys to the back when they are used. Persisting a move costs a
 * re-write of the entry, so `touch` only asks for one when the key sits in
 * the oldest part of the order, where it is at risk of being evicted.
 */
export class LruIndex {
  /** key -> sequence number; Map iteration order is oldest first. */
  private readonly order = new Map<string, number>();
  private nextSeq = 0;
  readonly max: number;

  constructor(max: number, keys: Iterable<string> = []) {
    if (!(max >= 1)) throw new RangeError('max must be at least 1');
    this.max = max;
    for (const k of keys) this.moveToBack(k);
  }

  get size(): number {
    return this.order.size;
  }

  has(key: string): boolean {
    return this.order.has(key);
  }

  /** Keys oldest first. */
  keys(): string[] {
    return [...this.order.keys()];
  }

  /**
   * Marks a key as just used. Returns true when the key was in the oldest
   * quarter of the order (or unknown), meaning the caller should re-write
   * the entry so the new position survives a worker restart.
   */
  touch(key: string): boolean {
    const seq = this.order.get(key);
    let atRisk = true;
    if (seq !== undefined) {
      const oldest = this.order.values().next().value as number;
      atRisk = seq - oldest < (this.nextSeq - oldest) / 4;
    }
    this.moveToBack(key);
    return atRisk;
  }

  /** Adds or refreshes a key. Returns the keys to evict, oldest first. */
  insert(key: string): string[] {
    this.moveToBack(key);
    const evicted: string[] = [];
    while (this.order.size > this.max) {
      const oldest = this.order.keys().next().value as string;
      this.order.delete(oldest);
      evicted.push(oldest);
    }
    return evicted;
  }

  /** Removes up to n oldest keys and returns them (used to free space after a quota error). */
  evictOldest(n: number): string[] {
    const evicted: string[] = [];
    for (const k of this.order.keys()) {
      if (evicted.length >= n) break;
      evicted.push(k);
    }
    for (const k of evicted) this.order.delete(k);
    return evicted;
  }

  delete(key: string): void {
    this.order.delete(key);
  }

  private moveToBack(key: string): void {
    this.order.delete(key);
    this.order.set(key, this.nextSeq++);
  }
}
